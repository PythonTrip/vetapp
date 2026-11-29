from datetime import datetime
from enum import StrEnum
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator
from pydantic.experimental.missing_sentinel import MISSING


BodyRegion = Annotated[str, StringConstraints(strip_whitespace=True, max_length=128)]


class AttachmentKind(StrEnum):
    lesion_photo = "lesion_photo"
    document = "document"


class AttachmentUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    encounter_uuid: UUID | None = None
    kind: AttachmentKind | MISSING = MISSING
    caption: str | None = None
    body_region: BodyRegion | None = None
    vas_score: int | None = Field(default=None, ge=1, le=10)
    owner_visible: bool | None = None

    @field_validator("caption", "body_region")
    @classmethod
    def empty_optional_to_none(cls, value: str | None) -> str | None:
        return value or None


class AttachmentsFromMessages(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    message_ids: list[UUID] = Field(min_length=1)
    caption: str | None = None
    body_region: BodyRegion | None = None
    encounter_uuid: UUID | None = None


class GalleryMessageSourceRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    message_uuid: UUID
    sender_contact_uuid: UUID
    received_at: datetime


class AttachmentRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    uuid: UUID
    patient_uuid: UUID
    encounter_uuid: UUID | None
    kind: AttachmentKind
    caption: str | None
    body_region: str | None
    vas_score: int | None
    content_type: str
    byte_size: int
    owner_visible: bool
    uploaded_by_owner: bool
    created_at: datetime
    updated_at: datetime
    message_source: GalleryMessageSourceRead | None = None


class OwnerFileRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    uuid: UUID
    caption: str | None
    content_type: str
    byte_size: int
    created_at: datetime
    uploaded_by_owner: bool
