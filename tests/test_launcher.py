"""Runs the container's launcher with real servers and a pretend GitHub: updating, going back and starting again."""

import hashlib
import http.server
import importlib.util
import io
import json
import os
import re
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
import zipfile
from contextlib import closing
from pathlib import Path

from program import server
from tests.test_server import Client

ROOT = Path(__file__).resolve().parents[1]
PROGRAM = ("server.py", "agent_api.py", "panelbook.html", "app.js", "styles.css")
spec = importlib.util.spec_from_file_location("container_start", ROOT / "container" / "start.py")
start = importlib.util.module_from_spec(spec)
spec.loader.exec_module(start)
# Changes the database like a new version could, and then does not start.
BREAKS = """        initialize_database(db_path)
        with database(db_path) as broken:
            broken.execute("DELETE FROM homes")
        sys.exit(3)"""
HANGS = """        initialize_database(db_path)
        time.sleep(600)"""


class GitHub(http.server.ThreadingHTTPServer):
    """Lists releases and hands out their files."""

    def __init__(self):
        self.releases, self.files = [], {}
        super().__init__(("127.0.0.1", 0), Answer)
        self.url = "http://127.0.0.1:%d/" % self.server_address[1]
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def program(self, version, starts=None, launcher=1):
        files = {name: (ROOT / "program" / name).read_bytes() for name in PROGRAM}
        source = files["server.py"].decode().replace("\r\n", "\n")
        source = re.sub(r'^VERSION = ".*"', 'VERSION = "%s"' % version, source, flags=re.M)
        source = re.sub(r"^LAUNCHER = \d+", "LAUNCHER = %d" % launcher, source, flags=re.M)
        source = re.sub(r'^RELEASES_URL = ".*"', 'RELEASES_URL = "%sreleases"' % self.url, source, flags=re.M)
        source = re.sub(r'^RELEASE_FILES = ".*"', 'RELEASE_FILES = "%s"' % self.url, source, flags=re.M)
        if starts:
            assert source.count("        initialize_database(db_path)\n") == 1
            source = source.replace("        initialize_database(db_path)", starts)
        files["server.py"] = source.replace("\n", "\r\n").encode()  # Like the ZIP that GitHub makes on Windows.
        return files

    def publish(self, version, digest=None, **options):
        body = io.BytesIO()
        with zipfile.ZipFile(body, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("README-HOSTING.md", "Not needed.")
            for name, content in self.program(version, **options).items():
                archive.writestr("program/" + name, content)
        name = "Panelbook-Server-v%s.zip" % version
        self.files["/" + name] = body.getvalue()
        self.releases.insert(0, {"tag_name": "v" + version, "prerelease": "-" in version, "assets": [
            {"name": name, "browser_download_url": self.url + name,
             "digest": "sha256:" + (digest or hashlib.sha256(body.getvalue()).hexdigest())}]})


class Answer(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = json.dumps(self.server.releases).encode() if self.path == "/releases" else self.server.files.get(self.path)
        self.send_response(200 if body else 404)
        self.send_header("Content-Length", str(len(body or b"")))
        self.end_headers()
        self.wfile.write(body or b"")

    def log_message(self, *args):
        pass


class LauncherTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp(prefix="pblaunch"))
        self.addCleanup(shutil.rmtree, self.folder, True)
        self.github = GitHub()
        self.addCleanup(self.github.server_close)
        self.addCleanup(self.github.shutdown)
        with closing(socket.socket()) as free:
            free.bind(("127.0.0.1", 0))
            self.port = free.getsockname()[1]
        self.base = "http://127.0.0.1:%d" % self.port
        self.data = self.folder / "data"
        self.process = None
        self.addCleanup(self.stop)

    def image(self, version, ready=None, late=False):
        """Makes the folder that the image would have."""
        shutil.rmtree(self.folder / "app", ignore_errors=True)
        (self.folder / "app" / "program").mkdir(parents=True)
        source = (ROOT / "container" / "start.py").read_text("utf-8")
        if os.name == "nt":  # Windows takes two seconds to say that nothing listens yet.
            source = source.replace("timeout=3", "timeout=0.4")
        if ready:
            source = source.replace("READY_SECONDS = 90", "READY_SECONDS = %d" % ready)
        if late:  # The launcher notices only after a while that Panelbook answers.
            self.assertEqual(source.count("                        return True\n"), 1)
            source = source.replace("                        return True\n", "                        time.sleep(3)\n                        return True\n")
        (self.folder / "app" / "start.py").write_text(source, "utf-8")
        for name, content in self.github.program(version).items():
            (self.folder / "app" / "program" / name).write_bytes(content)

    def run_image(self, version, **environ):
        # "localhost" only stands for this computer when the server decides who may sign in without a password.
        log = open(self.folder / "log.txt", "a")
        self.addCleanup(log.close)
        code = "import sys,runpy;sys.argv=%r;runpy.run_path(sys.argv[0],run_name='__main__')" % (
            [str(self.folder / "app" / "start.py"), "--host", "0.0.0.0" if os.name != "nt" else "127.0.0.2", "--port", str(self.port), "--data-dir", str(self.data), "--no-browser"],)
        if os.name == "nt":
            self.base = "http://127.0.0.2:%d" % self.port
        self.process = subprocess.Popen([sys.executable, "-c", code], stdout=log, stderr=log,
                                        env={**os.environ, "PANELBOOK_UPDATE_CHECK": "on", "PYTHONUNBUFFERED": "1", **environ})
        self.wait_for(version)

    def log(self):
        return (self.folder / "log.txt").read_text()

    def wait_for(self, version, seconds=40):
        end, seen = time.monotonic() + seconds, None
        while time.monotonic() < end:
            try:
                with urllib.request.urlopen(self.base + "/api/status", timeout=0.4 if os.name == "nt" else 2) as response:
                    seen = json.load(response)["version"]
                if seen == version:
                    return
            except OSError:
                pass
            time.sleep(0.05)
        self.fail("%s did not answer, but %s.\n%s" % (version, seen, self.log()))

    def wait_state(self, check):
        end = time.monotonic() + 40
        while time.monotonic() < end:
            state = self.state()
            if check(state):
                return state
            time.sleep(0.05)
        self.fail("Unexpected state: %s\n%s" % (self.state(), self.log()))

    def state(self):
        return start.read_json(self.data / "app" / "state.json")

    def stop(self):
        if self.process is None or self.process.poll() is not None:
            return
        if os.name == "nt":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(self.process.pid)], capture_output=True)
        else:
            self.process.send_signal(signal.SIGTERM)
        self.process.wait(20)

    def owner(self):
        client = Client(self.base)
        code = re.findall(r"setup code: (\S+)", self.log())[-1]
        self.assertEqual(client.request("/api/setup", "POST", {"username": "owner", "password": "a long sample password", "setupToken": code})[0], 201)
        client.status()
        return client

    def homes(self):
        with closing(sqlite3.connect(self.data / "panelbook.sqlite3")) as db:
            return db.execute("SELECT COUNT(*) FROM homes").fetchone()[0]

    def test_updating_and_starting_again(self):
        self.image("1.0.0-beta.1")
        self.run_image("1.0.0-beta.1")
        owner = self.owner()
        self.github.publish("1.0.0-beta.2")
        self.github.publish("1.0.0-alpha.3")
        answer = owner.request("/api/update/notice")[1]
        self.assertEqual((answer["release"]["version"], answer["self"]["channel"], answer["self"]["channels"]), ("1.0.0-beta.2", "beta", ["stable", "beta"]))
        self.assertNotIn("file", answer["release"])
        self.assertEqual(owner.request("/api/update/install", "POST", {"version": "1.0.0-beta.2"}), (200, {"ok": True}))
        self.wait_for("1.0.0-beta.2")
        state = self.wait_state(lambda state: state.get("ran") == "1.0.0-beta.2")
        self.assertEqual((state["current"], state["trying"], state["failed"]), ("1.0.0-beta.2", None, None))
        self.assertEqual(owner.status()[1]["user"]["username"], "owner")
        self.assertEqual(len(list((self.data / "backups").glob("before-1.0.0-beta.2-*.sqlite3"))), 1)
        # A container that starts again keeps the newer version. A newer image takes over from it.
        self.stop()
        self.run_image("1.0.0-beta.2")
        self.stop()
        self.image("1.0.0")
        self.run_image("1.0.0")
        self.wait_state(lambda state: state.get("ran") == "1.0.0")
        self.assertFalse((self.data / "app" / "1.0.0-beta.2").exists())
        self.assertEqual(self.homes(), 1)

    def test_updating_right_after_the_start(self):
        self.image("1.0.0", late=True)
        self.run_image("1.0.0")
        owner = self.owner()
        self.github.publish("1.0.1")
        self.assertEqual(owner.request("/api/update/install", "POST", {"version": "1.0.1"})[0], 200)
        self.wait_for("1.0.1")
        self.assertNotIn("damaged", self.log())

    def test_damaged_files_and_updating_switched_off(self):
        self.image("1.0.0")
        self.run_image("1.0.0")
        owner = self.owner()
        self.github.publish("1.0.1")
        self.assertEqual(owner.request("/api/update/install", "POST", {"version": "1.0.1"})[0], 200)
        self.wait_for("1.0.1")
        self.wait_state(lambda state: state.get("ran") == "1.0.1")
        self.stop()
        self.run_image("1.0.0", PANELBOOK_SELF_UPDATE="off")
        self.assertIsNone(owner.request("/api/update/notice")[1]["self"])
        self.stop()
        self.run_image("1.0.1")
        self.stop()
        with open(self.data / "app" / "1.0.1" / "program" / "app.js", "a") as file:
            file.write("!")
        self.run_image("1.0.0")
        self.assertEqual(self.homes(), 1)

    def test_a_version_that_does_not_start(self):
        self.image("1.0.0", ready=4)
        self.run_image("1.0.0")
        owner = self.owner()
        for version, options, reason in (("1.0.1", {"starts": BREAKS}, "code 3"), ("1.0.2", {"starts": HANGS}, "did not answer")):
            with self.subTest(version=version):
                self.github.publish(version, **options)
                self.assertEqual(owner.request("/api/update/notice/now")[1]["release"]["version"] if version == "1.0.1" else version, version)
                if version == "1.0.2":  # Answers from GitHub are kept for a while, so start again to ask anew.
                    self.stop()
                    self.run_image("1.0.0")
                    owner.status()
                self.assertEqual(owner.request("/api/update/install", "POST", {"version": version})[0], 200)
                state = self.wait_state(lambda state: (state.get("failed") or {}).get("version") == version)
                self.assertIn(reason, state["failed"]["reason"])
                self.wait_for("1.0.0")
                self.assertEqual(self.homes(), 1)
                self.assertEqual(owner.status()[1]["user"]["username"], "owner")
                self.assertEqual(owner.request("/api/update/notice")[1]["self"]["failed"]["version"], version)
        self.stop()
        self.run_image("1.0.0")

    def test_downloads_that_are_not_used(self):
        self.image("1.0.0")
        self.run_image("1.0.0")
        owner = self.owner()
        self.github.publish("1.0.1", digest="0" * 64)
        code, answer = owner.request("/api/update/install", "POST", {"version": "1.0.1"})
        self.assertEqual((code, "checksum" in answer["error"]), (502, True))
        self.assertEqual(owner.request("/api/update/install", "POST", {"version": "1.0.9"})[0], 409)
        self.stop()
        self.github.publish("1.0.2", launcher=2)
        self.run_image("1.0.0")
        owner.status()
        code, answer = owner.request("/api/update/install", "POST", {"version": "1.0.2"})
        self.assertEqual((code, "new container image" in answer["error"]), (502, True))
        self.assertEqual([path.name for path in (self.data / "app").iterdir() if path.is_dir()], [])
        self.wait_for("1.0.0")

    @unittest.skipIf(os.name == "nt", "Windows has no such signal")
    def test_stopping_the_container(self):
        self.image("1.0.0")
        self.run_image("1.0.0")
        began = time.monotonic()
        self.stop()
        self.assertLess(time.monotonic() - began, 5)
        self.assertEqual(self.process.returncode, 143)
        with self.assertRaises(OSError):
            urllib.request.urlopen(self.base, timeout=2)

    def test_versions_sort_the_same_in_both_places(self):
        rising = ["0.5.0.11", "0.6.0-beta.9", "0.6.0-beta.20", "0.6.0-beta.21", "0.6.0-alpha.22", "0.6.0-beta.22", "0.6.0-alpha.23", "0.6.0", "0.6.0.1", "1.0.0-alpha.1", "1.0.0"]
        for order in (start.order, server.release_order):
            self.assertEqual(sorted(reversed(rising), key=order), rising)
            for wrong in ("", "nonsense", "1.0", "1.0.0-beta", "1.0.0-beta.1/..", "../1.0.0"):
                self.assertIsNone(order(wrong))
        self.assertEqual((start.LAUNCHER, start.RESTART), (server.LAUNCHER, server.RESTART))


if __name__ == "__main__":
    unittest.main()
