"""Personal Telegram delivery and conversation lifecycle."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0069_staff_telegram"
down_revision = "0068_inbox_operations"


def upgrade():
    op.add_column("conversation_messages", sa.Column("edit_target_id", sa.BigInteger()))
    op.add_column("clinic_conversations", sa.Column("status", sa.String(16), nullable=False, server_default="new"))
    op.add_column("clinic_conversations", sa.Column("request_started_at", sa.DateTime(timezone=True)))
    op.execute("""
        UPDATE clinic_conversations c SET request_started_at = r.started,
            status = CASE WHEN c.assignee_user_id IS NULL THEN 'new' ELSE 'in_progress' END
        FROM (SELECT conversation_uuid, min(created_at) AS started FROM conversation_messages
              WHERE opens_reply_request OR (author_user_id IS NULL AND idempotency_key LIKE 'handoff:%')
              GROUP BY conversation_uuid) r WHERE c.uuid = r.conversation_uuid
    """)
    op.create_table("staff_telegram",
        sa.Column("clinic_id", sa.UUID(), primary_key=True),
        sa.Column("user_id", sa.UUID(), primary_key=True),
        sa.Column("bot_id", sa.BigInteger(), nullable=False),
        sa.Column("chat_id", sa.BigInteger()),
        sa.Column("challenge", sa.String(64)),
        sa.Column("expires", sa.DateTime(timezone=True)),
        sa.Column("preferences", JSONB(), nullable=False),
        sa.Column("linked_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint("bot_id", "chat_id", name="uq_staff_telegram_chat"))
    op.create_table("staff_telegram_notices",
        sa.Column("uuid", sa.UUID(), primary_key=True),
        sa.Column("clinic_id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("conversation_uuid", sa.UUID(), sa.ForeignKey("clinic_conversations.uuid", ondelete="CASCADE"), nullable=False),
        sa.Column("event_key", sa.String(100), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), index=True),
        sa.UniqueConstraint("clinic_id", "user_id", "event_key", name="uq_staff_notice"))


def downgrade():
    op.drop_table("staff_telegram_notices")
    op.drop_table("staff_telegram")
    op.drop_column("clinic_conversations", "request_started_at")
    op.drop_column("clinic_conversations", "status")
    op.drop_column("conversation_messages", "edit_target_id")
