"""End-to-end API tests for 拾光集 (stdlib only).

Run from the project root:
    python -m unittest discover -s tests -v
"""

from __future__ import annotations

import base64
import http.client
import json
import logging
import re
import sys
import tempfile
import threading
import unittest
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import server as app  # noqa: E402

ADMIN_PASSWORD = "AdminTest123!"
TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


class Response:
    def __init__(self, status, headers, data, json_data):
        self.status = status
        self.headers = headers
        self.data = data
        self.json = json_data

    @property
    def text(self):
        return self.data.decode("utf-8", "replace")


class Client:
    def __init__(self, port):
        self.port = port
        self.cookie = None
        self.csrf = None

    def request(self, method, path, body=None, headers=None, json_body=None, with_csrf=True):
        hdrs = dict(headers or {})
        if self.cookie:
            hdrs["Cookie"] = f"{app.SESSION_COOKIE}={self.cookie}"
        if json_body is not None:
            body = json.dumps(json_body).encode("utf-8")
            hdrs["Content-Type"] = "application/json"
        if with_csrf and method in ("POST", "PATCH", "PUT", "DELETE") and self.csrf:
            hdrs.setdefault("X-CSRF-Token", self.csrf)
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        try:
            conn.request(method, path, body=body, headers=hdrs)
            response = conn.getresponse()
            data = response.read()
            raw_headers = response.getheaders()
        finally:
            conn.close()
        set_cookie = response.getheader("Set-Cookie")
        if set_cookie and app.SESSION_COOKIE in set_cookie:
            match = re.search(rf"{app.SESSION_COOKIE}=([^;]*)", set_cookie)
            if match:
                if not match.group(1) or "Max-Age=0" in set_cookie:
                    self.cookie = None
                else:
                    self.cookie = match.group(1)
        parsed = None
        if data:
            try:
                parsed = json.loads(data)
            except (ValueError, UnicodeDecodeError):
                parsed = None
        return Response(response.status, {k.lower(): v for k, v in raw_headers}, data, parsed)

    def register(self, username, password="GoodPass123", display_name=None):
        response = self.request(
            "POST", "/api/auth/register",
            json_body={"username": username, "password": password, "displayName": display_name or username.title()},
            with_csrf=False,
        )
        if response.status == 201 and response.json:
            self.csrf = response.json.get("csrfToken")
        return response

    def login(self, username, password):
        response = self.request(
            "POST", "/api/auth/login",
            json_body={"username": username, "password": password},
            with_csrf=False,
        )
        if response.status == 200 and response.json:
            self.csrf = response.json.get("csrfToken")
        return response

    def upload(self, filename, data, title="", description="", tags="", with_csrf=True):
        query = urllib.parse.urlencode(
            {"filename": filename, "title": title, "description": description, "tags": tags}
        )
        headers = {"Content-Type": "application/octet-stream"}
        return self.request("POST", f"/api/items/upload?{query}", body=data, headers=headers, with_csrf=with_csrf)

    def create_link(self, **payload):
        return self.request("POST", "/api/items/link", json_body=payload)

    def items(self, **params):
        query = urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})
        return self.request("GET", f"/api/items?{query}")

    def admin_update(self, user_id, **payload):
        return self.request("PATCH", f"/api/admin/users/{user_id}", json_body=payload)

    def admin_reset(self, user_id):
        return self.request("POST", f"/api/admin/users/{user_id}/reset-password")


class CollectionApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="shiguang-test-")
        base = Path(cls.tmp.name)
        cls.data_dir = base / "data"
        config = app.Config(
            data_dir=cls.data_dir,
            credentials_file=base / "ADMIN_CREDENTIALS.txt",
            host="127.0.0.1",
            port=0,
            max_upload_bytes=2 * 1024 * 1024,
            admin_username="admin",
            admin_password=ADMIN_PASSWORD,
        )
        cls.server = app.CollectionServer(config)
        app.logger.setLevel(logging.WARNING)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, kwargs={"poll_interval": 0.03}, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)
        for handler in list(app.logger.handlers):
            app.logger.removeHandler(handler)
            try:
                handler.close()
            except Exception:
                pass
        try:
            cls.tmp.cleanup()
        except Exception:
            pass

    def new_client(self):
        return Client(self.port)

    def register(self, username, **kwargs):
        client = self.new_client()
        response = client.register(username, **kwargs)
        self.assertEqual(response.status, 201, response.text)
        return client

    def admin(self):
        client = self.new_client()
        response = client.login("admin", ADMIN_PASSWORD)
        self.assertEqual(response.status, 200, response.text)
        self.assertEqual(response.json["user"]["role"], "admin")
        return client

    def user_id(self, admin, username):
        response = admin.request("GET", "/api/admin/users")
        self.assertEqual(response.status, 200, response.text)
        for user in response.json["users"]:
            if user["username"] == username:
                return user["id"]
        self.fail(f"user {username} not found")

    # ------------------------------------------------------------------ tests

    def test_01_health_static_and_unknown_routes(self):
        client = self.new_client()
        health = client.request("GET", "/api/health")
        self.assertEqual(health.status, 200)
        self.assertEqual(health.json["status"], "ok")

        index = client.request("GET", "/")
        self.assertEqual(index.status, 200)
        self.assertIn("拾光集", index.text)
        self.assertIn("content-security-policy", index.headers)
        self.assertEqual(index.headers.get("x-frame-options"), "DENY")
        self.assertEqual(index.headers.get("x-content-type-options"), "nosniff")
        for asset in ("/app.css", "/app.js", "/favicon.svg", "/manifest.webmanifest", "/icon-192.png"):
            response = client.request("GET", asset)
            self.assertEqual(response.status, 200, asset)
            self.assertTrue(len(response.data) > 100, asset)

        self.assertEqual(client.request("GET", "/api/items").status, 401)
        self.assertEqual(client.request("GET", "/api/admin/users").status, 401)
        self.assertEqual(client.request("GET", "/api/does-not-exist").status, 404)

    def test_02_registration_login_and_session(self):
        client = self.new_client()
        bad_name = client.register("ab")
        self.assertEqual(bad_name.status, 400)
        bad_pw = client.register("validname", password="short")
        self.assertEqual(bad_pw.status, 400)
        letters_only = client.register("validname2", password="onlyletters")
        self.assertEqual(letters_only.status, 400)

        ok = client.register("alice", password="AlicePass123", display_name="Alice 测试")
        self.assertEqual(ok.status, 201, ok.text)
        data = ok.json
        self.assertEqual(data["user"]["username"], "alice")
        self.assertEqual(data["user"]["displayName"], "Alice 测试")
        self.assertEqual(data["user"]["role"], "user")
        self.assertTrue(all(data["user"]["permissions"].values()))
        self.assertTrue(data["csrfToken"])
        self.assertEqual(client.request("GET", "/api/session").json["user"]["username"], "alice")
        self.assertEqual(client.request("GET", "/api/items").status, 200)

        # Case-insensitive duplicate and login
        duplicate = self.new_client().register("ALICE")
        self.assertEqual(duplicate.status, 409)
        login = self.new_client().login("ALICE", "AlicePass123")
        self.assertEqual(login.status, 200, login.text)
        wrong = self.new_client().login("alice", "wrong-password-1")
        self.assertEqual(wrong.status, 401)
        unknown = self.new_client().login("nobody-here", "GoodPass123")
        self.assertEqual(unknown.status, 401)

    def test_03_items_are_private_and_owner_can_manage_them(self):
        alice = self.register("owner_alice", display_name="Al 收藏")
        bob = self.register("owner_bob", display_name="Bob 收藏")

        file_resp = alice.upload("notes.txt", b"hello world, private notes", tags="work, ideas", description="weekly notes")
        self.assertEqual(file_resp.status, 201, file_resp.text)
        file_item = file_resp.json["item"]
        self.assertEqual(file_item["kind"], "file")
        self.assertEqual(file_item["title"], "notes")
        self.assertEqual(file_item["tags"], ["work", "ideas"])
        self.assertEqual(file_item["fileName"], "notes.txt")

        video_resp = alice.upload("clip.mp4", b"0123456789abcdef" * 32, title="海边视频")
        self.assertEqual(video_resp.status, 201, video_resp.text)
        self.assertEqual(video_resp.json["item"]["kind"], "video")
        self.assertEqual(video_resp.json["item"]["mimeType"], "video/mp4")

        audio_resp = alice.upload("song.mp3", b"ID3" + b"\x00\x01" * 64, title="夜航")
        self.assertEqual(audio_resp.status, 201, audio_resp.text)
        self.assertEqual(audio_resp.json["item"]["kind"], "audio")

        image_resp = alice.upload("photo.png", TINY_PNG, title="像素图", tags="#图片，旅行, 图片")
        self.assertEqual(image_resp.status, 201, image_resp.text)
        self.assertEqual(image_resp.json["item"]["kind"], "file")
        self.assertTrue(image_resp.json["item"]["isImage"])
        self.assertEqual(image_resp.json["item"]["tags"], ["图片", "旅行"])

        link_resp = alice.create_link(
            url="https://www.example.com/articles/design?x=1#top",
            title="设计笔记",
            description="值得反复阅读",
            tags=["reading", "design"],
        )
        self.assertEqual(link_resp.status, 201, link_resp.text)
        link_item = link_resp.json["item"]
        self.assertEqual(link_item["kind"], "link")
        self.assertEqual(link_item["domain"], "example.com")

        listing = alice.items()
        self.assertEqual(listing.status, 200)
        self.assertEqual(len(listing.json["items"]), 5)
        self.assertEqual(listing.json["stats"]["all"], 5)
        self.assertEqual(listing.json["stats"]["file"], 2)
        self.assertEqual(listing.json["stats"]["video"], 1)
        self.assertEqual(listing.json["stats"]["audio"], 1)
        self.assertEqual(listing.json["stats"]["link"], 1)
        self.assertGreater(listing.json["stats"]["storageBytes"], 0)

        # Search, kind filter, and sort
        search = alice.items(q="design")
        self.assertEqual({item["title"] for item in search.json["items"]}, {"设计笔记"})
        self.assertEqual(len(alice.items(kind="video").json["items"]), 1)
        self.assertEqual(len(alice.items(kind="audio").json["items"]), 1)
        by_title = alice.items(sort="title")
        titles = [item["title"] for item in by_title.json["items"]]
        self.assertEqual(titles, sorted(titles, key=str.casefold))

        # Another user sees nothing and cannot access Alice's items by ID.
        self.assertEqual(bob.items().json["items"], [])
        self.assertEqual(bob.items().json["stats"]["all"], 0)
        for item in listing.json["items"]:
            item_id = item["id"]
            self.assertEqual(bob.request("GET", f"/api/items/{item_id}").status, 404)
            self.assertEqual(bob.request("PATCH", f"/api/items/{item_id}", json_body={"title": "hacked"}).status, 404)
            self.assertEqual(bob.request("DELETE", f"/api/items/{item_id}").status, 404)
            if item["kind"] != "link":
                self.assertEqual(bob.request("GET", f"/api/items/{item_id}/media").status, 404)
                self.assertEqual(bob.request("GET", f"/api/items/{item_id}/download").status, 404)

        # Even an admin manages permissions, not other users' private items.
        admin = self.admin()
        self.assertEqual(admin.request("GET", f"/api/items/{file_item['id']}").status, 404)
        self.assertEqual(admin.request("GET", f"/api/items/{file_item['id']}/download").status, 404)
        self.assertEqual(admin.items().json["items"], [])

        # Owner can edit metadata.
        updated = alice.request(
            "PATCH", f"/api/items/{link_item['id']}",
            json_body={
                "title": "设计笔记 · 更新",
                "description": "新备注",
                "tags": ["reading", "curated"],
                "url": "https://example.org/new-path",
            },
        )
        self.assertEqual(updated.status, 200, updated.text)
        self.assertEqual(updated.json["item"]["title"], "设计笔记 · 更新")
        self.assertEqual(updated.json["item"]["domain"], "example.org")
        self.assertEqual(updated.json["item"]["tags"], ["reading", "curated"])
        no_change = alice.request("PATCH", f"/api/items/{link_item['id']}", json_body={"title": "设计笔记 · 更新"})
        self.assertEqual(no_change.status, 400)
        self.assertEqual(no_change.json["code"], "NO_CHANGES")

        # Only the owner's listing changed; Bob still has none.
        self.assertEqual(alice.request("GET", f"/api/items/{link_item['id']}").json["item"]["title"], "设计笔记 · 更新")
        self.assertEqual(bob.items().json["items"], [])

        # Deleting one item hides it from its owner and removes its stored file.
        delete_resp = alice.request("DELETE", f"/api/items/{file_item['id']}")
        self.assertEqual(delete_resp.status, 200, delete_resp.text)
        self.assertEqual(alice.request("GET", f"/api/items/{file_item['id']}").status, 404)
        self.assertEqual(alice.request("GET", f"/api/items/{file_item['id']}/media").status, 404)
        self.assertEqual(len(alice.items().json["items"]), 4)

    def test_04_media_streaming_ranges_and_disposition(self):
        client = self.register("stream_user")
        payload = bytes(range(256)) * 12  # 3072 bytes
        video = client.upload("sample video.mp4", payload, title="Range 测试")
        self.assertEqual(video.status, 201, video.text)
        item_id = video.json["item"]["id"]

        full = client.request("GET", f"/api/items/{item_id}/media")
        self.assertEqual(full.status, 200)
        self.assertEqual(full.data, payload)
        self.assertEqual(full.headers["accept-ranges"], "bytes")
        self.assertEqual(full.headers["content-type"], "video/mp4")
        self.assertIn("inline", full.headers["content-disposition"])
        self.assertEqual(full.headers["x-content-type-options"], "nosniff")
        self.assertIn("sandbox", full.headers["content-security-policy"])

        first = client.request("GET", f"/api/items/{item_id}/media", headers={"Range": "bytes=0-9"})
        self.assertEqual(first.status, 206)
        self.assertEqual(first.data, payload[:10])
        self.assertEqual(first.headers["content-range"], f"bytes 0-9/{len(payload)}")
        self.assertEqual(first.headers["content-length"], "10")

        middle = client.request("GET", f"/api/items/{item_id}/media", headers={"Range": "bytes=100-199"})
        self.assertEqual(middle.status, 206)
        self.assertEqual(middle.data, payload[100:200])

        suffix = client.request("GET", f"/api/items/{item_id}/media", headers={"Range": "bytes=-16"})
        self.assertEqual(suffix.status, 206)
        self.assertEqual(suffix.data, payload[-16:])
        self.assertEqual(suffix.headers["content-range"], f"bytes {len(payload) - 16}-{len(payload) - 1}/{len(payload)}")

        open_ended = client.request("GET", f"/api/items/{item_id}/media", headers={"Range": "bytes=3070-"})
        self.assertEqual(open_ended.status, 206)
        self.assertEqual(open_ended.data, payload[3070:])

        clamped = client.request("GET", f"/api/items/{item_id}/media", headers={"Range": "bytes=3000-999999"})
        self.assertEqual(clamped.status, 206)
        self.assertEqual(clamped.data, payload[3000:])
        self.assertEqual(clamped.headers["content-range"], f"bytes 3000-{len(payload) - 1}/{len(payload)}")

        for invalid in ("bytes=99999-", "bytes=10-5", "bytes=abc", "items=0-1", "bytes=0-1,4-5"):
            bad = client.request("GET", f"/api/items/{item_id}/media", headers={"Range": invalid})
            self.assertEqual(bad.status, 416, invalid)
            self.assertEqual(bad.headers.get("content-range"), f"bytes */{len(payload)}")

        head = client.request("HEAD", f"/api/items/{item_id}/media")
        self.assertEqual(head.status, 200)
        self.assertEqual(head.data, b"")
        self.assertEqual(head.headers["content-length"], str(len(payload)))
        self.assertEqual(head.headers["accept-ranges"], "bytes")

        download = client.request("GET", f"/api/items/{item_id}/download")
        self.assertEqual(download.status, 200)
        self.assertEqual(download.data, payload)
        self.assertIn("attachment", download.headers["content-disposition"].lower())
        self.assertIn("filename*=UTF-8''sample%20video.mp4", download.headers["content-disposition"])
        self.assertEqual(download.headers["cache-control"], "private, no-store")

        # Script-capable files are never served inline and are forced to binary.
        html = client.upload("page.html", b"<script>alert(1)</script>")
        self.assertEqual(html.status, 201)
        html_id = html.json["item"]["id"]
        self.assertEqual(html.json["item"]["mimeType"], "application/octet-stream")
        inline_attempt = client.request("GET", f"/api/items/{html_id}/media")
        self.assertEqual(inline_attempt.status, 415)
        html_download = client.request("GET", f"/api/items/{html_id}/download")
        self.assertEqual(html_download.status, 200)
        self.assertIn("attachment", html_download.headers["content-disposition"].lower())
        self.assertEqual(html_download.headers["content-type"], "application/octet-stream")

    def test_05_admin_role_checks_and_permission_changes(self):
        charlie = self.register("charlie", display_name="Charlie")
        self.assertEqual(self.new_client().login("charlie", "GoodPass123").status, 200)
        self.assertEqual(charlie.request("GET", "/api/admin/users").status, 403)
        self.assertEqual(charlie.request("GET", "/api/admin/audit").status, 403)
        self.assertEqual(charlie.request("POST", "/api/admin/users", json_body={"username": "nope", "password": "GoodPass123"}).status, 403)

        admin = self.admin()
        users = admin.request("GET", "/api/admin/users")
        self.assertEqual(users.status, 200)
        self.assertIn("permissionDefs", users.json)
        self.assertIn("actionDefs", users.json)
        self.assertGreaterEqual(len(users.json["users"]), 2)
        charlie_id = self.user_id(admin, "charlie")

        # Revoke media, links, downloads and deletes, keep ordinary uploads.
        limited = {
            "upload_files": True,
            "upload_media": False,
            "save_links": False,
            "download_files": False,
            "delete_items": False,
        }
        updated = admin.admin_update(charlie_id, role="user", isActive=True, permissions=limited)
        self.assertEqual(updated.status, 200, updated.text)
        self.assertEqual(updated.json["user"]["permissions"], limited)

        txt = charlie.upload("allowed.txt", b"still allowed")
        self.assertEqual(txt.status, 201, txt.text)
        txt_id = txt.json["item"]["id"]
        media_blocked = charlie.upload("blocked.mp3", b"abc123", title="blocked")
        self.assertEqual(media_blocked.status, 403, media_blocked.text)
        self.assertEqual(media_blocked.json["code"], "PERMISSION_DENIED")
        link_blocked = charlie.create_link(url="https://example.com")
        self.assertEqual(link_blocked.status, 403, link_blocked.text)
        download_blocked = charlie.request("GET", f"/api/items/{txt_id}/download")
        self.assertEqual(download_blocked.status, 403, download_blocked.text)
        media_ok = charlie.request("GET", f"/api/items/{txt_id}/media")
        self.assertEqual(media_ok.status, 415)  # txt can't preview, but not a permission denial
        delete_blocked = charlie.request("DELETE", f"/api/items/{txt_id}")
        self.assertEqual(delete_blocked.status, 403, delete_blocked.text)

        # Front-end session is still valid; refresh via /api/session reflects new permissions.
        session = charlie.request("GET", "/api/session")
        self.assertEqual(session.status, 200)
        self.assertEqual(session.json["user"]["permissions"], limited)

        # Grant everything again; new capabilities take effect immediately.
        granted = admin.admin_update(charlie_id, role="user", isActive=True, permissions={k: True for k in limited})
        self.assertEqual(granted.status, 200, granted.text)
        self.assertEqual(charlie.upload("ok.mp3", b"abc123", title="ok").status, 201)
        self.assertEqual(charlie.create_link(url="https://example.com", title="ok link").status, 201)
        self.assertEqual(charlie.request("GET", f"/api/items/{txt_id}/download").status, 200)
        self.assertEqual(charlie.request("DELETE", f"/api/items/{txt_id}").status, 200)

        # Self-editing through the admin endpoint is refused.
        admin_id = self.user_id(admin, "admin")
        self_edit = admin.admin_update(admin_id, role="user", isActive=False)
        self.assertEqual(self_edit.status, 400)
        self.assertEqual(self_edit.json["code"], "SELF_EDIT")

        # Audit trail is complete and filterable; only admins can read it.
        audit = admin.request("GET", f"/api/admin/audit?target={charlie_id}")
        self.assertEqual(audit.status, 200, audit.text)
        actions = [entry["action"] for entry in audit.json["logs"]]
        self.assertIn("account.permissions_changed", actions)
        self.assertIn("auth.login", actions)
        self.assertEqual(audit.json["actionDefs"], app.ACTION_DEFS)
        perm_logs = [entry for entry in audit.json["logs"] if entry["action"] == "account.permissions_changed"]
        self.assertGreaterEqual(len(perm_logs), 2)
        self.assertIn("收回", perm_logs[-1]["summary"])
        self.assertIn("上传视频 / 音频", perm_logs[-1]["summary"])
        filtered = admin.request("GET", "/api/admin/audit?action=account.permissions_changed&limit=5")
        self.assertEqual(filtered.status, 200)
        self.assertTrue(all(entry["action"] == "account.permissions_changed" for entry in filtered.json["logs"]))
        self.assertLessEqual(len(filtered.json["logs"]), 5)
        self.assertEqual(charlie.request("GET", f"/api/admin/audit?target={charlie_id}").status, 403)
        # Personal content is not exposed through admin endpoints or audit summaries.
        self.assertNotIn("allowed.txt", audit.text)
        self.assertNotIn("private notes", audit.text)

    def test_06_account_creation_status_reset_and_roles(self):
        admin = self.admin()
        create = admin.request(
            "POST", "/api/admin/users",
            json_body={
                "username": "dora",
                "displayName": "Dora 成员",
                "password": "DoraStart123",
                "role": "user",
                "isActive": True,
                "permissions": {"upload_files": True, "upload_media": False, "save_links": True, "download_files": False, "delete_items": True},
            },
        )
        self.assertEqual(create.status, 201, create.text)
        self.assertEqual(create.json["user"]["permissions"]["upload_media"], False)
        dora_id = create.json["user"]["id"]
        duplicate = admin.request("POST", "/api/admin/users", json_body={"username": "dora", "password": "DoraStart123"})
        self.assertEqual(duplicate.status, 409)
        missing_pw = admin.request("POST", "/api/admin/users", json_body={"username": "nopassword"})
        self.assertEqual(missing_pw.status, 400)

        dora = self.new_client()
        self.assertEqual(dora.login("dora", "DoraStart123").status, 200)
        self.assertEqual(dora.request("GET", "/api/items").status, 200)
        blocked_media = dora.upload("dora.mp4", b"video-bytes")
        self.assertEqual(blocked_media.status, 403, blocked_media.text)

        # Disable account: active sessions are revoked and login is refused.
        disabled = admin.admin_update(dora_id, isActive=False)
        self.assertEqual(disabled.status, 200, disabled.text)
        self.assertFalse(disabled.json["user"]["isActive"])
        expired = dora.request("GET", "/api/items")
        self.assertEqual(expired.status, 401)
        self.assertEqual(expired.json["code"], "UNAUTHENTICATED")
        relogin = self.new_client().login("dora", "DoraStart123")
        self.assertEqual(relogin.status, 403)
        self.assertEqual(relogin.json["code"], "ACCOUNT_DISABLED")

        # Re-enable and reset password; existing sessions are invalidated.
        self.assertEqual(admin.admin_update(dora_id, isActive=True).status, 200)
        self.assertEqual(dora.login("dora", "DoraStart123").status, 200)
        old_cookie = dora.cookie
        reset = admin.admin_reset(dora_id)
        self.assertEqual(reset.status, 200, reset.text)
        temp_password = reset.json["tempPassword"]
        self.assertGreaterEqual(len(temp_password), 14)
        self.assertTrue(any(c.isalpha() for c in temp_password) and any(c.isdigit() for c in temp_password))
        dora.cookie = old_cookie
        self.assertEqual(dora.request("GET", "/api/items").status, 401)
        self.assertEqual(self.new_client().login("dora", "DoraStart123").status, 401)
        fresh = self.new_client()
        self.assertEqual(fresh.login("dora", temp_password).status, 200)
        self.assertEqual(admin.admin_reset(self.user_id(admin, "admin")).status, 400)

        # Role changes: promote to admin (all permissions), then demote with a subset.
        promoted = admin.admin_update(dora_id, role="admin")
        self.assertEqual(promoted.status, 200, promoted.text)
        self.assertEqual(promoted.json["user"]["role"], "admin")
        self.assertTrue(all(promoted.json["user"]["permissions"].values()))
        fresh.cookie = fresh.cookie  # same session now acts as admin
        self.assertEqual(fresh.request("GET", "/api/admin/users").status, 200)
        subset = {"upload_files": True, "upload_media": False, "save_links": False, "download_files": True, "delete_items": False}
        demoted = admin.admin_update(dora_id, role="user", permissions=subset)
        self.assertEqual(demoted.status, 200, demoted.text)
        self.assertEqual(demoted.json["user"]["role"], "user")
        self.assertEqual(demoted.json["user"]["permissions"], subset)
        self.assertEqual(fresh.request("GET", "/api/admin/users").status, 403)
        self.assertEqual(fresh.items().status, 200)

        audit = admin.request("GET", f"/api/admin/audit?target={dora_id}")
        actions = [entry["action"] for entry in audit.json["logs"]]
        for expected in ("account.created_by_admin", "account.status_changed", "account.password_reset", "account.role_changed", "account.permissions_changed", "auth.login"):
            self.assertIn(expected, actions)
        # Passwords must never appear in audit details.
        self.assertNotIn(temp_password, audit.text)
        self.assertNotIn("DoraStart123", audit.text)

    def test_07_csrf_logout_and_session_invalidation(self):
        client = self.register("csrf_user")
        good_csrf = client.csrf
        client.csrf = ""
        blocked = client.create_link(url="https://example.com")
        self.assertEqual(blocked.status, 403)
        self.assertEqual(blocked.json["code"], "CSRF_FAILED")
        client.csrf = "not-the-right-token"
        blocked_again = client.upload("x.txt", b"hello")
        self.assertEqual(blocked_again.status, 403)
        client.csrf = good_csrf
        self.assertEqual(client.create_link(url="https://example.com").status, 201)

        old_cookie = client.cookie
        logout = client.request("POST", "/api/auth/logout")
        self.assertEqual(logout.status, 200, logout.text)
        self.assertIn("Max-Age=0", logout.headers.get("set-cookie", ""))
        self.assertIsNone(client.cookie)
        replay = self.new_client()
        replay.cookie = old_cookie
        self.assertEqual(replay.request("GET", "/api/items").status, 401)
        self.assertEqual(client.request("GET", "/api/items").status, 401)

    def test_08_validation_and_filename_safety(self):
        client = self.register("validate_user")
        # Path traversal in multipart/query filename is neutralised.
        traversal = client.upload("../../evil<>.txt", b"safe file", tags="a,b")
        self.assertEqual(traversal.status, 201, traversal.text)
        item = traversal.json["item"]
        self.assertEqual(item["fileName"], "evil__.txt")
        self.assertEqual(item["title"], "evil__")
        self.assertEqual(item["tags"], ["a", "b"])
        stored = self.data_dir / "uploads" / str(client.request("GET", "/api/session").json["user"]["id"])
        files = list(stored.glob("*"))
        self.assertEqual(len(files), 1)
        self.assertEqual(files[0].suffix, ".txt")
        self.assertTrue(files[0].resolve().is_relative_to((self.data_dir / "uploads").resolve()))
        self.assertFalse((self.data_dir / "evil__.txt").exists())

        # URL schemes other than http(s) are rejected.
        for bad_url in ("javascript:alert(1)", "data:text/html,hi", "ftp://example.com/x", "file:///C:/Windows/win.ini", "https://user:pass@example.com", "not a url", ""):
            response = client.create_link(url=bad_url, title="bad")
            self.assertEqual(response.status, 400, bad_url)
        too_many_tags = client.create_link(url="https://example.com", tags=[f"t{i}" for i in range(9)])
        self.assertEqual(too_many_tags.status, 400)
        long_tag = client.create_link(url="https://example.com", tags=["x" * 25])
        self.assertEqual(long_tag.status, 400)
        long_title = client.create_link(url="https://example.com", title="x" * 121)
        self.assertEqual(long_title.status, 400)
        long_desc = client.create_link(url="https://example.com", description="x" * 801)
        self.assertEqual(long_desc.status, 400)
        empty_body = client.request("POST", "/api/items/link", body=b"", headers={"Content-Type": "application/json"})
        self.assertEqual(empty_body.status, 400)
        huge_json = client.request("POST", "/api/items/link", body=b"{" + b" " * (70 * 1024) + b"}", headers={"Content-Type": "application/json"})
        self.assertEqual(huge_json.status, 413)
        self.assertEqual(client.items(kind="nonsense").status, 400)
        self.assertEqual(client.items(sort="nonsense").status, 400)
        self.assertEqual(client.items(q="x" * 101).status, 400)
        self.assertEqual(client.request("PATCH", "/api/items/999999", json_body={"title": "x"}).status, 404)
        self.assertEqual(client.upload("empty.txt", b"").status, 400)
        self.assertEqual(client.upload("no-extension", b"data").status, 201)
        self.assertEqual(client.upload("weird.unknownext", b"data").status, 201)
        self.assertEqual(client.upload("evil.exe", b"MZ").status, 201)
        self.assertEqual(client.upload("evil.svg", b"<svg onload=alert(1)>").status, 201)
        svg = [it for it in client.items(kind="file", q="evil").json["items"] if it["fileName"] == "evil.svg"][0]
        self.assertFalse(svg["canInline"])
        self.assertEqual(client.request("GET", f"/api/items/{svg['id']}/media").status, 415)

        # Non-JSON and malformed JSON bodies are rejected cleanly.
        bad_json = client.request("POST", "/api/items/link", body=b"{oops", headers={"Content-Type": "application/json"})
        self.assertEqual(bad_json.status, 400)
        bad_type = client.request("POST", "/api/items/link", body=b"[]", headers={"Content-Type": "application/json"})
        self.assertEqual(bad_type.status, 400)

    def test_09_profile_and_password_change(self):
        client = self.register("eve", password="EveStart123", display_name="Eve")
        other = self.new_client()
        self.assertEqual(other.login("eve", "EveStart123").status, 200)

        renamed = client.request("PATCH", "/api/me", json_body={"displayName": "Eve 新名字"})
        self.assertEqual(renamed.status, 200, renamed.text)
        self.assertEqual(renamed.json["user"]["displayName"], "Eve 新名字")
        self.assertEqual(client.request("PATCH", "/api/me", json_body={"displayName": "Eve 新名字"}).status, 400)

        wrong = client.request("PATCH", "/api/me", json_body={"currentPassword": "nope", "newPassword": "EveNext123"})
        self.assertEqual(wrong.status, 400)
        self.assertEqual(wrong.json["code"], "WRONG_PASSWORD")
        weak = client.request("PATCH", "/api/me", json_body={"currentPassword": "EveStart123", "newPassword": "short"})
        self.assertEqual(weak.status, 400)
        same = client.request("PATCH", "/api/me", json_body={"currentPassword": "EveStart123", "newPassword": "EveStart123"})
        self.assertEqual(same.status, 400)
        changed = client.request("PATCH", "/api/me", json_body={"currentPassword": "EveStart123", "newPassword": "EveNext123"})
        self.assertEqual(changed.status, 200, changed.text)
        self.assertTrue(changed.json["passwordChanged"])
        # Current session survives; other sessions are revoked; old password fails.
        self.assertEqual(client.request("GET", "/api/items").status, 200)
        self.assertEqual(other.request("GET", "/api/items").status, 401)
        self.assertEqual(self.new_client().login("eve", "EveStart123").status, 401)
        self.assertEqual(self.new_client().login("eve", "EveNext123").status, 200)
        audit = self.admin().request("GET", "/api/admin/audit?action=account.password_changed")
        self.assertGreaterEqual(audit.json["total"], 1)
        self.assertNotIn("EveNext123", audit.text)
        self.assertNotIn("EveStart123", audit.text)

    def test_10_missing_lengths_and_oversize_uploads(self):
        client = self.register("large_user")
        # Declared oversized length is rejected before any bytes are read.
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        try:
            conn.putrequest("POST", "/api/items/upload?filename=huge.bin")
            conn.putheader("Content-Type", "application/octet-stream")
            conn.putheader("Content-Length", str(10 * 1024 * 1024))
            conn.putheader("X-CSRF-Token", client.csrf)
            conn.putheader("Cookie", f"{app.SESSION_COOKIE}={client.cookie}")
            conn.endheaders()
            response = conn.getresponse()
            body = response.read()
        finally:
            conn.close()
        self.assertEqual(response.status, 413)
        self.assertEqual(json.loads(body)["code"], "FILE_TOO_LARGE")

        # At exactly the configured limit (2 MB) upload still works.
        exact = client.upload("exact.bin", b"x" * (2 * 1024 * 1024))
        self.assertEqual(exact.status, 201, exact.text)
        self.assertEqual(exact.json["item"]["sizeBytes"], 2 * 1024 * 1024)


if __name__ == "__main__":
    unittest.main(verbosity=2)
