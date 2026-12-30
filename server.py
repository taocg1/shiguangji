#!/usr/bin/env python3
"""拾光集 — 私人收藏与资料库.

A dependency-free, LAN-friendly personal collection app built on Python's
standard library: SQLite storage, PBKDF2 passwords, HttpOnly sessions, CSRF
protection, per-user authorization and streaming/Range support for media.
"""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import logging
import os
import re
import secrets
import socket
import sqlite3
import sys
import threading
import time
import traceback
import urllib.parse
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any


APP_NAME = "拾光集"
APP_VERSION = "1.1.0"
BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "web"

SESSION_COOKIE = "shiguang_session"
PBKDF2_ITERATIONS = 310_000
JSON_LIMIT = 64 * 1024
CHUNK_SIZE = 256 * 1024

PERMISSIONS: list[dict[str, str]] = [
    {"key": "upload_files", "label": "上传文件", "description": "上传文档、图片及其他普通文件"},
    {"key": "upload_media", "label": "上传视频 / 音频", "description": "上传视频和音频文件并在线播放"},
    {"key": "save_links", "label": "保存网站链接", "description": "收藏网页链接并添加备注"},
    {"key": "download_files", "label": "下载原文件", "description": "将已保存的文件下载到本地"},
    {"key": "delete_items", "label": "删除个人收藏", "description": "删除自己资料库中的条目"},
]
PERMISSION_KEYS = [p["key"] for p in PERMISSIONS]
PERMISSION_LABELS = {p["key"]: p["label"] for p in PERMISSIONS}

ACTION_DEFS: list[dict[str, str]] = [
    {"key": "account.bootstrap_admin", "label": "系统初始化"},
    {"key": "account.registered", "label": "账号注册"},
    {"key": "account.created_by_admin", "label": "管理员创建账号"},
    {"key": "account.role_changed", "label": "角色变更"},
    {"key": "account.status_changed", "label": "状态变更"},
    {"key": "account.permissions_changed", "label": "权限变更"},
    {"key": "account.password_reset", "label": "重置密码"},
    {"key": "account.password_changed", "label": "修改密码"},
    {"key": "account.profile_updated", "label": "资料更新"},
    {"key": "auth.login", "label": "登录"},
    {"key": "auth.login_failed", "label": "登录失败"},
]
ACTION_LABELS = {a["key"]: a["label"] for a in ACTION_DEFS}

USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9_.-]{2,23}$")
EXT_RE = re.compile(r"^[a-z0-9]{1,12}$")

VIDEO_EXTS = {
    "mp4", "m4v", "webm", "mov", "ogv", "mkv", "avi", "wmv", "flv",
    "mpg", "mpeg", "3gp",
}
AUDIO_EXTS = {
    "mp3", "wav", "m4a", "aac", "ogg", "oga", "flac", "opus", "wma",
}

MIME_BY_EXT: dict[str, str] = {
    # video
    "mp4": "video/mp4", "m4v": "video/mp4", "webm": "video/webm",
    "mov": "video/quicktime", "ogv": "video/ogg", "mkv": "video/x-matroska",
    "avi": "video/x-msvideo", "wmv": "video/x-ms-wmv", "flv": "video/x-flv",
    "mpeg": "video/mpeg", "mpg": "video/mpeg", "3gp": "video/3gpp",
    # audio
    "mp3": "audio/mpeg", "wav": "audio/wav", "m4a": "audio/mp4",
    "aac": "audio/aac", "ogg": "audio/ogg", "oga": "audio/ogg",
    "flac": "audio/flac", "opus": "audio/opus", "wma": "audio/x-ms-wma",
    # images
    "jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png",
    "gif": "image/gif", "webp": "image/webp", "bmp": "image/bmp",
    "avif": "image/avif", "ico": "image/x-icon",
    # common documents
    "pdf": "application/pdf", "txt": "text/plain; charset=utf-8",
    "md": "text/markdown; charset=utf-8", "csv": "text/csv; charset=utf-8",
    "doc": "application/msword",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xls": "application/vnd.ms-excel",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "ppt": "application/vnd.ms-powerpoint",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "zip": "application/zip", "rar": "application/vnd.rar", "7z": "application/x-7z-compressed",
}

# Never serve these inline, even if the extension looks familiar.
UNSAFE_INLINE_MIMES = {"text/html", "image/svg+xml", "application/xhtml+xml"}
INLINE_SAFE_MIMES = {
    "video/mp4", "video/webm", "video/ogg", "video/quicktime",
    "video/x-matroska", "video/3gpp",
    "audio/mpeg", "audio/wav", "audio/mp4", "audio/aac", "audio/ogg",
    "audio/flac", "audio/opus", "audio/webm",
    "image/jpeg", "image/png", "image/gif", "image/webp", "image/bmp", "image/avif",
}
IMAGE_MIMES = {
    "image/jpeg", "image/png", "image/gif", "image/webp", "image/bmp",
    "image/avif", "image/x-icon",
}
FORCE_BINARY_EXTS = {"html", "htm", "xhtml", "svg", "js", "mjs", "xml", "xht"}

logger = logging.getLogger("shiguang")


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def iso_time(value: datetime | None = None) -> str:
    return (value or utcnow()).strftime("%Y-%m-%dT%H:%M:%SZ")


def new_password(length: int = 16) -> str:
    """Human-readable random password with at least one letter and one digit."""
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
    while True:
        chars = [secrets.choice(alphabet) for _ in range(length)]
        if any(c.isalpha() for c in chars) and any(c.isdigit() for c in chars):
            return "".join(chars)


def hash_password(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS, dklen=32
    )
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, encoded: str) -> bool:
    try:
        scheme, iterations, salt_hex, digest_hex = encoded.split("$", 3)
        if scheme != "pbkdf2_sha256":
            return False
        digest = hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex),
            int(iterations), dklen=len(bytes.fromhex(digest_hex)),
        )
        return hmac.compare_digest(digest, bytes.fromhex(digest_hex))
    except (ValueError, TypeError):
        return False


class ApiError(Exception):
    def __init__(self, status: int, message: str, code: str | None = None,
                 headers: dict[str, str] | None = None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.code = code or "ERROR"
        self.headers = headers or {}


def default_permissions() -> dict[str, bool]:
    return {key: True for key in PERMISSION_KEYS}


def all_permissions() -> dict[str, bool]:
    return {key: True for key in PERMISSION_KEYS}


def parse_permissions(raw: Any) -> dict[str, bool]:
    try:
        data = json.loads(raw) if isinstance(raw, str) else raw
    except (ValueError, TypeError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    return {key: bool(data.get(key, False)) for key in PERMISSION_KEYS}


def normalize_permissions(raw: Any, base: dict[str, bool] | None = None) -> dict[str, bool]:
    if not isinstance(raw, dict):
        raise ApiError(400, "权限数据格式不正确。")
    base = base or {}
    result = {}
    for key in PERMISSION_KEYS:
        if key in raw:
            if not isinstance(raw[key], bool):
                raise ApiError(400, "权限值必须为开启或关闭。")
            result[key] = raw[key]
        else:
            result[key] = bool(base.get(key, False))
    return result


def effective_permissions(user: dict[str, Any]) -> dict[str, bool]:
    if user.get("role") == "admin":
        return all_permissions()
    return parse_permissions(user.get("permissions", "{}"))


def has_permission(user: dict[str, Any], key: str) -> bool:
    return bool(effective_permissions(user).get(key, False))


def validate_username(value: Any, *, for_login: bool = False) -> str:
    if not isinstance(value, str):
        raise ApiError(400, "请输入用户名。")
    username = value.strip().lower()
    if not USERNAME_RE.fullmatch(username):
        if for_login:
            raise ApiError(401, "用户名或密码不正确。", "INVALID_CREDENTIALS")
        raise ApiError(
            400,
            "用户名需为 3–24 位，只能包含字母、数字、下划线、点或连字符，并以字母或数字开头。",
            "INVALID_USERNAME",
        )
    return username


def validate_display_name(value: Any, default: str = "") -> str:
    if value is None:
        return default
    if not isinstance(value, str):
        raise ApiError(400, "显示名称格式不正确。")
    name = " ".join(value.replace("\r", " ").replace("\n", " ").replace("\t", " ").split())
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in name):
        raise ApiError(400, "显示名称包含不支持的字符。")
    if len(name) > 40:
        raise ApiError(400, "显示名称不能超过 40 个字符。")
    return name or default


def validate_password(value: Any) -> str:
    if not isinstance(value, str):
        raise ApiError(400, "请输入密码。", "WEAK_PASSWORD")
    if len(value) < 8 or len(value) > 128:
        raise ApiError(400, "密码长度需为 8–128 位。", "WEAK_PASSWORD")
    if not any(ch.isalpha() for ch in value) or not any(ch.isdigit() for ch in value):
        raise ApiError(400, "密码需同时包含字母和数字。", "WEAK_PASSWORD")
    if any(ord(ch) < 32 for ch in value):
        raise ApiError(400, "密码包含不支持的字符。", "WEAK_PASSWORD")
    return value


def clean_text(value: Any, *, field: str, max_length: int, required: bool = False) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ApiError(400, f"{field}格式不正确。")
    text = value.replace("\r\n", "\n").replace("\r", "\n").strip()
    if any((ord(ch) < 32 and ch not in "\n\t") or ord(ch) == 127 for ch in text):
        raise ApiError(400, f"{field}包含不支持的字符。")
    if required and not text:
        raise ApiError(400, f"请填写{field}。")
    if len(text) > max_length:
        raise ApiError(400, f"{field}不能超过 {max_length} 个字符。")
    return text


def validate_title(value: Any, *, required: bool = True, default: str = "") -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ApiError(400, "标题格式不正确。")
    title = " ".join(value.replace("\r", " ").replace("\n", " ").replace("\t", " ").split())
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in title):
        raise ApiError(400, "标题包含不支持的字符。")
    if len(title) > 120:
        raise ApiError(400, "标题不能超过 120 个字符。")
    if not title:
        if required:
            raise ApiError(400, "请填写标题。")
        return default
    return title


