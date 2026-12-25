"""Starts Panelbook in its container, and moves it to a newer version that it downloaded.

The image holds one version of Panelbook. The server can save a newer one in the data folder, under app/, and
then ends with exit code 75. This script copies the database, starts the new version and waits until it answers.
If it does not, the copy is put back and the version from before starts again. It only uses the standard library
and it stays small, because it is the one part that Panelbook cannot update itself.
"""

import hashlib
import json
import os
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import time
import urllib.request
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

# What this script offers to the server. A version that needs more says so, and then only a new image will do.
LAUNCHER = 1
RESTART = 75
IMAGE = Path(__file__).resolve().parent / "program"
READY_SECONDS = 90
TRIES = 3
KEPT_COPIES = 3
KINDS = {"alpha": 0, "beta": 1}
VERSION_NAME = re.compile(r"(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(?:-([a-z]+)\.(\d+))?")


def order(version):
    """Sorts versions like release_order in program/server.py does: 1.0.0-alpha.4, 1.0.0-beta.4, 1.0.0-alpha.5, 1.0.0."""
    match = VERSION_NAME.fullmatch(version or "")
    if not match:
        return None
    number = tuple(int(part or 0) for part in match.groups()[:4])
    return number, (0, int(match[6]), KINDS.get(match[5], 0)) if match[5] else (1, 0, 0)


def version_in(program):
    try:
        match = re.search(r'^VERSION = "([^"]+)"', (program / "server.py").read_text("utf-8"), re.M)
    except OSError:
        return None
    return match[1] if match and order(match[1]) else None


def write_json(path, value):
    draft = path.with_name(path.name + ".new")
    with open(draft, "w", encoding="utf-8") as file:
        json.dump(value, file)
        file.flush()
        os.fsync(file.fileno())
    os.replace(draft, path)


def read_json(path):
    try:
        value = json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def say(text):
    print("[start] " + text, flush=True)


