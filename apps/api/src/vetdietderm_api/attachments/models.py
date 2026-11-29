from datetime import datetime
from uuid import UUID

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, Uuid, false
from sqlalchemy.orm import Mapped, mapped_column, relationship

from vetdietderm_api.clock import utc_now
from vetdietderm_api.db import Base
from vetdietderm_api.tenancy import TenantOwned
from vetdietderm_api.encounters.models import Encounter
from vetdietderm_api.ids import uuid6
from vetdietderm_api.patients.models import Patient


class Attachment(TenantOwned, Base):
    __tablename__ = "attachments"

    uuid: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid6)
    patient_uuid: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("patients.uuid", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    encounter_uuid: Mapped[UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("encounters.uuid", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    caption: Mapped[str | None] = mapped_column(Text, nullable=True)
    body_region: Mapped[str | None] = mapped_column(String(128), nullable=True)
    vas_score: Mapped[int | None] = mapped_column(Integer, nullable=True)
    content_type: Mapped[str] = mapped_column(String(128), nullable=False)
    byte_size: Mapped[int] = mapped_column(Integer, nullable=False)
    storage_key: Mapped[str] = mapped_column(String(512), nullable=False)
    owner_visible: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    uploaded_by_owner: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)

    patient: Mapped[Patient] = relationship()
    encounter: Mapped[Encounter | None] = relationship()
    message_source: Mapped["GalleryMessageSource | None"] = relationship(viewonly=True, lazy="selectin")


class GalleryMessageSource(Base):
    __tablename__ = "gallery_message_sources"
    __table_args__ = (
        UniqueConstraint("message_uuid", "patient_uuid", name="uq_gallery_message_source_patient"),
    )

    uuid: Mapped[UUID] = mapped_column(primary_key=True, default=uuid6)
    clinic_id: Mapped[UUID]
    attachment_uuid: Mapped[UUID] = mapped_column(ForeignKey("attachments.uuid", ondelete="CASCADE"), unique=True)
    # Keep the original identifiers with the gallery row, even if the conversation is removed.
    message_uuid: Mapped[UUID]
    patient_uuid: Mapped[UUID]
    sender_contact_uuid: Mapped[UUID]
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