def normalize_tags(raw: Any) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, str):
        parts = re.split(r"[,，\n]", raw)
    elif isinstance(raw, list):
        parts = []
        for entry in raw:
            if not isinstance(entry, str):
                raise ApiError(400, "标签格式不正确。")
            parts.extend(re.split(r"[,，\n]", entry))
    else:
        raise ApiError(400, "标签格式不正确。")
    result: list[str] = []
    seen: set[str] = set()
    for part in parts:
        tag = part.strip().lstrip("#").strip()
        if not tag:
            continue
        if any(ord(ch) < 32 or ord(ch) == 127 for ch in tag):
            raise ApiError(400, "标签包含不支持的字符。")
        if len(tag) > 24:
            raise ApiError(400, "单个标签不能超过 24 个字符。")
        key = tag.casefold()
        if key in seen:
            continue
        seen.add(key)
        result.append(tag)
        if len(result) > 8:
            raise ApiError(400, "最多添加 8 个标签。")
    return result


def decode_tags(raw: str) -> list[str]:
    return normalize_tags(raw)


def normalize_url(value: Any) -> tuple[str, str]:
    if not isinstance(value, str):
        raise ApiError(400, "请输入网址。")
    url = value.strip()
    if not url:
        raise ApiError(400, "请输入网址。")
    if len(url) > 2048:
        raise ApiError(400, "网址不能超过 2048 个字符。")
    if any(ord(ch) < 32 or ch.isspace() for ch in url):
        raise ApiError(400, "网址中不能包含空格或控制字符。")
    try:
        parts = urllib.parse.urlsplit(url)
        hostname = parts.hostname
        _ = parts.port
    except ValueError as exc:
        raise ApiError(400, "请输入有效的 http 或 https 网址。") from exc
    if parts.scheme.lower() not in ("http", "https") or not hostname:
        raise ApiError(400, "请输入以 http:// 或 https:// 开头的有效网址。")
    if parts.username is not None or parts.password is not None:
        raise ApiError(400, "链接中不能包含账号或密码信息。")
    domain = hostname.lower()
    if domain.startswith("www."):
        domain = domain[4:]
    return url, domain


def sanitize_filename(raw: Any) -> str:
    if not isinstance(raw, str) or not raw.strip():
        raise ApiError(400, "缺少文件名。")
    name = raw.replace("\\", "/").split("/")[-1]
    name = "".join(ch for ch in name if ord(ch) >= 32 and ch != "\x7f")
    name = name.replace("<", "_").replace(">", "_").replace(":", "_")
    name = name.replace('"', "_").replace("|", "_").replace("?", "_").replace("*", "_")
    name = name.strip().strip(".")
    if not name:
        raise ApiError(400, "文件名无效。")
    if len(name) > 200:
        suffix = Path(name).suffix[:20]
        name = name[: 200 - len(suffix)] + suffix
    return name


def file_extension(name: str) -> str:
    suffix = Path(name).suffix.lower()
    return suffix[1:] if suffix.startswith(".") else ""


def classify_extension(ext: str) -> str:
    if ext in VIDEO_EXTS:
        return "video"
    if ext in AUDIO_EXTS:
        return "audio"
    return "file"


def mime_for_extension(ext: str) -> str:
    if ext in FORCE_BINARY_EXTS:
        return "application/octet-stream"
    return MIME_BY_EXT.get(ext, "application/octet-stream")


def content_disposition(kind: str, filename: str) -> str:
    fallback = filename.encode("ascii", "ignore").decode("ascii")
    fallback = re.sub(r"[^A-Za-z0-9._ -]", "_", fallback).strip(" ._") or "download"
    encoded = urllib.parse.quote(filename, safe="")
    return f"{kind}; filename=\"{fallback}\"; filename*=UTF-8''{encoded}"


def _valid_ip(value: str) -> str | None:
    candidate = (value or "").strip()
    if not candidate:
        return None
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        return None


def client_ip(handler: BaseHTTPRequestHandler, trust_proxy: bool = False) -> str:
    """Return the caller's IP. Proxy headers are honoured only when explicitly enabled."""
    if trust_proxy:
        forwarded = handler.headers.get("X-Forwarded-For") or ""
        first = forwarded.split(",", 1)[0].strip()
        valid = _valid_ip(first) or _valid_ip(handler.headers.get("X-Real-IP") or "")
        if valid:
            return valid
    try:
        return str(handler.client_address[0])
    except Exception:
        return "unknown"


def detect_lan_ip() -> str:
    """Best-effort LAN IPv4 address of this machine, without sending any packets."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("10.255.255.255", 1))
        address = sock.getsockname()[0]
        if address and not address.startswith("127."):
            return address
    except OSError:
        pass
    finally:
        try:
            sock.close()
        except OSError:
            pass
    try:
        address = socket.gethostbyname(socket.gethostname())
        if address and not address.startswith("127."):
            return address
    except OSError:
        pass
    return "127.0.0.1"


def build_public_url(host: str, port: int, configured: str | None = None) -> str:
    if configured:
        return configured.strip().rstrip("/") + "/"
    if host in ("0.0.0.0", "::", ""):
        display_host = detect_lan_ip()
    elif host == "localhost":
        display_host = "127.0.0.1"
    else:
        display_host = host
    port_text = str(port) if port else "<port>"
    return f"http://{display_host}:{port_text}/"


def public_user(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    user = dict(row)
    perms = effective_permissions(user)
    return {
        "id": user["id"],
        "username": user["username"],
        "displayName": user["display_name"],
        "role": user["role"],
        "isActive": bool(user["is_active"]),
        "permissions": perms,
        "createdAt": user["created_at"],
        "lastLoginAt": user.get("last_login_at"),
    }


def public_item(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    item = dict(row)
    try:
        tags = json.loads(item.get("tags") or "[]")
    except (ValueError, TypeError):
        tags = []
    if not isinstance(tags, list):
        tags = []
    mime = item.get("mime_type") or ""
    return {
        "id": item["id"],
        "kind": item["kind"],
        "title": item["title"],
        "description": item.get("description") or "",
        "tags": tags,
        "fileName": item.get("original_name"),
        "extension": file_extension(item.get("original_name") or "").upper(),
        "mimeType": mime,
        "sizeBytes": int(item.get("size_bytes") or 0),
        "url": item.get("url"),
        "domain": item.get("domain"),
        "createdAt": item["created_at"],
        "updatedAt": item["updated_at"],
        "canInline": bool(mime and mime in INLINE_SAFE_MIMES and item["kind"] != "link"),
        "isImage": bool(mime and mime in IMAGE_MIMES and item["kind"] != "link"),
    }


def audit_public(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    log = dict(row)
    try:
        details = json.loads(log.get("details") or "{}")
    except (ValueError, TypeError):
        details = {}
    action = log["action"]
    return {
        "id": log["id"],
        "action": action,
        "actionLabel": ACTION_LABELS.get(action, action),
        "actorUsername": log["actor_username"],
        "targetUsername": log.get("target_username"),
        "targetUserId": log.get("target_user_id"),
        "summary": log["summary"],
        "details": details,
        "ip": log.get("ip"),
        "createdAt": log["created_at"],
    }


def add_audit(conn: sqlite3.Connection, *, actor: dict[str, Any] | None,
              target: dict[str, Any] | None, action: str, summary: str,
              ip: str | None, details: dict[str, Any] | None = None) -> None:
    conn.execute(
        """INSERT INTO audit_logs
           (actor_id, actor_username, target_user_id, target_username, action,
            summary, details, ip, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            actor["id"] if actor else None,
            actor["username"] if actor else "未登录访客",
            target["id"] if target else None,
            target["username"] if target else None,
            action,
            summary,
            json.dumps(details or {}, ensure_ascii=False),
            ip,
            iso_time(),
        ),
    )


