"""Store per-staff read cursors for clinic conversations."""

import sqlalchemy as sa
from alembic import op

revision = "0053_conversation_read_states"
down_revision = "0052_outbound_delivery"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "conversation_read_states",
        sa.Column("uuid", sa.Uuid(), primary_key=True),
        sa.Column("clinic_id", sa.Uuid(), nullable=False),
        sa.Column(
            "conversation_uuid", sa.Uuid(),
            sa.ForeignKey("clinic_conversations.uuid", ondelete="CASCADE"), nullable=False,
        ),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("read_through_occurred_at", sa.DateTime(timezone=True)),
        sa.Column(
            "read_through_message_uuid", sa.Uuid(),
            sa.ForeignKey("conversation_messages.uuid", ondelete="SET NULL"),
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("clinic_id", "conversation_uuid", "user_id", name="uq_conversation_read_states_user"),
    )


def downgrade() -> None:
    op.drop_table("conversation_read_states")
