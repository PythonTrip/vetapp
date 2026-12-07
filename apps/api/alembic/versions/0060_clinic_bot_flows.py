"""Clinic bot state machines and inline keyboard delivery."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0060_clinic_bot_flows"
down_revision = "0059_visit_summary_artifacts"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("clinic_bots", sa.Column("flow", JSONB()))
    op.add_column("clinic_bots", sa.Column("flow_revision", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("clinic_bots", sa.Column("flow_running", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.create_table("clinic_bot_dialogs",
                    sa.Column("conversation_uuid", sa.Uuid(), sa.ForeignKey("clinic_conversations.uuid", ondelete="CASCADE"), primary_key=True),
                    sa.Column("bot_id", sa.BigInteger(), nullable=False),
                    sa.Column("revision", sa.Integer(), nullable=False),
                    sa.Column("state", sa.String(32), nullable=False),
                    sa.Column("cursor", sa.String(32), nullable=False))
    op.add_column("conversation_messages", sa.Column("reply_markup", JSONB()))
    op.drop_constraint("ck_telegram_updates_kind", "telegram_updates")
    op.create_check_constraint("ck_telegram_updates_kind", "telegram_updates",
                               "update_kind IN ('message', 'edited_message', 'callback_query')")


def downgrade() -> None:
    # PostgreSQL refuses the old constraint if callback history exists.
    # A rollback then requires an explicit operator decision on that history.
    op.drop_constraint("ck_telegram_updates_kind", "telegram_updates")
    op.create_check_constraint("ck_telegram_updates_kind", "telegram_updates",
                               "update_kind IN ('message', 'edited_message')")
    op.drop_column("conversation_messages", "reply_markup")
    op.drop_table("clinic_bot_dialogs")
    for name in ("flow_running", "flow_revision", "flow"):
        op.drop_column("clinic_bots", name)
