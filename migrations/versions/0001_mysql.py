"""Initial ChatPrism MySQL tables. No SQLite import or application startup."""

from alembic import op

from chatdb.schema_v1 import metadata, search_clock

revision = "0001_mysql"
down_revision = None
branch_labels = None
depends_on = None


def upgrade():
    metadata.create_all(op.get_bind(), checkfirst=False)
    op.bulk_insert(search_clock, [{"id": 1, "revision": 0}])


def downgrade():
    raise RuntimeError("Initial schema contains user data. Restore a verified backup instead.")
