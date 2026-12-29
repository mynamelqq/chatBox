"""Interactive Windows setup for the isolated ChatPrism MySQL learning database."""

import secrets
import sys
from pathlib import Path

import pymysql
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine
from sqlalchemy.engine import URL
from sqlalchemy.pool import NullPool

DATABASE = "chatprism_test"
ACCOUNT = "chatprism_app"
TARGET = "ChatPrism/MySQL/127.0.0.1:3306/chatprism_test/chatprism_app"
TABLES = ("sessions", "messages", "settings", "api_profiles", "search_outbox")


def use_main_database():
    """Only the explicit migration entry point can select the production account."""
    global DATABASE, ACCOUNT, TARGET
    DATABASE = "chatprism"
    ACCOUNT = "chatprism_runtime"
    TARGET = f"ChatPrism/MySQL/127.0.0.1:3306/{DATABASE}/{ACCOUNT}"


def saved_password(target=None, account=None):
    import win32cred
    import pywintypes

    try:
        record = win32cred.CredRead(target or TARGET, win32cred.CRED_TYPE_GENERIC)
    except pywintypes.error as exc:
        if exc.winerror == 1168:
            return None
        raise
    if record["UserName"] != (account or ACCOUNT):
        raise RuntimeError("Credential target belongs to a different account")
    blob = record["CredentialBlob"]
    return blob.decode("utf-16-le") if isinstance(blob, bytes) else blob


def save_password(password):
    import win32cred

    win32cred.CredWrite(dict(Type=win32cred.CRED_TYPE_GENERIC, TargetName=TARGET,
                             UserName=ACCOUNT, CredentialBlob=password,
                             Persist=win32cred.CRED_PERSIST_LOCAL_MACHINE), 0)


def app_url():
    password = saved_password()
    if not password:
        raise RuntimeError("No ChatPrism credential")
    return URL.create("mysql+pymysql", ACCOUNT, password, "127.0.0.1", 3306, DATABASE)


def setup(password):
    def connect(database=None):
        return pymysql.connect(host="127.0.0.1", port=3306, user="root",
                               password=password, database=database,
                               charset="utf8mb4", connect_timeout=5)

    with connect() as admin, admin.cursor() as cursor:
        cursor.execute("SELECT VERSION(), CURRENT_USER()")
        version, user = cursor.fetchone()
        if not user.startswith("root@") or not version.startswith("8."):
            raise RuntimeError("Unexpected administrator or server version")
        print("Connected to MySQL", version, flush=True)
        cursor.execute("SELECT Host FROM mysql.user WHERE User=%s", (ACCOUNT,))
        hosts = {row[0] for row in cursor.fetchall()}
        secret = saved_password()
        if hosts and (hosts != {"localhost"} or not secret):
            raise RuntimeError("Existing account is not managed by this exercise")
        if hosts:
            with pymysql.connect(host="127.0.0.1", user=ACCOUNT, password=secret,
                                 connect_timeout=5) as check, check.cursor() as stmt:
                stmt.execute("SELECT CURRENT_USER()")
                if stmt.fetchone()[0] != ACCOUNT + "@localhost":
                    raise RuntimeError("Unexpected matched account")
        cursor.execute("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=%s",
                       (DATABASE,))
        existing = {row[0] for row in cursor.fetchall()}
        if existing:
            if existing != {*TABLES, "search_clock", "alembic_version"}:
                raise RuntimeError("Unexpected tables in test database")
            cursor.execute(f"SELECT version_num FROM {DATABASE}.alembic_version")
            if cursor.fetchall() != (("0001_mysql",),):
                raise RuntimeError("Unexpected database revision")
        else:
            cursor.execute(f"CREATE DATABASE IF NOT EXISTS {DATABASE} "
                           "CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin")
            engine = create_engine("mysql+pymysql://", creator=lambda: connect(DATABASE),
                                   poolclass=NullPool, hide_parameters=True)
            try:
                cfg = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
                with engine.begin() as conn:
                    cfg.attributes["connection"] = conn
                    command.upgrade(cfg, "head")
            finally:
                engine.dispose()
        print("Schema ready", flush=True)
        if not hosts:
            if not secret:
                secret = secrets.token_urlsafe(32) + "aA1!"
                save_password(secret)
                if saved_password() != secret:
                    raise RuntimeError("Credential storage verification failed")
            cursor.execute(f"CREATE USER '{ACCOUNT}'@'localhost' IDENTIFIED BY %s", (secret,))
        for name in TABLES:
            cursor.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON {DATABASE}.`{name}` "
                           f"TO '{ACCOUNT}'@'localhost'")
        cursor.execute(f"GRANT SELECT, UPDATE ON {DATABASE}.search_clock "
                       f"TO '{ACCOUNT}'@'localhost'")
        print("Application privileges assigned", flush=True)


def main():
    import tkinter as tk
    from tkinter import simpledialog

    if sys.argv[1:] == ["--main"]:
        use_main_database()
    window = tk.Tk()
    window.withdraw()
    window.attributes("-topmost", True)
    password = simpledialog.askstring(
        "ChatPrism · 本机 MySQL 初始化",
        "请输入 127.0.0.1:3306 的 MySQL root 密码。\n"
        f"用于创建 {DATABASE} 与 {ACCOUNT}。\n"
        "root 密码仅本次使用，不会保存。", parent=window, show="*")
    window.destroy()
    if password is None:
        print("Cancelled")
        return
    try:
        setup(password)
    except Exception as exc:
        # Never echo SQL parameters, URLs or credential values.
        original = getattr(exc, "orig", exc)
        code = original.args[0] if original.args and isinstance(original.args[0], int) else None
        print("Setup failed", type(original).__name__, code or "",
              str(exc) if type(exc) is RuntimeError else "")
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
