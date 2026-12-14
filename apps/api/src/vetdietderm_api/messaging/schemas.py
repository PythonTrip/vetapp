from datetime import datetime
from typing import Annotated, Literal, TypedDict
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints, with_config

from vetdietderm_api.messaging.attachment_kind import AttachmentKind


def validate_template_text(value: str) -> str:
    if not value.strip() or "\0" in value:
        raise ValueError("Введите текст без недопустимых символов")
    return value


TemplateTitle = Annotated[str, StringConstraints(min_length=1, max_length=120), AfterValidator(validate_template_text)]
TemplateBody = Annotated[str, StringConstraints(min_length=1, max_length=4096), AfterValidator(validate_template_text)]


class ReplyTemplateCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: TemplateTitle
    body: TemplateBody


@with_config(ConfigDict(extra="forbid"))
class ReplyTemplatePatch(TypedDict, total=False):
    title: TemplateTitle
    body: TemplateBody


class ReplyTemplateRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    uuid: UUID
    clinic_id: UUID
    title: str
    body: str
    created_at: datetime
    updated_at: datetime


class ContactUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    local_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class ContactClientUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_uuid: UUID | None


class MessagePatientUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    patient_uuid: UUID | None


class ConversationReadMark(BaseModel):
    model_config = ConfigDict(extra="forbid")

    through_message_uuid: UUID | None


class StaffNoteCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    body: TemplateBody


class MessageEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    body: Annotated[str, StringConstraints(max_length=4096)]


class ConversationStaffMember(BaseModel):
    user_id: UUID
    label: str


class ConversationAssignment(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user_id: UUID | None


class ContactLinkEventRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    uuid: UUID
    clinic_id: UUID
    contact_uuid: UUID
    actor_user_id: UUID
    actor_label: str
    previous_client_uuid: UUID | None
    new_client_uuid: UUID | None
    created_at: datetime


class ContactRead(BaseModel):
    uuid: UUID
    clinic_id: UUID
    telegram_user_id: int
    telegram_chat_id: int
    profile_name: str | None
    username: str | None
    local_name: str
    client_uuid: UUID | None
    conversation_uuid: UUID
    created_at: datetime
    updated_at: datetime


class MessageGalleryLink(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    attachment_uuid: UUID
    patient_uuid: UUID


class MessageReplySource(BaseModel):
    uuid: UUID
    label: str | None
    preview: str | None
    deleted: bool


class ConversationMessageRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    uuid: UUID
    clinic_id: UUID
    conversation_uuid: UUID
    direction: Literal["inbound", "outbound"]
    channel: Literal["telegram"]
    origin: Literal["telegram", "owner_cabinet"]
    occurred_at: datetime
    bot_id: int | None
    telegram_chat_id: int | None
    telegram_message_id: int | None
    source_update_id: int | None
    edited_at: datetime | None
    deleted_at: datetime | None = None
    is_internal_note: bool = False
    reply_telegram_message_id: int | None = None
    reply_source: MessageReplySource | None = None
    body: str | None
    unsupported_attachment: bool
    attachment_content_type: str | None
    attachment_kind: AttachmentKind | None
    attachment_file_name: str | None
    has_attachment: bool
    gallery_eligible: bool = False
    gallery_source: MessageGalleryLink | None = None
    appointment_uuid: UUID | None = None
    linked_encounter_count: int = 0
    author_user_id: UUID | None
    author_label: str | None
    source_chat_message_uuid: UUID | None
    patient_uuid: UUID | None
    patient_current: bool
    delivery_status: Literal["queued", "sent", "failed", "unconfirmed"] | None
    delivery_attempt_count: int
    next_attempt_at: datetime | None
    delivery_error: str | None
    created_at: datetime


class ConversationMessagePage(BaseModel):
    messages: list[ConversationMessageRead]
    has_earlier: bool


RequestStatus = Literal["new", "in_progress", "waiting", "closed"]


class ConversationStatus(BaseModel):
    status: RequestStatus


class InboxConversationRead(BaseModel):
    status: RequestStatus = "new"
    requires_reply: bool = False
    assignee_user_id: UUID | None = None
    contact_uuid: UUID
    conversation_uuid: UUID
    local_name: str
    profile_name: str | None
    username: str | None
    client_uuid: UUID | None
    client_name: str | None
    patient_names: list[str]
    latest_at: datetime | None
    preview: str | None
    unread: bool


class InboxUnreadCount(BaseModel):
    count: int


class PatientConversationLink(BaseModel):
    contact_uuid: UUID
    conversation_uuid: UUID
    local_name: str
    has_current_patient_tag: bool


class MessagingRecipient(BaseModel):
    contact_uuid: UUID
    local_name: str


class MessagingRecipientsRead(BaseModel):
    bot_connected: bool
    contacts: list[MessagingRecipient]
