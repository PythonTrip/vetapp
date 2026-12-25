"""Link staff Telegram deliveries to their source messages."""
import sqlalchemy as sa
from alembic import op

revision = "0076_staff_telegram_messages"
down_revision = "0075_patient_creation_key"


def upgrade():
    op.add_column("staff_telegram_notices", sa.Column("source_message_uuid", sa.UUID()))
    op.create_foreign_key(
        "fk_staff_notice_source", "staff_telegram_notices", "conversation_messages",
        ["source_message_uuid"], ["uuid"], ondelete="SET NULL",
    )
    for column in ("bot_id", "telegram_chat_id", "telegram_message_id"):
        op.add_column("staff_telegram_notices", sa.Column(column, sa.BigInteger()))
    op.create_unique_constraint(
        "uq_staff_notice_telegram", "staff_telegram_notices",
        ["bot_id", "telegram_chat_id", "telegram_message_id"],
    )


def downgrade():
    op.drop_constraint("uq_staff_notice_telegram", "staff_telegram_notices", type_="unique")
    op.drop_constraint("fk_staff_notice_source", "staff_telegram_notices", type_="foreignkey")
    for column in ("telegram_message_id", "telegram_chat_id", "bot_id", "source_message_uuid"):
        op.drop_column("staff_telegram_notices", column)
