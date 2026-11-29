"""Support additional conversation file kinds."""

import sqlalchemy as sa
from alembic import op

revision = "0056_conversation_file_kinds"
down_revision = "0055_clinic_reply_templates"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("conversation_messages", sa.Column("attachment_kind", sa.Text(), nullable=True))
    op.add_column("conversation_messages", sa.Column("attachment_file_name", sa.Text(), nullable=True))
    op.create_check_constraint(
        "ck_conversation_messages_attachment_kind",
        "conversation_messages",
        "attachment_kind IN ('image', 'pdf', 'voice', 'audio', 'document', 'video', 'video_note', "
        "'sticker', 'animated_sticker')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_conversation_messages_attachment_kind", "conversation_messages", type_="check")
    op.drop_column("conversation_messages", "attachment_file_name")
    op.drop_column("conversation_messages", "attachment_kind")
