"""Store clinic Inbox operations."""

import sqlalchemy as sa
from alembic import op

revision = "0068_inbox_operations"
down_revision = "0067_guided_intake"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("clinic_conversations", sa.Column("assignee_user_id", sa.Uuid()))
    op.add_column("conversation_messages", sa.Column("reply_telegram_message_id", sa.BigInteger()))
    op.add_column("conversation_messages", sa.Column("deleted_at", sa.DateTime(timezone=True)))
    op.add_column("conversation_messages", sa.Column("is_internal_note", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("conversation_messages", sa.Column("opens_reply_request", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.create_check_constraint(
        "ck_conversation_messages_internal_note", "conversation_messages",
        "NOT is_internal_note OR (delivery_status IS NULL AND telegram_message_id IS NULL "
        "AND target_bot_id IS NULL AND reply_telegram_message_id IS NULL)",
    )
    op.create_index(
        "ix_conversation_messages_reply_request", "conversation_messages", ["conversation_uuid", "created_at"],
        postgresql_where=sa.text("opens_reply_request OR (direction = 'outbound' AND author_user_id IS NULL)"),
    )
    op.create_index(
        "ix_conversation_messages_confirmed_staff", "conversation_messages", ["conversation_uuid", "created_at"],
        postgresql_where=sa.text("deleted_at IS NULL AND delivery_status = 'sent' AND author_user_id IS NOT NULL"),
    )


def downgrade() -> None:
    # Notes use the staff transcript table and must never become ordinary messages.
    op.execute("DELETE FROM conversation_messages WHERE is_internal_note")
    op.drop_constraint("ck_conversation_messages_internal_note", "conversation_messages", type_="check")
    op.drop_index("ix_conversation_messages_confirmed_staff", table_name="conversation_messages")
    op.drop_index("ix_conversation_messages_reply_request", table_name="conversation_messages")
    for name in ("opens_reply_request", "is_internal_note", "deleted_at", "reply_telegram_message_id"):
        op.drop_column("conversation_messages", name)
    op.drop_column("clinic_conversations", "assignee_user_id")
