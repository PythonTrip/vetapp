"""Record the message provenance of patient gallery files."""

import sqlalchemy as sa
from alembic import op

revision = "0057_gallery_message_sources"
down_revision = "0056_conversation_file_kinds"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "gallery_message_sources",
        sa.Column("uuid", sa.Uuid(), primary_key=True),
        sa.Column("clinic_id", sa.Uuid(), nullable=False),
        sa.Column("attachment_uuid", sa.Uuid(), sa.ForeignKey("attachments.uuid", ondelete="CASCADE"),
                  nullable=False, unique=True),
        sa.Column("message_uuid", sa.Uuid(), nullable=False),
        sa.Column("patient_uuid", sa.Uuid(), nullable=False),
        sa.Column("sender_contact_uuid", sa.Uuid(), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("message_uuid", "patient_uuid", name="uq_gallery_message_source_patient"),
    )


def downgrade() -> None:
    op.drop_table("gallery_message_sources")
