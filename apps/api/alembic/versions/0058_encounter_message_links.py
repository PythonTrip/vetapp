"""Create encounter links to tagged conversation messages."""

import sqlalchemy as sa
from alembic import op

revision = "0058_encounter_message_links"
down_revision = "0057_gallery_message_sources"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "encounter_message_links",
        sa.Column("uuid", sa.Uuid(), primary_key=True),
        sa.Column("clinic_id", sa.Uuid(), nullable=False),
        sa.Column("encounter_uuid", sa.Uuid(), sa.ForeignKey("encounters.uuid", ondelete="CASCADE"), nullable=False),
        sa.Column(
            "message_uuid", sa.Uuid(), sa.ForeignKey("conversation_messages.uuid", ondelete="CASCADE"), nullable=False,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("encounter_uuid", "message_uuid", name="uq_encounter_message_link"),
    )
    op.create_index("ix_encounter_message_links_message_uuid", "encounter_message_links", ["message_uuid"])


def downgrade() -> None:
    op.drop_table("encounter_message_links")
