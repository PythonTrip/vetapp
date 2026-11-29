"""Clinic command settings and Telegram menu publication status."""

import sqlalchemy as sa
from alembic import op

revision = "0054_clinic_bot_commands"
down_revision = "0053_conversation_read_states"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "clinic_bot_commands",
        sa.Column("uuid", sa.Uuid(), primary_key=True),
        sa.Column("clinic_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(32), nullable=False),
        sa.Column("menu_label", sa.String(256), nullable=False),
        sa.Column("reply_text", sa.Text(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("is_builtin", sa.Boolean(), nullable=False),
        sa.UniqueConstraint("clinic_id", "name", name="uq_clinic_bot_command_name"),
    )
    op.add_column("clinic_bots", sa.Column("command_menu_status", sa.String(8), nullable=False, server_default="unsent"))
    op.add_column("clinic_bots", sa.Column("command_menu_error", sa.String(500)))
    op.create_check_constraint("ck_clinic_bots_menu_status", "clinic_bots", "command_menu_status IN ('unsent','synced','failed')")


def downgrade() -> None:
    op.drop_constraint("ck_clinic_bots_menu_status", "clinic_bots", type_="check")
    op.drop_column("clinic_bots", "command_menu_error")
    op.drop_column("clinic_bots", "command_menu_status")
    op.drop_table("clinic_bot_commands")
