"""Store clinic command keyboards and whether their targets can reply."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0062_command_reply_buttons"
down_revision = "0061_command_reply_documents"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("clinic_bot_commands", sa.Column(
        "buttons", JSONB(), server_default=sa.text("'[]'::jsonb"), nullable=False,
    ))
    op.add_column("clinic_bot_commands", sa.Column(
        "enabled", sa.Boolean(), server_default=sa.true(), nullable=False,
    ))


def downgrade() -> None:
    op.drop_column("clinic_bot_commands", "enabled")
    op.drop_column("clinic_bot_commands", "buttons")
