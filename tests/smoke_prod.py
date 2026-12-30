"""Read-mostly smoke test for a running production deployment (no test data created).

Usage:
    python tests/smoke_prod.py --base http://127.0.0.1:8787
    python tests/smoke_prod.py --base http://127.0.0.1:8787 --lan http://<LAN-IP>:8787

The admin password is read from ADMIN_CREDENTIALS.txt in the project root.
Only a normal admin login/logout is recorded in the audit log.
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import re
import sys
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def read_credentials(path: Path) -> tuple[str, str]:
    text = path.read_text(encoding="utf-8")
    username = re.search(r"管理员用户名：\s*(\S+)", text)
    password = re.search(r"初始密码：\s*(\S+)", text)
    if not username or not password:
        raise RuntimeError(f"Cannot parse credentials file: {path}")
    return username.group(1), password.group(1)


class Client:
    def __init__(self, base: str):
        parts = urllib.parse.urlsplit(base)
        self.port = parts.port or 80
        self.host = parts.hostname
        self.cookie = None
        self.csrf = None

    def request(self, method, path, body=None, headers=None, json_body=None, with_csrf=True):
        hdrs = dict(headers or {})
        if self.cookie:
            hdrs["Cookie"] = f"shiguang_session={self.cookie}"
        if json_body is not None:
            body = json.dumps(json_body).encode("utf-8")
            hdrs["Content-Type"] = "application/json"
        if with_csrf and method in ("POST", "PATCH", "PUT", "DELETE") and self.csrf:
            hdrs.setdefault("X-CSRF-Token", self.csrf)
        conn = http.client.HTTPConnection(self.host, self.port, timeout=15)
        try:
            conn.request(method, path, body=body, headers=hdrs)
            response = conn.getresponse()
            data = response.read()
            raw_headers = response.getheaders()
        finally:
            conn.close()
        for key, value in raw_headers:
            if key.lower() == "set-cookie" and "shiguang_session=" in value:
                match = re.search(r"shiguang_session=([^;]*)", value)
                if match:
                    self.cookie = None if ("Max-Age=0" in value or not match.group(1)) else match.group(1)
        parsed = None
        if data:
            try:
                parsed = json.loads(data)
            except (ValueError, UnicodeDecodeError):
                parsed = None
        return response.status, {k.lower(): v for k, v in raw_headers}, data, parsed


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:8787")
    parser.add_argument("--lan", default="")
    parser.add_argument("--credentials", default=str(ROOT / "ADMIN_CREDENTIALS.txt"))
    parser.add_argument("--password", default=os.environ.get("ADMIN_PASSWORD", ""),
                        help="override the admin password if it was changed after initial deployment")
    args = parser.parse_args()

    results: list[tuple[bool, str]] = []

    def check(condition: bool, message: str) -> None:
        results.append((bool(condition), message))
        print(("PASS  " if condition else "FAIL  ") + message)

    username, file_password = read_credentials(Path(args.credentials))
    password = args.password or file_password
    check(bool(username and password), "admin credentials file is readable")

    client = Client(args.base)
    status, _, _, data = client.request("GET", "/api/health")
    check(status == 200 and data and data.get("status") == "ok" and data.get("app") == "拾光集", "health endpoint on local URL")

    status, headers, raw, _ = client.request("GET", "/")
    check(status == 200 and "拾光集".encode("utf-8") in raw, "login page is served on local URL")
    check("content-security-policy" in headers and headers.get("x-frame-options") == "DENY", "security headers present on the app page")
    for asset in ("/app.css", "/app.js", "/favicon.svg", "/manifest.webmanifest", "/icon-192.png"):
        asset_status, _, asset_raw, _ = client.request("GET", asset)
        check(asset_status == 200 and len(asset_raw) > 100, f"static asset available: {asset}")

    if args.lan:
        lan_client = Client(args.lan)
        lan_status, _, _, lan_data = lan_client.request("GET", "/api/health")
        check(lan_status == 200 and lan_data and lan_data.get("status") == "ok", f"health endpoint on LAN URL: {args.lan}")
        lan_page_status, _, lan_page, _ = lan_client.request("GET", "/")
        check(lan_page_status == 200 and "拾光集".encode("utf-8") in lan_page, "login page is served on LAN URL (local host routing)")

    status, _, _, data = client.request("GET", "/api/items")
    check(status == 401, "library API rejects unauthenticated access")

    status, headers, _, data = client.request(
        "POST", "/api/auth/login", json_body={"username": username, "password": password}, with_csrf=False
    )
    check(status == 200 and data and data.get("user", {}).get("role") == "admin", "admin can log in with the deployed credentials")
    check(status == 200 and data and "HttpOnly" in headers.get("set-cookie", "") and "SameSite=Lax" in headers.get("set-cookie", ""), "session cookie is HttpOnly and SameSite=Lax")
    if status == 200 and data:
        client.csrf = data.get("csrfToken")
        check(data.get("user", {}).get("username") == "admin", "logged-in account is admin")
        app_info = data.get("app") or {}
        check(str(app_info.get("publicUrl", "")).startswith("http://") and ":8787/" in str(app_info.get("publicUrl", "")), f"session exposes LAN login URL: {app_info.get('publicUrl')}")
        check(data.get("limits", {}).get("maxUploadMb") == 2048, "upload limit configuration is delivered to the UI (2048 MB)")

        status, _, _, items = client.request("GET", "/api/items")
        check(status == 200 and items and isinstance(items.get("items"), list) and isinstance(items.get("stats"), dict),
              "admin's private library endpoint returns a valid result")

        status, _, _, admin_users = client.request("GET", "/api/admin/users")
        users_list = (admin_users or {}).get("users", [])
        current_admin = next((u for u in users_list if u.get("username") == username), None)
        check(status == 200 and current_admin is not None, "admin user list endpoint works and includes the current admin")
        check(status == 200 and sum(1 for u in users_list if u.get("username") == "admin") == 1,
              "the built-in admin account exists exactly once")
        check(status == 200 and "permissionDefs" in admin_users and "actionDefs" in admin_users, "permission and audit definitions are available")

        status, _, _, audit = client.request("GET", "/api/admin/audit")
        check(status == 200 and (audit or {}).get("total", 0) >= 1, "permission audit log is available and populated")
        check(status == 200 and any(entry.get("action") == "account.bootstrap_admin" for entry in (audit or {}).get("logs", [])), "bootstrap admin creation is recorded in the audit log")

        admin_id = current_admin.get("id") if current_admin else 1
        status, _, _, data = client.request("PATCH", f"/api/admin/users/{admin_id}", json_body={"role": "user"})
        check(status == 400 and (data or {}).get("code") == "SELF_EDIT", "admin cannot demote or disable their own account through the admin API")

        status, _, _, _ = client.request("POST", "/api/auth/logout")
        check(status == 200, "admin logout succeeds")
        status, _, _, _ = client.request("GET", "/api/items")
        check(status == 401, "session is invalid after logout")
    else:
        check(False, "admin login must succeed before the remaining checks can run")

    failed = [message for ok, message in results if not ok]
    print()
    if failed:
        print(f"SMOKE FAILED: {len(failed)} of {len(results)} checks failed.")
        return 1
    print(f"SMOKE OK: {len(results)} deployment checks passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
