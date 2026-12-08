"""Store command reply files and order the parts of a queued reply."""

import sqlalchemy as sa
from alembic import op

revision = "0063_command_reply_files"
down_revision = "0062_command_reply_buttons"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "clinic_bot_command_files",
        sa.Column("uuid", sa.Uuid(), primary_key=True),
        sa.Column("clinic_id", sa.Uuid(), nullable=False),
        sa.Column("command_uuid", sa.Uuid(), sa.ForeignKey("clinic_bot_commands.uuid", ondelete="CASCADE")),
        sa.Column("position", sa.Integer()),
        sa.Column("storage_key", sa.Text(), nullable=False, unique=True),
        sa.Column("content_type", sa.Text(), nullable=False),
        sa.Column("byte_size", sa.Integer(), nullable=False),
        sa.Column("attachment_kind", sa.Text(), nullable=False),
        sa.Column("file_name", sa.Text(), nullable=False),
    )
    op.create_index("ix_clinic_bot_command_files_clinic_id", "clinic_bot_command_files", ["clinic_id"])
    op.create_index("ix_clinic_bot_command_files_command_uuid", "clinic_bot_command_files", ["command_uuid"])
    op.add_column("conversation_messages", sa.Column("reply_group", sa.Uuid()))
    op.add_column("conversation_messages", sa.Column("reply_index", sa.Integer()))
    op.create_index(
        "uq_conversation_messages_reply_part", "conversation_messages",
        ["conversation_uuid", "reply_group", "reply_index"],
        unique=True, postgresql_where=sa.text("reply_group IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("uq_conversation_messages_reply_part", table_name="conversation_messages")
    op.drop_column("conversation_messages", "reply_index")
    op.drop_column("conversation_messages", "reply_group")
    op.drop_table("clinic_bot_command_files")
