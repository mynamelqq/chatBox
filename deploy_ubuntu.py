"""Server entry point for the zip application built by deploy.py."""

import json
import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.request
import zipfile
from pathlib import Path


BASE = Path("/opt/chatPrism")
CURRENT = BASE / "current"
RELEASES = BASE / "releases"
UNIT = Path("/etc/systemd/system/chatprism.service")
SERVICE = """[Unit]
Description=chatPrism
After=network.target

[Service]
User=chatprism
Group=chatprism
WorkingDirectory=/opt/chatPrism/current
ExecStart=/opt/chatPrism/current/.venv/bin/python -B -m uvicorn server:app --host 127.0.0.1 --port 8000 --workers 1
Restart=on-failure
RestartSec=5
UMask=0077
NoNewPrivileges=yes
PrivateTmp=yes
ProtectHome=yes

[Install]
WantedBy=multi-user.target
"""


def run(*args):
    subprocess.run(args, check=True)


def systemctl(action):
    run("systemctl", action, "chatprism.service")


def select_release(path):
    temp = BASE / ".next"
    temp.unlink(missing_ok=True)
    temp.symlink_to(path)
    temp.replace(CURRENT)


def check_health():
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for _ in range(30):
        try:
            with client.open("http://127.0.0.1:8000/api/health", timeout=2) as response:
                if json.load(response).get("status") == "ok":
                    systemctl("is-active")
                    return
        except (OSError, ValueError):
            pass
        time.sleep(1)
    raise RuntimeError("Health check failed. Inspect journalctl -u chatprism")


def snapshot(previous, release):
    data = release / "data"
    if previous:
        if not all((previous / "data" / name).is_file() for name in ("chat.db", "chat.key")):
            raise RuntimeError("Missing chat.db or chat.key. Refusing to initialize an empty database.")
        shutil.copytree(previous / "data", data, symlinks=True)
    else:
        data.mkdir()
    data.chmod(0o700)
    run("chown", "-hR", "chatprism:chatprism", str(data))


def activate(previous, release):
    if previous:
        systemctl("stop")
    try:
        snapshot(previous, release)
        select_release(release)
        systemctl("start")
        check_health()
        systemctl("enable")
    except BaseException:
        systemctl("stop")
        if previous:
            select_release(previous)
            systemctl("start")
            check_health()
            print("Previous version restored.", flush=True)
        else:
            CURRENT.unlink(missing_ok=True)
        raise


def deploy():
    import pwd

    marker = BASE / ".managed"
    if not marker.exists():
        if BASE.exists() or UNIT.exists():
            raise RuntimeError("Existing unmanaged installation. Refusing to overwrite.")
        BASE.mkdir()
        marker.touch()
    RELEASES.mkdir(exist_ok=True)
    previous = CURRENT.resolve(strict=True) if CURRENT.is_symlink() else None
    if previous and previous.parent != RELEASES:
        raise RuntimeError("Unexpected current release path")
    if not previous:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 8000))
    if subprocess.getoutput("dpkg-query -W -f='${Status}' python3-venv") != "install ok installed":
        run("apt-get", "update")
        run("apt-get", "install", "-y", "--no-install-recommends", "python3-venv", "ca-certificates")
    try:
        account = pwd.getpwnam("chatprism")
    except KeyError:
        run("useradd", "--system", "--user-group", "--no-create-home", "--home-dir",
            str(BASE), "--shell", "/usr/sbin/nologin", "chatprism")
        account = pwd.getpwnam("chatprism")
    if account.pw_uid == 0:
        raise RuntimeError("Invalid service account")
    env = BASE / ".env"
    if not env.exists():
        env.touch(mode=0o640)
        shutil.chown(env, user="root", group="chatprism")
    if not UNIT.exists():
        UNIT.write_text(SERVICE)
    run("systemctl", "daemon-reload")
    release = RELEASES / str(time.time_ns())
    release.mkdir()
    try:
        with zipfile.ZipFile(sys.argv[0]) as archive:
            archive.extractall(release, [n for n in archive.namelist() if n != "__main__.py"])
        (release / ".env").symlink_to(env)
        venv = release / ".venv"
        run("/usr/bin/python3", "-m", "venv", str(venv))
        run(str(venv / "bin/python"), "-m", "pip", "install", "--no-cache-dir",
            "--only-binary=:all:", "-r", str(release / "requirements.txt"))
        activate(previous, release)
    except BaseException:
        if CURRENT.resolve() != release:
            shutil.rmtree(release)
        raise
    print(f"Healthy: {release}", flush=True)
    for old in RELEASES.iterdir():
        if old.name.isdecimal() and old not in (release, previous) and not old.is_symlink() and old.is_dir():
            shutil.rmtree(old)


if __name__ == "__main__":
    import fcntl
    import platform

    info = platform.freedesktop_os_release()
    if info["ID"] != "ubuntu" or info["VERSION_ID"] != "24.04" or os.geteuid() != 0:
        raise SystemExit("Requires Ubuntu 24.04 and root or sudo.")
    os.umask(0o022)
    with open("/run/chatprism-deploy.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        deploy()
