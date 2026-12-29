"""One engine per process. No connections or file creation at import time."""
import os
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.engine import URL, make_url
from sqlalchemy.orm import sessionmaker
from cryptography.fernet import Fernet

ROOT = Path(__file__).resolve().parents[1]


def production_url():
    value = os.getenv("CHATPRISM_DATABASE_URL")
    if value:
        url = make_url(value)
        if (url.drivername != "mysql+pymysql" or not url.database or
                url.database == "chatprism_test" or not url.username or url.username == "root"):
            raise ValueError("需要独立的 MySQL 业务库和非 root 账号")
        return url
    from .local_test import saved_password
    user = "chatprism_runtime"
    target = f"ChatPrism/MySQL/127.0.0.1:3306/chatprism/{user}"
    password = saved_password(target, user)
    if not password:
        raise RuntimeError("未找到 ChatPrism 业务账号凭据，请先初始化正式库")
    return URL.create("mysql+pymysql", user, password, "127.0.0.1", 3306, "chatprism")


def create_pool(url=None):
    return create_engine(url or production_url(), pool_size=5, max_overflow=5,
                         pool_recycle=1200, pool_pre_ping=True, pool_timeout=8,
                         hide_parameters=True, connect_args={
                             "charset": "utf8mb4", "connect_timeout": 5,
                             "read_timeout": 30, "write_timeout": 30,
                         })


def factory(engine):
    return sessionmaker(engine, expire_on_commit=False)


def profile_key():
    path = Path(os.getenv("CHATPRISM_KEY_PATH") or ROOT / "data" / "chat.key")
    if not path.is_file():
        raise RuntimeError("缺少原有 API 分组密钥，已停止加载")
    return Fernet(path.read_bytes())