class Launcher:
    def __init__(self, arguments, image=IMAGE, environ=os.environ):
        self.arguments = arguments
        self.image = image
        self.environ = environ
        host = self.argument("--host", "127.0.0.1")
        host = {"0.0.0.0": "127.0.0.1", "::": "[::1]", "": "127.0.0.1"}.get(host, host)
        self.address = "http://%s:%s/api/status" % (host, self.argument("--port", "8765"))
        self.data = Path(self.argument("--data-dir", str(image.parent / "data")))
        self.database = self.data / "panelbook.sqlite3"
        self.store = self.data / "app"
        self.copies = self.data / "backups"
        self.child = None
        self.stopping = False
        self.state = {}

    def argument(self, name, default):
        for index, value in enumerate(self.arguments):
            if value == name and index + 1 < len(self.arguments):
                return self.arguments[index + 1]
            if value.startswith(name + "="):
                return value.partition("=")[2]
        return default

    # What is stored

    def save(self, **changes):
        # Kept in memory too, so a full disk can't stop Panelbook from starting or make it try the same thing forever.
        self.state.update(changes)
        try:
            write_json(self.store / "state.json", self.state)
        except OSError as error:
            say("Could not save what runs here: %s" % error)

    def program(self, version):
        """The folder of a downloaded version, if everything in it is as it was downloaded."""
        if not order(version):
            return None
        folder = self.store / version
        files = read_json(folder / "files.json")
        try:
            intact = "program/server.py" in files and all(
                hashlib.sha256((folder / name).read_bytes()).hexdigest() == digest for name, digest in files.items())
        except OSError:
            intact = False
        return folder / "program" if intact and version_in(folder / "program") == version else None

    def copy_database(self, version):
        """Keeps the database as it was before a version first ran. Returns the name of the copy."""
        if not self.database.is_file():
            return None
        self.copies.mkdir(exist_ok=True)
        name = "before-%s-%s.sqlite3" % (version, datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ"))
        draft = self.copies / (name + ".new")
        draft.unlink(missing_ok=True)
        with closing(sqlite3.connect(self.database)) as source, closing(sqlite3.connect(draft)) as target:
            source.backup(target)
        os.replace(draft, self.copies / name)
        kept = sorted(self.copies.glob("before-*.sqlite3"), key=lambda path: path.stat().st_mtime, reverse=True)
        for old in kept[KEPT_COPIES:]:
            old.unlink(missing_ok=True)
        say("Copied the database to %s." % (self.copies / name))
        return name

    def put_back(self, name):
        source = self.copies / name if name else None
        if source is None or not source.is_file():
            return
        draft = self.database.with_name(self.database.name + ".new")
        shutil.copyfile(source, draft)
        for ending in ("-wal", "-shm"):
            self.database.with_name(self.database.name + ending).unlink(missing_ok=True)
        os.replace(draft, self.database)
        say("Put the database back from %s." % source)

    def tidy(self):
        """Removes downloaded versions that are no longer used, and downloads that never finished.
        Only while Panelbook isn't running, because it can be downloading the next version."""
        keep = {self.state.get("current"), self.state.get("trying")}
        try:
            folders = list(self.store.iterdir())
        except OSError:
            return
        for folder in folders:
            if folder.is_dir() and folder.name not in keep and (order(folder.name) or folder.name.startswith(".new-")):
                shutil.rmtree(folder, ignore_errors=True)

    # Running a version

    def stop(self, signum, frame):
        self.stopping = True
        if self.child and self.child.poll() is None:
            self.child.terminate()

    def start(self, program, self_update):
        environ = dict(self.environ)
        environ.pop("PANELBOOK_LAUNCHER", None)
        if self_update:
            environ["PANELBOOK_LAUNCHER"] = str(LAUNCHER)
        self.child = subprocess.Popen([sys.executable, str(program / "server.py"), *self.arguments], cwd=program.parent, env=environ)
        if self.stopping:
            self.child.terminate()

    def answers(self, version):
        """Waits until the server that was just started answers as the version it should be."""
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        end = time.monotonic() + READY_SECONDS
        while time.monotonic() < end and self.child.poll() is None and not self.stopping:
            try:
                with opener.open(self.address, timeout=3) as response:
                    if json.load(response).get("version") == version:
                        return True
            except (OSError, ValueError, AttributeError):
                pass
            time.sleep(0.2)
        return False

    def end_child(self):
        if self.child.poll() is None:
            self.child.terminate()
            try:
                self.child.wait(10)
            except subprocess.TimeoutExpired:
                self.child.kill()
        return self.child.wait()

    def exit_code(self, code):
        return 128 - code if code < 0 else code

    def give_up(self, reason):
        version = self.state["trying"]
        say("Panelbook %s did not start (%s). Going back to the version from before." % (version, reason))
        self.put_back(self.state.get("copy"))
        self.save(trying=None, tries=0, copy=None, failed={"version": version, "reason": reason, "at": int(time.time())})

    def run(self):
        """Runs Panelbook until the container should stop. Returns the exit code."""
        image = version_in(self.image)
        allowed = self.environ.get("PANELBOOK_SELF_UPDATE", "on").strip().lower() not in ("off", "0", "no", "false")
        if allowed:
            try:
                self.store.mkdir(parents=True, exist_ok=True)
                write_json(self.store / "launcher.json", {"launcher": LAUNCHER, "image": image})
            except OSError as error:
                say("Updating itself is not possible here: %s" % error)
                allowed = False
        if not allowed or image is None:
            self.start(self.image, False)
            return self.exit_code(self.child.wait())
        self.state = read_json(self.store / "state.json")
        while True:
            code = self.turn(image)
            if code is not None:
                return code

    def turn(self, image):
        """Starts the version that is next and waits for it to end. Returns an exit code, or None to go on."""
        state = self.state
        wanted = read_json(self.store / "next.json").get("version")
        if wanted:
            if order(wanted):
                self.save(trying=wanted, tries=0, copy=None)
            (self.store / "next.json").unlink(missing_ok=True)
        trying, program = state.get("trying"), None
        if trying:
            program = self.program(trying)
            if program is None or order(trying) <= order(image):
                say("Panelbook %s is not used: %s." % (trying, "its files are damaged" if program is None else "this image is as new"))
                self.save(trying=None, tries=0, copy=None)
                trying = program = None
            elif state.get("tries", 0) >= TRIES:
                self.give_up("it was tried %d times" % TRIES)
                return None
        if not trying:
            current = state.get("current")
            if current and (order(current) or ((0,),)) > order(image):
                program = self.program(current)
                if program is None:
                    say("The files of Panelbook %s are damaged, so the version in the image is used." % current)
                    state["failed"] = {"version": current, "reason": "its files were damaged", "at": int(time.time())}
            if program is None:
                state["current"] = current = None
        version = trying or state.get("current") or image
        # Once per change, so a version that keeps crashing doesn't push the good copies out.
        if version != state.get("ran") and not (state.get("copy") if trying else state.get("copied") == version):
            try:
                copy = self.copy_database(version)
            except (OSError, sqlite3.Error) as error:
                if trying:
                    self.give_up("the database could not be copied first: %s" % error)
                    return None
                say("Could not copy the database first: %s" % error)
                copy = None
            state.update({"copy": copy} if trying else {"copied": version})
        if trying:
            state["tries"] = state.get("tries", 0) + 1
        self.save()
        self.tidy()
        say("Starting Panelbook %s, %s." % (version, "which was just downloaded" if trying else "downloaded earlier" if state.get("current") else "from the image"))
        self.start(program or self.image, True)
        ready = self.answers(version)
        if self.stopping:
            return self.exit_code(self.end_child())
        if trying and not ready:
            code = self.child.poll()
            self.end_child()
            self.give_up("it did not answer in %d seconds" % READY_SECONDS if code is None else "it ended with code %d" % code)
            return None
        if ready:
            state["ran"] = version
            if trying:
                state.update(current=trying, trying=None, tries=0, copy=None, failed=None)
            elif (state.get("failed") or {}).get("version") == version:
                state["failed"] = None
            self.save()
        code = self.child.wait()
        return None if code == RESTART and not self.stopping else self.exit_code(code)


def main():
    launcher = Launcher(sys.argv[1:])
    signal.signal(signal.SIGTERM, launcher.stop)
    signal.signal(signal.SIGINT, launcher.stop)
    sys.exit(launcher.run())


if __name__ == "__main__":
    main()
