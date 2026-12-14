"""Keep the originating request and selected messages on a booking."""
import sqlalchemy as sa
from alembic import op

revision = "0070_booking_sources"
down_revision = "0069_staff_telegram"


def upgrade():
    op.add_column("appointments", sa.Column("source_contact_uuid", sa.UUID(),
        sa.ForeignKey("clinic_contacts.uuid", ondelete="SET NULL")))
    op.add_column("appointments", sa.Column("request_started_at", sa.DateTime(timezone=True)))
    op.add_column("conversation_messages", sa.Column("appointment_uuid", sa.UUID(),
        sa.ForeignKey("appointments.uuid", ondelete="SET NULL"), index=True))


def downgrade():
    op.drop_column("conversation_messages", "appointment_uuid")
    op.drop_column("appointments", "request_started_at")
    op.drop_column("appointments", "source_contact_uuid")
