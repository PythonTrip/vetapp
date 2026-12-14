"""Separate owner recommendations and schedule encounter follow-up."""
import sqlalchemy as sa
from alembic import op

revision = "0071_encounter_follow_up"
down_revision = "0070_booking_sources"


def upgrade():
    op.add_column("encounters", sa.Column("recommendations", sa.Text()))
    op.add_column("encounters", sa.Column("follow_up_on", sa.Date(), index=True))
    op.add_column("encounters", sa.Column("follow_up_task", sa.Text()))
    op.add_column("encounters", sa.Column("follow_up_done", sa.Boolean(), server_default=sa.false(), nullable=False))


def downgrade():
    for field in ("follow_up_done", "follow_up_task", "follow_up_on", "recommendations"):
        op.drop_column("encounters", field)
