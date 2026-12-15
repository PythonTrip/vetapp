"""Store optional metadata for clinic bot command types."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0072_bot_command_plugins"
down_revision = "0071_encounter_follow_up"


def upgrade():
    op.add_column("clinic_bot_commands", sa.Column("plugin", JSONB))


def downgrade():
    op.drop_column("clinic_bot_commands", "plugin")
