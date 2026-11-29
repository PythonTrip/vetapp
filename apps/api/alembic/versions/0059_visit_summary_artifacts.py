"""Store immutable visit summary previews."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0059_visit_summary_artifacts"
down_revision = "0058_encounter_message_links"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "visit_summary_artifacts",
        sa.Column("uuid", sa.Uuid(), primary_key=True),
        sa.Column("clinic_id", sa.Uuid(), nullable=False),
        sa.Column("encounter_uuid", sa.Uuid(), nullable=False),
        sa.Column("storage_key", sa.String(512), nullable=False),
        sa.Column("content_type", sa.String(128), nullable=False),
        sa.Column("byte_size", sa.Integer(), nullable=False),
        sa.Column("sections", JSONB(), nullable=False),
        sa.Column("attachment_uuids", JSONB(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("sent_message_uuid", sa.Uuid(), nullable=True),
    )
    op.create_index("ix_visit_summary_artifacts_encounter_uuid", "visit_summary_artifacts", ["encounter_uuid"])


def downgrade() -> None:
    op.drop_table("visit_summary_artifacts")
