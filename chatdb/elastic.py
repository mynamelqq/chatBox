"""Explicit HTTPS connection for ChatPrism's local Elasticsearch lab."""
import os
import ssl
from pathlib import Path

import httpx
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parents[1] / ".env")
INDEX = "chatprism_sessions_lab_v1"
TARGET = "ChatPrism/Elasticsearch/localhost:9100/lab"
LIVE = "chatprism_sessions_v1"
LIVE_TARGET = "ChatPrism/Elasticsearch/localhost:9100/sessions"
CA = Path(os.getenv("CHATPRISM_ES_CA") or
          r"E:\elastic search\elasticsearch-9.3.3\config\certs\http_ca.crt")
URL = "https://localhost:9100"


def client(key=None, *, admin=None):
    if admin is None:
        key = key or os.getenv("CHATPRISM_ES_API_KEY")
        if not key:
            import win32cred
            blob = win32cred.CredRead(TARGET, win32cred.CRED_TYPE_GENERIC)["CredentialBlob"]
            key = blob.decode("utf-16-le") if isinstance(blob, bytes) else blob
    return httpx.Client(base_url=URL, verify=ssl.create_default_context(cafile=str(CA)),
                        headers={} if admin else {"Authorization": f"ApiKey {key}"},
                        auth=admin, timeout=30, trust_env=False)


def live_client():
    key = os.getenv("CHATPRISM_ES_SYNC_KEY")
    if not key:
        from .local_test import saved_password
        key = saved_password(LIVE_TARGET, "chatprism-sessions")
    if not key:
        raise RuntimeError("Missing search sync credential")
    return client(key)


def provision(live=False):
    import tkinter as tk
    from tkinter import simpledialog
    import win32cred
    with httpx.Client(base_url=URL, verify=ssl.create_default_context(cafile=str(CA)),
                      trust_env=False) as check:
        if check.get("/").status_code != 401:
            raise RuntimeError("Expected an authenticated Elasticsearch endpoint")
    window = tk.Tk()
    window.withdraw()
    window.attributes("-topmost", True)
    index, target, name = ((LIVE, LIVE_TARGET, "chatprism-sessions") if live else
                           (INDEX, TARGET, "chatprism-local-lab"))
    password = simpledialog.askstring("ChatPrism · Elasticsearch",
        f"请输入本机 HTTPS 9100 的 elastic 密码。\n仅用于创建 {index} 的 API Key。\n"
        "管理员密码不保存，密钥存入 Windows 凭据管理器。", show="*", parent=window)
    window.destroy()
    if not password:
        raise SystemExit("Cancelled")
    with client(admin=("elastic", password)) as es:
        version = es.get("/").raise_for_status().json()["version"]["number"]
        print("Elasticsearch", version)
        result = es.post("/_security/api_key", json={
            "name": name, "expiration": "90d",
            "role_descriptors": {"sessions": {"indices": [{
                "names": [index], "privileges": ["create_index", "view_index_metadata",
                                                 "read", "index", "maintenance"]
            }]}}
        }).raise_for_status().json()
        try:
            win32cred.CredWrite(dict(Type=win32cred.CRED_TYPE_GENERIC, TargetName=target,
                                     UserName=name, CredentialBlob=result["encoded"],
                                     Persist=win32cred.CRED_PERSIST_LOCAL_MACHINE), 0)
        except Exception:
            es.request("DELETE", "/_security/api_key", json={"ids": [result["id"]]})
            raise
        print(index, "credential registered")


if __name__ == "__main__":
    import sys
    if "--exercise" in sys.argv:
        from tkinter import messagebox
        from .search_lab import demo
        try:
            provision()
            demo()
        except Exception as exc:
            messagebox.showerror("ChatPrism", f"练习未完成，错误类型为 {type(exc).__name__}。")
        else:
            messagebox.showinfo("ChatPrism", "练习索引已创建，查询验收通过。")
    else:
        provision(live="--live" in sys.argv)
