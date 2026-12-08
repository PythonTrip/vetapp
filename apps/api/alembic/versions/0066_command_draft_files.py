"""Track the editor draft and upload time of command reply files."""

import sqlalchemy as sa
from alembic import op

revision = "0066_command_draft_files"
down_revision = "0065_unknown_command_reply"
branch_labels = None
depends_on = None

TABLES = ("clinic_bot_command_files", "clinic_bot_unknown_reply_files")


def upgrade() -> None:
    for table in TABLES:
        # Files uploaded before this revision start their TTL at migration time.
        op.add_column(table, sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False,
        ))
        op.add_column(table, sa.Column("draft_id", sa.Uuid()))


def downgrade() -> None:
    for table in TABLES:
        op.drop_column(table, "draft_id")
        op.drop_column(table, "created_at")
