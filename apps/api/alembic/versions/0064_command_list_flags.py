"""Separate command menu visibility from whether the command answers."""

import sqlalchemy as sa
from alembic import op

revision = "0064_command_list_flags"
down_revision = "0063_command_reply_files"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("clinic_bot_commands", sa.Column(
        "show_in_menu", sa.Boolean(), nullable=False, server_default=sa.true(),
    ))


def downgrade() -> None:
    op.drop_column("clinic_bot_commands", "show_in_menu")
