"""Store a clinic's optional reply to unknown commands."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0065_unknown_command_reply"
down_revision = "0064_command_list_flags"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "clinic_bot_unknown_replies",
        sa.Column("clinic_id", sa.Uuid(), primary_key=True),
        sa.Column("enabled", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("reply_document", JSONB(), nullable=False),
        sa.Column("reply_text", sa.Text(), nullable=False),
        sa.Column("buttons", JSONB(), server_default=sa.text("'[]'::jsonb"), nullable=False),
    )
    op.create_table(
        "clinic_bot_unknown_reply_files",
        sa.Column("uuid", sa.Uuid(), primary_key=True),
        sa.Column("clinic_id", sa.Uuid(), sa.ForeignKey("clinic_bot_unknown_replies.clinic_id", ondelete="CASCADE"),
                  nullable=False),
        sa.Column("position", sa.Integer()),
        sa.Column("storage_key", sa.Text(), nullable=False, unique=True),
        sa.Column("content_type", sa.Text(), nullable=False),
        sa.Column("byte_size", sa.Integer(), nullable=False),
        sa.Column("attachment_kind", sa.Text(), nullable=False),
        sa.Column("file_name", sa.Text(), nullable=False),
    )
    op.create_index("ix_clinic_bot_unknown_reply_files_clinic_id", "clinic_bot_unknown_reply_files", ["clinic_id"])


def downgrade() -> None:
    op.drop_table("clinic_bot_unknown_reply_files")
    op.drop_table("clinic_bot_unknown_replies")
