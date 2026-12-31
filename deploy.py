"""Deploy from the source checkout with Python and OpenSSH."""

import argparse
import io
import os
import re
import socket
import subprocess
import tempfile
import time
import uuid
import webbrowser
import zipfile
from pathlib import Path

from package import FILES, ROOT


def connect(ssh, host):
    url = "http://127.0.0.1:18000/"
    print(f"Open {url}  (Ctrl+C to disconnect)", flush=True)
    command = [*ssh, "-N", "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=30",
               "-L", "127.0.0.1:18000:127.0.0.1:8000", host]
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 18000))
    with subprocess.Popen(command) as tunnel:
        try:
            while tunnel.poll() is None:
                try:
                    with socket.create_connection(("127.0.0.1", 18000), timeout=0.5):
                        break
                except OSError:
                    time.sleep(0.3)
            if tunnel.poll() is None:
                webbrowser.open(url)
            raise SystemExit(tunnel.wait())
        finally:
            if tunnel.poll() is None:
                tunnel.terminate()


def bundle():
    # Only ship runtime files from the release allowlist, never local state.
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name in FILES:
            if name.startswith("web/") or name in {"server.py", "image_search.py", "requirements.txt"}:
                archive.write(ROOT / name, name)
        archive.write(ROOT / "deploy_ubuntu.py", "__main__.py")
    return buffer.getvalue()


def main():
    parser = argparse.ArgumentParser(description="chatPrism Ubuntu 24.04")
    parser.add_argument("host", nargs="?", default=os.getenv("CHATPRISM_SSH"), help="user@hostname or SSH config alias")
    parser.add_argument("action", choices=["deploy", "open", "status", "logs"], nargs="?", default="deploy")
    parser.add_argument("-p", "--port", type=int)
    parser.add_argument("-i", "--identity")
    parser.add_argument("--check", action="store_true", help="Check package locally without SSH")
    parser.add_argument("--connect", action="store_true", help="Open the chat after deployment")
    args = parser.parse_args()
    if not args.host and not args.check:
        args.host = input("SSH target (user@hostname): ").strip()
    if (not args.check and not re.fullmatch(r"[\w][\w.@-]*", args.host)) or (
            args.port is not None and not 1 <= args.port <= 65535):
        parser.error("Invalid SSH destination or port")
    opts = ["-i", args.identity] if args.identity else []
    if args.port:
        opts.extend(["-o", f"Port={args.port}"])
    ssh = ["ssh", *opts]
    if args.check or args.action == "deploy":
        payload = bundle()
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            if archive.testzip():
                raise RuntimeError("Corrupt deployment archive")
            print(f"Package OK, {len(archive.namelist())} files, {len(payload):,} bytes", flush=True)
        if args.check:
            return
        remote = f"/tmp/chatprism-{uuid.uuid4().hex}.pyz"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "deploy.pyz"
            path.write_bytes(payload)
            subprocess.run(["scp", *opts, str(path),
                            f"{args.host}:{remote}"], check=True)
        command = (f"trap 'rm -f {remote}' EXIT; "
                   f'if [ "$(id -u)" = 0 ]; then /usr/bin/python3 -I {remote}; '
                   f"else sudo /usr/bin/python3 -I {remote}; fi")
        subprocess.run([*ssh, "-t", args.host, command], check=True)
        if args.connect:
            connect(ssh, args.host)
    elif args.action == "open":
        connect(ssh, args.host)
    else:
        command = ("systemctl status chatprism --no-pager" if args.action == "status"
                   else "journalctl -u chatprism -n 80 -f")
        subprocess.run([*ssh, "-t", args.host, command], check=True)


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        raise SystemExit(error.returncode)
    except KeyboardInterrupt:
        raise SystemExit(130)
    except OSError as error:
        raise SystemExit(str(error))
