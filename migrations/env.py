"""Offline DDL by default in tests. Online migrations require an explicit database."""

import os

from alembic import context
from sqlalchemy import create_engine, pool
from sqlalchemy.engine import make_url

from chatdb.schema_v1 import metadata


def run():
    if context.is_offline_mode():
        context.configure(url="mysql+pymysql://", target_metadata=metadata,
                          literal_binds=True)
        with context.begin_transaction():
            context.run_migrations()
        return

    connection = context.config.attributes.get("connection")
    if connection is not None:
        context.configure(connection=connection, target_metadata=metadata)
        with context.begin_transaction():
            context.run_migrations()
        return

    url = make_url(os.environ["CHATPRISM_MYSQL_URL"])
    if url.drivername != "mysql+pymysql" or not url.database:
        raise ValueError("CHATPRISM_MYSQL_URL must select a mysql+pymysql database")
    engine = create_engine(url, poolclass=pool.NullPool, hide_parameters=True,
                           connect_args={"charset": "utf8mb4"})
    try:
        with engine.connect() as conn:
            context.configure(connection=conn, target_metadata=metadata)
            with context.begin_transaction():
                context.run_migrations()
    finally:
        engine.dispose()


run()
