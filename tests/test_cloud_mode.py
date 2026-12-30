"""Tests for cloud / reverse-proxy deployment settings (PORT, HTTPS cookies, proxy IP)."""

from __future__ import annotations

import http.client
import json
import logging
import os
import re
import sqlite3
import sys
import tempfile
import threading
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import server as app  # noqa: E402

CLOUD_ADMIN_PASSWORD = "CloudAdminTest123!"


def request(port, method, path, *, json_body=None, headers=None, cookie=None):
    hdrs = dict(headers or {})
    body = None
    if json_body is not None:
        body = json.dumps(json_body).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    if cookie:
        hdrs["Cookie"] = f"{app.SESSION_COOKIE}={cookie}"
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=15)
    try:
        conn.request(method, path, body=body, headers=hdrs)
        response = conn.getresponse()
        data = response.read()
        raw_headers = response.getheaders()
    finally:
        conn.close()
    parsed = None
    if data:
        try:
            parsed = json.loads(data)
        except (ValueError, UnicodeDecodeError):
            parsed = None
    return response.status, {k.lower(): v for k, v in raw_headers}, data, parsed


def last_audit(base: Path, action: str | None = None) -> dict:
    conn = sqlite3.connect(str(base / "data" / "collection.db"))
    conn.row_factory = sqlite3.Row
    try:
        if action:
            row = conn.execute(
                "SELECT * FROM audit_logs WHERE action = ? ORDER BY id DESC LIMIT 1", (action,)
            ).fetchone()
        else:
            row = conn.execute("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 1").fetchone()
        return dict(row) if row else {}
    finally:
        conn.close()


@contextmanager
def running_server(**config_kwargs):
    tmp = tempfile.TemporaryDirectory(prefix="shiguang-cloud-test-")
    try:
        base = Path(tmp.name)
        config = app.Config(
            data_dir=base / "data",
            credentials_file=base / "ADMIN_CREDENTIALS.txt",
            host="127.0.0.1",
            port=0,
            admin_password=CLOUD_ADMIN_PASSWORD,
            **config_kwargs,
        )
        server = app.CollectionServer(config)
        port = server.server_address[1]
        thread = threading.Thread(
            target=server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True
        )
        thread.start()
        try:
            yield port, base
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)
            for handler in list(app.logger.handlers):
                app.logger.removeHandler(handler)
                try:
                    handler.close()
                except Exception:
                    pass
    finally:
        try:
            tmp.cleanup()
        except Exception:
            pass


