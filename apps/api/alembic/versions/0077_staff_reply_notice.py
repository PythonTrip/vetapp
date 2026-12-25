"""Record the staff notice authorizing a reply from Telegram."""
import sqlalchemy as sa
from alembic import op

revision = "0077_staff_reply_notice"
down_revision = "0076_staff_telegram_messages"


def upgrade():
    op.add_column("conversation_messages", sa.Column("staff_reply_notice_uuid", sa.UUID()))
    op.create_foreign_key(
        "fk_message_staff_reply_notice", "conversation_messages", "staff_telegram_notices",
        ["staff_reply_notice_uuid"], ["uuid"],
    )


def downgrade():
    op.drop_constraint("fk_message_staff_reply_notice", "conversation_messages", type_="foreignkey")
    op.drop_column("conversation_messages", "staff_reply_notice_uuid")
