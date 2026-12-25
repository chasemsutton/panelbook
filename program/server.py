"""Panelbook's portable and hosted HTTP server. Uses only the Python standard library."""

import argparse
import base64
import getpass
import hashlib
import hmac
import io
import ipaddress
import json
import os
import re
import shutil
import subprocess
import secrets
import sqlite3
import sys
import threading
import time
import webbrowser
import urllib.parse
import urllib.request
import zipfile
from contextlib import contextmanager
from datetime import datetime, timezone
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

if __package__:
    from . import agent_api
else:
    import agent_api


VERSION = "0.6.0-alpha.23"
ROOT = Path(sys.executable if getattr(sys, "frozen", False) else __file__).resolve().parent
PROGRAM_LAYOUT = ROOT.name.lower() == "program"
APP_ROOT = ROOT.parent if PROGRAM_LAYOUT else ROOT
STATIC = {"/": ("panelbook.html", "text/html; charset=utf-8"),
          "/panelbook.html": ("panelbook.html", "text/html; charset=utf-8"),
          "/app.js": ("app.js", "text/javascript; charset=utf-8"),
          "/styles.css": ("styles.css", "text/css; charset=utf-8")}
# The page icons, printed by scripts/build_icon.py --web. Kept here so every kind of install has them.
TAB_ICON = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAACqElEQVR42u1bLU8DQRTcn9CfcAkWJBgSgiyuIUGBaAJBQmUNAmSDhARVR8CVVIJBYJvzGCyuCn3cNG1zNP"
    "exe7fv48o1mdTd7cztvje7+54xjr+3n0kQoxdjFCOMEQkjnI8FYwoM1S9+eFcJYRtBuj6Jd2J81YD4KjDmThXirfnUimoOcGiVIR+uAfnksmi5kJ9KDng4eZnB83OnhSJo"
    "+PLj749ov304+2efCdJrfkF+c2uPNCbkRXvRtXp4ehZtBNvRwdEx9bs6aQKIprqT3sWMPHA5uCZPkWkmR4z8+VV/SR64HQ853ttNCiAW+G4e7/6QBwgyQGpATHp7NeQBxj"
    "EEZr6JEMn1iPar5BkCYBI9kdSXRR5APOC0yezrH7l+Z7edSh7oPwxYLbKRMDpZ5IH79yfW2cgqANZ3HnnmAMgrQNLoZAGzYy0FsCEPwAqvnQBZuT4NDBaYVwAX8hIBkFQA"
    "5HoX8gDRGQC/AHlGJwvEZwB8AuArupIXsMA0AtgYnSwgUyAG+AK7AFXI+4bLfsJw53pqYBzsS0AL+TJxpLIA2L1pIF/2KN1wGh0qYHtd1kOUFgCRVgN5pNwqZ4iGy+hoJF"
    "9KgOfPVxXkASxBViOkKdf7IO8kQF2NjjcBFvd2dTM6qs4EJYyOGgGwhCSMjhoBqviGKkan9gL4yPUqBMCBpzby6gXwletVCOCaRjnIswpgcy0mcUPMJkDejTCl0VEjgNaT"
    "YaPFBBEWRxYKEEp7AEqjY1MgMZIUgCPXF5XI9KQ8gDD5ZZFUICUAV67PLZPjKJRMM0EKyIdspbKrJoi5FK64VJa6WDppgriNjlWxNHW5vPQVuFW5PFXDxMIESRkd64YJqp"
    "YZeABBo+PePOW7aYqoAYqmaappm2saJ5vW2aZ5+r+1z/8Cx7y+T4aQ/LQAAAAASUVORK5CYII=")
TOUCH_ICON = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAYAAAA9zQYyAAAEQUlEQVR42u3doW4UexjG4b0UEixIMCQEWWwTFDgIsiBrECAbJCSougYkqQSDwPYGuAJuAL3ka9KEQAeyZX"
    "dmvnce8csxR8150tP9v//Orj7/OFtLKa08BAEtAS0BLQEtoCWgJaAloCWgBbQEtAS0BLQEtICWgJaAloCWgBbQEtAS0BLQEtACWgJaAloCOrfjs4/rt1/eexZA9+/0+9f1"
    "vb399YdvnzwPoDMwX792y/MAun/3Hzw8x1z/9DyAbt2j5wfnmKunLw49E6D7VoAvMFevTt54LkD3rPD+irlywgF0DGYfCIFue9Z84+bdPzDXKYfnA3QE5qo+HHpGQLc6a7"
    "59Z+9SzNXhuyPPCeh+w8lQPhAC3aZ/Ya4KvWcFdKvhZKj6VcSzAjoCc7X/+InnBXTPs+bLenb00jMDOgNz9fr02HMDer5nzZtgrtyBBrrdcDJU/fueHdCzq37KborZHWig"
    "2w4nQ7kDDXQMZneggW571jxU/d7tOQIdgdkdaKBnU92O+1/M7kAD3XI4GcodaKAnr655bgOzO9BAtxxO3IEGehGY3YEGuu1ZszvQQEdjdgca6MkqeNvG7A400G2HEx8IgZ"
    "5F9RN0V5jdgQa65XDiDjTQ8ZjdgQa69VmzD4RAR2N2BxroUc6a//beuW3nDjTQ7YYTd6CBnqSLL+wZKx8IgW45nLgDDfSo/f6FPWPlDjTQLc+aTd5Ax2P2gRDorZ81T4nZ"
    "HWigWw4n7kADvfOz5qkxd6zDicxqiZjHHk4S6vJ/k8WBhvlqL8Dp8ge8iwI9xXACM9Awz6T6nNHt4tQiQG/jvXMwA204aVzXLy6KBr3N984tqc5/cLAynCjpz8EiQV/1C3"
    "sMJweWQsOJ4QRomJ01A+2sGeYFgYZ5OWfN8aB3/d45mIE2nBhOgN60+o8Cpzc1RYA2nHiPXgxomL0DJAa0s2Z/vxgDGmZnzVGgx37vHMxAG06cNQM91/fOwQy04cRwArTX"
    "iBlOgPbnXb6ACOjsX4W8PB3omBt+XvwIdMzJy9LOmoEOHnlgBjoG9FLPmoHeQTADDbThBGijiuEE6OBRZenDCdBBo4rhBOiYUcVwAnTMqOKsGeiYM2iYgY4B7awZ6JgzaJ"
    "iBjgJtOAE6ZlQxnAAdM6oYToCOGVUMJ0DHjCqGE6BjRhVnzUDHnEHDDHQMaGfNQMecQcMMdBRowwnQMaOK4QTomFHFcAJ0zKhiOAE6ZlQxnAAdM6o4awY65gwaZqBjQDtr"
    "BjrmDBpmoKNAG06AjhlVDCdAx4wqhhOgY0YVwwnQMaOK4QTomFHFWTPQMWfQMAMdA9pZM9AxZ9AwAx0F2nACdMyoYjgBOmZUMZwAHTOqGE6AjhlVDCdAR/2EdtYMtAS0BL"
    "QEtICWgJaAloCWgBbQEtAS0BLQAloCWgJaAloCWkBLQEtAS0BLQAtoCWgJaAloCWgBLbXrJ8Yg76EAt8iyAAAAAElFTkSuQmCC")
ICONS = {"/icon.png": TAB_ICON, "/favicon.ico": TAB_ICON,
         "/apple-touch-icon.png": TOUCH_ICON, "/apple-touch-icon-precomposed.png": TOUCH_ICON}
# Counted from the last use, so nobody is signed out while they keep using Panelbook.
SESSION_AGE = 30 * 24 * 60 * 60
SESSION_RENEW = 24 * 60 * 60
MAX_BODY = 20 * 1024 * 1024
MAX_PUBLIC_BODY = 64 * 1024
MAX_AGENT_BODY = 2 * 1024 * 1024
MAX_TOKENS = 50
# Changes an agent makes within an hour of each other share one restore point.
AGENT_RUN = 60 * 60
KEPT_BACKUPS = 10
DAILY_COPY = "Daily copy"
KEPT_DAILY = 14
# Anyone may be able to sign up, so one account can't fill the disk and nobody can sign up without end.
# Administrators have no such limits.
MAX_HOMES = 100
MAX_ACCOUNT = 5 * 1024 * 1024
SIGNUPS_PER_ADDRESS = 10
SIGNUPS_PER_HOUR = 60
# Cloudflare's own addresses (cloudflare.com/ips). It passes on who the visitor was just before its own.
CLOUDFLARE = [ipaddress.ip_network(block) for block in (
    "173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 "
    "190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 "
    "104.24.0.0/14 172.64.0.0/13 131.0.72.0/22 2400:cb00::/32 2606:4700::/32 2803:f800::/32 "
    "2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32").split()]
SPACES = range(2, 85, 2)
MAX_CIRCUITS = 168
QUIET_PATHS = ("/api/revisions", "/api/local/presence", "/api/status")
PUBLIC_POSTS = ("/api/setup", "/api/setup/local", "/api/login", "/api/register")
REQUEST_TIMEOUT = 30
MAX_ID = 2**53 - 1
RELEASES_URL = "https://api.github.com/repos/chasemsutton/panelbook/releases?per_page=100"
RELEASE_PAGE = "https://github.com/chasemsutton/panelbook/releases/tag/"
RELEASE_FILES = "https://github.com/chasemsutton/panelbook/releases/download/"
# How old an answer about new versions may be: usually, when an administrator opens the settings, and after a failure.
UPDATE_AGE = 12 * 60 * 60
UPDATE_AGE_FRESH = 10 * 60
UPDATE_AGE_NOW = 20
# Which versions a server hears about. Each one also gets everything from the ones before it.
CHANNELS = ("stable", "beta", "alpha")
# In a container, container/start.py runs this server and can start a newer version that was downloaded.
# This is the oldest launcher that can run this version: raise it when a new image is really needed.
LAUNCHER = 1
RESTART = 75
MAX_DOWNLOAD = 30 * 1024 * 1024
# New versions install themselves once nobody has used Panelbook for this long.
UPDATE_QUIET = 10 * 60
UPDATE_RETRY = 6 * 60 * 60


def version_tuple(value):
    match = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?", value)
    return tuple(int(part or 0) for part in match.groups()) if match else None


def fetch_releases():
    request = urllib.request.Request(RELEASES_URL, headers={"Accept": "application/vnd.github+json", "User-Agent": "Panelbook/" + VERSION})
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.load(response)


def release_order(tag):
    """Sorts versions. Alphas and betas count on together: 1.0.0-alpha.4, 1.0.0-beta.4, 1.0.0-alpha.5, 1.0.0."""
    number, _, early = str(tag).partition("-")
    version = version_tuple(number)
    if version is None or (early and not re.fullmatch(r"[a-z]+\.\d+", early)):
        return None
    kind, _, count = early.partition(".")
    return version, (0, int(count), int(kind == "beta")) if early else (1, 0, 0)


def channel_of(tag, prerelease=False):
    """The channel a version comes out on. A server starts on the channel of its own version."""
    early = str(tag).partition("-")[2]
    return "beta" if early.startswith("beta.") or prerelease and not early else "alpha" if early else "stable"


# People who had an account before this version get to see what changed, once.
NEWS_VERSION = (1, 0, 0)


def has_news(seen):
    """Whether this version is the big one or later, and an account comes from before it. An empty word means it is from before that was kept."""
    now, before = (version_tuple(value.partition("-")[0]) or (0,) for value in (VERSION, seen))
    return now >= NEWS_VERSION > before


def newer_release(channel=None, releases=None):
    """The newest release after this one on a channel, for a server."""
    current = release_order(VERSION)
    wanted = CHANNELS[:CHANNELS.index(channel or channel_of(VERSION)) + 1]
    found = []
    for release in fetch_releases() if releases is None else releases:
        tag = str(release.get("tag_name", ""))
        order, kind = release_order(tag), channel_of(tag, release.get("prerelease"))
        if release.get("draft") or order is None or order <= current or kind not in wanted:
            continue
        name = "Panelbook-Server-%s.zip" % tag
        file = next((item for item in release.get("assets", []) if item.get("name") == name), {})
        url, digest = str(file.get("browser_download_url", "")), str(file.get("digest", ""))
        found.append((order, {"version": tag.lstrip("v"), "channel": kind, "beta": kind != "stable",
                              "notes": RELEASE_PAGE + urllib.parse.quote(tag),
                              "file": {"url": url, "digest": digest[7:]} if url.startswith(RELEASE_FILES) and digest.startswith("sha256:") else None}))
    return max(found, key=lambda item: item[0])[1] if found else None


def write_whole(path, text):
    """Writes a file so that it is either the old one or the new one, also when the power goes out."""
    draft = path.with_name(path.name + ".new")
    with open(draft, "w", encoding="utf-8") as file:
        file.write(text)
        file.flush()
        os.fsync(file.fileno())
    os.replace(draft, path)