class CloudConfigTests(unittest.TestCase):
    def test_platform_port_fallback_and_explicit_override(self):
        with patch.dict(os.environ, {"PORT": "10000"}, clear=True):
            self.assertEqual(app.Config.from_env().port, 10000)
        with patch.dict(os.environ, {"PORT": "10000", "COLLECTION_PORT": "9000"}, clear=True):
            self.assertEqual(app.Config.from_env().port, 9000)
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(app.Config.from_env().port, 8787)
        with patch.dict(os.environ, {"PORT": "not-a-number", "COLLECTION_PORT": "-5"}, clear=True):
            self.assertEqual(app.Config.from_env().port, 8787)

    def test_render_defaults_enable_https_cookies_proxy_and_public_url(self):
        env = {
            "RENDER": "true",
            "RENDER_EXTERNAL_URL": "https://shiguang-demo.onrender.com",
            "PORT": "10000",
        }
        with patch.dict(os.environ, env, clear=True):
            config = app.Config.from_env()
        self.assertEqual(config.port, 10000)
        self.assertEqual(config.public_url, "https://shiguang-demo.onrender.com")
        self.assertTrue(config.trust_proxy)
        self.assertTrue(config.secure_cookies)
        self.assertIsNone(config.admin_password)

    def test_explicit_cloud_overrides(self):
        env = {
            "COLLECTION_PUBLIC_URL": "https://collection.example.com/",
            "COLLECTION_TRUST_PROXY": "0",
            "COLLECTION_SECURE_COOKIES": "0",
            "RENDER": "true",
            "RENDER_EXTERNAL_URL": "https://ignored.onrender.com",
        }
        with patch.dict(os.environ, env, clear=True):
            config = app.Config.from_env()
        self.assertEqual(config.public_url, "https://collection.example.com/")
        self.assertFalse(config.trust_proxy)
        self.assertFalse(config.secure_cookies)

    def test_admin_password_is_read_from_environment_for_first_boot(self):
        with patch.dict(os.environ, {"COLLECTION_ADMIN_PASSWORD": "ProvidedAtBoot123"}, clear=True):
            self.assertEqual(app.Config.from_env().admin_password, "ProvidedAtBoot123")

    def test_registration_can_be_disabled_via_environment(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertTrue(app.Config.from_env().allow_registration)
        with patch.dict(os.environ, {"COLLECTION_ALLOW_REGISTRATION": "0"}, clear=True):
            self.assertFalse(app.Config.from_env().allow_registration)


class CloudRuntimeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app.logger.setLevel(logging.WARNING)

    def _login(self, port, ip="203.0.113.9", suffix=", 10.0.0.2"):
        return request(
            port, "POST", "/api/auth/login",
            json_body={"username": "admin", "password": CLOUD_ADMIN_PASSWORD},
            headers={"X-Forwarded-For": ip + suffix, "X-Forwarded-Proto": "https"},
        )

    def test_secure_cookie_public_url_and_forwarded_ip_are_used_when_configured(self):
        with running_server(public_url="https://shiguang-demo.onrender.com", trust_proxy=True) as (port, base):
            status, headers, _, data = self._login(port)
            self.assertEqual(status, 200, data)
            set_cookie = headers.get("set-cookie", "")
            self.assertIn("HttpOnly", set_cookie)
            self.assertIn("SameSite=Lax", set_cookie)
            self.assertIn("; Secure", set_cookie)
            self.assertTrue(data["app"]["publicUrl"] == "https://shiguang-demo.onrender.com/")
            self.assertEqual(last_audit(base, "auth.login")["ip"], "203.0.113.9")
            cookie = re.search(r"shiguang_session=([^;]*)", set_cookie).group(1)
            csrf = data["csrfToken"]

            logout = request(
                port, "POST", "/api/auth/logout",
                headers={"X-Forwarded-For": "203.0.113.9", "X-CSRF-Token": csrf},
                cookie=cookie,
            )
            self.assertEqual(logout[0], 200)
            logout_cookie = logout[1].get("set-cookie", "")
            self.assertIn("; Secure", logout_cookie)
            self.assertIn("Max-Age=0", logout_cookie)

            failed = request(
                port, "POST", "/api/auth/login",
                json_body={"username": "admin", "password": "DefinitelyWrong1"},
                headers={"X-Forwarded-For": "198.51.100.77, 10.0.0.2"},
            )
            self.assertEqual(failed[0], 401)
            self.assertEqual(last_audit(base, "auth.login_failed")["ip"], "198.51.100.77")

    def test_forwarded_headers_are_ignored_and_cookies_are_plain_in_local_mode(self):
        with running_server() as (port, base):
            status, headers, _, data = self._login(port, ip="203.0.113.50")
            self.assertEqual(status, 200, data)
            set_cookie = headers.get("set-cookie", "")
            self.assertNotIn("; Secure", set_cookie)
            self.assertEqual(data["app"]["publicUrl"], f"http://127.0.0.1:{port}/")
            self.assertEqual(last_audit(base, "auth.login")["ip"], "127.0.0.1")

    def test_invalid_forwarded_ip_falls_back_to_socket_address(self):
        with running_server(public_url="https://shiguang-demo.onrender.com", trust_proxy=True) as (port, base):
            status, _, _, data = self._login(port, ip="not-an-ip", suffix=", 10.0.0.2")
            self.assertEqual(status, 200, data)
            self.assertEqual(last_audit(base, "auth.login")["ip"], "127.0.0.1")

    def test_registration_disabled_in_cloud_mode_and_advertised_publicly(self):
        with running_server(allow_registration=False) as (port, _base):
            status, _, _, config = request(port, "GET", "/api/config")
            self.assertEqual(status, 200, config)
            self.assertFalse(config["features"]["registration"])
            self.assertEqual(config["app"]["name"], "拾光集")

            status, _, _, data = request(
                port, "POST", "/api/auth/register",
                json_body={"username": "newuser", "password": "NewUserPass123"},
            )
            self.assertEqual(status, 403, data)
            self.assertEqual(data["code"], "REGISTRATION_DISABLED")

            status, _, _, data = self._login(port)
            self.assertEqual(status, 200, data)
            self.assertFalse(data["features"]["registration"])
            self.assertTrue(data["user"]["role"] == "admin")


if __name__ == "__main__":
    unittest.main(verbosity=2)
