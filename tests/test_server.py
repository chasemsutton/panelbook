import http.client
import copy
import http.cookiejar
import io
import json
import os
import sqlite3
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from program.server import PanelbookServer, available_release, has_news, initialize_database, reset_password, version_tuple


class Client:
    def __init__(self, base):
        self.base = base
        self.cookies = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cookies))
        self.csrf = None

    def request(self, path, method="GET", body=None):
        headers = {}
        data = None
        if method != "GET":
            headers["Origin"] = self.base
            headers["Content-Type"] = "application/json"
            if self.csrf:
                headers["X-Panelbook-CSRF"] = self.csrf
            data = json.dumps(body or {}).encode()
        request = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
        try:
            with self.opener.open(request) as response:
                return response.status, json.load(response)
        except urllib.error.HTTPError as error:
            return error.code, json.load(error)

    def status(self):
        code, result = self.request("/api/status")
        self.csrf = result.get("csrf")
        return code, result


class ServerTests(unittest.TestCase):
    def test_update_uses_single_portable_asset(self):
        releases = [
            {"tag_name": "v0.5.0.9", "assets": [{"name": "Panelbook-Server-v0.5.0.9.zip", "digest": "sha256:" + "a" * 64}]},
            {"tag_name": "v0.5.0.8", "assets": [{"name": "Panelbook-Portable-v0.5.0.8.zip", "digest": "sha256:" + "b" * 64,
                                                  "browser_download_url": "https://example.test/release.zip"}]},
        ]
        with patch("program.server.VERSION", "0.5.0.7"), \
             patch("program.server.urllib.request.urlopen", return_value=io.BytesIO(json.dumps(releases).encode())):
            release = available_release()
        self.assertEqual(release["version"], "v0.5.0.8")
        self.assertEqual(release["digest"], "b" * 64)
        self.assertLess(version_tuple("v0.5.0"), version_tuple("v0.5.0.1"))
        self.assertLess(version_tuple("v0.5.0.99"), version_tuple("v0.5.1"))

    def test_beta_update_can_find_final_release_without_offering_prereleases(self):
        releases = [
            {"tag_name": "v0.6.1-beta.1", "prerelease": True, "assets": []},
            {"tag_name": "v0.6.0", "assets": [{"name": "Panelbook-Portable-v0.6.0.zip",
                "digest": "sha256:" + "a" * 64, "browser_download_url": "https://example.test/final.zip"}]},
        ]
        for current, expected in (("0.6.0-beta.1", "v0.6.0"), ("0.6.0", None)):
            with self.subTest(current=current), patch("program.server.VERSION", current), \
                 patch("program.server.urllib.request.urlopen", return_value=io.BytesIO(json.dumps(releases).encode())):
                release = available_release()
                self.assertEqual(release["version"] if release else None, expected)

    def test_administrators_hear_about_new_versions(self):
        import program.server as module
        owner = self.setup_owner()
        _, friend = self.add_user(owner, "friend")
        releases = [{"tag_name": "v0.6.0-beta.9", "prerelease": True}, {"tag_name": "v0.6.0-beta.10", "prerelease": True},
                    {"tag_name": "v0.7.0", "draft": True}, {"tag_name": "nonsense"}, {"tag_name": "v0.5.0.11"}]
        with patch.object(module, "VERSION", "0.6.0-beta.9"), patch.object(module, "fetch_releases", return_value=releases) as fetch:
            # This server only answers its own computer, which updates another way.
            self.assertEqual(owner.request("/api/update/notice"), (200, {"checked": False, "release": None}))
            self.server.local_mode = False
            self.assertEqual(friend.request("/api/update/notice")[0], 403)
            self.assertEqual(fetch.call_count, 0)
            for _ in range(3):
                code, answer = owner.request("/api/update/notice")
            self.assertEqual((code, answer["checked"], answer["release"]["version"], answer["release"]["beta"]), (200, True, "0.6.0-beta.10", True))
            self.assertTrue(answer["release"]["notes"].endswith("/releases/tag/v0.6.0-beta.10"))
            owner.request("/api/update/notice/fresh")
            self.assertEqual(fetch.call_count, 1)
            # Opening the settings later asks again. If GitHub doesn't answer, the last answer stays.
            self.server.update_state["at"] -= 3600
            fetch.side_effect = OSError("offline")
            code, answer = owner.request("/api/update/notice/fresh")
            self.assertEqual((code, answer["checked"], answer["release"]["version"], fetch.call_count), (200, False, "0.6.0-beta.10", 2))
            owner.request("/api/update/notice/fresh")
            self.assertEqual(fetch.call_count, 2)
            self.server.update_checks = False
            self.assertEqual(owner.request("/api/update/notice/fresh")[1], {"checked": False, "release": None})
        for current, tags, expected in (("0.6.0", ["v0.6.1-beta.1"], None), ("0.6.0", ["v0.6.1", "v0.6.0"], "0.6.1"),
                                        ("0.6.0-beta.12", ["v0.6.0", "v0.6.0-beta.13"], "0.6.0"), ("0.6.0-beta.12", ["v0.6.0-beta.12", "v0.5.0.11"], None)):
            with self.subTest(current=current), patch.object(module, "VERSION", current), \
                 patch.object(module, "fetch_releases", return_value=[{"tag_name": tag, "prerelease": "-" in tag} for tag in tags]):
                found = module.newer_release()
                self.assertEqual(found and found["version"], expected)

    @unittest.skipUnless(os.name == "nt", "Windows process flags are required")
    def test_channels_and_updating_by_itself(self):
        import program.server as module
        owner = self.setup_owner()
        _, friend = self.add_user(owner, "friend")
        users = {user["username"]: user["id"] for user in owner.request("/api/users")[1]["users"]}
        releases = [{"tag_name": tag, "prerelease": "-" in tag, "assets": [{"name": "Panelbook-Server-%s.zip" % tag, "digest": "sha256:" + "a" * 64,
                     "browser_download_url": module.RELEASE_FILES + tag}]} for tag in ("v0.6.0-alpha.24", "v0.6.0-beta.23", "v0.5.1")]
        with patch.object(module, "VERSION", "0.6.0-beta.21"), patch.object(module, "fetch_releases", return_value=releases) as fetch, \
             patch.dict(module.os.environ, {"PANELBOOK_ALPHA_CHANNEL": ""}), patch.object(module, "download_release") as download, \
             patch.object(self.server, "restart") as restart:
            self.server.local_mode = False
            # Without the launcher of the container there is nothing to choose.
            self.assertIsNone(owner.request("/api/update/notice")[1]["self"])
            self.assertEqual(owner.request("/api/admin/updates", "POST", {"channel": "stable"})[0], 409)
            self.server.launcher = 1
            answer = owner.request("/api/update/notice")[1]
            self.assertEqual(answer["self"], {"channel": "beta", "automatic": True, "channels": ["stable", "beta"], "failed": None, "ahead": False})
            self.assertEqual(answer["release"]["version"], "0.6.0-beta.23")
            code, answer = owner.request("/api/admin/updates", "POST", {"channel": "stable"})
            self.assertEqual((code, answer["release"], answer["self"]["channel"], answer["self"]["ahead"]), (200, None, "stable", True))
            for wrong in ({"channel": "alpha"}, {"channel": "nightly"}, {"channel": ["beta"]}, {"automatic": "yes"}):
                self.assertEqual(owner.request("/api/admin/updates", "POST", wrong)[0], 400, wrong)
            with patch.dict(module.os.environ, {"PANELBOOK_ALPHA_CHANNEL": "on"}):
                answer = owner.request("/api/admin/updates", "POST", {"channel": "alpha"})[1]
                self.assertEqual((answer["release"]["version"], answer["self"]["automatic"], answer["self"]["channels"]), ("0.6.0-alpha.24", True, ["stable", "beta", "alpha"]))
            # When alphas are no longer offered here, the server is back on the channel of its version.
            self.assertEqual(owner.request("/api/update/notice")[1]["release"]["version"], "0.6.0-beta.23")
            self.assertEqual(fetch.call_count, 1)
            # Any administrator can install an update, but only the super admin chooses the channel.
            self.assertEqual(friend.request("/api/update/install", "POST", {"version": "0.6.0-beta.23"})[0], 403)
            self.assertEqual(owner.request("/api/users/%d/admin" % users["friend"], "POST", {"isAdmin": True})[0], 200)
            self.assertEqual(friend.request("/api/admin/updates", "POST", {"channel": "beta"})[0], 403)
            self.assertEqual(friend.request("/api/update/install", "POST", {"version": "0.6.0-alpha.24"})[0], 409)
            self.assertEqual(download.call_count, 0)
            # By itself only when nobody used it for a while. An open page that asks for news is not use.
            self.assertIsNone(self.server.update_when_quiet())
            self.server.last_used -= module.UPDATE_QUIET + 1
            owner.request("/api/revisions")
            owner.request("/api/update/notice")
            store = self.server.update_store
            store.mkdir()
            (store / "state.json").write_text(json.dumps({"failed": {"version": "0.6.0-beta.23", "at": 5, "reason": "it ended"}}))
            self.assertIsNone(self.server.update_when_quiet())  # It was tried and did not start.
            self.assertEqual(owner.request("/api/update/notice")[1]["self"]["failed"], {"version": "0.6.0-beta.23", "at": 5})
            (store / "state.json").unlink()
            download.side_effect = OSError("offline")
            self.assertIsNone(self.server.update_when_quiet())
            download.side_effect = None
            self.assertIsNone(self.server.update_when_quiet())  # Not again right away.
            self.assertEqual((download.call_count, restart.call_count), (1, 0))
            self.server.update_retry = 0
            for automatic, expected in ((False, None), (True, "0.6.0-beta.23")):
                used = self.server.last_used
                owner.request("/api/admin/updates", "POST", {"automatic": automatic})
                self.server.last_used = used
                self.assertEqual(self.server.update_when_quiet(), expected)
            self.assertEqual((download.call_count, restart.call_count, json.loads((store / "next.json").read_text())), (2, 1, {"version": "0.6.0-beta.23"}))
            self.assertEqual(friend.request("/api/update/install", "POST", {"version": "0.6.0-beta.23"})[0], 409)
            self.server.install_lock.release()
            self.assertEqual(friend.request("/api/update/install", "POST", {"version": "0.6.0-beta.23"})[0], 200)
            self.assertLess(time.monotonic() - self.server.last_used, 60)

    def test_update_endpoint_starts_hidden_helper(self):
        local = Client(self.base)
        local.status()
        code, _ = local.request("/api/setup/local", "POST", {})
        self.assertEqual(code, 201)
        local.status()
        release = {"version": "v0.5.0.2", "url": "https://example.test/release.zip", "digest": "a" * 64}
        with patch("program.server.available_release", return_value=release), \
             patch("program.server.subprocess.Popen") as popen, \
             patch("program.server.sys.frozen", True, create=True), \
             patch.object(self.server, "shutdown"):
            code, _ = local.request("/api/update/install", "POST", {"version": "v0.5.0.2"})
        self.assertEqual(code, 200)
        command = popen.call_args.args[0]
        self.assertEqual(command[:5], ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
        self.assertEqual(popen.call_args.kwargs["creationflags"],
                         subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP)
        self.assertEqual(popen.call_args.kwargs["env"]["PYINSTALLER_RESET_ENVIRONMENT"], "1")

    def test_page_icons_load_without_signing_in(self):
        with urllib.request.urlopen(self.base + "/") as response:
            page = response.read().decode()
        for path, size, linked in (("/icon.png", 64, True), ("/apple-touch-icon.png", 180, True), ("/favicon.ico", 64, False)):
            with urllib.request.urlopen(self.base + path) as response:
                body = response.read()
                self.assertEqual(response.headers["Content-Type"], "image/png")
            self.assertEqual((body[:8], int.from_bytes(body[16:20], "big")), (b"\x89PNG\r\n\x1a\n", size))
            self.assertEqual('href="%s"' % path[1:] in page, linked)

    def test_secure_host_requires_https_origin(self):
        self.server.secure_cookies = True
        browser = Client(self.base)
        code, _ = browser.request("/api/setup", "POST", {
            "username": "owner", "password": "a long sample password", "setupToken": self.server.setup_token
        })
        self.assertEqual(code, 403)
        request = urllib.request.Request(self.base + "/api/setup", method="POST",
                                         data=json.dumps({"username": "owner", "password": "a long sample password",
                                                          "setupToken": self.server.setup_token}).encode(),
                                         headers={"Origin": self.base.replace("http:", "https:"),
                                                  "Content-Type": "application/json"})
        with urllib.request.urlopen(request) as response:
            self.assertEqual(response.status, 201)
            self.assertIn("Secure", response.headers["Set-Cookie"])

    def test_hosted_http_accepts_same_origin_account_setup(self):
        self.server.local_mode = False
        browser = Client(self.base)
        code, _ = browser.request("/api/setup", "POST", {
            "username": "owner", "password": "a long sample password", "setupToken": self.server.setup_token
        })
        self.assertEqual(code, 201)
        code, status = browser.status()
        self.assertEqual(code, 200)
        self.assertFalse(status["localMode"])
        self.assertEqual(status["user"]["username"], "owner")
        self.assertTrue(status["user"]["isSuperAdmin"])

    def test_admin_roles_and_setup_codes(self):
        owner = Client(self.base)
        owner.status()
        code, _ = owner.request("/api/setup", "POST", {
            "username": "owner", "password": "a long sample password", "setupToken": self.server.setup_token
        })
        self.assertEqual(code, 201)
        _, owner_status = owner.status()
        self.assertTrue(owner_status["user"]["isSuperAdmin"])
        code, created = owner.request("/api/users", "POST", {"username": "admin", "password": "another long password"})
        self.assertEqual(code, 201)
        admin_id = created["user"]["id"]
        code, _ = owner.request(f"/api/users/{admin_id}/admin", "POST", {"isAdmin": True})
        self.assertEqual(code, 200)
        admin = Client(self.base)
        code, _ = admin.request("/api/login", "POST", {"username": "admin", "password": "another long password"})
        self.assertEqual(code, 200)
        admin.status()
        code, _ = admin.request(f"/api/users/{owner_status['user']['id']}", "DELETE", {})
        self.assertEqual(code, 403)
        code, _ = admin.request(f"/api/users/{owner_status['user']['id']}/admin", "POST", {"isAdmin": False})
        self.assertEqual(code, 403)
        code, _ = admin.request("/api/users", "POST", {"username": "member", "password": "a member password"})
        self.assertEqual(code, 201)
        code, one = admin.request("/api/setup-codes", "POST", {"unlimited": False})
        self.assertEqual(code, 201)
        with closing(sqlite3.connect(self.db)) as db:
            self.assertNotEqual(db.execute("SELECT code_hash FROM setup_codes WHERE id=?", (one["id"],)).fetchone()[0], one["code"])
        signup = Client(self.base)
        code, _ = signup.request("/api/register", "POST", {"username": "newuser", "password": "a new user password", "setupCode": one["code"]})
        self.assertEqual(code, 201)
        _, signup_status = signup.status()
        self.assertFalse(signup_status["user"]["isAdmin"])
        code, _ = signup.request("/api/users", "POST", {"username": "denied", "password": "a denied password"})
        self.assertEqual(code, 403)
        code, _ = signup.request("/api/setup-codes", "POST", {"unlimited": True})
        self.assertEqual(code, 403)
        code, _ = Client(self.base).request("/api/register", "POST", {"username": "second", "password": "a second password", "setupCode": one["code"]})
        self.assertEqual(code, 403)
        code, shared = owner.request("/api/setup-codes", "POST", {"unlimited": True})
        self.assertEqual(code, 201)
        for username in ("second", "third"):
            code, _ = Client(self.base).request("/api/register", "POST", {"username": username, "password": "a shared password", "setupCode": shared["code"]})
            self.assertEqual(code, 201)
        code, _ = admin.request(f"/api/setup-codes/{shared['id']}", "DELETE", {})
        self.assertEqual(code, 200)
        code, _ = Client(self.base).request("/api/register", "POST", {"username": "fourth", "password": "a shared password", "setupCode": shared["code"]})
        self.assertEqual(code, 403)
        code, _ = owner.request(f"/api/users/{admin_id}/admin", "POST", {"isAdmin": False})
        self.assertEqual(code, 200)
        code, _ = admin.request("/api/setup-codes", "POST", {"unlimited": True})
        self.assertEqual(code, 403)

    def test_registration_can_start_open_and_super_admin_can_require_codes(self):
        code, _ = Client(self.base).request("/api/register", "POST", {
            "username": "early", "password": "an early password"
        })
        self.assertEqual(code, 409)
        owner = Client(self.base)
        _, initial = owner.status()
        self.assertTrue(initial["requireSetupCode"])
        code, _ = owner.request("/api/setup", "POST", {
            "username": "owner", "password": "a long sample password", "setupToken": self.server.setup_token, "openRegistration": True
        })
        self.assertEqual(code, 201)
        _, initial = owner.status()
        self.assertFalse(initial["requireSetupCode"])
        open_signup = Client(self.base)
        code, _ = open_signup.request("/api/register", "POST", {
            "username": "openuser", "password": "an open user password"
        })
        self.assertEqual(code, 201)
        _, open_status = open_signup.status()
        self.assertFalse(open_status["user"]["isAdmin"])
        code, _ = open_signup.request("/api/admin/registration", "POST", {"requireSetupCode": True})
        self.assertEqual(code, 403)
        code, made = owner.request("/api/users", "POST", {"username": "admin", "password": "an admin password"})
        self.assertEqual(code, 201)
        code, _ = owner.request(f"/api/users/{made['user']['id']}/admin", "POST", {"isAdmin": True})
        self.assertEqual(code, 200)
        admin = Client(self.base)
        code, _ = admin.request("/api/login", "POST", {"username": "admin", "password": "an admin password"})
        self.assertEqual(code, 200)
        admin.status()
        code, _ = admin.request("/api/admin/registration", "POST", {"requireSetupCode": True})
        self.assertEqual(code, 403)
        code, _ = Client(self.base).request("/api/register", "POST", {
            "username": "badcode", "password": "a bad code password", "setupCode": "not-a-valid-code"
        })
        self.assertEqual(code, 403)
        code, setting = owner.request("/api/admin/registration", "POST", {"requireSetupCode": True})
        self.assertEqual(code, 200)
        self.assertTrue(setting["requireSetupCode"])
        _, public_status = Client(self.base).status()
        self.assertTrue(public_status["requireSetupCode"])
        code, _ = Client(self.base).request("/api/register", "POST", {
            "username": "blocked", "password": "a blocked password"
        })
        self.assertEqual(code, 403)
        code, issued = owner.request("/api/setup-codes", "POST", {"unlimited": False})
        self.assertEqual(code, 201)
        code, _ = Client(self.base).request("/api/register", "POST", {
            "username": "coded", "password": "a coded user password", "setupCode": issued["code"]
        })
        self.assertEqual(code, 201)
        code, _ = Client(self.base).request("/api/register", "POST", {
            "username": "reused", "password": "a reused password", "setupCode": issued["code"]
        })
        self.assertEqual(code, 403)
        code, _ = owner.request("/api/admin/registration", "POST", {"requireSetupCode": False})
        self.assertEqual(code, 200)
        code, _ = Client(self.base).request("/api/register", "POST", {
            "username": "openagain", "password": "another open password"
        })
        self.assertEqual(code, 201)

    def test_existing_database_promotes_original_admin(self):
        legacy = Path(self.temp.name) / "legacy.sqlite3"
        with closing(sqlite3.connect(legacy)) as db:
            db.execute("CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0)")
            db.execute("INSERT INTO users(username,password_hash,is_admin) VALUES('first','hash',1)")
            db.execute("INSERT INTO users(username,password_hash,is_admin) VALUES('second','hash',0)")
            db.commit()
        initialize_database(legacy)
        initialize_database(legacy)
        with closing(sqlite3.connect(legacy)) as db:
            rows = db.execute("SELECT username,is_admin,is_super_admin FROM users ORDER BY id").fetchall()
            required = db.execute("SELECT require_setup_code FROM registration_settings WHERE id=1").fetchone()[0]
        self.assertEqual(rows, [("first", 1, 1), ("second", 0, 0)])
        self.assertEqual(required, 0)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db = Path(self.temp.name) / "data" / "panelbook.sqlite3"
        initialize_database(self.db)
        self.server = PanelbookServer(("127.0.0.1", 0), self.db, local_mode=True)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = "http://127.0.0.1:%d" % self.server.server_address[1]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        self.temp.cleanup()

    def test_local_only_setup_reopen_and_convert(self):
        local = Client(self.base)
        _, initial = local.status()
        self.assertTrue(initial["canUseLocal"])
        request = urllib.request.Request(self.base + "/api/status", headers={"Host": "other.example"})
        with urllib.request.urlopen(request) as response:
            self.assertFalse(json.load(response)["canUseLocal"])
        code, _ = local.request("/api/setup/local", "POST", {})
        self.assertEqual(code, 201)
        _, local_status = local.status()
        self.assertTrue(local_status["user"]["isLocal"])
        self.assertTrue(local_status["user"]["isAdmin"])
        code, workspace = local.request("/api/workspace")
        self.assertEqual(code, 200)
        home = workspace["homes"][0]
        home["name"] = "Retained home"
        code, _ = local.request("/api/homes/%d" % home["id"], "PUT", home)
        self.assertEqual(code, 200)
        code, _ = local.request("/api/users", "POST", {"username": "guest", "password": "another long password"})
        self.assertEqual(code, 409)
        password_login = Client(self.base)
        code, _ = password_login.request("/api/login", "POST", {"username": "Local", "password": "any sample password"})
        self.assertEqual(code, 401)
        reopened = Client(self.base)
        _, reopened_status = reopened.status()
        self.assertTrue(reopened_status["user"]["isLocal"])
        code, _ = reopened.request("/api/workspace")
        self.assertEqual(code, 200)

        self.server.local_mode = False
        _, remote_status = reopened.status()
        self.assertIsNone(remote_status["user"])
        self.assertFalse(remote_status["canUseLocal"])
        code, _ = reopened.request("/api/workspace")
        self.assertEqual(code, 401)
        code, _ = local.request("/api/account/convert", "POST", {"username": "owner", "password": "a long sample password"})
        self.assertEqual(code, 401)
        self.server.local_mode = True

        local.status()
        code, _ = local.request("/api/account/convert", "POST", {"username": "owner", "password": "short"})
        self.assertEqual(code, 400)
        code, _ = local.request("/api/account/convert", "POST", {"username": "owner", "password": "a long sample password"})
        self.assertEqual(code, 200)
        _, converted = local.status()
        self.assertEqual(converted["user"]["username"], "owner")
        self.assertFalse(converted["user"]["isLocal"])
        _, stale = reopened.status()
        self.assertIsNone(stale["user"])
        code, _ = reopened.request("/api/login", "POST", {"username": "owner", "password": "a long sample password"})
        self.assertEqual(code, 200)
        reopened.status()
        code, converted_workspace = reopened.request("/api/workspace")
        self.assertEqual(code, 200)
        self.assertEqual(converted_workspace["homes"][0]["id"], home["id"])
        self.assertEqual(converted_workspace["homes"][0]["name"], "Retained home")
        code, _ = local.request("/api/users", "POST", {"username": "guest", "password": "another long password"})
        self.assertEqual(code, 201)

    def test_local_setup_requires_loopback_mode_and_existing_schema_migrates(self):
        self.server.local_mode = False
        remote = Client(self.base)
        _, status = remote.status()
        self.assertFalse(status["canUseLocal"])
        code, _ = remote.request("/api/setup/local", "POST", {})
        self.assertEqual(code, 403)
        old_db = Path(self.temp.name) / "old.sqlite3"
        with closing(sqlite3.connect(old_db)) as db:
            db.execute("CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0)")
            db.execute("INSERT INTO users(username,password_hash,is_admin) VALUES('existing','hash',1)")
            db.commit()
        initialize_database(old_db)
        with closing(sqlite3.connect(old_db)) as db:
            self.assertEqual(db.execute("SELECT is_local FROM users WHERE username='existing'").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT auto_close FROM users WHERE username='existing'").fetchone()[0], 0)

    def test_whats_new_shows_once_to_accounts_from_before_it(self):
        def seen(version, before):
            with patch("program.server.VERSION", version):
                return has_news(before)
        self.assertEqual([seen("0.6.0", old) for old in ("", "0.5.0.11", "0.6.0-beta.3")], [False] * 3)
        self.assertEqual([seen("1.0.0", old) for old in ("", "0.5.0.11", "0.6.0-beta.3", "1.0.0")], [True, True, True, False])
        self.assertEqual([seen("1.4.0-beta.2", old) for old in ("", "0.6.0", "1.0.0-beta.1", "1.3.0")], [True, True, False, False])

        owner = Client(self.base)
        owner.status()
        self.assertEqual(owner.request("/api/account/news", "POST")[0], 401)
        with patch("program.server.VERSION", "1.0.0"):
            self.assertEqual(owner.request("/api/setup/local", "POST", {})[0], 201)
            self.assertFalse(owner.status()[1]["news"], "a new account has nothing to catch up on")
            # The same account, but made by an older version, which didn't keep this.
            with closing(sqlite3.connect(self.db)) as db:
                db.execute("ALTER TABLE users DROP COLUMN seen_version")
                db.commit()
            initialize_database(self.db)
            again = Client(self.base)
            self.assertTrue(again.status()[1]["news"])
            self.assertTrue(again.status()[1]["news"], "looking doesn't count as seen")
            self.assertEqual(again.request("/api/account/news", "POST")[0], 200)
            self.assertFalse(again.status()[1]["news"])
            self.assertFalse(owner.status()[1]["news"], "on every device")

    def test_auto_close_waits_for_all_local_tabs_and_reload(self):
        local = Client(self.base)
        local.status()
        code, _ = local.request("/api/setup/local", "POST", {})
        self.assertEqual(code, 201)
        _, status = local.status()
        self.assertTrue(status["autoClose"])
        self.server.presence_grace = 2
        self.server.presence_lease = 5
        restarted = PanelbookServer(("127.0.0.1", 0), self.db, local_mode=True)
        self.assertTrue(restarted.auto_close_enabled)
        restarted.server_close()
        tab_a, tab_b, tab_c = "a" * 24, "b" * 24, "c" * 24
        for tab in (tab_a, tab_b):
            code, _ = local.request("/api/local/presence", "POST", {"tabId": tab, "active": True})
            self.assertEqual(code, 200)
        code, _ = local.request("/api/local/presence", "POST", {"tabId": tab_a, "active": False})
        self.assertEqual(code, 200)
        time.sleep(1.2)
        self.assertTrue(self.thread.is_alive())
        # A page reload closes the old tab before the replacement registers.
        code, _ = local.request("/api/local/presence", "POST", {"tabId": tab_b, "active": False})
        self.assertEqual(code, 200)
        time.sleep(1.5)
        self.assertTrue(self.thread.is_alive())
        code, _ = local.request("/api/local/presence", "POST", {"tabId": tab_c, "active": True})
        self.assertEqual(code, 200)
        time.sleep(2.2)
        self.assertTrue(self.thread.is_alive())
        code, _ = local.request("/api/local/presence", "POST", {"tabId": tab_c, "active": False})
        self.assertEqual(code, 200)
        self.thread.join(timeout=5)
        self.assertFalse(self.thread.is_alive())

    def test_existing_local_workspace_uses_new_default_once(self):
        old_db = Path(self.temp.name) / "local-050.sqlite3"
        initialize_database(old_db)
        with closing(sqlite3.connect(old_db)) as db:
            db.execute("INSERT INTO users(username,password_hash,is_admin,is_local,auto_close) VALUES('Local','',1,1,0)")
            db.execute("PRAGMA user_version=0")
            db.commit()
        initialize_database(old_db)
        with closing(sqlite3.connect(old_db)) as db:
            self.assertEqual(db.execute("SELECT auto_close FROM users WHERE is_local=1").fetchone()[0], 1)
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 1)
            db.execute("UPDATE users SET auto_close=0 WHERE is_local=1")
            db.commit()
        initialize_database(old_db)
        with closing(sqlite3.connect(old_db)) as db:
            self.assertEqual(db.execute("SELECT auto_close FROM users WHERE is_local=1").fetchone()[0], 0)

    def test_auto_close_can_be_disabled(self):
        local = Client(self.base)
        local.status()
        code, _ = local.request("/api/setup/local", "POST", {})
        self.assertEqual(code, 201)
        local.status()
        self.server.presence_grace = 0.5
        tab = "a" * 24
        self.assertTrue(local.status()[1]["autoClose"])
        local.request("/api/local/presence", "POST", {"tabId": tab, "active": True})
        code, result = local.request("/api/local/auto-close", "POST", {"enabled": False})
        self.assertEqual(code, 200)
        self.assertFalse(result["autoClose"])
        local.request("/api/local/presence", "POST", {"tabId": tab, "active": False})
        time.sleep(1.2)
        self.assertTrue(self.thread.is_alive())
        _, status = local.status()
        self.assertFalse(status["autoClose"])
        with closing(sqlite3.connect(self.db)) as db:
            self.assertEqual(db.execute("SELECT auto_close FROM users WHERE is_local=1").fetchone()[0], 0)

    def test_auto_close_requires_local_identity(self):
        owner = Client(self.base)
        owner.status()
        code, _ = owner.request("/api/setup", "POST", {
            "username": "owner", "password": "a long sample password", "setupToken": self.server.setup_token
        })
        self.assertEqual(code, 201)
        owner.status()
        code, _ = owner.request("/api/local/auto-close", "POST", {"enabled": True})
        self.assertEqual(code, 403)
        code, _ = owner.request("/api/local/presence", "POST", {"tabId": "a" * 24, "active": True})
        self.assertEqual(code, 403)

    def test_setup_sharing_conflict_and_legacy_import(self):
        owner = Client(self.base)
        code, status = owner.status()
        self.assertEqual(code, 200)
        self.assertTrue(status["needsSetup"])
        code, _ = owner.request("/api/setup", "POST", {
            "username": "owner", "password": "a long sample password", "setupToken": self.server.setup_token
        })
        self.assertEqual(code, 201)
        _, status = owner.status()
        self.assertEqual(status["user"]["username"], "owner")
        code, workspace = owner.request("/api/workspace")
        self.assertEqual(code, 200)
        home = workspace["homes"][0]
        self.assertEqual(home["role"], "owner")
        home["name"] = "Shared house"
        code, saved = owner.request("/api/homes/%d" % home["id"], "PUT", home)
        self.assertEqual(code, 200)
        self.assertEqual(saved["revision"], 2)
        code, _ = owner.request("/api/homes/%d" % home["id"], "PUT", home)
        self.assertEqual(code, 409)

        code, created = owner.request("/api/users", "POST", {"username": "guest", "password": "another long password"})
        self.assertEqual(code, 201)
        guest_id = created["user"]["id"]
        # Someone new is added by their exact name, never by trying numbers.
        code, _ = owner.request("/api/homes/%d/members/%d" % (home["id"], guest_id), "PUT", {"role": "viewer"})
        self.assertEqual(code, 404)
        for body, expected in (({"username": "nobody", "role": "viewer"}, 404), ({"username": 5, "role": "viewer"}, 404), ({"username": "guest", "role": "owner"}, 400),
                               ({"username": "owner", "role": "viewer"}, 400), ({"username": " Guest ", "role": "viewer"}, 201)):
            code, _ = owner.request("/api/homes/%d/members" % home["id"], "POST", body)
            self.assertEqual(code, expected, body)
        guest = Client(self.base)
        code, _ = guest.request("/api/login", "POST", {"username": "guest", "password": "another long password"})
        self.assertEqual(code, 200)
        guest.status()
        code, guest_workspace = guest.request("/api/workspace")
        self.assertEqual(code, 200)
        shared = next(item for item in guest_workspace["homes"] if item["id"] == home["id"])
        self.assertEqual((shared["role"], shared["sharedBy"]), ("viewer", "owner"))
        self.assertNotIn("sharedBy", next(item for item in guest_workspace["homes"] if item["id"] != home["id"]))
        code, _ = guest.request("/api/homes/%d/members" % home["id"], "POST", {"username": "guest", "role": "editor"})
        self.assertEqual(code, 403)
        code, _ = guest.request("/api/users")
        self.assertEqual(code, 403)
        code, _ = guest.request("/api/homes/%d" % home["id"], "PUT", shared)
        self.assertEqual(code, 403)
        code, _ = owner.request("/api/homes/%d/members/%d" % (home["id"], guest_id), "PUT", {"role": "editor"})
        self.assertEqual(code, 200)
        shared["name"] = "Edited by guest"
        code, _ = guest.request("/api/homes/%d" % home["id"], "PUT", shared)
        self.assertEqual(code, 200)
        code, _ = guest.request("/api/homes/%d/members/%d" % (home["id"], guest_id), "PUT", {"role": "viewer"})
        self.assertEqual(code, 403)
        code, _ = owner.request("/api/homes/%d/members/%d" % (home["id"], guest_id), "DELETE", {})
        self.assertEqual(code, 200)
        code, guest_workspace = guest.request("/api/workspace")
        self.assertEqual(code, 200)
        self.assertNotIn(home["id"], [item["id"] for item in guest_workspace["homes"]])

        legacy = {"version": 4, "scope": "home", "home": {
            "id": 1, "name": "Imported 0.1.4 home", "panels": [{
                "id": 1, "name": "Main", "kind": "main", "parentPanelId": None,
                "parentCircuitId": None, "spaces": 24, "types": {}, "circuits": [],
                "nextCircuitId": 1, "points": [], "nextPointId": 1
            }]
        }}
        code, result = owner.request("/api/import", "POST", legacy)
        self.assertEqual(code, 201)
        self.assertEqual(result["homes"][0]["name"], "Imported 0.1.4 home")
        code, workspace = owner.request("/api/workspace")
        self.assertEqual(code, 200)
        self.assertEqual(len(workspace["homes"]), 2)
        self.assertEqual(workspace["homes"][0]["name"], "Edited by guest")
        code, result = owner.request("/api/import", "POST", {"version": 4, "scope": "everything", "workbook": {
            "version": 4, "homes": [legacy["home"]], "nextHomeId": 2, "nextPanelId": 2,
            "selectedHomeId": 1, "selectedPanelId": 1
        }})
        self.assertEqual(code, 201)
        self.assertEqual(len(result["homes"]), 1)
        code, _ = owner.request("/api/account/password", "POST", {
            "currentPassword": "a long sample password", "newPassword": "a newer sample password"
        })
        self.assertEqual(code, 200)
        old_login = Client(self.base)
        code, _ = old_login.request("/api/login", "POST", {"username": "owner", "password": "a long sample password"})
        self.assertEqual(code, 401)
        code, _ = old_login.request("/api/login", "POST", {"username": "owner", "password": "a newer sample password"})
        self.assertEqual(code, 200)
        code, _ = owner.request("/data/panelbook.sqlite3")
        self.assertEqual(code, 404)

    def home_of(self, client):
        return client.request("/api/workspace")[1]["homes"][0]

    def test_new_servers_need_a_code_and_older_ones_keep_their_choice(self):
        self.setup_owner()
        self.assertTrue(Client(self.base).status()[1]["requireSetupCode"])
        code, _ = Client(self.base).request("/api/register", "POST", {"username": "stranger", "password": "a stranger password"})
        self.assertEqual(code, 403)

    def test_signing_in_lasts_while_panelbook_is_used(self):
        owner = self.setup_owner()

        def expires(change=None):
            with closing(sqlite3.connect(self.db)) as db:
                if change is not None:
                    db.execute("UPDATE sessions SET expires_at=?", (int(time.time()) + change,))
                    db.commit()
                return db.execute("SELECT expires_at FROM sessions").fetchone()[0] - time.time()
        day = 86400
        self.assertGreater(expires(), 29 * day)
        # Used again after a while: another full stretch, in the browser's cookie too.
        expires(2 * day)
        owner.cookies.clear_expired_cookies()
        before = next(iter(owner.cookies)).expires
        next(iter(owner.cookies)).expires = before - 28 * day
        self.assertEqual(owner.request("/api/revisions")[0], 200)
        self.assertGreater(expires(), 29 * day)
        self.assertGreaterEqual(next(iter(owner.cookies)).expires, before - 5)
        # Not on every request, and never after it ran out.
        expires(30 * day - 60)
        owner.request("/api/revisions")
        self.assertLess(expires(), 30 * day - 30)
        expires(-5)
        self.assertEqual(owner.request("/api/revisions")[0], 401)

    def test_an_older_page_is_told_to_reload_before_it_saves(self):
        from program.server import VERSION
        owner = self.setup_owner()
        home = self.home_of(owner)
        self.assertEqual(owner.request("/api/revisions")[1], {"homes": {str(home["id"]): 1}, "version": VERSION})
        for version, expected in (("0.0.1", 412), (VERSION, 200)):
            request = urllib.request.Request(self.base + "/api/homes/%d" % home["id"], method="PUT", data=json.dumps(home).encode(), headers={
                "Origin": self.base, "Content-Type": "application/json", "X-Panelbook-CSRF": owner.csrf, "X-Panelbook-Version": version})
            try:
                with owner.opener.open(request) as response:
                    code = response.status
            except urllib.error.HTTPError as error:
                code = error.code
            self.assertEqual(code, expected)

    def test_copies_are_kept_daily_and_before_a_panel_is_deleted(self):
        owner = self.setup_owner()
        home = self.home_of(owner)
        path = "/api/homes/%d" % home["id"]

        def save(change):
            change(home)
            code, saved = owner.request(path, "PUT", home)
            self.assertEqual(code, 200, saved)
            home["revision"] = saved["revision"]
            return [backup["label"] for backup in owner.request(path + "/backups")[1]["backups"]]
        self.assertEqual(save(lambda h: None), [])
        self.assertEqual(save(lambda h: h.update(name="One")), ["Daily copy"])
        self.assertEqual(save(lambda h: h.update(name="Two")), ["Daily copy"])
        garage = dict(copy.deepcopy(home["panels"][0]), id=home["panels"][0]["id"] + 1, name="Garage")
        self.assertEqual(save(lambda h: h["panels"].append(garage)), ["Daily copy"])
        self.assertEqual(save(lambda h: h["panels"].pop()), ["Before deleting Garage", "Daily copy"])
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("UPDATE home_backups SET created_at=created_at-90000")
            db.commit()
        self.assertEqual(save(lambda h: h.update(name="Next day"))[0], "Daily copy")
        backup = next(b for b in owner.request(path + "/backups")[1]["backups"] if b["label"] == "Before deleting Garage")
        self.assertEqual(owner.request(path + "/restore", "POST", {"backupId": backup["id"]})[0], 200)
        self.assertEqual([p["name"] for p in self.home_of(owner)["panels"]][-1], "Garage")

    def test_daily_copies_and_others_are_kept_apart(self):
        from program.server import database, keep_backup
        owner = self.setup_owner()
        home = self.home_of(owner)["id"]
        with database(self.db) as db:
            for n in range(20):
                keep_backup(db, home, "Daily copy")
                keep_backup(db, home, "Before changes by agent %d" % n)
            labels = [row["label"] for row in db.execute("SELECT label FROM home_backups ORDER BY id")]
        self.assertEqual((labels.count("Daily copy"), len(labels)), (14, 24))
        self.assertIn("Before changes by agent 19", labels)

    def test_wire_metal_and_dismissed_warnings_are_checked(self):
        owner = self.setup_owner()
        home = self.home_of(owner)
        panel = home["panels"][0]
        panel["ratings"], panel["nextCircuitId"], panel["spaces"] = {"1": 60}, 2, 60
        circuit = {"id": 1, "name": "Shed", "assignment": "1", "voltage": 120, "amps": 60, "gauge": "6", "metal": "aluminum", "labelMode": "circuits",
                   "wireOk": {"amps": 60, "gauge": "6", "metal": "aluminum", "at": "2026-01-02T03:04:05.006Z", "by": "owner"}}
        panel["circuits"] = [circuit]
        path = "/api/homes/%d" % home["id"]
        self.assertEqual(owner.request(path, "PUT", home)[0], 200)
        home = self.home_of(owner)
        saved = home["panels"][0]["circuits"][0]
        self.assertEqual((saved["metal"], saved["wireOk"]), ("aluminum", circuit["wireOk"]))
        for change in ({"metal": "gold"}, {"gauge": "14"}, {"gauge": "5"}, {"wireOk": {}}, {"wireOk": "yes"}, {"wireOk": {**circuit["wireOk"], "amps": "60"}},
                       {"wireOk": {**circuit["wireOk"], "at": "now"}}, {"wireOk": {**circuit["wireOk"], "by": "x" * 200}}):
            wrong = copy.deepcopy(home)
            wrong["panels"][0]["circuits"][0].update(change)
            self.assertEqual(owner.request(path, "PUT", wrong)[0], 400, change)
        for spaces, expected in ((86, 400), (3, 400), (0, 400), (84, 200)):
            sized = copy.deepcopy(home)
            sized["panels"][0]["spaces"] = spaces
            self.assertEqual(owner.request(path, "PUT", sized)[0], expected, spaces)

    def test_accounts_have_limits_but_administrators_do_not(self):
        import program.server as module
        owner = self.setup_owner()
        _, guest = self.add_user(owner, "guest")
        home = self.home_of(guest)
        path = "/api/homes/%d" % home["id"]
        with patch.object(module, "MAX_HOMES", 2):
            self.assertEqual(guest.request("/api/homes", "POST", {"name": "Second"})[0], 201)
            self.assertEqual(guest.request("/api/homes", "POST", {"name": "Third"})[0], 413)
            for name in ("Second", "Third"):
                self.assertEqual(owner.request("/api/homes", "POST", {"name": name})[0], 201)
        with patch.object(module, "MAX_ACCOUNT", 100):
            home["name"] = "A much longer name than before"
            self.assertEqual(guest.request(path, "PUT", home)[0], 413)
            home["name"] = "H"
            self.assertEqual(guest.request(path, "PUT", home)[0], 200)

    def test_sign_ups_and_sign_ins_are_slowed_down_per_visitor(self):
        import program.server as module
        self.server.secure_cookies = True
        hashes = patch.object(module, "password_hash", lambda password, salt=None: "x"), patch.object(module, "password_matches", lambda password, stored: password == "right")

        def send(path, body, forwarded):
            request = urllib.request.Request(self.base + path, method="POST", data=json.dumps(body).encode(), headers={
                "Origin": self.base.replace("http:", "https:"), "Content-Type": "application/json", "X-Forwarded-For": forwarded})
            try:
                with urllib.request.urlopen(request) as response:
                    return response.status
            except urllib.error.HTTPError as error:
                return error.code
        with hashes[0], hashes[1]:
            self.assertEqual(send("/api/setup", {"username": "owner", "password": "a long sample password", "setupToken": self.server.setup_token, "openRegistration": True}, "8.8.8.8"), 201)
            codes = [send("/api/register", {"username": "user%d" % n, "password": "p"}, "1.2.3.4, 9.9.9.9") for n in range(11)]
            self.assertEqual(codes, [201] * 10 + [429])
            # Naming someone else first doesn't help, and another visitor isn't held up.
            self.assertEqual(send("/api/register", {"username": "again", "password": "p"}, "5.5.5.5, 9.9.9.9, 10.0.0.2"), 429)
            self.assertEqual(send("/api/register", {"username": "other", "password": "p"}, "7.7.7.7"), 201)
            codes = [send("/api/login", {"username": "owner", "password": "wrong"}, "9.9.9.9") for _ in range(9)]
            self.assertEqual(codes, [401] * 8 + [429])
            self.assertEqual(send("/api/login", {"username": "owner", "password": "right"}, "8.8.8.8"), 200)
            codes = {send("/api/login", {"username": "guess%d" % n, "password": "right"}, "9.9.9.9") for n in range(32)}
            self.assertEqual(codes, {401})
            self.assertEqual(send("/api/login", {"username": "guess", "password": "wrong"}, "9.9.9.9"), 429)
            # Behind Cloudflare it's the visitor that counts, whichever Cloudflare address passes them on.
            codes = [send("/api/login", {"username": "owner", "password": "wrong"}, "3.3.3.3, 4.4.4.4, 172.68.0.%d" % n) for n in range(9)]
            self.assertEqual(codes, [401] * 8 + [429])
            self.assertEqual(send("/api/login", {"username": "owner", "password": "right"}, "6.6.6.6, 172.68.0.1"), 200)
            # Anyone else can't pass someone on, and an IPv6 visitor can't keep changing address.
            self.assertEqual(send("/api/login", {"username": "owner", "password": "right"}, "6.6.6.6, 9.9.9.9"), 429)
            codes = [send("/api/login", {"username": "owner", "password": "wrong"}, "2001:4860::%d, 2606:4700::1" % n) for n in range(1, 10)]
            self.assertEqual(codes, [401] * 8 + [429])

    def setup_owner(self):
        owner = Client(self.base)
        code, _ = owner.request("/api/setup", "POST", {
            "username": "owner", "password": "a long sample password", "setupToken": self.server.setup_token
        })
        self.assertEqual(code, 201)
        owner.status()
        return owner

    def add_user(self, owner, username, password="another long password"):
        code, created = owner.request("/api/users", "POST", {"username": username, "password": password})
        self.assertEqual(code, 201)
        client = Client(self.base)
        code, _ = client.request("/api/login", "POST", {"username": username, "password": password})
        self.assertEqual(code, 200)
        client.status()
        return created["user"]["id"], client

    def test_saved_home_keeps_only_known_fields(self):
        owner = self.setup_owner()
        _, workspace = owner.request("/api/workspace")
        home = workspace["homes"][0]
        main = home["panels"][0]
        main["circuits"] = [{"id": 1, "name": "Feeder", "assignment": "1/3", "voltage": 240, "amps": 60,
                             "gauge": "6", "labelMode": "circuits", "junk": "x" * 1000}]
        main["nextCircuitId"] = 2
        main["points"] = [{"id": 1, "circuitId": 1, "name": "Range", "location": "", "extra": [1, 2, 3]}]
        main["nextPointId"] = 2
        main["unexpected"] = {"nested": True}
        home["panels"].append({"id": 77, "name": "Garage", "kind": "sub", "parentPanelId": main["id"],
                               "parentCircuitId": 99, "spaces": 12, "types": {}, "circuits": [],
                               "nextCircuitId": 1, "points": [], "nextPointId": 1})
        home["extra"] = "ignored"
        code, _ = owner.request("/api/homes/%d" % home["id"], "PUT", home)
        self.assertEqual(code, 200)
        _, workspace = owner.request("/api/workspace")
        saved = workspace["homes"][0]
        self.assertNotIn("extra", saved)
        self.assertNotIn("unexpected", saved["panels"][0])
        self.assertNotIn("junk", saved["panels"][0]["circuits"][0])
        self.assertNotIn("extra", saved["panels"][0]["points"][0])
        self.assertIsNone(saved["panels"][1]["parentCircuitId"])
        saved["panels"][0]["points"][0]["circuitId"] = True
        code, _ = owner.request("/api/homes/%d" % home["id"], "PUT", saved)
        self.assertEqual(code, 400)

    def documented_home(self, owner):
        _, workspace = owner.request("/api/workspace")
        home = workspace["homes"][0]
        panel = home["panels"][0]
        verification = {"status": "confirmed", "verifiedAt": "2026-10-01T12:30:00.000Z", "verifiedBy": "owner"}
        protection = {"type": "dual", "deviceKind": "custom", "devicePointId": None,
                      "device": "Kitchen breaker", "resetLocation": "Main panel, breaker 5"}
        panel["circuits"] = [{"id": 1, "name": "Kitchen", "assignment": "5", "voltage": 120, "amps": 20,
                              "gauge": "12", "labelMode": "circuits", "verification": dict(verification), "protection": protection}]
        panel["nextCircuitId"] = 2
        panel["points"] = [{"id": 1, "circuitId": 1, "name": "Counter outlet", "location": "Left of sink", "room": "Kitchen",
                            "verification": dict(verification), "protection": None},
                           {"id": 2, "circuitId": 1, "name": "Bathroom outlet", "location": "Bathroom",
                            "verification": {"status": "needs-recheck", "verifiedAt": verification["verifiedAt"], "verifiedBy": "owner"},
                            "protection": {"type": "gfci", "deviceKind": "custom", "devicePointId": None,
                                           "device": "Bathroom GFCI", "resetLocation": "Beside the mirror"}}]
        panel["nextPointId"] = 3
        return home

    def test_breaker_ratings_survive_save_and_import_and_override_legacy_amps(self):
        owner = self.setup_owner()
        home = self.documented_home(owner)
        panel = home["panels"][0]
        panel["types"] = {"1": "quad", "2": "tandem"}
        panel["ratings"] = {"1a": 20, "1b/3a": 50, "3b": 15, "2b": 30, "5": 15}
        url = f"/api/homes/{home['id']}"
        self.assertEqual(owner.request(url, "PUT", home)[0], 200)
        _, workspace = owner.request("/api/workspace")
        saved = workspace["homes"][0]
        stored = saved["panels"][0]
        self.assertEqual(stored["ratings"], panel["ratings"])
        self.assertEqual(stored["circuits"][0]["amps"], 15)
        code, result = owner.request("/api/import", "POST", {"version": 4, "scope": "home", "home": saved})
        self.assertEqual(code, 201)
        self.assertEqual(result["homes"][0]["panels"][0]["ratings"], panel["ratings"])
        for bad in [None, [], {"3": 10}, {"2a": True}, {"5": 401}, {"5": 0}, {"5": 10.5}, {"25": 15}]:
            stored["ratings"] = bad
            self.assertEqual(owner.request(url, "PUT", saved)[0], 400)

    def test_room_plans_and_outlet_positions_survive_save_import_and_older_tabs(self):
        owner = self.setup_owner()
        home = self.documented_home(owner)
        url = f"/api/homes/{home['id']}"
        room = {"id": 1, "name": "Kitchen", "walls": [{"id": 1, "x1": 0, "y1": 0, "x2": 144, "y2": 0}],
                "doors": [{"id": 1, "wall": 1, "at": 60, "width": 32, "flip": 1}, {"id": 2, "wall": 1, "at": 20, "width": 71, "flip": 0, "kind": "sliding"},
                          {"id": 3, "wall": 1, "at": 120, "width": 36, "flip": 0, "kind": "window"}],
                "counters": [{"id": 1, "x": 0, "y": 0, "w": 72, "h": 24}]}
        home["rooms"] = [{**room, "junk": True}]
        home["panels"][0]["points"][0]["spot"] = {"x": 24, "y": 0, "junk": 1}
        home["panels"][0]["points"][0].update({"height": 44, "box": {"id": 7, "place": 1, "junk": 1}})
        home["panels"][0]["points"][1].update({"spot": {"x": 1, "y": 1}, "box": {"id": 7, "place": 0}})
        self.assertEqual(owner.request(url, "PUT", home)[0], 200)
        saved = owner.request("/api/workspace")[1]["homes"][0]
        self.assertEqual(saved["rooms"], [room])
        first = saved["panels"][0]["points"][0]
        self.assertEqual((first["spot"], first["height"], first["box"]), ({"x": 24, "y": 0}, 44, {"id": 7, "place": 1}))
        self.assertNotIn("spot", saved["panels"][0]["points"][1], "an outlet without a room has no place on a plan")
        self.assertNotIn("box", saved["panels"][0]["points"][1], "and shares no box there")
        code, result = owner.request("/api/import", "POST", {"version": 4, "scope": "home", "home": saved})
        self.assertEqual(code, 201)
        self.assertEqual(result["homes"][0]["rooms"], [room])
        older = {key: value for key, value in saved.items() if key != "rooms"}
        self.assertEqual(owner.request(url, "PUT", older)[0], 200)
        saved = next(item for item in owner.request("/api/workspace")[1]["homes"] if item["id"] == home["id"])
        self.assertEqual(saved["rooms"], [room])
        wall = room["walls"][0]
        for bad in [None, {}, [None], [room, {**room, "id": 2, "name": " kitchen "}], [{**room, "name": " "}],
                    [{**room, "walls": [wall, wall]}], [{**room, "walls": [{**wall, "x1": 0.5}]}],
                    [{**room, "walls": [{**wall, "x2": 9999}]}], [{**room, "walls": []}],
                    [{**room, "doors": [{**room["doors"][0], "flip": True}]}], [{**room, "counters": None}]]:
            self.assertEqual(owner.request(url, "PUT", {**saved, "rooms": bad})[0], 400, bad)
        point = saved["panels"][0]["points"][1]
        point.update({"name": "", "kind": "switch", "number": 3})
        self.assertEqual(owner.request(url, "PUT", saved)[0], 200)
        saved = next(item for item in owner.request("/api/workspace")[1]["homes"] if item["id"] == home["id"])
        point = saved["panels"][0]["points"][1]
        self.assertEqual((point["name"], point["kind"], point["number"]), ("", "switch", 3))
        for key, bad in [("kind", "oven"), ("kind", 1), ("number", 0), ("number", True), ("number", 10000)]:
            keep = point[key]
            point[key] = bad
            self.assertEqual(owner.request(url, "PUT", saved)[0], 400, bad)
            point[key] = keep
        for key, bad in [("spot", {"x": 1}), ("spot", {"x": True, "y": 1}), ("spot", {"x": 1, "y": 2401}), ("spot", [1, 2]), ("height", 0), ("height", 241), ("height", True), ("height", "16"),
                         ("box", 7), ("box", {"id": 0, "place": 0}), ("box", {"id": 7}), ("box", {"id": 7, "place": 6}), ("box", {"id": 7, "place": -1})]:
            point = saved["panels"][0]["points"][0]
            keep = point[key]
            point[key] = bad
            self.assertEqual(owner.request(url, "PUT", saved)[0], 400, (key, bad))
            point[key] = keep

    def test_spare_breakers_and_blank_spaces_are_kept_and_checked(self):
        owner = self.setup_owner()
        home = self.documented_home(owner)
        url = f"/api/homes/{home['id']}"
        panel = home["panels"][0]
        used = next(c["assignment"] for c in panel["circuits"] if c["assignment"])
        panel["types"]["15"] = "tandem"
        # Marks on a breaker in use, on one that doesn't exist or for half a breaker mean nothing.
        panel["unused"] = {"15a": "spare", "15b": "blank", "17": "blank", used: "spare", "99": "spare", "15": "spare"}
        self.assertEqual(owner.request(url, "PUT", home)[0], 200)
        saved = owner.request("/api/workspace")[1]["homes"][0]
        self.assertEqual(saved["panels"][0]["unused"], {"15a": "spare", "17": "blank"})
        saved["panels"][0]["unused"] = {}
        self.assertEqual(owner.request(url, "PUT", saved)[0], 200)
        saved = owner.request("/api/workspace")[1]["homes"][0]
        self.assertNotIn("unused", saved["panels"][0])
        for bad in ([], {"17": "empty"}, {"17": 1}, "spare"):
            self.assertEqual(owner.request(url, "PUT", {**saved, "panels": [{**saved["panels"][0], "unused": bad}]})[0], 400)

    def test_circuit_colors_and_icons_are_kept_and_checked(self):
        owner = self.setup_owner()
        home = self.documented_home(owner)
        url = f"/api/homes/{home['id']}"
        circuit = home["panels"][0]["circuits"][0]
        circuit.update(color="teal", icon="bath")
        home["autoColors"] = True
        self.assertEqual(owner.request(url, "PUT", home)[0], 200)
        saved = owner.request("/api/workspace")[1]["homes"][0]
        self.assertEqual((saved["autoColors"], *(saved["panels"][0]["circuits"][0][key] for key in ("color", "icon"))), (True, "teal", "bath"))
        for change in ({"color": "beige"}, {"color": 1}, {"icon": "rocket"}, {"icon": ["bath"]}):
            bad = {**saved, "panels": [{**saved["panels"][0], "circuits": [{**saved["panels"][0]["circuits"][0], **change}]}]}
            self.assertEqual(owner.request(url, "PUT", bad)[0], 400)
        self.assertEqual(owner.request(url, "PUT", {**saved, "autoColors": "yes"})[0], 400)
        saved["autoColors"] = False
        self.assertEqual(owner.request(url, "PUT", saved)[0], 200)
        self.assertNotIn("autoColors", owner.request("/api/workspace")[1]["homes"][0])

    def test_switch_links_outlet_halves_and_heights_are_kept_and_checked(self):
        owner = self.setup_owner()
        home = self.documented_home(owner)
        url = f"/api/homes/{home['id']}"
        window = {"id": 1, "wall": 1, "at": 60, "width": 40, "flip": 0, "kind": "window", "top": 90, "bottom": 0}
        room = {"id": 1, "name": "Kitchen", "walls": [{"id": 1, "x1": 0, "y1": 0, "x2": 144, "y2": 0}, {"id": 2, "x1": 144, "y1": 0, "x2": 144, "y2": 60, "top": 42}],
                "doors": [window, {"id": 2, "wall": 1, "at": 120, "width": 32, "flip": 0, "top": 84}],
                "counters": [{"id": 1, "x": 0, "y": 0, "w": 72, "h": 24, "top": 40}], "ceiling": 108}
        home["rooms"] = [room]
        outlet, switch = home["panels"][0]["points"]
        switch.update({"kind": "switch", "link": 2 ** 40})
        outlet.update({"switches": [2 ** 40, 2 ** 40], "bottom": {"circuitId": None, "switches": [5], "junk": 1}})
        self.assertEqual(owner.request(url, "PUT", home)[0], 200)
        saved = owner.request("/api/workspace")[1]["homes"][0]
        outlet, switch = saved["panels"][0]["points"]
        self.assertEqual(saved["rooms"], [room])
        self.assertEqual((switch["link"], outlet["switches"], outlet["bottom"]), (2 ** 40, [2 ** 40], {"circuitId": None, "switches": [5]}))
        code, result = owner.request("/api/import", "POST", {"version": 4, "scope": "home", "home": saved})
        self.assertEqual((code, result["homes"][0]["rooms"], result["homes"][0]["panels"][0]["points"][0]["bottom"]), (201, [room], outlet["bottom"]))
        # A half on a circuit that is gone has no breaker. Without anything switched, nothing is kept.
        outlet.update({"switches": [], "bottom": {"circuitId": 99, "switches": []}})
        self.assertEqual(owner.request(url, "PUT", saved)[0], 200)
        saved = next(item for item in owner.request("/api/workspace")[1]["homes"] if item["id"] == home["id"])
        outlet = saved["panels"][0]["points"][0]
        self.assertEqual((outlet.get("switches"), outlet["bottom"]), (None, {"circuitId": None}))
        for key, bad in [("link", 0), ("link", "7"), ("link", True), ("switches", 7), ("switches", [0]), ("switches", ["7"]), ("switches", list(range(1, 14))),
                         ("bottom", 7), ("bottom", {"circuitId": "1"}), ("bottom", {"circuitId": 1, "switches": [None]})]:
            self.assertEqual(owner.request(url, "PUT", {**saved, "panels": [{**saved["panels"][0], "points": [{**outlet, key: bad}]}]})[0], 400, (key, bad))
        for bad in [{"ceiling": 0}, {"ceiling": 241}, {"ceiling": 96.5}, {"ceiling": True}, {"doors": [{**window, "bottom": -1}]}, {"doors": [{**window, "top": "90"}]}, {"counters": [{**room["counters"][0], "top": 0}]},
                    {"walls": [{**room["walls"][0], "top": 0}]}, {"walls": [{**room["walls"][0], "top": 42.5}]}]:
            self.assertEqual(owner.request(url, "PUT", {**saved, "rooms": [{**room, **bad}]})[0], 400, bad)

    def test_floors_keep_placements_and_drop_matches_whose_walls_are_gone(self):
        owner = self.setup_owner()
        home = self.documented_home(owner)
        url = f"/api/homes/{home['id']}"
        wall = {"id": 1, "x1": 0, "y1": 0, "x2": 144, "y2": 0}
        plan = {"doors": [], "counters": []}
        home["rooms"] = [{**plan, "id": 1, "name": "Kitchen", "walls": [wall, {**wall, "id": 2, "y2": 90}]},
                         {**plan, "id": 2, "name": "Hall", "walls": [wall]}]
        join = {"id": 1, "kind": "wall", "a": 1, "aw": 1, "ae": 0, "b": 2, "bw": 1, "be": 0}
        corner = {**join, "id": 2, "kind": "corner", "aw": 2, "be": 1}
        place = {"room": 1, "x": 0, "y": -40, "turn": 0}
        floor = {"id": 1, "name": "1st floor", "rooms": [place, {**place, "room": 2, "turn": 2}], "joins": [join, corner]}
        home["floors"] = [{**floor, "junk": 1}, {"id": 2, "name": "2nd floor", "rooms": [], "joins": []}]
        self.assertEqual(owner.request(url, "PUT", home)[0], 200)
        saved = owner.request("/api/workspace")[1]["homes"][0]
        self.assertEqual(saved["floors"], [floor, home["floors"][1]])
        code, result = owner.request("/api/import", "POST", {"version": 4, "scope": "home", "home": saved})
        self.assertEqual(code, 201)
        self.assertEqual(result["homes"][0]["floors"], saved["floors"])
        older = {key: value for key, value in saved.items() if key not in ("rooms", "floors")}
        self.assertEqual(owner.request(url, "PUT", older)[0], 200)
        again = lambda: next(item for item in owner.request("/api/workspace")[1]["homes"] if item["id"] == home["id"])
        saved = again()
        self.assertEqual(saved["floors"][0], floor)
        for bad in [None, [None], [floor, floor], [{**floor, "name": " "}], [{**floor, "rooms": [{**place, "turn": 4}]}],
                    [{**floor, "rooms": [{**place, "x": 0.5}]}], [{**floor, "joins": [{**join, "kind": "other"}]}],
                    [{**floor, "joins": [{**join, "ae": True}]}], [{**floor, "joins": [join, join]}], [{**floor, "joins": None}]]:
            self.assertEqual(owner.request(url, "PUT", {**saved, "floors": bad})[0], 400, bad)
        saved["rooms"][0]["walls"].pop()
        self.assertEqual(owner.request(url, "PUT", saved)[0], 200)
        saved = again()
        self.assertEqual(saved["floors"][0]["joins"], [join])
        saved["rooms"].pop()
        self.assertEqual(owner.request(url, "PUT", saved)[0], 200)
        self.assertEqual(again()["floors"][0], {**floor, "rooms": [place], "joins": []})

    def test_circuit_documentation_save_reload_import_and_viewer(self):
        owner = self.setup_owner()
        home = self.documented_home(owner)
        code, _ = owner.request(f"/api/homes/{home['id']}", "PUT", home)
        self.assertEqual(code, 200)
        _, workspace = owner.request("/api/workspace")
        saved = workspace["homes"][0]
        self.assertEqual(saved["panels"], home["panels"])
        code, imported = owner.request("/api/import", "POST", {"version": 4, "scope": "home", "home": saved})
        self.assertEqual(code, 201)
        # Imported panels receive fresh IDs; circuit and point documentation stays intact.
        imported_panel = imported["homes"][0]["panels"][0]
        self.assertEqual(imported_panel["circuits"], home["panels"][0]["circuits"])
        self.assertEqual(imported_panel["points"], home["panels"][0]["points"])
        viewer_id, viewer = self.add_user(owner, "viewer")
        code, _ = owner.request(f"/api/homes/{home['id']}/members", "POST", {"username": "viewer", "role": "viewer"})
        self.assertEqual(code, 201)
        _, workspace = viewer.request("/api/workspace")
        shared = next(item for item in workspace["homes"] if item["id"] == home["id"])
        self.assertEqual(shared["panels"], home["panels"])
        shared["panels"][0]["circuits"][0]["protection"]["resetLocation"] = "Changed by viewer"
        code, _ = viewer.request(f"/api/homes/{home['id']}", "PUT", shared)
        self.assertEqual(code, 403)

    def test_invalid_circuit_documentation_is_rejected_without_saving(self):
        owner = self.setup_owner()
        home = self.documented_home(owner)
        invalid_records = [
            ("points", "room", None),
            ("points", "room", ["Kitchen"]),
            ("points", "room", "a" * 81),
            ("circuits", "verification", None),
            ("circuits", "verification", {"status": "confirmed"}),
            ("circuits", "verification", {"status": "unknown"}),
            ("points", "verification", {"status": "confirmed", "verifiedAt": "2026-02-30T12:30:00.000Z", "verifiedBy": "owner"}),
            ("points", "verification", {"status": "needs-recheck", "verifiedAt": "", "verifiedBy": "owner"}),
            ("circuits", "protection", None),
            ("circuits", "protection", {"type": "invalid"}),
            ("points", "protection", {"type": "gfci", "device": "x" * 161}),
            ("points", "protection", {"type": "gfci", "resetLocation": "x" * 501}),
            ("points", "protection", []),
        ]
        for table, field, value in invalid_records:
            with self.subTest(table=table, field=field, value=value):
                invalid = copy.deepcopy(home)
                invalid["panels"][0][table][0][field] = value
                code, _ = owner.request(f"/api/homes/{home['id']}", "PUT", invalid)
                self.assertEqual(code, 400)
        for table, field, value in [("points", "circuitId", None), ("circuits", "assignment", "")]:
            invalid = copy.deepcopy(home)
            invalid["panels"][0][table][0][field] = value
            code, _ = owner.request(f"/api/homes/{home['id']}", "PUT", invalid)
            self.assertEqual(code, 400)
        _, workspace = owner.request("/api/workspace")
        self.assertEqual(workspace["homes"][0]["panels"][0]["circuits"], [])

    def test_legacy_records_default_to_unverified_and_unknown_protection(self):
        owner = self.setup_owner()
        home = self.documented_home(owner)
        for record in home["panels"][0]["circuits"] + home["panels"][0]["points"]:
            record.pop("verification")
            record.pop("protection")
        code, imported = owner.request("/api/import", "POST", {"version": 4, "scope": "home", "home": home})
        self.assertEqual(code, 201)
        panel = imported["homes"][0]["panels"][0]
        for record in panel["circuits"] + panel["points"]:
            self.assertEqual(record["verification"], {"status": "unverified", "verifiedAt": "", "verifiedBy": ""})
        self.assertEqual(panel["circuits"][0]["protection"], {"type": "unknown", "deviceKind": "custom",
                                                           "devicePointId": None, "device": "", "resetLocation": ""})
        self.assertIsNone(panel["points"][0]["protection"])

    def test_protective_device_selections_survive_save_reload_and_import(self):
        owner = self.setup_owner()
        home = self.documented_home(owner)
        panel = home["panels"][0]
        panel["circuits"][0]["protection"].update(deviceKind="point", devicePointId=2, device="", resetLocation="")
        panel["points"][0]["protection"] = {"type": "afci", "deviceKind": "breaker", "devicePointId": None,
                                            "device": "", "resetLocation": ""}
        panel["points"][1]["protection"].update(deviceKind="point", devicePointId=2)
        code, _ = owner.request(f"/api/homes/{home['id']}", "PUT", home)
        self.assertEqual(code, 200)
        _, workspace = owner.request("/api/workspace")
        self.assertEqual(workspace["homes"][0]["panels"], home["panels"])
        code, imported = owner.request("/api/import", "POST", {"version": 4, "scope": "home", "home": home})
        self.assertEqual(code, 201)
        imported_panel = imported["homes"][0]["panels"][0]
        self.assertNotEqual(imported_panel["id"], panel["id"])
        self.assertEqual(imported_panel["circuits"], panel["circuits"])
        self.assertEqual(imported_panel["points"], panel["points"])

    def test_invalid_protective_device_references_are_rejected_atomically(self):
        owner = self.setup_owner()
        home = self.documented_home(owner)
        panel = home["panels"][0]
        panel["circuits"].append({**copy.deepcopy(panel["circuits"][0]), "id": 2, "assignment": "6"})
        panel["nextCircuitId"] = 3
        panel["points"][1]["circuitId"] = 2
        code, _ = owner.request(f"/api/homes/{home['id']}", "PUT", home)
        self.assertEqual(code, 200)
        records = [{"deviceKind": "bad"}, {"deviceKind": ["point"]},
                   {"deviceKind": "point", "devicePointId": True},
                   {"deviceKind": "point", "devicePointId": 0},
                   {"deviceKind": "point", "devicePointId": 1.5},
                   {"deviceKind": "breaker", "devicePointId": 1},
                   {"deviceKind": "point", "devicePointId": 999},
                   {"deviceKind": "point", "devicePointId": 2}]
        for table in ("circuits", "points"):
            for record in records:
                with self.subTest(table=table, record=record):
                    invalid = copy.deepcopy(home)
                    invalid["panels"][0][table][0]["protection"] = {"type": "gfci", **record}
                    code, _ = owner.request(f"/api/homes/{home['id']}", "PUT", invalid)
                    self.assertEqual(code, 400)
                    code, _ = owner.request("/api/import", "POST", {"version": 4, "scope": "home", "home": invalid})
                    self.assertEqual(code, 400)
        invalid = copy.deepcopy(home)
        invalid["panels"][0]["points"][0].update(circuitId=None, verification={"status": "unverified"},
            protection={"type": "gfci", "deviceKind": "breaker"})
        code, _ = owner.request(f"/api/homes/{home['id']}", "PUT", invalid)
        self.assertEqual(code, 400)
        _, workspace = owner.request("/api/workspace")
        self.assertEqual(len(workspace["homes"]), 1)
        self.assertEqual(workspace["homes"][0]["panels"], home["panels"])

    def test_legacy_protective_device_text_is_preserved_as_custom(self):
        owner = self.setup_owner()
        home = self.documented_home(owner)
        for record in home["panels"][0]["circuits"] + home["panels"][0]["points"]:
            if record["protection"]:
                record["protection"].pop("deviceKind")
                record["protection"].pop("devicePointId")
        code, imported = owner.request("/api/import", "POST", {"version": 4, "scope": "home", "home": home})
        self.assertEqual(code, 201)
        panel = imported["homes"][0]["panels"][0]
        self.assertEqual(panel["circuits"][0]["protection"]["device"], "Kitchen breaker")
        self.assertEqual(panel["points"][1]["protection"]["resetLocation"], "Beside the mirror")
        for record in [panel["circuits"][0], panel["points"][1]]:
            self.assertEqual(record["protection"]["deviceKind"], "custom")
            self.assertIsNone(record["protection"]["devicePointId"])

    def test_admin_resets_passwords_and_deletes_users(self):
        owner = self.setup_owner()
        guest_id, guest = self.add_user(owner, "guest")
        code, _ = guest.request("/api/users/%d/password" % guest_id, "POST", {"password": "a guest chosen password"})
        self.assertEqual(code, 403)
        _, owner_status = owner.status()
        code, _ = owner.request("/api/users/%d/password" % owner_status["user"]["id"], "POST", {"password": "a replacement password"})
        self.assertEqual(code, 400)
        code, _ = owner.request("/api/users/%d/password" % guest_id, "POST", {"password": "a reset guest password"})
        self.assertEqual(code, 200)
        code, _ = guest.request("/api/workspace")
        self.assertEqual(code, 401)
        guest = Client(self.base)
        code, _ = guest.request("/api/login", "POST", {"username": "guest", "password": "a reset guest password"})
        self.assertEqual(code, 200)
        guest.status()
        _, guest_workspace = guest.request("/api/workspace")
        guest_home = guest_workspace["homes"][0]
        code, _ = guest.request("/api/users/%d" % guest_id, "DELETE", {})
        self.assertEqual(code, 403)
        code, _ = owner.request("/api/users/%d" % guest_id, "DELETE", {})
        self.assertEqual(code, 200)
        code, _ = guest.request("/api/workspace")
        self.assertEqual(code, 401)
        _, workspace = owner.request("/api/workspace")
        moved = next(item for item in workspace["homes"] if item["id"] == guest_home["id"])
        self.assertEqual(moved["role"], "owner")
        _, users = owner.request("/api/users")
        self.assertEqual([user["username"] for user in users["users"]], ["owner"])

    def test_delete_and_leave_homes(self):
        owner = self.setup_owner()
        _, workspace = owner.request("/api/workspace")
        first = workspace["homes"][0]
        code, _ = owner.request("/api/homes/%d" % first["id"], "DELETE", {})
        self.assertEqual(code, 409)
        code, created = owner.request("/api/homes", "POST", {"name": "Cabin"})
        self.assertEqual(code, 201)
        cabin = created["home"]
        guest_id, guest = self.add_user(owner, "guest")
        code, _ = owner.request("/api/homes/%d/members" % cabin["id"], "POST", {"username": "guest", "role": "editor"})
        self.assertEqual(code, 201)
        code, _ = guest.request("/api/homes/%d" % cabin["id"], "DELETE", {})
        self.assertEqual(code, 403)
        code, _ = guest.request("/api/homes/%d/members/%d" % (cabin["id"], guest_id), "DELETE", {})
        self.assertEqual(code, 200)
        _, guest_workspace = guest.request("/api/workspace")
        self.assertNotIn(cabin["id"], [item["id"] for item in guest_workspace["homes"]])
        guest_home = guest_workspace["homes"][0]
        code, _ = guest.request("/api/homes/%d/members/%d" % (guest_home["id"], guest_id), "DELETE", {})
        self.assertEqual(code, 403)

        # A shared home can be the member's last home when its owner deletes it.
        code, _ = owner.request("/api/homes/%d/members" % cabin["id"], "POST", {"username": "guest", "role": "viewer"})
        self.assertEqual(code, 201)
        code, _ = guest.request("/api/homes/%d" % guest_home["id"], "DELETE", {})
        self.assertEqual(code, 200)
        code, _ = owner.request("/api/homes/%d" % cabin["id"], "DELETE", {})
        self.assertEqual(code, 200)
        code, guest_workspace = guest.request("/api/workspace")
        self.assertEqual(code, 200)
        self.assertEqual(len(guest_workspace["homes"]), 1)
        self.assertEqual(guest_workspace["homes"][0]["role"], "owner")
        _, workspace = owner.request("/api/workspace")
        self.assertEqual([item["id"] for item in workspace["homes"]], [first["id"]])

    def test_large_bodies_need_a_session(self):
        port = self.server.server_address[1]
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        connection.request("POST", "/api/login", body=b"{" + b" " * (70 * 1024) + b"}",
                           headers={"Origin": self.base, "Content-Type": "application/json"})
        self.assertEqual(connection.getresponse().status, 413)
        connection.close()
        # The server answers before the claimed 10 MB body is sent.
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        connection.putrequest("POST", "/api/homes")
        connection.putheader("Origin", self.base)
        connection.putheader("Content-Type", "application/json")
        connection.putheader("Content-Length", str(10 * 1024 * 1024))
        connection.endheaders()
        self.assertEqual(connection.getresponse().status, 401)
        connection.close()

    def test_expired_sessions_are_removed(self):
        self.setup_owner()
        with closing(sqlite3.connect(self.db)) as db, db:
            user_id = db.execute("SELECT id FROM users").fetchone()[0]
            db.execute("INSERT INTO sessions(token_hash,csrf,user_id,expires_at) VALUES('old','csrf',?,1)", (user_id,))
        client = Client(self.base)
        code, _ = client.request("/api/login", "POST", {"username": "owner", "password": "a long sample password"})
        self.assertEqual(code, 200)
        with closing(sqlite3.connect(self.db)) as db:
            self.assertIsNone(db.execute("SELECT 1 FROM sessions WHERE token_hash='old'").fetchone())

    def test_console_password_reset(self):
        owner = self.setup_owner()
        with patch("sys.stdin", io.StringIO("a console reset password\n")), patch("sys.stdout", io.StringIO()):
            reset_password(self.db, "OWNER")
        code, _ = owner.request("/api/workspace")
        self.assertEqual(code, 401)
        client = Client(self.base)
        code, _ = client.request("/api/login", "POST", {"username": "owner", "password": "a console reset password"})
        self.assertEqual(code, 200)
        with patch("sys.stdin", io.StringIO("short\n")), self.assertRaises(SystemExit):
            reset_password(self.db, "owner")
        with self.assertRaises(SystemExit):
            reset_password(self.db, "nobody")


if __name__ == "__main__":
    unittest.main()
