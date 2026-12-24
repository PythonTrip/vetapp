from datetime import date, datetime
from enum import StrEnum
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator
from pydantic.experimental.missing_sentinel import MISSING

from vetdietderm_api.messaging.attachment_kind import AttachmentKind


class EncounterSpecialty(StrEnum):
    dermatology = "dermatology"
    nutrition = "nutrition"
    general = "general"


class EncounterType(StrEnum):
    appointment = "appointment"
    note = "note"
    diagnostic = "diagnostic"
    treatment = "treatment"


class EncounterStatus(StrEnum):
    draft = "draft"
    in_progress = "in_progress"
    completed = "completed"


def _blank_to_none(value: str | None) -> str | None:
    if value is None:
        return None
    stripped = value.strip()
    return stripped or None


class PrescriptionItem(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    name: str = Field(min_length=1)
    dosage: str = ""
    frequency: str = ""
    duration: str = ""
    instructions: str = ""


class AnamnesisData(BaseModel):
    specialty: EncounterSpecialty
    version: int = Field(default=1, ge=1)
    answers: dict[str, Any] = Field(default_factory=dict)
    free_text: str | None = None
    documents: dict[str, Any] | None = None


class EncounterWrite(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    specialty: EncounterSpecialty = EncounterSpecialty.general
    type: EncounterType = EncounterType.appointment
    status: EncounterStatus = EncounterStatus.draft
    chief_complaint: str | None = None
    anamnesis: str | None = None
    anamnesis_data: AnamnesisData | None = None
    exam: str | None = None
    recommendations: str | None = None
    follow_up_on: date | None = None
    follow_up_task: str | None = None
    follow_up_done: bool = False
    plan: str | None = None
    diagnoses: list[str] = Field(default_factory=list)
    prescriptions: list[PrescriptionItem] = Field(default_factory=list)
    vas_score: int | None = Field(default=None, ge=1, le=10)
    occurred_at: datetime | None = None

    @field_validator(
        "chief_complaint",
        "anamnesis",
        "exam",
        "plan", "recommendations", "follow_up_task",
        mode="before",
    )
    @classmethod
    def empty_optional_to_none(cls, value: str | None) -> str | None:
        return _blank_to_none(value)

    @field_validator("diagnoses", mode="before")
    @classmethod
    def clean_diagnoses(cls, value: object) -> list[str]:
        if value is None:
            return []
        if isinstance(value, list):
            return [str(item).strip() for item in value if str(item).strip()]
        return []


class EncounterUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    specialty: EncounterSpecialty | None = None
    type: EncounterType | None = None
    status: EncounterStatus | None = None
    chief_complaint: str | None = None
    anamnesis: str | None = None
    anamnesis_data: AnamnesisData | None = None
    exam: str | None = None
    recommendations: str | None = None
    follow_up_on: date | None = None
    follow_up_task: str | None = None
    follow_up_done: bool = False
    plan: str | None = None
    diagnoses: list[str] | MISSING = MISSING
    prescriptions: list[PrescriptionItem] | MISSING = MISSING
    vas_score: int | None = Field(default=None, ge=1, le=10)
    occurred_at: datetime | None = None

    @field_validator(
        "chief_complaint",
        "anamnesis",
        "exam",
        "plan", "recommendations", "follow_up_task",
        mode="before",
    )
    @classmethod
    def empty_optional_to_none(cls, value: str | None) -> str | None:
        return _blank_to_none(value)

    @field_validator("diagnoses", mode="before")
    @classmethod
    def clean_optional_diagnoses(cls, value: object) -> list[str]:
        if value is None:
            raise ValueError("Передайте список; для очистки — пустой список")
        if isinstance(value, list):
            return [str(item).strip() for item in value if str(item).strip()]
        return []

    @field_validator("prescriptions", mode="before")
    @classmethod
    def prescriptions_not_null(cls, value: object) -> object:
        if value is None:
            raise ValueError("Передайте список; для очистки — пустой список")
        return value


class EncounterRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    uuid: UUID
    patient_uuid: UUID
    specialty: EncounterSpecialty
    type: EncounterType
    status: EncounterStatus
    chief_complaint: str | None
    anamnesis: str | None
    anamnesis_data: dict[str, Any] | None
    exam: str | None
    recommendations: str | None = None
    follow_up_on: date | None = None
    follow_up_task: str | None = None
    follow_up_done: bool = False
    plan: str | None
    diagnoses: list[str]
    prescriptions: list[dict[str, Any]]
    vas_score: int | None
    occurred_at: datetime
    created_at: datetime
    updated_at: datetime


class EncounterWorkItem(BaseModel):
    uuid: UUID
    patient_uuid: UUID
    patient_name: str
    status: EncounterStatus
    occurred_at: datetime
    chief_complaint: str | None
    follow_up_on: date | None
    follow_up_task: str | None
    follow_up_done: bool


class EncounterMessageRead(BaseModel):
    uuid: UUID
    contact_uuid: UUID
    body: str | None
    has_attachment: bool
    attachment_kind: AttachmentKind | None
    occurred_at: datetime


class EncounterMessageLinksWrite(BaseModel):
    message_ids: list[UUID] = Field(min_length=1)
    encounter_ids: list[UUID]


class VisitSummarySection(StrEnum):
    diagnoses = "diagnoses"
    plan = "plan"
    recommendations = "recommendations"
    prescriptions = "prescriptions"


class VisitSummaryPreviewWrite(BaseModel):
    sections: set[VisitSummarySection] = Field(default_factory=set)
    attachment_uuids: list[UUID] = Field(default_factory=list)


class VisitSummaryFile(BaseModel):
    uuid: UUID
    name: str
    content_type: str


class VisitSummaryPreviewRead(BaseModel):
    uuid: UUID
    attachments: list[VisitSummaryFile]