def download_release(release, store, launcher):
    """Saves a version next to the data, for the launcher to start. Raises ValueError if it can't be used."""
    version, file = release["version"], release["file"]
    if not file:
        raise ValueError("Version %s has no download for servers yet. Try again in a few minutes." % version)
    request = urllib.request.Request(file["url"], headers={"User-Agent": "Panelbook/" + VERSION})
    with urllib.request.urlopen(request, timeout=60) as response:
        body = response.read(MAX_DOWNLOAD + 1)
    if len(body) > MAX_DOWNLOAD or not hmac.compare_digest(hashlib.sha256(body).hexdigest(), file["digest"]):
        raise ValueError("The download did not match the checksum on GitHub, so it was not used.")
    files = {}
    with zipfile.ZipFile(io.BytesIO(body)) as archive:
        for item in archive.infolist():
            if re.fullmatch(r"program/\w[\w.-]*", item.filename):
                if item.file_size + sum(map(len, files.values())) > MAX_DOWNLOAD:
                    raise ValueError("The download is too large.")
                files[item.filename] = archive.read(item)
    if not {"program/server.py", "program/agent_api.py", *("program/" + name for name, _ in STATIC.values())} <= files.keys():
        raise ValueError("The download is not complete.")
    source = files["program/server.py"].decode("utf-8").replace("\r\n", "\n")  # The ZIP is made on Windows.
    needs = re.search(r"^LAUNCHER = (\d+)$", source, re.M)
    if not re.search(r'^VERSION = "%s"' % re.escape(version), source, re.M) or not needs:
        raise ValueError("The download is not Panelbook %s." % version)
    if int(needs[1]) > launcher:
        raise ValueError("Version %s needs a new container image. Redeploy Panelbook to update." % version)
    for name, content in files.items():
        if name.endswith(".py"):
            compile(content, name, "exec")
    draft = store / (".new-" + secrets.token_hex(6))
    try:
        (draft / "program").mkdir(parents=True)
        for name, content in files.items():
            (draft / name).write_bytes(content)
        write_whole(draft / "files.json", json.dumps({name: hashlib.sha256(content).hexdigest() for name, content in files.items()}))
        shutil.rmtree(store / version, ignore_errors=True)
        os.replace(draft, store / version)
    finally:
        shutil.rmtree(draft, ignore_errors=True)


def available_release():
    releases = fetch_releases()
    current = version_tuple(VERSION.split("-", 1)[0])
    for release in sorted(releases, key=lambda item: version_tuple(item.get("tag_name", "")) or (0, 0, 0, 0), reverse=True):
        version = version_tuple(release.get("tag_name", ""))
        if (release.get("draft") or release.get("prerelease") or version is None
                or version < current or (version == current and "-" not in VERSION)):
            continue
        name = "Panelbook-Portable-%s.zip" % release["tag_name"]
        asset = next((item for item in release.get("assets", []) if item.get("name") == name), None)
        if asset and asset.get("digest", "").startswith("sha256:"):
            return {"version": release["tag_name"], "url": asset["browser_download_url"], "digest": asset["digest"][7:]}
    return None


class ApiError(Exception):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)


def password_hash(password, salt=None):
    if not isinstance(password, str) or len(password) < 12 or len(password) > 1024:
        raise ApiError(400, "Password must be 12 to 1024 characters.")
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 600_000)
    return "pbkdf2_sha256$600000$%s$%s" % (salt.hex(), digest.hex())


# Checked when there is no such user, so the answer takes as long as for one that exists.
NO_PASSWORD = "pbkdf2_sha256$600000$%s$%s" % ("00" * 16, "00" * 32)


def password_matches(password, stored):
    try:
        algorithm, rounds, salt, expected = stored.split("$")
        if algorithm != "pbkdf2_sha256":
            return False
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt), int(rounds))
        return hmac.compare_digest(actual, bytes.fromhex(expected))
    except (ValueError, AttributeError):
        return False


def valid_id(value):
    return type(value) is int and 0 < value <= MAX_ID


def initial_panel(panel_id):
    return {"id": panel_id, "name": "Main panel", "kind": "main", "parentPanelId": None,
            "parentCircuitId": None, "spaces": 24, "types": {}, "circuits": [],
            "nextCircuitId": 1, "points": [], "nextPointId": 1}


def validate_verification(value, assigned):
    if not isinstance(value, dict):
        raise ApiError(400, "Invalid mapping verification.")
    status = value.get("status", "unverified")
    verified_at, verified_by = value.get("verifiedAt", ""), value.get("verifiedBy", "")
    if status not in ("unverified", "confirmed", "needs-recheck") or not isinstance(verified_at, str) or not isinstance(verified_by, str) or len(verified_by) > 120:
        raise ApiError(400, "Invalid mapping verification.")
    if bool(verified_at) != bool(verified_by.strip()) or status == "unverified" and (verified_at or verified_by):
        raise ApiError(400, "Invalid verification date or person.")
    if verified_at:
        try:
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", verified_at):
                raise ValueError()
            datetime.fromisoformat(verified_at.replace("Z", "+00:00"))
        except ValueError:
            raise ApiError(400, "Invalid verification date.")
    if status == "confirmed" and (not assigned or not verified_at):
        raise ApiError(400, "Assign the mapping and record its date and person before confirming it.")
    return {"status": status, "verifiedAt": verified_at, "verifiedBy": verified_by.strip()}


def validate_protection(value):
    if not isinstance(value, dict) or value.get("type", "unknown") not in ("unknown", "none", "gfci", "afci", "dual"):
        raise ApiError(400, "Invalid protection type.")
    device, location = value.get("device", ""), value.get("resetLocation", "")
    if not isinstance(device, str) or len(device) > 160 or not isinstance(location, str) or len(location) > 500:
        raise ApiError(400, "Invalid protective device or reset location.")
    kind, point_id = value.get("deviceKind", "custom"), value.get("devicePointId")
    if kind not in ("custom", "breaker", "point") or (not valid_id(point_id) if kind == "point" else point_id is not None):
        raise ApiError(400, "Invalid protective device selection.")
    return {"type": value.get("type", "unknown"), "deviceKind": kind, "devicePointId": point_id,
            "device": device, "resetLocation": location}