def permission_change_summary(old: dict[str, bool], new: dict[str, bool]) -> str:
    granted = [PERMISSION_LABELS[k] for k in PERMISSION_KEYS if new.get(k) and not old.get(k)]
    revoked = [PERMISSION_LABELS[k] for k in PERMISSION_KEYS if not new.get(k) and old.get(k)]
    parts = []
    if granted:
        parts.append("授予：" + "、".join(granted))
    if revoked:
        parts.append("收回：" + "、".join(revoked))
    return "；".join(parts) if parts else "权限未发生变化"


# ---------------------------------------------------------------------------
# Configuration and database bootstrap
# ---------------------------------------------------------------------------

@dataclass
class Config:
    data_dir: Path
    credentials_file: Path | None = None
    host: str = "0.0.0.0"
    port: int = 8787
    public_url: str | None = None
    trust_proxy: bool = False
    secure_cookies: bool | None = None
    allow_registration: bool = True
    max_upload_bytes: int = 2 * 1024 * 1024 * 1024
    admin_username: str = "admin"
    admin_password: str | None = None
    session_hours: int = 12
    remember_days: int = 30

    @classmethod
    def from_env(cls) -> "Config":
        def env_int(name: str, default: int) -> int:
            try:
                value = int(os.environ.get(name, str(default)))
                return value if value > 0 else default
            except ValueError:
                return default

        def env_bool(name: str, default: bool) -> bool:
            value = os.environ.get(name)
            if value is None or not value.strip():
                return default
            return value.strip().lower() in ("1", "true", "yes", "on")

        data_dir = Path(os.environ.get("COLLECTION_DATA_DIR", str(BASE_DIR / "data"))).expanduser().resolve()
        creds = Path(os.environ.get(
            "COLLECTION_CREDENTIALS_FILE", str(BASE_DIR / "ADMIN_CREDENTIALS.txt")
        )).expanduser().resolve()
        max_mb = env_int("MAX_UPLOAD_MB", 2048)
        # PaaS platforms (Render, Railway, Fly.io, Heroku-style hosts) inject PORT.
        # COLLECTION_PORT remains the explicit override for local / LAN deployments.
        port = env_int("COLLECTION_PORT", 0)
        if port <= 0:
            port = env_int("PORT", 8787)
        render_runtime = env_bool("RENDER", False)
        public_url = (os.environ.get("COLLECTION_PUBLIC_URL") or "").strip() \
            or (os.environ.get("RENDER_EXTERNAL_URL") or "").strip() or None
        secure_cookies = env_bool(
            "COLLECTION_SECURE_COOKIES",
            bool(public_url and public_url.lower().startswith("https://")),
        )
        trust_proxy = env_bool("COLLECTION_TRUST_PROXY", render_runtime)
        return cls(
            data_dir=data_dir,
            credentials_file=creds,
            host=os.environ.get("COLLECTION_HOST", "0.0.0.0").strip() or "0.0.0.0",
            port=port,
            public_url=public_url,
            trust_proxy=trust_proxy,
            secure_cookies=secure_cookies,
            allow_registration=env_bool("COLLECTION_ALLOW_REGISTRATION", True),
            max_upload_bytes=max_mb * 1024 * 1024,
            admin_username=os.environ.get("COLLECTION_ADMIN_USERNAME", "admin").strip().lower() or "admin",
            admin_password=os.environ.get("COLLECTION_ADMIN_PASSWORD") or None,
            session_hours=env_int("SESSION_HOURS", 12),
            remember_days=env_int("REMEMBER_DAYS", 30),
        )


SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user', 'admin')),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
    permissions TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf_token TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    remember INTEGER NOT NULL DEFAULT 0,
    ip TEXT,
    user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('file', 'video', 'audio', 'link')),
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    original_name TEXT,
    stored_name TEXT,
    mime_type TEXT,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    url TEXT,
    domain TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_user_created ON items(user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_items_user_kind ON items(user_id, kind);

CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id INTEGER,
    actor_username TEXT NOT NULL,
    target_user_id INTEGER,
    target_username TEXT,
    action TEXT NOT NULL,
    summary TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '{}',
    ip TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_target ON audit_logs(target_user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action, id DESC);
"""


def configure_logging(log_path: Path) -> None:
    log_path.parent.mkdir(parents=True, exist_ok=True)
    logger.setLevel(logging.INFO)
    logger.propagate = False
    for existing in list(logger.handlers):
        logger.removeHandler(existing)
        try:
            existing.close()
        except Exception:
            pass
    formatter = logging.Formatter("%(asctime)s %(levelname)s %(message)s")
    file_handler = logging.FileHandler(log_path, encoding="utf-8")
    file_handler.setFormatter(formatter)
    logger.addHandler(file_handler)
    if sys.stderr is not None:
        try:
            stream_handler = logging.StreamHandler(sys.stderr)
            stream_handler.setFormatter(formatter)
            logger.addHandler(stream_handler)
        except Exception:
            pass


def credentials_text(username: str, password: str, port: int, public_url: str | None = None) -> str:
    phone_url = public_url or f"http://<本机局域网 IP>:{port}/"
    return "\n".join([
        "拾光集 · 管理员初始凭据",
        "=" * 36,
        "",
        f"管理员用户名：{username}",
        f"初始密码：{password}",
        "",
        f"本机访问：http://127.0.0.1:{port}/",
        f"访问地址：{phone_url}",
        "",
        "使用说明：",
        "1. 请在浏览器中打开上面的地址，使用以上用户名和密码登录。",
        "2. 首次登录后，建议点击右上角头像 →「个人设置」修改初始密码。",
        "3. 其他成员可在登录页自行「创建账号」，也可由管理员在权限管理中创建。",
        "4. 本文件只在首次初始化管理员时生成，请妥善保管，不要分享给他人。",
        "5. 若日后修改了管理员密码，本文件不会自动更新，请以新密码为准。",
        "",
    ])


def initialize_database(config: Config, db_path: Path, uploads_dir: Path,
                        public_url: str | None = None) -> None:
    uploads_dir.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=15.0)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.executescript(SCHEMA)
        existing = conn.execute(
            "SELECT id FROM users WHERE username = ?", (config.admin_username,)
        ).fetchone()
        if existing is None:
            password = config.admin_password or new_password(16)
            now = iso_time()
            cur = conn.execute(
                """INSERT INTO users
                   (username, display_name, password_hash, role, is_active, permissions, created_at)
                   VALUES (?, ?, ?, 'admin', 1, ?, ?)""",
                (
                    config.admin_username,
                    "管理员",
                    hash_password(password),
                    json.dumps(all_permissions(), ensure_ascii=False),
                    now,
                ),
            )
            admin = {"id": cur.lastrowid, "username": config.admin_username}
            add_audit(
                conn, actor=None, target=admin, action="account.bootstrap_admin",
                summary="系统首次启动，自动创建内置管理员账号",
                ip="127.0.0.1",
                details={"role": "admin", "bootstrap": True},
            )
            creds_path = config.credentials_file or (config.data_dir.parent / "ADMIN_CREDENTIALS.txt")
            creds_path.parent.mkdir(parents=True, exist_ok=True)
            creds_path.write_text(
                credentials_text(config.admin_username, password, config.port, public_url), encoding="utf-8"
            )
            try:
                os.chmod(creds_path, 0o600)
            except OSError:
                pass
            logger.info("Initialized administrator '%s'; credentials written to %s",
                        config.admin_username, creds_path)
        conn.commit()
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# HTTP server
# ---------------------------------------------------------------------------

class CollectionServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != "nt"

    def __init__(self, config: Config):
        self.config = config
        self.data_dir = Path(config.data_dir).resolve()
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.uploads_dir = self.data_dir / "uploads"
        self.tmp_dir = self.data_dir / "tmp"
        self.logs_dir = self.data_dir / "logs"
        self.uploads_dir.mkdir(parents=True, exist_ok=True)
        self.tmp_dir.mkdir(parents=True, exist_ok=True)
        self.db_path = self.data_dir / "collection.db"
        configure_logging(self.logs_dir / "app.log")
        self.public_url = build_public_url(config.host, config.port, config.public_url)
        self.trust_proxy = bool(config.trust_proxy)
        self.secure_cookies = (
            config.secure_cookies
            if config.secure_cookies is not None
            else self.public_url.lower().startswith("https://")
        )
        initialize_database(config, self.db_path, self.uploads_dir, self.public_url)

        self._login_lock = threading.Lock()
        self._login_failures: dict[str, list[float]] = {}
        self.login_window_seconds = 600
        self.login_max_failures = 12
        super().__init__((config.host, config.port), Handler)
        if config.port == 0:
            # Tests bind an ephemeral port; reflect the real one for copyable links.
            self.public_url = build_public_url(config.host, self.server_address[1], config.public_url)

    def db(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=15000")
        return conn

    def check_login_rate(self, ip: str) -> None:
        now = time.time()
        with self._login_lock:
            recent = [t for t in self._login_failures.get(ip, []) if now - t < self.login_window_seconds]
            if recent:
                self._login_failures[ip] = recent
            else:
                self._login_failures.pop(ip, None)
            if len(recent) >= self.login_max_failures:
                retry = max(1, int(self.login_window_seconds - (now - recent[0])))
                raise ApiError(
                    429,
                    f"尝试次数过多，请在约 {max(1, (retry + 59) // 60)} 分钟后重试。",
                    "RATE_LIMITED",
                    {"Retry-After": str(retry)},
                )

    def record_login_failure(self, ip: str) -> None:
        now = time.time()
        with self._login_lock:
            recent = [t for t in self._login_failures.get(ip, []) if now - t < self.login_window_seconds]
            recent.append(now)
            self._login_failures[ip] = recent

    def clear_login_failures(self, ip: str) -> None:
        with self._login_lock:
            self._login_failures.pop(ip, None)

    def server_address(self) -> tuple[str, int]:
        host, port = self.server_address[:2]
        return str(host), int(port)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "Shiguang"
    sys_version = ""
    timeout = 180

    # -- Basic response helpers ------------------------------------------------

    def version_string(self) -> str:
        return self.server_version

    def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A003
        # Silence the default stderr access log; structured logging happens in log_request.
        return

    def log_request(self, code: int | str = "-", size: int | str = "-") -> None:
        try:
            cpu = f"{self.command} {self.path.split('?', 1)[0]} {code} {size}"
            logger.info("access %s ip=%s", cpu, client_ip(self, getattr(self.server, "trust_proxy", False)))
        except Exception:
            pass

    def log_error(self, fmt: str, *args: Any) -> None:
        logger.warning("http %s", fmt % args)

    def _security_headers(self, *, api_csp: bool = True) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        if api_csp:
            self.send_header(
                "Content-Security-Policy",
                "default-src 'self'; img-src 'self' data: blob:; "
                "media-src 'self' blob:; style-src 'self' 'unsafe-inline'; "
                "script-src 'self'; connect-src 'self'; object-src 'none'; "
                "base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
            )

    def _send_json(self, status: int, data: Any, *,
                   headers: dict[str, str] | list[tuple[str, str]] | None = None) -> None:
        body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._security_headers()
        if headers:
            items = headers.items() if isinstance(headers, dict) else headers
            for name, value in items:
                self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)
        self._responded = True

    def _send_bytes(self, status: int, body: bytes, content_type: str, *,
                    headers: dict[str, str] | None = None, csp: str | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self._security_headers()
        if csp:
            self.send_header("Content-Security-Policy", csp)
        if headers:
            for name, value in headers.items():
                self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)
        self._responded = True

    def _send_empty(self, status: int, headers: dict[str, str] | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        self._security_headers()
        if headers:
            for name, value in headers.items():
                self.send_header(name, value)
        self.end_headers()
        self._responded = True

    # -- Request helpers -------------------------------------------------------

    def _read_json(self) -> dict[str, Any]:
        if "chunked" in (self.headers.get("Transfer-Encoding") or "").lower():
            raise ApiError(411, "请求需要提供内容长度。")
        raw_length = self.headers.get("Content-Length")
        try:
            length = int(raw_length) if raw_length is not None else 0
        except ValueError as exc:
            raise ApiError(400, "请求内容长度无效。") from exc
        if length < 0:
            raise ApiError(400, "请求内容长度无效。")
        if length > JSON_LIMIT:
            self.close_connection = True
            raise ApiError(413, "提交的数据过大。")
        raw = self.rfile.read(length) if length else b"{}"
        self._body_read = True
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as exc:
            raise ApiError(400, "请求数据不是有效的 JSON。") from exc
        if not isinstance(data, dict):
            raise ApiError(400, "请求数据格式不正确。")
        return data

    def _cookie(self, name: str) -> str | None:
        raw = self.headers.get("Cookie") or ""
        jar = cookies.SimpleCookie()
        try:
            jar.load(raw)
        except cookies.CookieError:
            return None
        morsel = jar.get(name)
        return morsel.value if morsel is not None else None

    def _session_cookie(self, token: str, max_age: int) -> str:
        secure = "; Secure" if getattr(self.server, "secure_cookies", False) else ""
        return (
            f"{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax{secure}; "
            f"Max-Age={max_age}"
        )

    def _clear_cookie(self) -> str:
        secure = "; Secure" if getattr(self.server, "secure_cookies", False) else ""
        return (
            f"{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax{secure}; Max-Age=0"
        )

    def _auth(self, conn: sqlite3.Connection, *, csrf: bool = False) -> dict[str, Any]:
        token = self._cookie(SESSION_COOKIE)
        if not token or len(token) > 256:
            raise ApiError(401, "请先登录。", "UNAUTHENTICATED")
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        row = conn.execute(
            """SELECT s.token_hash, s.csrf_token, s.expires_at AS session_expires_at,
                      u.*
               FROM sessions s JOIN users u ON u.id = s.user_id
               WHERE s.token_hash = ?""",
            (token_hash,),
        ).fetchone()
        if row is None:
            raise ApiError(401, "登录已过期，请重新登录。", "UNAUTHENTICATED")
        if row["session_expires_at"] <= iso_time():
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
            conn.commit()
            raise ApiError(401, "登录已过期，请重新登录。", "UNAUTHENTICATED")
        if not row["is_active"]:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
            conn.commit()
            raise ApiError(401, "账号已被停用，请联系管理员。", "ACCOUNT_DISABLED")
        user = dict(row)
        if csrf:
            provided = self.headers.get("X-CSRF-Token") or ""
            expected = user.get("csrf_token") or ""
            if not expected or not hmac.compare_digest(provided, expected):
                raise ApiError(403, "页面验证已失效，请刷新页面后重试。", "CSRF_FAILED")
        return user

    def _require_admin(self, conn: sqlite3.Connection, *, csrf: bool = False) -> dict[str, Any]:
        user = self._auth(conn, csrf=csrf)
        if user["role"] != "admin":
            raise ApiError(403, "只有管理员可以访问权限管理。", "FORBIDDEN")
        return user

    def _create_session(self, conn: sqlite3.Connection, user_id: int, *,
                        remember: bool, ip: str) -> tuple[str, str, int]:
        cfg: Config = self.server.config
        if remember:
            max_age = cfg.remember_days * 86400
        else:
            max_age = cfg.session_hours * 3600
        token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        csrf = secrets.token_urlsafe(24)
        now = utcnow()
        expires = now + timedelta(seconds=max_age)
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (iso_time(now),))
        conn.execute(
            """INSERT INTO sessions
               (token_hash, user_id, csrf_token, created_at, expires_at, remember, ip, user_agent)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                token_hash, user_id, csrf, iso_time(now), iso_time(expires),
                1 if remember else 0, ip, (self.headers.get("User-Agent") or "")[:300],
            ),
        )
        return token, csrf, max_age

    def _session_payload(self, user_row: sqlite3.Row | dict[str, Any], csrf: str) -> dict[str, Any]:
        cfg: Config = self.server.config
        return {
            "user": public_user(user_row),
            "csrfToken": csrf,
            "limits": {
                "maxUploadMb": max(1, cfg.max_upload_bytes // (1024 * 1024)),
                "maxUploadBytes": cfg.max_upload_bytes,
            },
            "app": {"name": APP_NAME, "version": APP_VERSION, "publicUrl": self.server.public_url},
            "features": {"registration": bool(cfg.allow_registration)},
        }

    # -- Main dispatch ---------------------------------------------------------

    def do_GET(self) -> None:  # noqa: N802
        self._handle("GET")

    def do_HEAD(self) -> None:  # noqa: N802
        self._handle("HEAD")

    def do_POST(self) -> None:  # noqa: N802
        self._handle("POST")

    def do_PATCH(self) -> None:  # noqa: N802
        self._handle("PATCH")

    def do_DELETE(self) -> None:  # noqa: N802
        self._handle("DELETE")

    def do_PUT(self) -> None:  # noqa: N802
        self._send_json(405, {"error": "不支持的请求方法。", "code": "METHOD_NOT_ALLOWED"})

    def _handle(self, method: str) -> None:
        self._responded = False
        self._body_read = False
        conn: sqlite3.Connection | None = None
        try:
            conn = self.server.db()
            self._route(conn, method)
        except ApiError as exc:
            if not self._responded:
                payload: dict[str, Any] = {"error": exc.message, "code": exc.code}
                if exc.status in (401, 403):
                    payload["auth"] = exc.status == 401
                headers = dict(exc.headers)
                if not self._body_read:
                    try:
                        declared_length = int(self.headers.get("Content-Length") or 0)
                    except ValueError:
                        declared_length = 1
                    has_pending_body = declared_length > 0 or "chunked" in (
                        self.headers.get("Transfer-Encoding") or ""
                    ).lower()
                else:
                    has_pending_body = False
                if has_pending_body or exc.status in (411, 413) or exc.code == "CSRF_FAILED":
                    # A request body may be unread. Closing avoids keep-alive desync,
                    # where the leftover JSON/binary bytes would look like a new request.
                    self.close_connection = True
                    headers.setdefault("Connection", "close")
                self._send_json(exc.status, payload, headers=headers)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True
        except sqlite3.OperationalError as exc:
            logger.warning("database busy/error: %s", exc)
            if not self._responded:
                self.close_connection = True
                self._send_json(503, {"error": "服务暂时繁忙，请稍后重试。", "code": "SERVICE_BUSY"},
                                headers={"Connection": "close"})
        except Exception:
            logger.error("unhandled error on %s %s\n%s", method, self.path, traceback.format_exc())
            if not self._responded:
                self.close_connection = True
                try:
                    self._send_json(500, {"error": "服务器出现意外错误，请稍后重试。", "code": "INTERNAL_ERROR"},
                                    headers={"Connection": "close"})
                except Exception:
                    pass
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass

    def _route(self, conn: sqlite3.Connection, method: str) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
        ip = client_ip(self, getattr(self.server, "trust_proxy", False))

        # ----- Static assets -----
        if method in ("GET", "HEAD") and not path.startswith("/api/"):
            self._serve_static(path)
            return

        if path == "/api/health" and method in ("GET", "HEAD"):
            self._send_json(200, {"status": "ok", "app": APP_NAME, "version": APP_VERSION, "time": iso_time()})
            return

        if path == "/api/config" and method in ("GET", "HEAD"):
            self._send_json(200, {
                "app": {
                    "name": APP_NAME,
                    "version": APP_VERSION,
                    "publicUrl": self.server.public_url,
                },
                "features": {"registration": bool(self.server.config.allow_registration)},
            })
            return

        # ----- Auth -----
        if path == "/api/session" and method == "GET":
            user = self._auth(conn)
            self._send_json(200, self._session_payload(user, user["csrf_token"]))
            return

        if path == "/api/auth/register" and method == "POST":
            if not self.server.config.allow_registration:
                self.close_connection = True
                raise ApiError(
                    403,
                    "当前站点未开放自助注册，请联系管理员创建账号。",
                    "REGISTRATION_DISABLED",
                )
            self._register(conn, ip)
            return

        if path == "/api/auth/login" and method == "POST":
            self._login(conn, ip)
            return

        if path == "/api/auth/logout" and method == "POST":
            user = self._auth(conn, csrf=True)
            if self.headers.get("Content-Length") not in (None, "0"):
                self._read_json()
            else:
                self._body_read = True
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (user["token_hash"],))
            conn.commit()
            self._send_json(200, {"ok": True}, headers={"Set-Cookie": self._clear_cookie()})
            return

        if path == "/api/me" and method == "PATCH":
            self._update_me(conn, ip)
            return

        # ----- Items -----
        if path == "/api/items" and method == "GET":
            user = self._auth(conn)
            self._list_items(conn, user, query)
            return

        if path == "/api/items/upload" and method == "POST":
            self._upload_item(conn, query, ip)
            return

        if path == "/api/items/link" and method == "POST":
            self._create_link(conn, ip)
            return

        item_match = re.fullmatch(r"/api/items/(\d+)", path)
        if item_match:
            item_id = int(item_match.group(1))
            if method == "GET":
                user = self._auth(conn)
                item = self._owned_item(conn, user, item_id)
                self._send_json(200, {"item": public_item(item)})
                return
            if method == "PATCH":
                self._update_item(conn, item_id, ip)
                return
            if method == "DELETE":
                self._delete_item(conn, item_id)
                return

        media_match = re.fullmatch(r"/api/items/(\d+)/(media|download)", path)
        if media_match and method in ("GET", "HEAD"):
            user = self._auth(conn)
            item_id = int(media_match.group(1))
            mode = media_match.group(2)
            self._serve_item_content(conn, user, item_id, mode)
            return

        # ----- Admin -----
        if path == "/api/admin/users":
            if method == "GET":
                self._require_admin(conn)
                self._admin_list_users(conn)
                return
            if method == "POST":
                self._admin_create_user(conn, ip)
                return

        admin_user_match = re.fullmatch(r"/api/admin/users/(\d+)", path)
        if admin_user_match and method == "PATCH":
            self._admin_update_user(conn, int(admin_user_match.group(1)), ip)
            return

        admin_reset_match = re.fullmatch(r"/api/admin/users/(\d+)/reset-password", path)
        if admin_reset_match and method == "POST":
            self._admin_reset_password(conn, int(admin_reset_match.group(1)), ip)
            return

        if path == "/api/admin/audit" and method == "GET":
            self._admin_audit(conn, query)
            return

        raise ApiError(404, "接口不存在。", "NOT_FOUND")

    # -- Static files ----------------------------------------------------------

    def _serve_static(self, path: str) -> None:
        mapping = {
            "/": ("index.html", "text/html; charset=utf-8"),
            "/index.html": ("index.html", "text/html; charset=utf-8"),
            "/app.css": ("app.css", "text/css; charset=utf-8"),
            "/app.js": ("app.js", "text/javascript; charset=utf-8"),
            "/favicon.svg": ("favicon.svg", "image/svg+xml"),
            "/icon-192.png": ("icon-192.png", "image/png"),
            "/icon-512.png": ("icon-512.png", "image/png"),
            "/apple-touch-icon.png": ("apple-touch-icon.png", "image/png"),
            "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json; charset=utf-8"),
        }
        entry = mapping.get(path)
        if entry is None:
            body = "页面不存在".encode("utf-8")
            self._send_bytes(404, body, "text/plain; charset=utf-8")
            return
        filename, content_type = entry
        file_path = WEB_DIR / filename
        try:
            body = file_path.read_bytes()
        except OSError:
            raise ApiError(404, "页面资源不存在。", "NOT_FOUND")
        if filename == "index.html":
            body = body.replace(b"__APP_VERSION__", APP_VERSION.encode("ascii"))
            self._send_bytes(200, body, content_type, headers={"Cache-Control": "no-store"})
        else:
            self._send_bytes(200, body, content_type, headers={"Cache-Control": "no-cache"})

    # -- Auth handlers ---------------------------------------------------------

    def _register(self, conn: sqlite3.Connection, ip: str) -> None:
        body = self._read_json()
        username = validate_username(body.get("username"))
        password = validate_password(body.get("password"))
        display_name = validate_display_name(body.get("displayName"), default=username)
        self.server.check_login_rate(f"register:{ip}")
        existing = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
        if existing is not None:
            self.server.record_login_failure(f"register:{ip}")
            raise ApiError(409, "该用户名已被使用，请换一个。", "USERNAME_TAKEN")
        now = iso_time()
        permissions = default_permissions()
        remember = bool(body.get("remember", False))
        try:
            cur = conn.execute(
                """INSERT INTO users
                   (username, display_name, password_hash, role, is_active, permissions, created_at, last_login_at)
                   VALUES (?, ?, ?, 'user', 1, ?, ?, ?)""",
                (username, display_name, hash_password(password),
                 json.dumps(permissions, ensure_ascii=False), now, now),
            )
            new_user = {"id": cur.lastrowid, "username": username}
            add_audit(
                conn, actor=new_user, target=new_user, action="account.registered",
                summary="注册账号，获得全部默认权限",
                ip=ip, details={"permissions": permissions},
            )
            token, csrf, max_age = self._create_session(
                conn, new_user["id"], remember=remember, ip=ip
            )
            conn.commit()
        except sqlite3.IntegrityError as exc:
            conn.rollback()
            raise ApiError(409, "该用户名已被使用，请换一个。", "USERNAME_TAKEN") from exc
        row = conn.execute("SELECT * FROM users WHERE id = ?", (new_user["id"],)).fetchone()
        row = dict(row)
        row["csrf_token"] = csrf
        self._send_json(
            201, self._session_payload(row, csrf),
            headers={"Set-Cookie": self._session_cookie(token, max_age)},
        )

    def _login(self, conn: sqlite3.Connection, ip: str) -> None:
        body = self._read_json()
        cfg: Config = self.server.config
        username_raw = body.get("username")
        password = body.get("password")
        username = username_raw.strip().lower() if isinstance(username_raw, str) else ""
        if len(username) > 80 or not isinstance(password, str) or len(password) > 256:
            raise ApiError(401, "用户名或密码不正确。", "INVALID_CREDENTIALS")
        self.server.check_login_rate(ip)
        row = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone() \
            if username else None
        if row is None:
            # Spend comparable time so nonexistent usernames are harder to enumerate.
            verify_password(password, hash_password("dummy-password-1", b"\x00" * 16))
            self.server.record_login_failure(ip)
            add_audit(conn, actor=None, target=None, action="auth.login_failed",
                      summary=f"尝试登录账号「{username[:40] or '（空）'}」失败：用户名或密码不正确",
                      ip=ip)
            conn.commit()
            raise ApiError(401, "用户名或密码不正确。", "INVALID_CREDENTIALS")
        if not verify_password(password, row["password_hash"]):
            self.server.record_login_failure(ip)
            add_audit(conn, actor=None, target=row, action="auth.login_failed",
                      summary="登录失败：密码不正确", ip=ip)
            conn.commit()
            raise ApiError(401, "用户名或密码不正确。", "INVALID_CREDENTIALS")
        if not row["is_active"]:
            self.server.record_login_failure(ip)
            add_audit(conn, actor=None, target=row, action="auth.login_failed",
                      summary="登录失败：账号已被停用", ip=ip)
            conn.commit()
            raise ApiError(403, "账号已被停用，请联系管理员。", "ACCOUNT_DISABLED")
        self.server.clear_login_failures(ip)
        remember = bool(body.get("remember", False))
        now = iso_time()
        token, csrf, max_age = self._create_session(conn, row["id"], remember=remember, ip=ip)
        conn.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (now, row["id"]))
        add_audit(conn, actor=row, target=row, action="auth.login",
                  summary="管理员登录" if row["role"] == "admin" else "用户登录",
                  ip=ip, details={"role": row["role"], "remember": remember})
        conn.commit()
        fresh = conn.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone()
        user = dict(fresh)
        user["csrf_token"] = csrf
        self._send_json(
            200, self._session_payload(user, csrf),
            headers={"Set-Cookie": self._session_cookie(token, max_age)},
        )

    def _update_me(self, conn: sqlite3.Connection, ip: str) -> None:
        user = self._auth(conn, csrf=True)
        body = self._read_json()
        changed_profile = False
        changed_password = False
        new_display = user["display_name"]
        if "displayName" in body:
            new_display = validate_display_name(body.get("displayName"), default="")
            if not new_display:
                raise ApiError(400, "显示名称不能为空。")
            if new_display != user["display_name"]:
                conn.execute("UPDATE users SET display_name = ? WHERE id = ?", (new_display, user["id"]))
                changed_profile = True
        if "newPassword" in body or "currentPassword" in body:
            current = body.get("currentPassword")
            new_pw = validate_password(body.get("newPassword"))
            if not isinstance(current, str) or not verify_password(current, user["password_hash"]):
                raise ApiError(400, "当前密码不正确。", "WRONG_PASSWORD")
            if verify_password(new_pw, user["password_hash"]):
                raise ApiError(400, "新密码不能与当前密码相同。", "SAME_PASSWORD")
            conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(new_pw), user["id"]))
            conn.execute(
                "DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?",
                (user["id"], user["token_hash"]),
            )
            changed_password = True
        if not changed_profile and not changed_password:
            raise ApiError(400, "没有任何变更。", "NO_CHANGES")
        if changed_profile:
            add_audit(conn, actor=user, target=user, action="account.profile_updated",
                      summary="更新了显示名称", ip=ip,
                      details={"displayName": new_display})
        if changed_password:
            add_audit(conn, actor=user, target=user, action="account.password_changed",
                      summary="修改了登录密码，其他设备上的会话已退出", ip=ip)
        conn.commit()
        fresh = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
        self._send_json(200, {"user": public_user(fresh), "passwordChanged": changed_password})

    # -- Item helpers ----------------------------------------------------------

    def _owned_item(self, conn: sqlite3.Connection, user: dict[str, Any], item_id: int) -> sqlite3.Row:
        row = conn.execute(
            "SELECT * FROM items WHERE id = ? AND user_id = ?", (item_id, user["id"])
        ).fetchone()
        if row is None:
            # Other users' items are indistinguishable from missing ones.
            raise ApiError(404, "收藏不存在或已被删除。", "ITEM_NOT_FOUND")
        return row

    def _list_items(self, conn: sqlite3.Connection, user: dict[str, Any],
                    query: dict[str, list[str]]) -> None:
        kind = (query.get("kind", ["all"])[0] or "all").lower()
        if kind not in ("all", "file", "video", "audio", "link"):
            raise ApiError(400, "收藏类型筛选无效。")
        q = (query.get("q", [""])[0] or "").strip()
        if len(q) > 100:
            raise ApiError(400, "搜索内容不能超过 100 个字符。")
        sort = (query.get("sort", ["newest"])[0] or "newest").lower()
        order = {
            "newest": "created_at DESC, id DESC",
            "oldest": "created_at ASC, id ASC",
            "title": "title COLLATE NOCASE ASC, id DESC",
        }.get(sort)
        if order is None:
            raise ApiError(400, "排序方式无效。")
        where = ["user_id = ?"]
        params: list[Any] = [user["id"]]
        if kind != "all":
            where.append("kind = ?")
            params.append(kind)
        if q:
            pattern = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            where.append(
                "(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' "
                "OR original_name LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\' "
                "OR url LIKE ? ESCAPE '\\' OR domain LIKE ? ESCAPE '\\')"
            )
            params.extend([pattern] * 6)
        rows = conn.execute(
            f"SELECT * FROM items WHERE {' AND '.join(where)} ORDER BY {order}",
            params,
        ).fetchall()
        stats = {key: 0 for key in ("all", "file", "video", "audio", "link")}
        storage_bytes = 0
        for stat in conn.execute(
            "SELECT kind, COUNT(*) AS c, COALESCE(SUM(size_bytes), 0) AS s "
            "FROM items WHERE user_id = ? GROUP BY kind",
            (user["id"],),
        ).fetchall():
            stats[stat["kind"]] = int(stat["c"])
            stats["all"] += int(stat["c"])
            storage_bytes += int(stat["s"])
        self._send_json(200, {
            "items": [public_item(row) for row in rows],
            "stats": {**stats, "storageBytes": storage_bytes},
            "filter": {"kind": kind, "q": q, "sort": sort},
        })

    def _upload_item(self, conn: sqlite3.Connection, query: dict[str, list[str]], ip: str) -> None:
        cfg: Config = self.server.config
        user = self._auth(conn, csrf=True)
        raw_name = query.get("filename", [""])[0]
        filename = sanitize_filename(raw_name)
        ext = file_extension(filename)
        if ext and not EXT_RE.fullmatch(ext):
            raise ApiError(400, "文件扩展名无效。", "INVALID_FILE")
        kind = classify_extension(ext)
        required_permission = "upload_media" if kind in ("video", "audio") else "upload_files"
        try:
            title = validate_title(
                query.get("title", [""])[0],
                required=False,
                default=Path(filename).stem or filename,
            )
            description = clean_text(query.get("description", [""])[0], field="备注", max_length=800)
            tags = decode_tags(query.get("tags", [""])[0])
        except ApiError:
            self.close_connection = True
            raise
        if not has_permission(user, required_permission):
            self.close_connection = True
            label = "上传视频 / 音频" if kind in ("video", "audio") else "上传文件"
            raise ApiError(403, f"当前账号没有「{label}」权限，请联系管理员。", "PERMISSION_DENIED")
        if "chunked" in (self.headers.get("Transfer-Encoding") or "").lower():
            self.close_connection = True
            raise ApiError(411, "上传需要提供文件大小。", "LENGTH_REQUIRED")
        raw_length = self.headers.get("Content-Length")
        try:
            length = int(raw_length) if raw_length is not None else -1
        except ValueError:
            length = -1
        if length < 0:
            self.close_connection = True
            raise ApiError(411, "上传需要提供文件大小。", "LENGTH_REQUIRED")
        if length == 0:
            self.close_connection = True
            raise ApiError(400, "不能上传空文件（0 字节）。", "EMPTY_FILE")
        if length > cfg.max_upload_bytes:
            self.close_connection = True
            max_mb = max(1, cfg.max_upload_bytes // (1024 * 1024))
            raise ApiError(413, f"文件超过单个文件 {max_mb} MB 的大小限制。", "FILE_TOO_LARGE")
        self._body_read = True

        stored_rel = f"{user['id']}/{uuid.uuid4().hex}{('.' + ext) if ext else ''}"
        final_path = self.server.uploads_dir / stored_rel
        temp_path = self.server.tmp_dir / f"{uuid.uuid4().hex}.part"
        final_path.parent.mkdir(parents=True, exist_ok=True)
        remaining = length
        written = 0
        try:
            with open(temp_path, "wb") as out:
                while remaining > 0:
                    chunk = self.rfile.read(min(CHUNK_SIZE, remaining))
                    if not chunk:
                        raise ApiError(400, "上传中断，请重试。", "UPLOAD_INTERRUPTED")
                    out.write(chunk)
                    written += len(chunk)
                    remaining -= len(chunk)
                out.flush()
                try:
                    os.fsync(out.fileno())
                except OSError:
                    pass
            if written != length:
                raise ApiError(400, "上传中断，请重试。", "UPLOAD_INTERRUPTED")
            os.replace(temp_path, final_path)
        except Exception:
            self.close_connection = True
            try:
                temp_path.unlink(missing_ok=True)
            except OSError:
                pass
            try:
                final_path.unlink(missing_ok=True)
            except OSError:
                pass
            raise

        now = iso_time()
        mime = mime_for_extension(ext)
        try:
            cur = conn.execute(
                """INSERT INTO items
                   (user_id, kind, title, description, tags, original_name, stored_name,
                    mime_type, size_bytes, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (user["id"], kind, title, description, json.dumps(tags, ensure_ascii=False),
                 filename, stored_rel, mime, length, now, now),
            )
            conn.commit()
        except Exception:
            conn.rollback()
            try:
                final_path.unlink(missing_ok=True)
            except OSError:
                pass
            raise
        row = conn.execute("SELECT * FROM items WHERE id = ?", (cur.lastrowid,)).fetchone()
        self._send_json(201, {"item": public_item(row)})

    def _create_link(self, conn: sqlite3.Connection, ip: str) -> None:
        user = self._auth(conn, csrf=True)
        if not has_permission(user, "save_links"):
            raise ApiError(403, "当前账号没有「保存网站链接」权限，请联系管理员。", "PERMISSION_DENIED")
        body = self._read_json()
        url, domain = normalize_url(body.get("url"))
        title = validate_title(body.get("title"), required=False, default=domain)
        description = clean_text(body.get("description"), field="备注", max_length=800)
        tags = normalize_tags(body.get("tags"))
        now = iso_time()
        cur = conn.execute(
            """INSERT INTO items
               (user_id, kind, title, description, tags, url, domain, size_bytes, created_at, updated_at)
               VALUES (?, 'link', ?, ?, ?, ?, ?, 0, ?, ?)""",
            (user["id"], title, description, json.dumps(tags, ensure_ascii=False),
             url, domain, now, now),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM items WHERE id = ?", (cur.lastrowid,)).fetchone()
        self._send_json(201, {"item": public_item(row)})

    def _update_item(self, conn: sqlite3.Connection, item_id: int, ip: str) -> None:
        user = self._auth(conn, csrf=True)
        body = self._read_json()
        with conn:
            item = self._owned_item(conn, user, item_id)
            fields: dict[str, Any] = {}
            if "title" in body:
                fields["title"] = validate_title(body.get("title"), required=True)
            if "description" in body:
                fields["description"] = clean_text(body.get("description"), field="备注", max_length=800)
            if "tags" in body:
                fields["tags"] = json.dumps(normalize_tags(body.get("tags")), ensure_ascii=False)
            if item["kind"] == "link" and "url" in body:
                url, domain = normalize_url(body.get("url"))
                fields["url"] = url
                fields["domain"] = domain
            if not fields:
                raise ApiError(400, "没有任何可更新的内容。", "NO_CHANGES")
            changed = any(
                (str(item[key]) != str(value)) for key, value in fields.items()
            )
            if not changed:
                raise ApiError(400, "内容没有变化。", "NO_CHANGES")
            fields["updated_at"] = iso_time()
            assignments = ", ".join(f"{key} = ?" for key in fields)
            conn.execute(
                f"UPDATE items SET {assignments} WHERE id = ? AND user_id = ?",
                [*fields.values(), item_id, user["id"]],
            )
        row = conn.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
        self._send_json(200, {"item": public_item(row)})

    def _delete_item(self, conn: sqlite3.Connection, item_id: int) -> None:
        user = self._auth(conn, csrf=True)
        if not has_permission(user, "delete_items"):
            raise ApiError(403, "当前账号没有「删除个人收藏」权限，请联系管理员。", "PERMISSION_DENIED")
        item = self._owned_item(conn, user, item_id)
        conn.execute("DELETE FROM items WHERE id = ? AND user_id = ?", (item_id, user["id"]))
        conn.commit()
        stored = item["stored_name"]
        if stored:
            path = (self.server.uploads_dir / stored).resolve()
            root = self.server.uploads_dir.resolve()
            if root in path.parents:
                try:
                    path.unlink(missing_ok=True)
                except OSError as exc:
                    logger.warning("could not remove stored file %s: %s", stored, exc)
        self._send_json(200, {"ok": True, "id": item_id})

    # -- Media streaming -------------------------------------------------------

    def _serve_item_content(self, conn: sqlite3.Connection, user: dict[str, Any],
                            item_id: int, mode: str) -> None:
        item = dict(self._owned_item(conn, user, item_id))
        if mode == "download" and not has_permission(user, "download_files"):
            raise ApiError(403, "当前账号没有「下载原文件」权限，请联系管理员。", "PERMISSION_DENIED")
        if item["kind"] == "link" or not item.get("stored_name"):
            raise ApiError(404, "该收藏没有可读取的文件。", "FILE_NOT_FOUND")
        mime = item.get("mime_type") or "application/octet-stream"
        inline = mode == "media"
        if inline and mime not in INLINE_SAFE_MIMES:
            raise ApiError(415, "该格式不支持在线播放或预览，请下载后查看。", "NOT_PREVIEWABLE")
        root = self.server.uploads_dir.resolve()
        path = (root / item["stored_name"]).resolve()
        if root not in path.parents:
            raise ApiError(404, "文件不存在或已被移除。", "FILE_NOT_FOUND")
        try:
            stat = path.stat()
        except OSError as exc:
            raise ApiError(404, "文件不存在或已被移除。", "FILE_NOT_FOUND") from exc
        if not path.is_file():
            raise ApiError(404, "文件不存在或已被移除。", "FILE_NOT_FOUND")

        size = stat.st_size
        etag = f'"{size:x}-{stat.st_mtime_ns:x}"'
        original = item.get("original_name") or "download"
        disposition = content_disposition("inline" if inline else "attachment", original)
        range_header = self.headers.get("Range")
        if_range = self.headers.get("If-Range")
        if range_header and if_range and if_range.strip() != etag:
            range_header = None

        start, end = 0, size - 1
        status = 200
        if range_header:
            parsed_range = self._parse_range(range_header, size)
            if parsed_range is None:
                raise ApiError(
                    416, "请求的文件范围无效。", "RANGE_NOT_SATISFIABLE",
                    {"Content-Range": f"bytes */{size}", "Accept-Ranges": "bytes"},
                )
            start, end = parsed_range
            status = 206

        length = (end - start + 1) if size > 0 and end >= start else 0
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("ETag", etag)
        self.send_header("Content-Disposition", disposition)
        self.send_header(
            "Cache-Control",
            "private, max-age=300" if inline else "private, no-store",
        )
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'none'; sandbox",
        )
        self.end_headers()
        self._responded = True
        if self.command == "HEAD" or length == 0:
            return
        try:
            with open(path, "rb") as handle:
                handle.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = handle.read(min(CHUNK_SIZE, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True
            logger.info("client disconnected during media stream item=%s", item_id)

    @staticmethod
    def _parse_range(header: str, size: int) -> tuple[int, int] | None:
        """Parse a single bytes range. Returns None when unsatisfiable/invalid."""
        if size <= 0:
            return None
        value = header.strip()
        if not value.lower().startswith("bytes="):
            return None
        spec = value[6:].strip()
        if not spec or "," in spec or "-" not in spec:
            return None
        start_text, end_text = spec.split("-", 1)
        start_text, end_text = start_text.strip(), end_text.strip()
        try:
            if start_text == "":
                if end_text == "":
                    return None
                suffix = int(end_text)
                if suffix <= 0:
                    return None
                start = max(0, size - suffix)
                end = size - 1
            else:
                start = int(start_text)
                if start < 0 or start >= size:
                    return None
                end = int(end_text) if end_text else size - 1
                if end < start:
                    return None
                end = min(end, size - 1)
        except ValueError:
            return None
        return start, end

    # -- Admin handlers --------------------------------------------------------

    def _admin_list_users(self, conn: sqlite3.Connection) -> None:
        rows = conn.execute(
            "SELECT * FROM users ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, id ASC"
        ).fetchall()
        self._send_json(200, {
            "users": [public_user(row) for row in rows],
            "permissionDefs": PERMISSIONS,
            "actionDefs": ACTION_DEFS,
        })

    def _insert_new_user(self, conn: sqlite3.Connection, *, actor: dict[str, Any] | None,
                         username: str, display_name: str, password: str, role: str,
                         is_active: bool, permissions: dict[str, bool], ip: str,
                         action: str) -> dict[str, Any]:
        now = iso_time()
        stored_perms = all_permissions() if role == "admin" else permissions
        cur = conn.execute(
            """INSERT INTO users
               (username, display_name, password_hash, role, is_active, permissions, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (username, display_name, hash_password(password), role,
             1 if is_active else 0, json.dumps(stored_perms, ensure_ascii=False), now),
        )
        created = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
        if action == "account.created_by_admin":
            perm_text = "全部权限（管理员）" if role == "admin" else (
                "、".join(PERMISSION_LABELS[k] for k in PERMISSION_KEYS if stored_perms[k]) or "无操作权限"
            )
            summary = (
                f"创建账号「{username}」，角色：{'管理员' if role == 'admin' else '用户'}，"
                f"状态：{'启用' if is_active else '停用'}；权限：{perm_text}"
            )
        else:
            summary = "注册账号，获得全部默认权限"
        add_audit(
            conn, actor=actor, target=created, action=action, summary=summary, ip=ip,
            details={"role": role, "isActive": is_active, "permissions": stored_perms},
        )
        return dict(created)

    def _admin_create_user(self, conn: sqlite3.Connection, ip: str) -> None:
        admin = self._require_admin(conn, csrf=True)
        body = self._read_json()
        username = validate_username(body.get("username"))
        display_name = validate_display_name(body.get("displayName"), default=username)
        password = validate_password(body.get("password"))
        role = body.get("role", "user")
        if role not in ("user", "admin"):
            raise ApiError(400, "角色只能是用户或管理员。")
        is_active = body.get("isActive", True)
        if not isinstance(is_active, bool):
            raise ApiError(400, "账号状态必须是启用或停用。")
        if role == "admin":
            permissions = all_permissions()
        else:
            permissions = normalize_permissions(body.get("permissions", {}), default_permissions())
        existing = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
        if existing is not None:
            raise ApiError(409, "该用户名已被使用，请换一个。", "USERNAME_TAKEN")
        try:
            with conn:
                created = self._insert_new_user(
                    conn, actor=admin, username=username, display_name=display_name,
                    password=password, role=role, is_active=is_active,
                    permissions=permissions, ip=ip, action="account.created_by_admin",
                )
        except sqlite3.IntegrityError as exc:
            raise ApiError(409, "该用户名已被使用，请换一个。", "USERNAME_TAKEN") from exc
        self._send_json(201, {"user": public_user(created)})

    def _admin_update_user(self, conn: sqlite3.Connection, target_id: int, ip: str) -> None:
        admin = self._require_admin(conn, csrf=True)
        body = self._read_json()
        target = conn.execute("SELECT * FROM users WHERE id = ?", (target_id,)).fetchone()
        if target is None:
            raise ApiError(404, "账号不存在。", "USER_NOT_FOUND")
        if target["id"] == admin["id"]:
            raise ApiError(400, "不能在权限管理中修改自己的角色、状态或权限，请使用个人设置。", "SELF_EDIT")

        old_role = target["role"]
        old_active = bool(target["is_active"])
        old_perms = parse_permissions(target["permissions"])
        new_role = body.get("role", old_role)
        if new_role not in ("user", "admin"):
            raise ApiError(400, "角色只能是用户或管理员。")
        new_active = body.get("isActive", old_active)
        if not isinstance(new_active, bool):
            raise ApiError(400, "账号状态必须是启用或停用。")
        if new_role == "admin":
            new_perms = all_permissions()
        elif "permissions" in body:
            new_perms = normalize_permissions(body.get("permissions"), old_perms)
        else:
            new_perms = old_perms

        if old_role == "admin" and (new_role != "admin" or not new_active):
            others = conn.execute(
                "SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND is_active = 1 AND id <> ?",
                (target["id"],),
            ).fetchone()["c"]
            if others == 0:
                raise ApiError(409, "系统至少需要保留一个启用的管理员账号。", "LAST_ADMIN")

        role_changed = new_role != old_role
        status_changed = new_active != old_active
        perms_changed = (new_role == "user" and new_perms != old_perms)
        if not (role_changed or status_changed or perms_changed):
            raise ApiError(400, "没有任何变更。", "NO_CHANGES")

        role_labels = {"user": "用户", "admin": "管理员"}
        with conn:
            conn.execute(
                "UPDATE users SET role = ?, is_active = ?, permissions = ? WHERE id = ?",
                (new_role, 1 if new_active else 0,
                 json.dumps(new_perms, ensure_ascii=False), target["id"]),
            )
            if not new_active:
                conn.execute("DELETE FROM sessions WHERE user_id = ?", (target["id"],))
            if role_changed:
                summary = f"角色由「{role_labels[old_role]}」调整为「{role_labels[new_role]}」"
                if new_role == "admin":
                    summary += "，获得全部权限"
                add_audit(
                    conn, actor=admin, target=target, action="account.role_changed",
                    summary=summary, ip=ip,
                    details={"from": old_role, "to": new_role},
                )
            if status_changed:
                summary = f"账号状态由「{'启用' if old_active else '停用'}」调整为「{'启用' if new_active else '停用'}」"
                if not new_active:
                    summary += "，已强制退出该账号的全部会话"
                add_audit(
                    conn, actor=admin, target=target, action="account.status_changed",
                    summary=summary, ip=ip,
                    details={"from": old_active, "to": new_active},
                )
            if perms_changed:
                add_audit(
                    conn, actor=admin, target=target, action="account.permissions_changed",
                    summary=permission_change_summary(old_perms, new_perms), ip=ip,
                    details={"before": old_perms, "after": new_perms},
                )
        fresh = conn.execute("SELECT * FROM users WHERE id = ?", (target["id"],)).fetchone()
        self._send_json(200, {"user": public_user(fresh)})

    def _admin_reset_password(self, conn: sqlite3.Connection, target_id: int, ip: str) -> None:
        admin = self._require_admin(conn, csrf=True)
        # Reset requests may carry an empty JSON object or no body at all.
        raw_length = self.headers.get("Content-Length")
        try:
            length = int(raw_length) if raw_length else 0
        except ValueError:
            length = 0
        if length > 0:
            if length > JSON_LIMIT:
                self.close_connection = True
                raise ApiError(413, "提交的数据过大。")
            self.rfile.read(length)
        self._body_read = True
        target = conn.execute("SELECT * FROM users WHERE id = ?", (target_id,)).fetchone()
        if target is None:
            raise ApiError(404, "账号不存在。", "USER_NOT_FOUND")
        if target["id"] == admin["id"]:
            raise ApiError(400, "请通过「个人设置」修改自己的密码。", "SELF_EDIT")
        temp_password = new_password(14)
        with conn:
            conn.execute(
                "UPDATE users SET password_hash = ? WHERE id = ?",
                (hash_password(temp_password), target["id"]),
            )
            conn.execute("DELETE FROM sessions WHERE user_id = ?", (target["id"],))
            add_audit(
                conn, actor=admin, target=target, action="account.password_reset",
                summary="管理员重置了登录密码，该账号的所有旧会话已失效", ip=ip,
            )
        self._send_json(200, {
            "ok": True,
            "username": target["username"],
            "displayName": target["display_name"],
            "tempPassword": temp_password,
        })

    def _admin_audit(self, conn: sqlite3.Connection, query: dict[str, list[str]]) -> None:
        self._require_admin(conn)
        where: list[str] = []
        params: list[Any] = []
        target_param = (query.get("target", [""])[0] or "").strip()
        if target_param:
            if not target_param.isdigit():
                raise ApiError(400, "账号筛选无效。")
            where.append("target_user_id = ?")
            params.append(int(target_param))
        action = (query.get("action", [""])[0] or "").strip()
        if action:
            if action not in ACTION_LABELS:
                raise ApiError(400, "操作类型筛选无效。")
            where.append("action = ?")
            params.append(action)
        try:
            limit = int(query.get("limit", ["200"])[0])
        except ValueError:
            limit = 200
        limit = max(1, min(limit, 500))
        clause = (" WHERE " + " AND ".join(where)) if where else ""
        total = conn.execute(f"SELECT COUNT(*) AS c FROM audit_logs{clause}", params).fetchone()["c"]
        rows = conn.execute(
            f"SELECT * FROM audit_logs{clause} ORDER BY id DESC LIMIT ?",
            [*params, limit],
        ).fetchall()
        self._send_json(200, {
            "logs": [audit_public(row) for row in rows],
            "total": int(total),
            "limit": limit,
            "actionDefs": ACTION_DEFS,
        })


def main() -> int:
    config = Config.from_env()
    try:
        server = CollectionServer(config)
    except OSError as exc:
        # A second instance usually means the first one is already serving.
        logger.error("Could not bind %s:%s: %s", config.host, config.port, exc)
        return 1
    host, port = server.server_address[:2]
    logger.info("%s %s listening on %s:%s (data: %s)", APP_NAME, APP_VERSION, host, port, config.data_dir)
    try:
        server.serve_forever(poll_interval=0.3)
    except KeyboardInterrupt:
        logger.info("Shutdown requested")
    finally:
        server.server_close()
    return 0


# Kept for clarity: these names document the public permission surface.
__all__ = ["Config", "CollectionServer", "Handler", "PERMISSIONS", "ACTION_DEFS", "main"]


if __name__ == "__main__":
    raise SystemExit(main())
