from datetime import date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import Boolean, Date, DateTime, false, ForeignKey, Integer, String, Text, UniqueConstraint, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from vetdietderm_api.clock import utc_now
from vetdietderm_api.db import Base
from vetdietderm_api.ids import uuid6
from vetdietderm_api.patients.models import Patient
from vetdietderm_api.tenancy import TenantOwned


class Encounter(TenantOwned, Base):
    __tablename__ = "encounters"

    uuid: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid6)
    patient_uuid: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("patients.uuid", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    specialty: Mapped[str] = mapped_column(String(32), nullable=False)
    type: Mapped[str] = mapped_column(String(32), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    chief_complaint: Mapped[str | None] = mapped_column(Text, nullable=True)
    anamnesis: Mapped[str | None] = mapped_column(Text, nullable=True)
    anamnesis_data: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    exam: Mapped[str | None] = mapped_column(Text, nullable=True)
    recommendations: Mapped[str | None] = mapped_column(Text)
    follow_up_on: Mapped[date | None] = mapped_column(Date, index=True)
    follow_up_task: Mapped[str | None] = mapped_column(Text)
    follow_up_done: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    plan: Mapped[str | None] = mapped_column(Text, nullable=True)
    diagnoses: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list)
    prescriptions: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False, default=list)
    vas_score: Mapped[int | None] = mapped_column(Integer, nullable=True)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)

    patient: Mapped[Patient] = relationship()


class EncounterMessageLink(Base):
    __tablename__ = "encounter_message_links"
    __table_args__ = (
        UniqueConstraint("encounter_uuid", "message_uuid", name="uq_encounter_message_link"),
    )

    uuid: Mapped[UUID] = mapped_column(primary_key=True, default=uuid6)
    clinic_id: Mapped[UUID]
    encounter_uuid: Mapped[UUID] = mapped_column(ForeignKey("encounters.uuid", ondelete="CASCADE"))
    message_uuid: Mapped[UUID] = mapped_column(
        ForeignKey("conversation_messages.uuid", ondelete="CASCADE"), index=True,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class VisitSummaryArtifact(Base):
    __tablename__ = "visit_summary_artifacts"

    uuid: Mapped[UUID] = mapped_column(primary_key=True, default=uuid6)
    clinic_id: Mapped[UUID]
    # Snapshot identifiers survive deletions of the clinical and messaging records.
    encounter_uuid: Mapped[UUID] = mapped_column(index=True)
    storage_key: Mapped[str] = mapped_column(String(512))
    content_type: Mapped[str] = mapped_column(String(128))
    byte_size: Mapped[int]
    sections: Mapped[dict[str, Any]] = mapped_column(JSONB)
    attachment_uuids: Mapped[list[str]] = mapped_column(JSONB)
    created_by: Mapped[UUID]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    sent_message_uuid: Mapped[UUID | None]
