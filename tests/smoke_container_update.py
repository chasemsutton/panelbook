"""Lets a container update itself: python -m tests.smoke_container_update IMAGE [PORT]. Needs Docker on Linux."""

import json
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

from tests.test_launcher import GitHub
from tests.test_server import Client

NAME = "panelbook-update-smoke"


def docker(*arguments, **options):
    return subprocess.run(["docker", *arguments], check=True, capture_output=True, text=True, **options).stdout


def clean():
    for command in (["rm", "-f", NAME], ["volume", "rm", "-f", NAME], ["image", "rm", "-f", NAME]):
        subprocess.run(["docker", *command], capture_output=True)


def wait_for(base, version):
    end, seen = time.monotonic() + 60, None
    while time.monotonic() < end:
        try:
            with urllib.request.urlopen(base + "/api/status", timeout=2) as response:
                seen = json.load(response)["version"]
            if seen == version:
                return
        except OSError:
            pass
        time.sleep(0.1)
    raise SystemExit("%s did not answer, but %s.\n%s" % (version, seen, docker("logs", NAME)))


def main():
    image, port = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "18765"
    base = "http://127.0.0.2:" + port
    github = GitHub()
    clean()
    try:
        # The same image, except that it asks the pretend GitHub.
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "server.py").write_bytes(github.program("98.0.0")["server.py"])
            Path(folder, "Dockerfile").write_text("FROM %s\nCOPY --chmod=644 server.py /app/program/server.py\n" % image)
            docker("build", "-t", NAME, folder)
        docker("run", "-d", "--name", NAME, "--init", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
               "--tmpfs", "/tmp:rw,nosuid,noexec,size=64m", "--network", "host", "--no-healthcheck", "-v", NAME + ":/data", NAME,
               "python", "start.py", "--host", "127.0.0.2", "--port", port, "--data-dir", "/data", "--no-browser")
        wait_for(base, "98.0.0")
        owner = Client(base)
        code = re.findall(r"setup code: (\S+)", docker("logs", NAME))[-1]
        assert owner.request("/api/setup", "POST", {"username": "owner", "password": "a long sample password", "setupToken": code})[0] == 201
        owner.status()
        github.publish("98.0.1")
        answer = owner.request("/api/update/install", "POST", {"version": "98.0.1"})
        assert answer == (200, {"ok": True}), answer
        wait_for(base, "98.0.1")
        assert owner.status()[1]["user"]["username"] == "owner"
        for _ in range(2):
            docker("restart", NAME)
            wait_for(base, "98.0.1")
        began = time.monotonic()
        docker("stop", NAME)
        assert time.monotonic() - began < 6, "Stopping took too long"
        code = docker("inspect", NAME, "--format", "{{.State.ExitCode}} {{.RestartCount}}").split()
        assert code == ["143", "0"], code
        print("The container updated itself, kept that version after restarts, and stopped cleanly.")
    finally:
        clean()
        github.shutdown()


if __name__ == "__main__":
    main()
