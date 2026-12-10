"""Store clinic drafts, immutable publications and version-pinned runs."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0067_guided_intake"
down_revision = "0066_command_draft_files"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table("clinic_intake_drafts",
                    sa.Column("clinic_id", sa.Uuid, primary_key=True),
                    sa.Column("revision", sa.Integer, nullable=False),
                    sa.Column("published", sa.Integer),
                    sa.Column("definition", JSONB, nullable=False))
    op.create_table("clinic_intake_versions",
                    sa.Column("clinic_id", sa.Uuid, sa.ForeignKey("clinic_intake_drafts.clinic_id"), primary_key=True),
                    sa.Column("revision", sa.Integer, primary_key=True),
                    sa.Column("definition", JSONB, nullable=False))
    op.create_table("clinic_intake_runs",
                    sa.Column("uuid", sa.Uuid, primary_key=True),
                    sa.Column("clinic_id", sa.Uuid, nullable=False),
                    sa.Column("revision", sa.Integer, nullable=False),
                    sa.ForeignKeyConstraint(["clinic_id", "revision"], ["clinic_intake_versions.clinic_id",
                                                                        "clinic_intake_versions.revision"]),
                    sa.Column("conversation_uuid", sa.Uuid, sa.ForeignKey("clinic_conversations.uuid",
                                                                          ondelete="CASCADE"), nullable=False),
                    sa.Column("bot_id", sa.BigInteger, nullable=False),
                    sa.Column("active", sa.Boolean, nullable=False),
                    sa.Column("cursor", sa.String(32), nullable=False),
                    sa.Column("state", JSONB, nullable=False),
                    sa.Column("result", JSONB))
    op.create_index("uq_intake_active_conversation", "clinic_intake_runs", ["conversation_uuid", "bot_id"],
                    unique=True, postgresql_where=sa.text("active"))


def downgrade() -> None:
    op.drop_table("clinic_intake_runs")
    op.drop_table("clinic_intake_versions")
    op.drop_table("clinic_intake_drafts")

