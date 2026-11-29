"""Clinic-wide reply templates."""

import sqlalchemy as sa
from alembic import op

revision = "0055_clinic_reply_templates"
down_revision = "0054_clinic_bot_commands"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "clinic_reply_templates",
        sa.Column("uuid", sa.Uuid(), primary_key=True),
        sa.Column("clinic_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("body", sa.String(4096), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_clinic_reply_templates_order", "clinic_reply_templates", ["clinic_id", "created_at", "uuid"])


def downgrade() -> None:
    op.drop_table("clinic_reply_templates")