def validate_wire(circuit):
    """The wire's metal, when it isn't copper, and the warning someone chose to hide for exactly this wire and breaker."""
    metal, hidden = circuit.get("metal"), circuit.get("wireOk")
    sizes = agent_api.WIRE_AMPS
    if metal not in (None, "aluminum") or circuit.get("gauge") != "" and circuit.get("gauge") not in sizes[metal or "copper"]:
        raise ApiError(400, "Invalid wire size.")
    clean = {"metal": metal} if metal else {}
    if hidden is not None:
        if (not isinstance(hidden, dict) or hidden.get("metal") not in (None, "aluminum") or hidden.get("gauge") not in sizes[hidden.get("metal") or "copper"]
                or type(hidden.get("amps")) is not int or not 1 <= hidden["amps"] <= 400
                or not isinstance(hidden.get("by"), str) or len(hidden["by"]) > 120
                or not isinstance(hidden.get("at"), str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", hidden["at"])):
            raise ApiError(400, "Invalid wire warning.")
        clean["wireOk"] = {"amps": hidden["amps"], "gauge": hidden["gauge"], **({"metal": "aluminum"} if hidden.get("metal") else {}),
                           "at": hidden["at"], "by": hidden["by"]}
    return clean


PLAN_LIMIT = 2400


def validate_spot(value):
    """An outlet's place on its room plan, in inches from that room's origin."""
    if not isinstance(value, dict) or any(type(value.get(key)) is not int or abs(value[key]) > PLAN_LIMIT for key in ("x", "y")):
        raise ApiError(400, "Invalid outlet position.")
    # Which way it faces: on a wall with the room on both sides, or when it is on the outside of the room.
    if value.get("face") not in (None, "north", "east", "south", "west"):
        raise ApiError(400, "Invalid outlet position.")
    return {"x": value["x"], "y": value["y"], **({"face": value["face"]} if value.get("face") else {})}


MOST_SWITCHES = 12


def validate_switches(point, circuit_ids):
    """A switch that controls something has a link, and what it controls lists the links of its switches.

    An outlet whose halves differ keeps the lower one in "bottom". Links to switches that are gone mean nothing and do no harm."""
    def links(value):
        if value is None:
            return {}
        if not isinstance(value, list) or len(value) > MOST_SWITCHES or not all(valid_id(link) for link in value):
            raise ApiError(400, "Invalid switch link.")
        return {"switches": list(dict.fromkeys(value))} if value else {}

    if point.get("link") is not None and not valid_id(point["link"]):
        raise ApiError(400, "Invalid switch link.")
    clean, bottom = {**({"link": point["link"]} if point.get("link") else {}), **links(point.get("switches"))}, point.get("bottom")
    if bottom is not None:
        if not isinstance(bottom, dict) or bottom.get("circuitId") is not None and not valid_id(bottom["circuitId"]):
            raise ApiError(400, "Invalid lower half of an outlet.")
        clean["bottom"] = {"circuitId": bottom.get("circuitId") if bottom.get("circuitId") in circuit_ids else None, **links(bottom.get("switches"))}
    return clean


def validate_rooms(rooms):
    """Room plans use whole inches. Outlets refer to a room by its name."""
    def clean_items(items, limit, fields):
        if not isinstance(items, list) or len(items) > limit:
            raise ApiError(400, "Invalid room plan.")
        ids, result = set(), []
        for item in items:
            if not isinstance(item, dict) or not valid_id(item.get("id")) or item["id"] in ids:
                raise ApiError(400, "Invalid room plan.")
            ids.add(item["id"])
            for key, (low, high) in fields.items():
                if type(item.get(key)) is not int or not low <= item[key] <= high:
                    raise ApiError(400, "Invalid room plan measurement.")
            result.append({"id": item["id"], **{key: item[key] for key in fields}})
        return result

    if not isinstance(rooms, list) or len(rooms) > 200:
        raise ApiError(400, "Invalid room plans.")
    place, size = (-PLAN_LIMIT, PLAN_LIMIT), (1, PLAN_LIMIT * 2)
    names, room_ids, clean = set(), set(), []
    for room in rooms:
        if not isinstance(room, dict) or not valid_id(room.get("id")) or room["id"] in room_ids:
            raise ApiError(400, "Invalid room plan.")
        name = room.get("name")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80 or name.strip().lower() in names:
            raise ApiError(400, "Room plans need different names, up to 80 characters each.")
        room_ids.add(room["id"])
        names.add(name.strip().lower())
        walls = clean_items(room.get("walls"), 200, {"x1": place, "y1": place, "x2": place, "y2": place})
        doors = clean_items(room.get("doors"), 100, {"wall": (1, MAX_ID), "at": (0, PLAN_LIMIT * 4), "width": size, "flip": (0, 3)})
        if any(door["wall"] not in {wall["id"] for wall in walls} for door in doors):
            raise ApiError(400, "A door needs a wall.")
        # Windows are kept with the doors. An opening is a doorway without a door. Without a kind, the width decides.
        for door, source in zip(doors, room["doors"]):
            if source.get("open") is True:
                door["open"] = True
            elif source.get("kind") in ("single", "double", "sliding", "window"):
                door["kind"] = source["kind"]
        counters = clean_items(room.get("counters"), 100, {"x": place, "y": place, "w": size, "h": size})
        plan = {"id": room["id"], "name": name.strip(), "walls": walls, "doors": doors, "counters": counters}
        # Heights in inches from the floor, for whatever isn't as high as usual.
        for source, target, key, low in ([(source, door, "top", 1) for door, source in zip(doors, room["doors"])]
                                         + [(source, door, "bottom", 0) for door, source in zip(doors, room["doors"]) if door.get("kind") == "window"]
                                         + [(source, counter, "top", 1) for counter, source in zip(counters, room["counters"])]
                                         + [(source, wall, "top", 1) for wall, source in zip(walls, room["walls"])] + [(room, plan, "ceiling", 1)]):
            if source.get(key) is not None:
                if type(source[key]) is not int or not low <= source[key] <= 240:
                    raise ApiError(400, "Invalid height in a room plan.")
                target[key] = source[key]
        clean.append(plan)
    return clean


def validate_floors(floors, rooms):
    """Where each room sits on a floor, and which walls or corners rooms share.

    Entries whose room or wall was deleted are dropped rather than refused."""
    walls = {room["id"]: {wall["id"] for wall in room["walls"]} for room in rooms}
    if not isinstance(floors, list) or len(floors) > 20:
        raise ApiError(400, "Invalid floors.")
    floor_ids, placed, clean = set(), set(), []
    for floor in floors:
        if not isinstance(floor, dict) or not valid_id(floor.get("id")) or floor["id"] in floor_ids:
            raise ApiError(400, "Invalid floor.")
        name, items, joins = floor.get("name"), floor.get("rooms"), floor.get("joins")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 40:
            raise ApiError(400, "Floor names must be 1-40 characters.")
        if not isinstance(items, list) or len(items) > 200 or not isinstance(joins, list) or len(joins) > 1000:
            raise ApiError(400, "Invalid floor.")
        floor_ids.add(floor["id"])
        here, join_ids, clean_items, clean_joins = set(), set(), [], []
        for item in items:
            if (not isinstance(item, dict) or not valid_id(item.get("room")) or
                    any(type(item.get(key)) is not int or abs(item[key]) > 20000 for key in ("x", "y")) or
                    type(item.get("turn")) is not int or not 0 <= item["turn"] <= 3):
                raise ApiError(400, "Invalid room placement.")
            if item["room"] in walls and item["room"] not in placed:
                placed.add(item["room"])
                here.add(item["room"])
                clean_items.append({key: item[key] for key in ("room", "x", "y", "turn")})
        for join in joins:
            if (not isinstance(join, dict) or not valid_id(join.get("id")) or join["id"] in join_ids or
                    join.get("kind") not in ("wall", "line", "corner") or
                    not all(valid_id(join.get(key)) for key in ("a", "aw", "b", "bw")) or
                    any(type(join.get(key)) is not int or join[key] not in (0, 1) for key in ("ae", "be"))):
                raise ApiError(400, "Invalid shared wall.")
            join_ids.add(join["id"])
            if (join["a"] != join["b"] and join["a"] in here and join["b"] in here and
                    join["aw"] in walls[join["a"]] and join["bw"] in walls[join["b"]]):
                clean_joins.append({key: join[key] for key in ("id", "kind", "a", "aw", "ae", "b", "bw", "be")})
        clean.append({"id": floor["id"], "name": name.strip(), "rooms": clean_items, "joins": clean_joins})
    return clean


def breaker_keys(spaces, types):
    keys, covered = set(), set()
    for n in range(1, spaces + 1):
        if n in covered:
            if str(n) in types:
                raise ApiError(400, "Overlapping breakers.")
            continue
        kind = types.get(str(n), "single")
        if kind in ("double", "quad"):
            if n + 2 > spaces:
                raise ApiError(400, "Breaker extends beyond panel.")
            covered.add(n + 2)
        if kind == "quad":
            keys.update((f"{n}a", f"{n}b/{n+2}a", f"{n+2}b"))
        elif kind == "double":
            keys.add(f"{n}/{n+2}")
        elif kind == "tandem":
            keys.update((f"{n}a", f"{n}b"))
        else:
            keys.add(str(n))
    return keys


def validate_home(home):
    """Return a copy of home that holds only known, validated fields."""
    if not isinstance(home, dict) or not isinstance(home.get("name"), str) or not 1 <= len(home["name"].strip()) <= 80:
        raise ApiError(400, "Invalid home name.")
    panels = home.get("panels")
    if not isinstance(panels, list) or not 1 <= len(panels) <= 100:
        raise ApiError(400, "A home must have 1 to 100 panels.")
    clean_panels = []
    circuit_ids_by_panel = {}
    for panel in panels:
        if not isinstance(panel, dict) or not valid_id(panel.get("id")) or panel["id"] in circuit_ids_by_panel:
            raise ApiError(400, "Invalid or duplicate panel ID.")
        if panel.get("kind") not in ("main", "sub") or not isinstance(panel.get("name"), str) or len(panel["name"]) > 80:
            raise ApiError(400, "Invalid panel details.")
        spaces = panel.get("spaces")
        if type(spaces) is not int or spaces not in SPACES:
            raise ApiError(400, "Invalid panel space count.")
        types = panel.get("types")
        if not isinstance(types, dict) or len(types) > spaces:
            raise ApiError(400, "Invalid breaker layout.")
        for position, breaker_type in types.items():
            if not position.isdecimal() or not 1 <= int(position) <= spaces or breaker_type not in ("single", "double", "tandem", "quad"):
                raise ApiError(400, "Invalid breaker type or position.")
        # Older v4 clients send only circuit.amps. Keep their payloads readable.
        layout, allowed = {}, breaker_keys(spaces, types)
        # Nothing is meant to be here: a spare breaker, or a blank space without one.
        unused = panel.get("unused", {})
        if not isinstance(unused, dict) or any(value not in ("spare", "blank") for value in unused.values()):
            raise ApiError(400, "Invalid spare breaker.")
        if "ratings" in panel:
            ratings = panel["ratings"]
            if not isinstance(ratings, dict) or any(
                key not in allowed or type(value) is not int or not 1 <= value <= 400
                for key, value in ratings.items()
            ):
                raise ApiError(400, "Invalid breaker rating or position.")
            layout["ratings"] = dict(ratings)
        circuits = panel.get("circuits")
        points = panel.get("points")
        if not isinstance(circuits, list) or len(circuits) > MAX_CIRCUITS or not isinstance(points, list) or len(points) > 1000:
            raise ApiError(400, "Too many circuits or points.")
        next_circuit = panel.get("nextCircuitId")
        next_point = panel.get("nextPointId")
        if not valid_id(next_circuit) or not valid_id(next_point):
            raise ApiError(400, "Invalid circuit or point numbering.")
        circuit_ids, assignments, clean_circuits = set(), set(), []
        for circuit in circuits:
            if not isinstance(circuit, dict) or not valid_id(circuit.get("id")) or circuit["id"] >= next_circuit or circuit["id"] in circuit_ids:
                raise ApiError(400, "Invalid circuit ID.")
            circuit_ids.add(circuit["id"])
            assignment = circuit.get("assignment")
            if not isinstance(assignment, str) or len(assignment) > 12 or assignment in assignments and assignment:
                raise ApiError(400, "Invalid circuit assignment.")
            if assignment:
                assignments.add(assignment)
            voltage = circuit.get("voltage")
            if not isinstance(circuit.get("name"), str) or len(circuit["name"]) > 100 or type(voltage) is not int or voltage not in (120, 240) or circuit.get("labelMode") not in ("circuits", "points"):
                raise ApiError(400, "Invalid circuit details.")
            amps = circuit.get("amps")
            if amps is not None and (type(amps) is not int or not 1 <= amps <= 400):
                raise ApiError(400, "Invalid circuit rating.")
            if "ratings" in layout:
                if assignment and (assignment not in allowed or ("/" in assignment) != (voltage == 240)):
                    raise ApiError(400, "Breaker and circuit do not match.")
                amps = layout["ratings"].get(assignment)
            wire = validate_wire(circuit)
            look = {key: circuit[key] for key in ("icon", "color") if circuit.get(key) is not None}
            if look.get("icon", "outlet") not in tuple(agent_api.CIRCUIT_ICONS) or look.get("color", "none") not in agent_api.COLORS + ("none",):
                raise ApiError(400, "Invalid circuit icon or color.")
            clean_circuits.append({"id": circuit["id"], "name": circuit["name"], "assignment": assignment, "voltage": voltage,
                                   "amps": amps, "gauge": circuit["gauge"], **wire, **look, "labelMode": circuit["labelMode"],
                                   "verification": validate_verification(circuit.get("verification", {}), bool(assignment)),
                                   "protection": validate_protection(circuit.get("protection", {}))})
            if "previousAmps" in circuit:
                previous = circuit["previousAmps"]
                if type(previous) is not int or not 1 <= previous <= 400:
                    raise ApiError(400, "Invalid previous breaker rating.")
                clean_circuits[-1]["previousAmps"] = previous
        # A breaker that has a circuit is in use, and only a single space can be without a breaker.
        unused = {key: value for key, value in unused.items() if key in allowed and key not in assignments and (value == "spare" or key.isdecimal())}
        if unused:
            layout["unused"] = unused
        point_ids, clean_points = set(), []
        for point in points:
            if not isinstance(point, dict) or not valid_id(point.get("id")) or point["id"] >= next_point or point["id"] in point_ids:
                raise ApiError(400, "Invalid point ID.")
            point_ids.add(point["id"])
            circuit_id = point.get("circuitId")
            if circuit_id is not None and (not valid_id(circuit_id) or circuit_id not in circuit_ids):
                raise ApiError(400, "Point references a missing circuit.")
            if not isinstance(point.get("name"), str) or len(point["name"]) > 160 or not isinstance(point.get("location"), str) or len(point["location"]) > 500:
                raise ApiError(400, "Invalid point details.")
            room = point.get("room", "")
            if not isinstance(room, str) or len(room) > 80:
                raise ApiError(400, "Invalid room name.")
            # Outlets don't need a name. One without a name goes by its room, kind and number.
            extra = {}
            if point.get("kind") is not None:
                if point["kind"] not in ("outlet", "switch", "light", "other"):
                    raise ApiError(400, "Invalid outlet type.")
                extra["kind"] = point["kind"]
            if point.get("icon") is not None:
                if not isinstance(point["icon"], str) or point["icon"] not in agent_api.ICONS:
                    raise ApiError(400, "Invalid outlet icon.")
                if point.get("kind") == "other":
                    extra["icon"] = point["icon"]
            if point.get("number") is not None:
                if type(point["number"]) is not int or not 1 <= point["number"] <= 9999:
                    raise ApiError(400, "Invalid outlet number.")
                extra["number"] = point["number"]
            # Inches from the floor to its middle.
            if point.get("height") is not None:
                if type(point["height"]) is not int or not 1 <= point["height"] <= 240:
                    raise ApiError(400, "Invalid outlet height.")
                extra["height"] = point["height"]
            extra.update(validate_switches(point, circuit_ids))
            spot = {"spot": validate_spot(point["spot"])} if room.strip() and point.get("spot") is not None else {}
            # Devices with the same box id share one gang box, in order from left to right.
            box = point.get("box")
            if box is not None:
                if not isinstance(box, dict) or not valid_id(box.get("id")) or type(box.get("place")) is not int or not 0 <= box["place"] < 6:
                    raise ApiError(400, "Invalid gang box.")
                if spot:
                    spot["box"] = {"id": box["id"], "place": box["place"]}
            clean_points.append({**({"room": room.strip()} if room.strip() else {}), **extra, **spot, "id": point["id"], "circuitId": circuit_id, "name": point["name"], "location": point["location"],
                                 "verification": validate_verification(point.get("verification", {}), circuit_id is not None),
                                 "protection": validate_protection(point["protection"]) if point.get("protection") is not None else None})
        points_by_id = {point["id"]: point for point in clean_points}
        for record in clean_circuits + clean_points:
            protection = record["protection"]
            if protection is None or protection["deviceKind"] == "custom":
                continue
            circuit_id = record.get("circuitId", record["id"])
            endpoint = points_by_id.get(protection["devicePointId"])
            if circuit_id is None or protection["deviceKind"] == "point" and (endpoint is None or endpoint["circuitId"] != circuit_id):
                raise ApiError(400, "Choose a protective endpoint on the same circuit.")
        circuit_ids_by_panel[panel["id"]] = circuit_ids
        clean_panels.append({"id": panel["id"], "name": panel["name"], "kind": panel["kind"],
                             "parentPanelId": panel.get("parentPanelId"), "parentCircuitId": panel.get("parentCircuitId"),
                             "spaces": spaces, "types": dict(types), **layout, "circuits": clean_circuits, "nextCircuitId": next_circuit,
                             "points": clean_points, "nextPointId": next_point})
    by_id = {panel["id"]: panel for panel in clean_panels}
    if not any(panel["kind"] == "main" for panel in clean_panels):
        raise ApiError(400, "Each home needs a main panel.")
    for panel in clean_panels:
        parent_id, circuit_id = panel["parentPanelId"], panel["parentCircuitId"]
        if panel["kind"] == "main":
            if parent_id is not None or circuit_id is not None:
                raise ApiError(400, "A main panel cannot have a feeder.")
            continue
        if not valid_id(parent_id) or parent_id not in by_id or parent_id == panel["id"] or circuit_id is not None and not valid_id(circuit_id):
            raise ApiError(400, "Invalid subpanel feeder.")
        if circuit_id is not None and circuit_id not in circuit_ids_by_panel[parent_id]:
            # The app shows a missing feeder as "feeder required". Store it the
            # same way so older data with a stale link can still be saved.
            panel["parentCircuitId"] = None
        seen = {panel["id"]}
        cursor = by_id[parent_id]
        while cursor:
            if cursor["id"] in seen:
                raise ApiError(400, "Circular subpanel link.")
            seen.add(cursor["id"])
            cursor = by_id.get(cursor["parentPanelId"])
    rooms = validate_rooms(home.get("rooms", []))
    if type(home.get("autoColors", False)) is not bool:
        raise ApiError(400, "Invalid color setting.")
    return {"name": home["name"].strip(), **({"autoColors": True} if home.get("autoColors") else {}),
            "panels": clean_panels, "rooms": rooms, "floors": validate_floors(home.get("floors", []), rooms)}


def connect_db(path):
    connection = sqlite3.connect(path, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys=ON")
    return connection


@contextmanager
def database(path):
    connection = connect_db(path)
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def initialize_database(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with database(path) as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript("""
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0,
                is_super_admin INTEGER NOT NULL DEFAULT 0,
                is_local INTEGER NOT NULL DEFAULT 0,
                auto_close INTEGER NOT NULL DEFAULT 0,
                seen_version TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS homes (
                id INTEGER PRIMARY KEY, name TEXT NOT NULL, content TEXT NOT NULL,
                revision INTEGER NOT NULL DEFAULT 1
            );
            CREATE TABLE IF NOT EXISTS memberships (
                home_id INTEGER NOT NULL REFERENCES homes(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                role TEXT NOT NULL CHECK(role IN ('owner','editor','viewer')),
                PRIMARY KEY(home_id,user_id)
            );
            CREATE TABLE IF NOT EXISTS setup_codes (
                id INTEGER PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE,
                unlimited INTEGER NOT NULL CHECK(unlimited IN (0,1)),
                created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
            );
            CREATE TABLE IF NOT EXISTS registration_settings (
                id INTEGER PRIMARY KEY CHECK(id=1),
                require_setup_code INTEGER NOT NULL DEFAULT 0 CHECK(require_setup_code IN (0,1))
            );
            CREATE TABLE IF NOT EXISTS api_tokens (
                id INTEGER PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                home_id INTEGER REFERENCES homes(id) ON DELETE CASCADE,
                name TEXT NOT NULL, hint TEXT NOT NULL, can TEXT NOT NULL,
                created_at INTEGER NOT NULL, expires_at INTEGER, last_used_at INTEGER
            );
            CREATE TABLE IF NOT EXISTS home_backups (
                id INTEGER PRIMARY KEY, home_id INTEGER NOT NULL REFERENCES homes(id) ON DELETE CASCADE,
                token_id INTEGER, label TEXT NOT NULL, created_at INTEGER NOT NULL, used_at INTEGER NOT NULL,
                content TEXT NOT NULL
            );
        """)
        db.execute("""CREATE TABLE IF NOT EXISTS update_settings (
            id INTEGER PRIMARY KEY CHECK(id=1), channel TEXT NOT NULL DEFAULT '', automatic INTEGER NOT NULL DEFAULT 1)""")
        db.execute("INSERT OR IGNORE INTO update_settings(id) VALUES(1)")
        db.execute("INSERT OR IGNORE INTO registration_settings(id,require_setup_code) VALUES(1,NOT EXISTS(SELECT 1 FROM users))")
        if "is_super_admin" not in {row["name"] for row in db.execute("PRAGMA table_info(users)")}:
            db.execute("ALTER TABLE users ADD COLUMN is_super_admin INTEGER NOT NULL DEFAULT 0")
            first = db.execute("SELECT id FROM users ORDER BY is_admin DESC,id LIMIT 1").fetchone()
            if first:
                db.execute("UPDATE users SET is_admin=1,is_super_admin=1 WHERE id=?", (first["id"],))
        db.execute("CREATE UNIQUE INDEX IF NOT EXISTS one_super_admin ON users(is_super_admin) WHERE is_super_admin=1")
        if "is_local" not in {row["name"] for row in db.execute("PRAGMA table_info(users)")}:
            db.execute("ALTER TABLE users ADD COLUMN is_local INTEGER NOT NULL DEFAULT 0")
        if "auto_close" not in {row["name"] for row in db.execute("PRAGMA table_info(users)")}:
            db.execute("ALTER TABLE users ADD COLUMN auto_close INTEGER NOT NULL DEFAULT 0")
        if "seen_version" not in {row["name"] for row in db.execute("PRAGMA table_info(users)")}:
            db.execute("ALTER TABLE users ADD COLUMN seen_version TEXT NOT NULL DEFAULT ''")
        if db.execute("PRAGMA user_version").fetchone()[0] < 1:
            # 0.5.0 left local workspaces running invisibly unless users found
            # the checkbox. Make the new default effective once on upgrade.
            db.execute("UPDATE users SET auto_close=1 WHERE is_local=1")
            db.execute("PRAGMA user_version=1")


def require_space(db, user_id, content, home_id=0):
    """Refuse a home that takes its owner over the limit. Saving a home that got smaller always works."""
    owner = db.execute("SELECT is_admin,is_local FROM users WHERE id=?", (user_id,)).fetchone()
    if owner is None or owner["is_admin"] or owner["is_local"]:
        return
    homes = db.execute("""SELECT h.id,LENGTH(h.content) AS size FROM homes h JOIN memberships m ON m.home_id=h.id
                          WHERE m.user_id=? AND m.role='owner'""", (user_id,)).fetchall()
    before = sum(row["size"] for row in homes if row["id"] == home_id)
    others = sum(row["size"] for row in homes if row["id"] != home_id)
    if not home_id and len(homes) >= MAX_HOMES or len(content) > before and others + len(content) > MAX_ACCOUNT:
        raise ApiError(413, "This account is full. Delete a home you don't need, or ask the administrator.")


def owner_of(db, home_id):
    row = db.execute("SELECT user_id FROM memberships WHERE home_id=? AND role='owner'", (home_id,)).fetchone()
    return row["user_id"] if row else 0


def create_home(db, user_id, name="Home", panels=None, rooms=(), floors=(), auto_colors=False):
    panels = panels or [initial_panel(secrets.randbelow(2**45) + 1)]
    clean = validate_home({"name": name, "panels": panels, "rooms": list(rooms), "floors": list(floors), "autoColors": auto_colors})
    content = json.dumps(clean, separators=(",", ":"))
    require_space(db, user_id, content)
    cursor = db.execute("INSERT INTO homes(name,content) VALUES(?,?)", (clean["name"], content))
    home_id = cursor.lastrowid
    db.execute("INSERT INTO memberships(home_id,user_id,role) VALUES(?,?,'owner')", (home_id, user_id))
    return {"id": home_id, **clean, "revision": 1, "role": "owner"}


def keep_backup(db, home_id, label, token_id=None):
    """Keep the home as it is now, so changes made by an agent can be undone."""
    now = int(time.time())
    if token_id is not None:
        recent = db.execute("SELECT id FROM home_backups WHERE home_id=? AND token_id=? AND used_at>? ORDER BY id DESC LIMIT 1",
                            (home_id, token_id, now - AGENT_RUN)).fetchone()
        if recent:
            db.execute("UPDATE home_backups SET used_at=? WHERE id=?", (now, recent["id"]))
            return
    db.execute("""INSERT INTO home_backups(home_id,token_id,label,created_at,used_at,content)
                  SELECT id,?,?,?,?,content FROM homes WHERE id=?""", (token_id, label, now, now, home_id))
    for daily, kept in ((1, KEPT_DAILY), (0, KEPT_BACKUPS)):
        db.execute("""DELETE FROM home_backups WHERE home_id=? AND (label=?)=? AND id NOT IN
                      (SELECT id FROM home_backups WHERE home_id=? AND (label=?)=? ORDER BY id DESC LIMIT ?)""",
                   (home_id, DAILY_COPY, daily, home_id, DAILY_COPY, daily, kept))


def keep_history(db, home_id, before, after):
    """Before someone's edits: one copy a day, and always one when a panel is about to go."""
    if before == after:
        return
    left = {panel["id"] for panel in after["panels"]}
    gone = [panel["name"].strip() or "a panel" for panel in before["panels"] if panel["id"] not in left]
    if gone:
        keep_backup(db, home_id, "Before deleting " + (gone[0] if len(gone) == 1 else "%d panels" % len(gone)))
        return
    # A little less than a day, so working at the same hour every day still makes a copy each time.
    if not db.execute("SELECT 1 FROM home_backups WHERE home_id=? AND label=? AND created_at>?", (home_id, DAILY_COPY, int(time.time()) - 18 * 3600)).fetchone():
        keep_backup(db, home_id, DAILY_COPY)


class PanelbookServer(ThreadingHTTPServer):
    daemon_threads = True
    presence_lease = 180
    presence_grace = 8

    def __init__(self, address, db_path, secure_cookies=False, local_mode=False):
        super().__init__(address, PanelbookHandler)
        self.db_path = db_path
        self.secure_cookies = secure_cookies
        self.local_mode = local_mode
        self.setup_token = secrets.token_urlsafe(18)
        self.login_failures = {}
        self.signups = []
        self.login_lock = threading.Lock()
        self.presence_lock = threading.Lock()
        self.presence_stop = threading.Event()
        self.presence_tabs = {}
        self.presence_seen = False
        self.presence_empty_since = None
        self.presence_thread = None
        self.update_checks = os.environ.get("PANELBOOK_UPDATE_CHECK", "on").strip().lower() not in ("off", "0", "no", "false")
        self.update_lock = threading.Lock()
        self.update_state = {"at": 0, "ok": False, "releases": []}
        # Set by container/start.py. Without it, only a new image or a new download brings a new version.
        launcher = os.environ.get("PANELBOOK_LAUNCHER", "")
        self.launcher = int(launcher) if launcher.isdecimal() and not local_mode else 0
        self.update_store = Path(db_path).parent / "app"
        self.install_lock = threading.Lock()
        self.last_used = time.monotonic()
        self.update_retry = 0
        self.exit_code = 0
        with database(db_path) as db:
            row = db.execute("SELECT auto_close FROM users WHERE is_local=1").fetchone()
            self.auto_close_enabled = bool(row and row["auto_close"])

    def newer_version(self, age=UPDATE_AGE):
        """What GitHub last said about new versions. It is only asked for an administrator or to update by itself, and not often."""
        with self.update_lock:
            state = self.update_state
            if time.time() - state["at"] > (age if state["ok"] else min(age, UPDATE_AGE_FRESH)):
                try:
                    facts = ("tag_name", "draft", "prerelease", "assets")
                    releases = [{name: release[name] for name in facts if name in release} for release in fetch_releases()]
                    self.update_state = {"at": time.time(), "ok": True, "releases": releases}
                except Exception as error:
                    print("Could not check for a new version: %s" % error, file=sys.stderr)
                    self.update_state = {**state, "at": time.time(), "ok": False}
            state = self.update_state
        return {"ok": state["ok"], "release": newer_release(self.update_settings()["channel"], state["releases"])}

    def update_channels(self):
        alpha = os.environ.get("PANELBOOK_ALPHA_CHANNEL", "").strip().lower() in ("on", "1", "yes", "true")
        return CHANNELS if alpha or channel_of(VERSION) == "alpha" else CHANNELS[:2]

    def update_settings(self):
        with database(self.db_path) as db:
            row = db.execute("SELECT channel,automatic FROM update_settings WHERE id=1").fetchone()
        chosen = self.launcher and row["channel"] in self.update_channels()
        return {"channel": row["channel"] if chosen else channel_of(VERSION), "automatic": bool(self.launcher and row["automatic"])}

    def failed_update(self):
        """The version that was tried last and did not start, as container/start.py wrote it down."""
        try:
            failed = json.loads((self.update_store / "state.json").read_text("utf-8")).get("failed")
            return {"version": str(failed["version"]), "at": int(failed["at"])} if failed else None
        except (OSError, ValueError, AttributeError, KeyError, TypeError):
            return None

    def update_answer(self, age=UPDATE_AGE):
        """What an administrator sees about new versions."""
        state = self.newer_version(age)
        release = state["release"] and {name: value for name, value in state["release"].items() if name != "file"}
        answer = {"checked": state["ok"], "release": release, "self": None}
        if self.launcher:
            settings = self.update_settings()
            answer["self"] = {**settings, "channels": self.update_channels(), "failed": self.failed_update(),
                              "ahead": CHANNELS.index(channel_of(VERSION)) > CHANNELS.index(settings["channel"])}
        return answer

    def install_update(self, release):
        """Downloads a version and leaves it for the launcher. Call restart() afterwards."""
        if not self.install_lock.acquire(blocking=False):
            raise ApiError(409, "An update is already being installed.")
        try:
            self.update_store.mkdir(parents=True, exist_ok=True)
            download_release(release, self.update_store, self.launcher)
            write_whole(self.update_store / "next.json", json.dumps({"version": release["version"]}))
        except BaseException:
            self.install_lock.release()
            raise

    def restart(self):
        """Ends the server so the launcher starts it again, with the version that is ready."""
        self.exit_code = RESTART
        threading.Thread(target=self.shutdown, daemon=True).start()

    def update_when_quiet(self):
        """Installs a new version if that is switched on and nobody is using Panelbook. Returns its number."""
        now = time.monotonic()
        if now - self.last_used < UPDATE_QUIET or now < self.update_retry or not self.update_settings()["automatic"]:
            return None
        release = self.newer_version()["release"]
        if release is None or release["version"] == (self.failed_update() or {}).get("version"):
            return None
        try:
            self.install_update(release)
        except Exception as error:
            print("Could not install Panelbook %s: %s" % (release["version"], error), file=sys.stderr)
            self.update_retry = now + UPDATE_RETRY
            return None
        print("Installing Panelbook %s, because nobody is using Panelbook now." % release["version"], flush=True)
        self.restart()
        return release["version"]

    def watch_updates(self):
        while not self.presence_stop.wait(60):
            try:
                if self.update_when_quiet():
                    return
            except Exception as error:
                print("Could not look for an update: %s" % error, file=sys.stderr)

    def set_auto_close(self, enabled):
        with self.presence_lock:
            self.auto_close_enabled = enabled

    def record_presence(self, tab_id, active):
        with self.presence_lock:
            now = time.monotonic()
            if active:
                self.presence_tabs[tab_id] = now
            else:
                self.presence_tabs.pop(tab_id, None)
            self.presence_seen = True
            self.presence_empty_since = None if self.presence_tabs else now
            if self.presence_thread is None:
                self.presence_thread = threading.Thread(target=self.watch_presence, daemon=True)
                self.presence_thread.start()

    def watch_presence(self):
        while not self.presence_stop.wait(1):
            with self.presence_lock:
                now = time.monotonic()
                self.presence_tabs = {tab: seen for tab, seen in self.presence_tabs.items()
                                      if now - seen < self.presence_lease}
                if self.presence_tabs:
                    self.presence_empty_since = None
                elif self.presence_seen and self.presence_empty_since is None:
                    self.presence_empty_since = now
                should_close = (self.auto_close_enabled and self.presence_seen
                                and self.presence_empty_since is not None
                                and now - self.presence_empty_since >= self.presence_grace)
                if should_close:
                    self.auto_close_enabled = False
            if should_close:
                print("All local Panelbook tabs closed; stopping the server.", flush=True)
                self.shutdown()
                return

    def server_close(self):
        self.presence_stop.set()
        super().server_close()


class PanelbookHandler(BaseHTTPRequestHandler):
    server: PanelbookServer
    timeout = REQUEST_TIMEOUT
    renewed = None

    def log_message(self, format, *args):
        print("%s - %s" % (self.address_string(), format % args), flush=True)

    def log_request(self, code="-", size="-"):
        # Every open page asks for these all day long.
        if str(getattr(code, "value", code)) != "200" or urlsplit(self.path).path not in QUIET_PATHS:
            super().log_request(code, size)

    def json_response(self, data, status=200, cookie=None):
        cookie = cookie or self.renewed
        body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        if status == 401 and self.path.startswith("/api/v1"):
            self.send_header("WWW-Authenticate", "Bearer")
        self.end_headers()
        self.wfile.write(body)

    def send_body(self, body, content_type, cache="no-store"):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def request_json(self, limit=MAX_BODY):
        if self.headers.get("Content-Type", "").split(";")[0].strip() != "application/json":
            raise ApiError(415, "Expected JSON.")
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length < 1 or length > limit:
                raise ApiError(413, "Request is empty or too large.")
            data = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeDecodeError, json.JSONDecodeError):
            raise ApiError(400, "Invalid JSON.")
        if not isinstance(data, dict):
            raise ApiError(400, "Expected a JSON object.")
        return data

    def same_origin(self):
        origin = self.headers.get("Origin", "")
        try:
            parsed = urlsplit(origin)
            expected_scheme = "https" if self.server.secure_cookies else "http"
            return bool(origin) and parsed.netloc.lower() == self.headers.get("Host", "").lower() and parsed.scheme == expected_scheme
        except ValueError:
            return False

    def session(self, db):
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
            token = cookie["panelbook_session"].value
        except (KeyError, ValueError):
            return None
        digest = hashlib.sha256(token.encode("utf-8")).hexdigest()
        user = db.execute("""SELECT s.token_hash,s.csrf,s.expires_at,u.id,u.username,u.is_admin,u.is_super_admin,u.is_local
                             FROM sessions s JOIN users u ON u.id=s.user_id
                             WHERE s.token_hash=? AND s.expires_at>?""", (digest, int(time.time()))).fetchone()
        if user is not None and user["is_local"] and not self.is_local_request():
            return None
        if user is not None and user["expires_at"] < time.time() + SESSION_AGE - SESSION_RENEW:
            db.execute("UPDATE sessions SET expires_at=? WHERE token_hash=?", (int(time.time()) + SESSION_AGE, digest))
            db.commit()
            self.renewed = self.session_cookie(token)
        return user

    def visitor(self):
        """Where a request comes from. Behind an HTTPS proxy that is the last public address it was passed on for."""
        address = self.client_address[0]
        try:
            if self.server.secure_cookies and ipaddress.ip_address(address).is_private:
                passed = [ipaddress.ip_address(part.strip()) for part in self.headers.get("X-Forwarded-For", "").split(",") if part.strip()]
                passed = [getattr(hop, "ipv4_mapped", None) or hop for hop in passed]
                hops = [hop for hop in reversed(passed) if not hop.is_private]
                if len(hops) > 1 and any(hops[0] in block for block in CLOUDFLARE):
                    hops.pop(0)
                if hops and hops[0].version == 6:  # One connection has a whole /64 to itself.
                    return str(ipaddress.ip_network("%s/64" % hops[0], strict=False))
                return str(hops[0]) if hops else address
        except ValueError:
            pass
        return address

    def is_local_request(self):
        if not self.server.local_mode:
            return False
        try:
            address = ipaddress.ip_address(self.client_address[0])
            host = urlsplit("http://" + self.headers.get("Host", "")).hostname
            return address.is_loopback and host in ("127.0.0.1", "localhost", "::1")
        except ValueError:
            return False

    def require_user(self, db, mutate=False):
        user = self.session(db)
        if user is None:
            raise ApiError(401, "Sign in to continue.")
        if mutate and not hmac.compare_digest(self.headers.get("X-Panelbook-CSRF", ""), user["csrf"]):
            raise ApiError(403, "Invalid request token. Reload the page and try again.")
        path = urlsplit(self.path).path
        if path not in QUIET_PATHS and not path.startswith("/api/update/notice"):
            self.server.last_used = time.monotonic()
        return user

    def require_role(self, db, home_id, user_id, allowed):
        membership = db.execute("SELECT role FROM memberships WHERE home_id=? AND user_id=?", (home_id, user_id)).fetchone()
        if membership is None or membership["role"] not in allowed:
            raise ApiError(403, "You do not have access to change this home.")
        return membership["role"]

    def session_cookie(self, token, clear=False):
        parts = ["panelbook_session=" + ("" if clear else token), "Path=/", "HttpOnly", "SameSite=Strict"]
        parts.append("Max-Age=0" if clear else "Max-Age=" + str(SESSION_AGE))
        if self.server.secure_cookies:
            parts.append("Secure")
        return "; ".join(parts)

    def create_session(self, db, user_id):
        token = secrets.token_urlsafe(32)
        csrf = secrets.token_urlsafe(32)
        db.execute("DELETE FROM sessions WHERE expires_at<=?", (int(time.time()),))
        db.execute("INSERT INTO sessions(token_hash,csrf,user_id,expires_at) VALUES(?,?,?,?)",
                   (hashlib.sha256(token.encode()).hexdigest(), csrf, user_id, int(time.time()) + SESSION_AGE))
        return token

    def dispatch(self, method):
        try:
            path = urlsplit(self.path).path
            if path == "/api/v1" or path.startswith("/api/v1/"):
                # Only a token counts here, never a cookie, so another site can't act for a signed-in user.
                self.agent_route(method, path.strip("/").split("/")[2:])
                return
            if method != "GET" and not self.same_origin():
                raise ApiError(403, "Request origin is not allowed.")
            if method == "GET":
                self.get_route(path)
            elif method == "POST":
                self.post_route(path)
            elif method == "PUT":
                self.put_route(path)
            elif method == "DELETE":
                self.delete_route(path)
        except ApiError as error:
            self.json_response({"error": str(error)}, error.status)
        except agent_api.AgentError as error:
            self.json_response({"error": str(error), **({"problems": error.problems} if error.problems else {})}, error.status)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            print("Request failed:", repr(error), flush=True)
            self.json_response({"error": "The server could not complete the request."}, 500)

    def do_GET(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_PUT(self):
        self.dispatch("PUT")

    def do_DELETE(self):
        self.dispatch("DELETE")

    def require_token(self, db):
        """The API token on this request, with its user. Its rights never exceed the user's own role in a home."""
        scheme, _, value = self.headers.get("Authorization", "").partition(" ")
        if scheme.lower() != "bearer" or not value.strip():
            raise ApiError(401, "Send your Panelbook token in the header \"Authorization: Bearer pb_...\". The user makes one in Panelbook under Files & account, AI access.")
        token = db.execute("""SELECT t.id,t.name,t.home_id,t.can,t.expires_at,t.last_used_at,t.user_id,u.is_local FROM api_tokens t
                              JOIN users u ON u.id=t.user_id WHERE t.token_hash=?""", (hashlib.sha256(value.strip().encode("utf-8")).hexdigest(),)).fetchone()
        now = int(time.time())
        if token is None or token["is_local"] and not self.is_local_request():
            raise ApiError(401, "This token is not valid. It may have been revoked. Ask the user for a new one.")
        if token["expires_at"] is not None and token["expires_at"] <= now:
            raise ApiError(401, "This token has expired. Ask the user for a new one.")
        if token["last_used_at"] is None or token["last_used_at"] < now - 60:
            db.execute("UPDATE api_tokens SET last_used_at=? WHERE id=?", (now, token["id"]))
            db.commit()
        self.server.last_used = time.monotonic()
        return token

    def agent_homes(self, db, token):
        rows = db.execute("""SELECT h.id,h.name,h.content,h.revision,m.role FROM homes h JOIN memberships m ON m.home_id=h.id
                             WHERE m.user_id=? AND (? IS NULL OR h.id=?) ORDER BY h.id""", (token["user_id"], token["home_id"], token["home_id"])).fetchall()
        can = [name for name in token["can"].split() if name in agent_api.PERMISSIONS]
        return {row["id"]: (row, can if row["role"] in ("owner", "editor") else []) for row in rows}

    def agent_route(self, method, parts):
        """Requests from AI agents and scripts. agent_api.GUIDE documents them."""
        if not parts and method == "GET":
            self.send_body(agent_api.GUIDE.encode("utf-8"), "text/markdown; charset=utf-8")
            return
        query = {key: values[-1] for key, values in parse_qs(urlsplit(self.path).query).items()}
        with database(self.server.db_path) as db:
            token = self.require_token(db)
            homes = self.agent_homes(db, token)
            if parts == ["homes"] and method == "GET":
                self.json_response({"token": {"name": token["name"], "expires": None if token["expires_at"] is None else datetime.fromtimestamp(token["expires_at"], timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")},
                                    "homes": [{"id": row["id"], "name": row["name"], "revision": row["revision"], "role": row["role"], "can": ["read", *can]} for row, can in homes.values()]})
                return
            action = parts[2] if len(parts) == 3 else ""
            if len(parts) not in (2, 3) or parts[0] != "homes" or (method, action) not in (("GET", ""), ("GET", "image"), ("POST", "apply")):
                raise ApiError(404, "Not found. GET /api/v1 lists what there is.")
            home_id = int(parts[1]) if parts[1].isdecimal() and len(parts[1]) < 16 else 0
            if home_id not in homes:
                raise ApiError(404, "This token can't open that home. It can open: %s." % (", ".join("%d (%s)" % (key, row["name"]) for key, (row, _) in homes.items()) or "none"))
            row, can = homes[home_id]
            if method == "POST":
                self.agent_apply(db, token, home_id, can, query)
                return
            book = agent_api.Book(json.loads(row["content"]))
            if action == "image":
                room = book.plan(query["room"]) if query.get("room") else None
                floor = next((item for item in book.floors if agent_api.norm(item["name"]) == agent_api.norm(query.get("floor"))), None)
                if room is None and floor is None:
                    raise ApiError(404, "Add ?floor= or ?room= with a name. Floors: %s. Rooms with a plan: %s." %
                                   (", ".join(item["name"] for item in book.floors) or "none", ", ".join(item["name"] for item in book.rooms) or "none"))
                self.send_body(agent_api.draw(book, None if room else floor, room), "image/png")
                return
            self.json_response({"id": home_id, "revision": row["revision"], "role": row["role"], "can": ["read", *can], **book.describe()})

    def agent_apply(self, db, token, home_id, can, query):
        if not can:
            raise ApiError(403, "This token can only read this home.")
        document = self.request_json(MAX_AGENT_BODY)
        dry_run = document.get("dry_run") is True or query.get("dry_run", "") in ("1", "true", "yes")
        # Everything from reading to saving happens in one transaction, so nobody else's changes are lost.
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT content,revision FROM homes WHERE id=?", (home_id,)).fetchone()
        update = agent_api.Update(json.loads(row["content"]), can)
        original = agent_api.Book(json.loads(row["content"])).home
        changed = update.run(document) != original
        clean = validate_home(update.home)
        revision = row["revision"]
        if changed and not dry_run:
            content = json.dumps(clean, separators=(",", ":"))
            require_space(db, owner_of(db, home_id), content, home_id)
            keep_backup(db, home_id, "Before changes by %s" % token["name"], token["id"])
            revision += 1
            db.execute("UPDATE homes SET name=?,content=?,revision=? WHERE id=?", (clean["name"], content, revision, home_id))
        db.commit()
        self.json_response({"saved": bool(changed and not dry_run), "dry_run": dry_run, "revision": revision, **update.result()})

    def get_route(self, path):
        if path in STATIC:
            filename, content_type = STATIC[path]
            body = (ROOT / filename).read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "same-origin")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Content-Security-Policy", "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'")
            self.end_headers()
            self.wfile.write(body)
            return
        if path in ICONS:
            self.send_body(ICONS[path], "image/png", "public, max-age=86400")
            return
        with database(self.server.db_path) as db:
            if path == "/api/update/check":
                user = self.require_user(db)
                if not self.server.local_mode or not user["is_admin"] or os.name != "nt" or not getattr(sys, "frozen", False) or not PROGRAM_LAYOUT:
                    raise ApiError(403, "Automatic updates require the Windows portable app and an administrator account.")
                try:
                    release = available_release()
                except Exception as error:
                    raise ApiError(503, "Could not check GitHub releases: %s" % error)
                self.json_response({"release": None if release is None else {"version": release["version"]}})
                return
            if path in ("/api/update/notice", "/api/update/notice/fresh", "/api/update/notice/now"):
                user = self.require_user(db)
                if not user["is_admin"]:
                    raise ApiError(403, "Only an administrator can check for new versions.")
                # The Windows app has its own button for this.
                if self.server.local_mode or not self.server.update_checks:
                    self.json_response({"checked": False, "release": None})
                    return
                db.commit()  # Nobody else should wait for GitHub.
                self.json_response(self.server.update_answer(UPDATE_AGE_NOW if path.endswith("now") else UPDATE_AGE_FRESH if path.endswith("fresh") else UPDATE_AGE))
                return
            if path == "/api/status":
                user = self.session(db)
                needs_setup = db.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0
                require_setup_code = bool(db.execute("SELECT require_setup_code FROM registration_settings WHERE id=1").fetchone()[0])
                cookie = None
                if user is None and self.is_local_request():
                    local_user = db.execute("SELECT id FROM users WHERE is_local=1").fetchone()
                    if local_user:
                        token = self.create_session(db, local_user["id"])
                        db.commit()
                        cookie = self.session_cookie(token)
                        user = db.execute("""SELECT s.token_hash,s.csrf,s.expires_at,u.id,u.username,u.is_admin,u.is_super_admin,u.is_local
                            FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?""",
                            (hashlib.sha256(token.encode()).hexdigest(),)).fetchone()
                self.json_response({"version": VERSION, "needsSetup": needs_setup, "requireSetupCode": require_setup_code, "localMode": self.server.local_mode,
                                    "canUseLocal": bool(needs_setup and self.is_local_request()),
                                    "autoClose": bool(user and user["is_local"] and self.server.auto_close_enabled),
                                    "canUpdate": bool(user and user["is_admin"] and self.server.local_mode and os.name == "nt" and getattr(sys, "frozen", False) and PROGRAM_LAYOUT),
                                    "user": None if user is None else {"id": user["id"], "username": user["username"], "isAdmin": bool(user["is_admin"]), "isSuperAdmin": bool(user["is_super_admin"]), "isLocal": bool(user["is_local"])},
                                    "news": bool(user) and has_news(db.execute("SELECT seen_version FROM users WHERE id=?", (user["id"],)).fetchone()[0]),
                                    "csrf": None if user is None else user["csrf"]}, cookie=cookie)
                return
            user = self.require_user(db)
            if path == "/api/workspace":
                if not db.execute("SELECT 1 FROM memberships WHERE user_id=?", (user["id"],)).fetchone():
                    # A shared home can be deleted by its owner; give the account a fresh home.
                    create_home(db, user["id"])
                    db.commit()
                rows = db.execute("""SELECT h.id,h.name,h.content,h.revision,m.role,
                                            (SELECT u.username FROM memberships o JOIN users u ON u.id=o.user_id WHERE o.home_id=h.id AND o.role='owner') AS owner
                                     FROM homes h JOIN memberships m ON m.home_id=h.id WHERE m.user_id=? ORDER BY h.id""", (user["id"],)).fetchall()
                homes = [{"id": row["id"], **json.loads(row["content"]), "revision": row["revision"], "role": row["role"],
                          **({} if row["role"] == "owner" else {"sharedBy": row["owner"]})} for row in rows]
                self.json_response({"homes": homes})
                return
            if path == "/api/revisions":
                rows = db.execute("SELECT h.id,h.revision FROM homes h JOIN memberships m ON m.home_id=h.id WHERE m.user_id=?", (user["id"],)).fetchall()
                self.json_response({"homes": {str(row["id"]): row["revision"] for row in rows}, "version": VERSION})
                return
            if path == "/api/tokens":
                db.execute("DELETE FROM api_tokens WHERE expires_at<?", (int(time.time()) - 30 * 86400,))
                rows = db.execute("""SELECT t.id,t.name,t.hint,t.can,t.home_id,t.created_at,t.expires_at,t.last_used_at,h.name AS home FROM api_tokens t
                                     LEFT JOIN homes h ON h.id=t.home_id WHERE t.user_id=? ORDER BY t.id DESC""", (user["id"],)).fetchall()
                self.json_response({"tokens": [{"id": row["id"], "name": row["name"], "hint": row["hint"], "can": row["can"].split(), "homeId": row["home_id"], "homeName": row["home"],
                                                "createdAt": row["created_at"], "expiresAt": row["expires_at"], "lastUsedAt": row["last_used_at"]} for row in rows]})
                return
            if path == "/api/users":
                if not user["is_admin"]:
                    raise ApiError(403, "Only an administrator can see the user list.")
                users = db.execute("SELECT id,username,is_admin,is_super_admin FROM users ORDER BY username COLLATE NOCASE").fetchall()
                self.json_response({"users": [{"id": row["id"], "username": row["username"], "isAdmin": bool(row["is_admin"]), "isSuperAdmin": bool(row["is_super_admin"])}
                                              for row in users]})
                return
            if path == "/api/setup-codes":
                if not user["is_admin"] or user["is_local"]:
                    raise ApiError(403, "Only an administrator can manage setup codes.")
                rows = db.execute("SELECT id,unlimited FROM setup_codes ORDER BY id DESC").fetchall()
                self.json_response({"codes": [{"id": row["id"], "unlimited": bool(row["unlimited"])} for row in rows]})
                return
            parts = path.strip("/").split("/")
            if len(parts) == 4 and parts[0] == "api" and parts[1] == "homes" and parts[3] == "members":
                home_id = int(parts[2]) if parts[2].isdecimal() else 0
                self.require_role(db, home_id, user["id"], ("owner",))
                rows = db.execute("""SELECT u.id,u.username,m.role FROM memberships m JOIN users u ON u.id=m.user_id
                                     WHERE m.home_id=? ORDER BY u.username COLLATE NOCASE""", (home_id,)).fetchall()
                self.json_response({"members": [dict(row) for row in rows]})
                return
            if len(parts) == 4 and parts[0] == "api" and parts[1] == "homes" and parts[3] == "backups":
                home_id = int(parts[2]) if parts[2].isdecimal() else 0
                self.require_role(db, home_id, user["id"], ("owner", "editor"))
                rows = db.execute("SELECT id,label,created_at FROM home_backups WHERE home_id=? ORDER BY id DESC", (home_id,)).fetchall()
                self.json_response({"backups": [{"id": row["id"], "label": row["label"], "createdAt": row["created_at"]} for row in rows]})
                return
        raise ApiError(404, "Not found.")

    def post_route(self, path):
        public = path in PUBLIC_POSTS
        with database(self.server.db_path) as db:
            # Check the session before reading the body so only signed-in
            # users can send large requests.
            user = None if public else self.require_user(db, mutate=True)
            data = self.request_json(MAX_PUBLIC_BODY if public else MAX_BODY)
            if path == "/api/setup":
                db.execute("BEGIN IMMEDIATE")
                if db.execute("SELECT COUNT(*) FROM users").fetchone()[0]:
                    raise ApiError(409, "Initial setup is complete.")
                if not hmac.compare_digest(str(data.get("setupToken", "")), self.server.setup_token):
                    raise ApiError(403, "Enter the setup code shown by the server.")
                username = self.valid_username(data.get("username"))
                cursor = db.execute("INSERT INTO users(username,password_hash,is_admin,is_super_admin,seen_version) VALUES(?,?,1,1,?)",
                                    (username, password_hash(data.get("password")), VERSION))
                # New accounts need a code unless the owner opens the server to anyone.
                db.execute("UPDATE registration_settings SET require_setup_code=? WHERE id=1", (int(data.get("openRegistration") is not True),))
                create_home(db, cursor.lastrowid)
                token = self.create_session(db, cursor.lastrowid)
                db.commit()
                self.server.setup_token = ""
                self.json_response({"ok": True}, 201, self.session_cookie(token))
                return
            if path == "/api/setup/local":
                if not self.is_local_request():
                    raise ApiError(403, "Local-only access is available only on this machine.")
                db.execute("BEGIN IMMEDIATE")
                if db.execute("SELECT COUNT(*) FROM users").fetchone()[0]:
                    raise ApiError(409, "Initial setup is complete.")
                cursor = db.execute("INSERT INTO users(username,password_hash,is_admin,is_super_admin,is_local,auto_close,seen_version) VALUES('Local','',1,1,1,1,?)", (VERSION,))
                create_home(db, cursor.lastrowid)
                token = self.create_session(db, cursor.lastrowid)
                db.commit()
                self.server.setup_token = ""
                self.server.set_auto_close(True)
                self.json_response({"ok": True}, 201, self.session_cookie(token))
                return
            if path == "/api/login":
                username = str(data.get("username", ""))
                password = str(data.get("password", ""))
                key = (self.visitor(), username.lower()[:80])
                with self.server.login_lock:
                    recent = time.time() - 600
                    self.server.login_failures = {who: at for who, at in self.server.login_failures.items() if at[-1] > recent}
                    attempts = [at for at in self.server.login_failures.get(key, []) if at > recent]
                    # One address can't go through many usernames either. A shared proxy address says too little for that.
                    tried = 0 if ipaddress.ip_network(key[0]).is_private else sum(len(at) for who, at in self.server.login_failures.items() if who[0] == key[0])
                    if len(attempts) >= 8 or tried >= 40:
                        raise ApiError(429, "Too many sign-in attempts. Try again later.")
                row = db.execute("SELECT id,password_hash FROM users WHERE username=? COLLATE NOCASE", (username,)).fetchone()
                valid = password_matches(password, row["password_hash"] if row else NO_PASSWORD) and row is not None
                if not valid:
                    with self.server.login_lock:
                        self.server.login_failures[key] = attempts + [time.time()]
                    raise ApiError(401, "Invalid username or password.")
                with self.server.login_lock:
                    self.server.login_failures.pop(key, None)
                token = self.create_session(db, row["id"])
                db.commit()
                self.json_response({"ok": True}, cookie=self.session_cookie(token))
                return
            if path == "/api/register":
                code = data.get("setupCode", "")
                if not isinstance(code, str):
                    raise ApiError(403, "Invalid setup code.")
                username = self.valid_username(data.get("username"))
                db.execute("BEGIN IMMEDIATE")
                if not db.execute("SELECT 1 FROM users LIMIT 1").fetchone():
                    raise ApiError(409, "Create the first account through initial setup.")
                require_code = db.execute("SELECT require_setup_code FROM registration_settings WHERE id=1").fetchone()[0]
                if require_code and not code:
                    raise ApiError(403, "Enter a setup code to create an account.")
                code_row = None
                if code:
                    if not 16 <= len(code) <= 256:
                        raise ApiError(403, "Invalid setup code.")
                    code_hash = hashlib.sha256(code.encode("utf-8")).hexdigest()
                    code_row = db.execute("SELECT id,unlimited FROM setup_codes WHERE code_hash=?", (code_hash,)).fetchone()
                    if code_row is None:
                        raise ApiError(403, "Invalid setup code.")
                if code_row is None:
                    self.count_signup()
                new_hash = password_hash(data.get("password"))
                try:
                    cursor = db.execute("INSERT INTO users(username,password_hash,seen_version) VALUES(?,?,?)", (username, new_hash, VERSION))
                except sqlite3.IntegrityError:
                    raise ApiError(409, "That username is already in use.")
                create_home(db, cursor.lastrowid)
                if code_row is not None and not code_row["unlimited"]:
                    db.execute("DELETE FROM setup_codes WHERE id=?", (code_row["id"],))
                token = self.create_session(db, cursor.lastrowid)
                db.commit()
                self.json_response({"ok": True}, 201, self.session_cookie(token))
                return
            if public:
                raise ApiError(404, "Not found.")
            if path == "/api/account/convert":
                if not user["is_local"] or not self.is_local_request():
                    raise ApiError(403, "Only a local-only workspace can be converted here.")
                username = self.valid_username(data.get("username"))
                new_hash = password_hash(data.get("password"))
                try:
                    db.execute("UPDATE users SET username=?,password_hash=?,is_local=0,auto_close=0 WHERE id=?",
                               (username, new_hash, user["id"]))
                except sqlite3.IntegrityError:
                    raise ApiError(409, "That username is already in use.")
                db.execute("UPDATE registration_settings SET require_setup_code=1 WHERE id=1")
                db.execute("DELETE FROM sessions WHERE user_id=? AND token_hash<>?", (user["id"], user["token_hash"]))
                db.commit()
                self.server.set_auto_close(False)
                self.json_response({"ok": True})
                return
            if path == "/api/local/auto-close":
                if not user["is_local"] or not self.is_local_request():
                    raise ApiError(403, "Automatic close is only available in a local-only workspace.")
                enabled = data.get("enabled")
                if type(enabled) is not bool:
                    raise ApiError(400, "Choose whether to close Panelbook with its tabs.")
                db.execute("UPDATE users SET auto_close=? WHERE id=?", (int(enabled), user["id"]))
                db.commit()
                self.server.set_auto_close(enabled)
                self.json_response({"autoClose": enabled})
                return
            if path == "/api/local/presence":
                if not user["is_local"] or not self.is_local_request():
                    raise ApiError(403, "Tab presence is only available in a local-only workspace.")
                tab_id, active = data.get("tabId"), data.get("active")
                if not isinstance(tab_id, str) or not re.fullmatch(r"[A-Za-z0-9-]{16,64}", tab_id) or type(active) is not bool:
                    raise ApiError(400, "Invalid tab presence.")
                self.server.record_presence(tab_id, active)
                self.json_response({"autoClose": self.server.auto_close_enabled})
                return
            if path == "/api/account/news":
                db.execute("UPDATE users SET seen_version=? WHERE id=?", (VERSION, user["id"]))
                db.commit()
                self.json_response({"ok": True})
                return
            if path == "/api/account/password":
                if user["is_local"]:
                    raise ApiError(409, "Create a login before changing the password.")
                row = db.execute("SELECT password_hash FROM users WHERE id=?", (user["id"],)).fetchone()
                if not password_matches(data.get("currentPassword"), row["password_hash"]):
                    raise ApiError(403, "Current password is incorrect.")
                new_hash = password_hash(data.get("newPassword"))
                db.execute("UPDATE users SET password_hash=? WHERE id=?", (new_hash, user["id"]))
                db.execute("DELETE FROM sessions WHERE user_id=? AND token_hash<>?", (user["id"], user["token_hash"]))
                db.execute("DELETE FROM api_tokens WHERE user_id=?", (user["id"],))
                db.commit()
                self.json_response({"ok": True})
                return
            if path == "/api/logout":
                db.execute("DELETE FROM sessions WHERE token_hash=?", (user["token_hash"],))
                db.commit()
                self.json_response({"ok": True}, cookie=self.session_cookie("", clear=True))
                return
            if path == "/api/homes":
                name = data.get("name", "")
                if not isinstance(name, str) or not name.strip() or len(name) > 80:
                    raise ApiError(400, "Enter a home name up to 80 characters.")
                home = create_home(db, user["id"], name.strip())
                db.commit()
                self.json_response({"home": home}, 201)
                return
            if path == "/api/users":
                if not user["is_admin"]:
                    raise ApiError(403, "Only an administrator can create users.")
                if user["is_local"]:
                    raise ApiError(409, "Create a login before adding users.")
                username = self.valid_username(data.get("username"))
                try:
                    cursor = db.execute("INSERT INTO users(username,password_hash,seen_version) VALUES(?,?,?)", (username, password_hash(data.get("password")), VERSION))
                except sqlite3.IntegrityError:
                    raise ApiError(409, "That username is already in use.")
                create_home(db, cursor.lastrowid)
                db.commit()
                self.json_response({"user": {"id": cursor.lastrowid, "username": username}}, 201)
                return
            if path == "/api/setup-codes":
                if not user["is_admin"] or user["is_local"]:
                    raise ApiError(403, "Only an administrator can manage setup codes.")
                if type(data.get("unlimited")) is not bool:
                    raise ApiError(400, "Choose a one-time or unlimited-use code.")
                code = secrets.token_urlsafe(24)
                cursor = db.execute("INSERT INTO setup_codes(code_hash,unlimited,created_by) VALUES(?,?,?)",
                                    (hashlib.sha256(code.encode()).hexdigest(), int(data["unlimited"]), user["id"]))
                db.commit()
                self.json_response({"id": cursor.lastrowid, "code": code, "unlimited": data["unlimited"]}, 201)
                return
            if path == "/api/admin/registration":
                if not user["is_super_admin"] or user["is_local"]:
                    raise ApiError(403, "Only the super admin can change registration settings.")
                required = data.get("requireSetupCode")
                if type(required) is not bool:
                    raise ApiError(400, "Choose whether setup codes are required.")
                db.execute("UPDATE registration_settings SET require_setup_code=? WHERE id=1", (int(required),))
                db.commit()
                self.json_response({"requireSetupCode": required})
                return
            parts = path.strip("/").split("/")
            if len(parts) == 4 and parts[:2] == ["api", "users"] and parts[3] == "admin":
                if not user["is_super_admin"]:
                    raise ApiError(403, "Only the super admin can assign administrators.")
                target = self.require_admin_target(db, user, parts[2])
                if type(data.get("isAdmin")) is not bool:
                    raise ApiError(400, "Choose whether this user is an administrator.")
                db.execute("UPDATE users SET is_admin=? WHERE id=?", (int(data["isAdmin"]), target["id"]))
                db.commit()
                self.json_response({"ok": True})
                return
            if len(parts) == 4 and parts[:2] == ["api", "users"] and parts[3] == "password":
                target = self.require_admin_target(db, user, parts[2])
                new_hash = password_hash(data.get("password"))
                db.execute("UPDATE users SET password_hash=? WHERE id=?", (new_hash, target["id"]))
                db.execute("DELETE FROM sessions WHERE user_id=?", (target["id"],))
                db.execute("DELETE FROM api_tokens WHERE user_id=?", (target["id"],))
                db.commit()
                self.json_response({"ok": True})
                return
            if path == "/api/tokens":
                self.json_response(self.create_token(db, user, data), 201)
                return
            if len(parts) == 4 and parts[:2] == ["api", "homes"] and parts[3] == "members":
                home_id = int(parts[2]) if parts[2].isdecimal() else 0
                self.require_role(db, home_id, user["id"], ("owner",))
                username = data.get("username")
                if data.get("role") not in ("editor", "viewer"):
                    raise ApiError(400, "Choose editor or viewer access.")
                target = db.execute("SELECT id FROM users WHERE username=? COLLATE NOCASE", (username.strip() if isinstance(username, str) else "",)).fetchone()
                if target is None:
                    raise ApiError(404, "No account has that username. Ask them for the exact spelling.")
                if target["id"] == user["id"]:
                    raise ApiError(400, "This is already your home.")
                db.execute("""INSERT INTO memberships(home_id,user_id,role) VALUES(?,?,?)
                              ON CONFLICT(home_id,user_id) DO UPDATE SET role=excluded.role""", (home_id, target["id"], data["role"]))
                db.commit()
                self.json_response({"ok": True}, 201)
                return
            if len(parts) == 4 and parts[:2] == ["api", "homes"] and parts[3] == "restore":
                home_id = int(parts[2]) if parts[2].isdecimal() else 0
                self.require_role(db, home_id, user["id"], ("owner", "editor"))
                db.execute("BEGIN IMMEDIATE")
                backup = db.execute("SELECT content,created_at FROM home_backups WHERE id=? AND home_id=?",
                                    (data.get("backupId") if valid_id(data.get("backupId")) else 0, home_id)).fetchone()
                if backup is None:
                    raise ApiError(404, "That restore point is no longer available.")
                clean = validate_home(json.loads(backup["content"]))
                keep_backup(db, home_id, "Before restoring an earlier version")
                db.execute("UPDATE homes SET name=?,content=?,revision=revision+1 WHERE id=?", (clean["name"], json.dumps(clean, separators=(",", ":")), home_id))
                db.commit()
                self.json_response({"ok": True})
                return
            if path == "/api/import":
                imported = self.import_legacy(db, user["id"], data)
                db.commit()
                self.json_response({"homes": imported}, 201)
                return
            if path == "/api/admin/updates":
                if not user["is_super_admin"] or user["is_local"]:
                    raise ApiError(403, "Only the super admin can change how Panelbook updates.")
                if not self.server.launcher:
                    raise ApiError(409, "This server can't update itself. Redeploy it to update.")
                channel, automatic = data.get("channel"), data.get("automatic")
                if channel is not None and channel not in self.server.update_channels() or automatic not in (None, True, False):
                    raise ApiError(400, "Choose one of the channels that are offered.")
                db.execute("UPDATE update_settings SET channel=COALESCE(?,channel),automatic=COALESCE(?,automatic) WHERE id=1",
                           (channel, None if automatic is None else int(automatic)))
                db.commit()
                self.json_response(self.server.update_answer())
                return
            if path == "/api/update/install" and self.server.launcher:
                if not user["is_admin"] or user["is_local"]:
                    raise ApiError(403, "Only an administrator can update Panelbook.")
                if not self.server.update_checks:
                    raise ApiError(409, "This server is set to never ask GitHub for new versions.")
                db.commit()
                release = self.server.newer_version(UPDATE_AGE_FRESH)["release"]
                if release is None or release["version"] != data.get("version"):
                    raise ApiError(409, "That version is no longer the newest. Check again.")
                try:
                    self.server.install_update(release)
                except ValueError as error:
                    raise ApiError(502, str(error))
                except (OSError, zipfile.BadZipFile, SyntaxError) as error:
                    print("Could not install Panelbook %s: %r" % (release["version"], error), flush=True)
                    raise ApiError(502, "Could not download or save version %s. Panelbook still runs as before." % release["version"])
                self.json_response({"ok": True})
                self.server.restart()
                return
            if path == "/api/update/install":
                if not self.server.local_mode or not user["is_admin"] or os.name != "nt" or not getattr(sys, "frozen", False) or not PROGRAM_LAYOUT:
                    raise ApiError(403, "Automatic updates require the Windows portable app and an administrator account.")
                if not (ROOT / "update-portable.ps1").is_file():
                    raise ApiError(500, "The update helper is missing from the app folder.")
                try:
                    release = available_release()
                except Exception as error:
                    raise ApiError(503, "Could not check GitHub releases: %s" % error)
                if release is None or release["version"] != data.get("version"):
                    raise ApiError(409, "The chosen update is no longer available. Check again.")
                command = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
                           str(ROOT / "update-portable.ps1"), "-AppFolder", str(APP_ROOT),
                           "-ServerPid", str(os.getpid()), "-DownloadUrl", release["url"],
                           "-ExpectedSha256", release["digest"], "-ExpectedVersion", release["version"],
                           "-HostName", self.server.server_address[0], "-Port", str(self.server.server_address[1]),
                           "-DataDir", str(self.server.db_path.parent)]
                if self.server.secure_cookies:
                    command.append("-SecureCookies")
                subprocess.Popen(command,
                                 creationflags=subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP,
                                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                 env={**os.environ, "PYINSTALLER_RESET_ENVIRONMENT": "1"})
                db.commit()
                self.json_response({"ok": True})
                threading.Thread(target=self.server.shutdown, daemon=True).start()
                return
        raise ApiError(404, "Not found.")

    def put_route(self, path):
        parts = path.strip("/").split("/")
        with database(self.server.db_path) as db:
            user = self.require_user(db, mutate=True)
            data = self.request_json()
            if len(parts) == 3 and parts[:2] == ["api", "homes"]:
                home_id = int(parts[2]) if parts[2].isdecimal() else 0
                self.require_role(db, home_id, user["id"], ("owner", "editor"))
                if self.headers.get("X-Panelbook-Version", VERSION) != VERSION:
                    # An older page doesn't know every field, so it reloads first and brings its edits along.
                    raise ApiError(412, "Panelbook was updated. Reload the page.")
                clean = validate_home(data)
                revision = data.get("revision")
                if type(revision) is not int:
                    raise ApiError(400, "Missing home revision.")
                db.execute("BEGIN IMMEDIATE")
                stored = db.execute("SELECT content,revision FROM homes WHERE id=?", (home_id,)).fetchone()
                if stored is None or stored["revision"] != revision:
                    raise ApiError(409, "This home changed in another browser. Export your changes before reloading.")
                previous = json.loads(stored["content"])
                if "rooms" not in data:
                    # A tab opened before room plans existed must not erase them.
                    clean["rooms"], clean["floors"] = previous.get("rooms", []), previous.get("floors", [])
                content = json.dumps(clean, separators=(",", ":"))
                require_space(db, owner_of(db, home_id), content, home_id)
                keep_history(db, home_id, previous, clean)
                db.execute("UPDATE homes SET name=?,content=?,revision=revision+1 WHERE id=?", (clean["name"], content, home_id))
                db.commit()
                self.json_response({"revision": revision + 1})
                return
            if len(parts) == 5 and parts[:2] == ["api", "homes"] and parts[3] == "members":
                home_id = int(parts[2]) if parts[2].isdecimal() else 0
                member_id = int(parts[4]) if parts[4].isdecimal() else 0
                self.require_role(db, home_id, user["id"], ("owner",))
                role = data.get("role")
                if role not in ("editor", "viewer"):
                    raise ApiError(400, "Choose editor or viewer access.")
                existing = db.execute("SELECT role FROM memberships WHERE home_id=? AND user_id=?", (home_id, member_id)).fetchone()
                if existing is None:
                    # Adding someone takes their username, so numbers can't be tried to find out who has an account.
                    raise ApiError(404, "User not found.")
                if existing["role"] == "owner":
                    raise ApiError(400, "The owner cannot be changed.")
                db.execute("UPDATE memberships SET role=? WHERE home_id=? AND user_id=?", (role, home_id, member_id))
                db.commit()
                self.json_response({"ok": True})
                return
        raise ApiError(404, "Not found.")

    def delete_route(self, path):
        parts = path.strip("/").split("/")
        with database(self.server.db_path) as db:
            user = self.require_user(db, mutate=True)
            if len(parts) == 3 and parts[:2] == ["api", "homes"]:
                home_id = int(parts[2]) if parts[2].isdecimal() else 0
                self.require_role(db, home_id, user["id"], ("owner",))
                self.require_other_home(db, user["id"], home_id)
                db.execute("DELETE FROM homes WHERE id=?", (home_id,))
                db.commit()
                self.json_response({"ok": True})
                return
            if len(parts) == 5 and parts[:2] == ["api", "homes"] and parts[3] == "members":
                home_id = int(parts[2]) if parts[2].isdecimal() else 0
                member_id = int(parts[4]) if parts[4].isdecimal() else 0
                if member_id == user["id"]:
                    # Any editor or viewer can leave a home shared with them.
                    self.require_role(db, home_id, user["id"], ("editor", "viewer"))
                    self.require_other_home(db, user["id"], home_id)
                else:
                    self.require_role(db, home_id, user["id"], ("owner",))
                    row = db.execute("SELECT role FROM memberships WHERE home_id=? AND user_id=?", (home_id, member_id)).fetchone()
                    if row is None or row["role"] == "owner":
                        raise ApiError(400, "The owner cannot be removed.")
                db.execute("DELETE FROM memberships WHERE home_id=? AND user_id=?", (home_id, member_id))
                db.commit()
                self.json_response({"ok": True})
                return
            if len(parts) == 3 and parts[:2] == ["api", "users"]:
                target = self.require_admin_target(db, user, parts[2])
                # Keep the deleted user's homes: the administrator becomes their owner.
                db.execute("""INSERT INTO memberships(home_id,user_id,role)
                              SELECT home_id,?,'owner' FROM memberships WHERE user_id=? AND role='owner'
                              ON CONFLICT(home_id,user_id) DO UPDATE SET role='owner'""", (user["id"], target["id"]))
                db.execute("DELETE FROM users WHERE id=?", (target["id"],))
                db.commit()
                self.json_response({"ok": True})
                return
            if len(parts) == 3 and parts[:2] == ["api", "tokens"]:
                token_id = int(parts[2]) if parts[2].isdecimal() else 0
                if not db.execute("DELETE FROM api_tokens WHERE id=? AND user_id=?", (token_id, user["id"])).rowcount:
                    raise ApiError(404, "Token not found.")
                db.commit()
                self.json_response({"ok": True})
                return
            if len(parts) == 3 and parts[:2] == ["api", "setup-codes"]:
                if not user["is_admin"] or user["is_local"]:
                    raise ApiError(403, "Only an administrator can manage setup codes.")
                code_id = int(parts[2]) if parts[2].isdecimal() else 0
                if not db.execute("DELETE FROM setup_codes WHERE id=?", (code_id,)).rowcount:
                    raise ApiError(404, "Setup code not found.")
                db.commit()
                self.json_response({"ok": True})
                return
        raise ApiError(404, "Not found.")

    def count_signup(self):
        """Slow down anyone who makes accounts in bulk on a server that is open to all."""
        now, visitor = time.time(), self.visitor()
        with self.server.login_lock:
            self.server.signups = [(at, who) for at, who in self.server.signups if at > now - 3600]
            if len(self.server.signups) >= SIGNUPS_PER_HOUR or sum(who == visitor for _, who in self.server.signups) >= SIGNUPS_PER_ADDRESS:
                raise ApiError(429, "Too many new accounts right now. Try again in an hour.")
            self.server.signups.append((now, visitor))

    def create_token(self, db, user, data):
        name, can, home_id, days = data.get("name"), data.get("can"), data.get("homeId"), data.get("days")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 60:
            raise ApiError(400, "Give the token a name of up to 60 characters.")
        if not isinstance(can, list) or any(item not in agent_api.PERMISSIONS for item in can):
            raise ApiError(400, "Choose what the token may do.")
        if days is not None and (type(days) is not int or not 1 <= days <= 365):
            raise ApiError(400, "Choose when the token expires.")
        if home_id is not None and (not valid_id(home_id) or not db.execute("SELECT 1 FROM memberships WHERE home_id=? AND user_id=?", (home_id, user["id"])).fetchone()):
            raise ApiError(403, "Choose one of your homes.")
        if db.execute("SELECT COUNT(*) FROM api_tokens WHERE user_id=?", (user["id"],)).fetchone()[0] >= MAX_TOKENS:
            raise ApiError(409, "You have %d tokens. Revoke one first." % MAX_TOKENS)
        # The token itself is never stored, so it can only be shown now.
        token, now = "pb_" + secrets.token_urlsafe(32), int(time.time())
        cursor = db.execute("INSERT INTO api_tokens(token_hash,user_id,home_id,name,hint,can,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)",
                            (hashlib.sha256(token.encode()).hexdigest(), user["id"], home_id, name.strip(), token[-4:], " ".join(item for item in agent_api.PERMISSIONS if item in can),
                             now, None if days is None else now + days * 86400))
        db.commit()
        return {"id": cursor.lastrowid, "token": token}

    def require_admin_target(self, db, user, raw_id):
        if not user["is_admin"] or user["is_local"]:
            raise ApiError(403, "Only an administrator can manage users.")
        target_id = int(raw_id) if raw_id.isdecimal() else 0
        if target_id == user["id"]:
            raise ApiError(400, "Use Password to change your own login.")
        target = db.execute("SELECT id,is_admin,is_super_admin FROM users WHERE id=?", (target_id,)).fetchone()
        if target is None:
            raise ApiError(404, "User not found.")
        if target["is_super_admin"] or target["is_admin"] and not user["is_super_admin"]:
            raise ApiError(403, "Only the super admin can manage another administrator.")
        return target

    def require_other_home(self, db, user_id, home_id):
        if not db.execute("SELECT 1 FROM memberships WHERE user_id=? AND home_id<>?", (user_id, home_id)).fetchone():
            raise ApiError(409, "Add another home first; every account needs at least one.")

    @staticmethod
    def valid_username(value):
        if not isinstance(value, str) or not 3 <= len(value) <= 40 or not all(c.isalnum() or c in "._-" for c in value):
            raise ApiError(400, "Username must be 3 to 40 letters, numbers, dots, hyphens, or underscores.")
        return value

    def import_legacy(self, db, user_id, data):
        if data.get("version") != 4:
            raise ApiError(400, "Import requires a Panelbook version 4 JSON export.")
        scope = data.get("scope")
        if scope == "everything":
            workbook = data.get("workbook")
            if not isinstance(workbook, dict) or workbook.get("version") != 4:
                raise ApiError(400, "Invalid full export.")
            sources = workbook.get("homes")
        elif scope == "home":
            sources = [data.get("home")]
        else:
            raise ApiError(400, "Choose a home or everything export.")
        if not isinstance(sources, list) or not 1 <= len(sources) <= 100:
            raise ApiError(400, "Invalid exported homes.")
        imported = []
        db.execute("BEGIN IMMEDIATE")
        for source in sources:
            if not isinstance(source, dict):
                raise ApiError(400, "Invalid exported home.")
            panels = source.get("panels")
            if not isinstance(panels, list) or not panels:
                raise ApiError(400, "Invalid exported panels.")
            if any(not isinstance(panel, dict) or not valid_id(panel.get("id")) for panel in panels):
                raise ApiError(400, "Invalid panel ID in export.")
            id_map = {panel["id"]: secrets.randbelow(2**45) + 1 for panel in panels}
            if len(id_map) != len(panels):
                raise ApiError(400, "Duplicate panel IDs in export.")
            mapped = []
            for panel in panels:
                copy = dict(panel)
                copy["id"] = id_map[panel["id"]]
                copy["parentPanelId"] = None if panel.get("parentPanelId") is None else id_map.get(panel["parentPanelId"])
                mapped.append(copy)
            clean = validate_home({"name": source.get("name"), "panels": mapped, "rooms": source.get("rooms", []), "floors": source.get("floors", []),
                                   "autoColors": source.get("autoColors", False)})
            imported.append(create_home(db, user_id, clean["name"], clean["panels"], clean["rooms"], clean["floors"], clean.get("autoColors", False)))
        return imported


def reset_password(db_path, username):
    """Set a new password from the console, for example when the only administrator is locked out."""
    with database(db_path) as db:
        user = db.execute("SELECT id,is_local FROM users WHERE username=? COLLATE NOCASE", (username,)).fetchone()
        if user is None:
            raise SystemExit("No user named %r exists." % username)
        if user["is_local"]:
            raise SystemExit("A local-only workspace has no password. Open it on this machine and choose Create login.")
    if sys.stdin.isatty():
        password = getpass.getpass("New password for %s: " % username)
        if getpass.getpass("Repeat the new password: ") != password:
            raise SystemExit("The passwords do not match.")
    else:
        password = sys.stdin.readline().rstrip("\r\n")
    try:
        new_hash = password_hash(password)
    except ApiError as error:
        raise SystemExit(str(error))
    with database(db_path) as db:
        db.execute("UPDATE users SET password_hash=? WHERE id=?", (new_hash, user["id"]))
        db.execute("DELETE FROM sessions WHERE user_id=?", (user["id"],))
        db.execute("DELETE FROM api_tokens WHERE user_id=?", (user["id"],))
    print("Password changed for %s. Existing sign-ins and API tokens for this user were ended." % username)


def main():
    parser = argparse.ArgumentParser(description="Panelbook local or hosted server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--data-dir", type=Path)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--secure-cookies", action="store_true", help="Use when served through HTTPS")
    parser.add_argument("--reset-password", metavar="USERNAME",
                        help="Set a new password for USERNAME, then exit without starting the server")
    args = parser.parse_args()
    public_scheme = os.environ.get("PANELBOOK_PUBLIC_SCHEME", "http").lower()
    if public_scheme not in ("http", "https"):
        parser.error("PANELBOOK_PUBLIC_SCHEME must be http or https")
    db_path = (args.data_dir or APP_ROOT / "data") / "panelbook.sqlite3"
    try:
        initialize_database(db_path)
    except (OSError, sqlite3.OperationalError) as error:
        user = " (uid %d)" % os.getuid() if hasattr(os, "getuid") else ""
        raise SystemExit("Could not open %s: %s. Its folder must be writable by the user running Panelbook%s."
                         % (db_path, error, user))
    if args.reset_password is not None:
        reset_password(db_path, args.reset_password)
        return
    local_mode = args.host in ("127.0.0.1", "localhost", "::1")
    server = PanelbookServer((args.host, args.port), db_path, args.secure_cookies or public_scheme == "https", local_mode)
    url = "http://127.0.0.1:%d/" % args.port
    print("Panelbook %s running at %s" % (VERSION, url), flush=True)
    with database(db_path) as db:
        if db.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
            print("First account setup code: %s" % server.setup_token, flush=True)
            if local_mode and not args.no_browser:
                url += "#setup=" + server.setup_token
    if local_mode and not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    if server.launcher and server.update_checks:
        threading.Thread(target=server.watch_updates, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    if server.exit_code:
        time.sleep(0.5)  # Requests that came in just before get their answer.
        sys.exit(server.exit_code)


if __name__ == "__main__":
    main()
