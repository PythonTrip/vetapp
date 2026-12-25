from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    BigInteger, CheckConstraint, DateTime, ForeignKey, Index, String, Text, UniqueConstraint, false, func, select, text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, column_property, foreign, mapped_column, query_expression, relationship

from vetdietderm_api.attachments.models import GalleryMessageSource
from vetdietderm_api.attachments.storage import ALLOWED_CONTENT_TYPES, MAX_ATTACHMENT_BYTES
from vetdietderm_api.clock import utc_now
from vetdietderm_api.db import Base
from vetdietderm_api.encounters.models import EncounterMessageLink
from vetdietderm_api.ids import uuid6
from vetdietderm_api.messaging.attachment_kind import AttachmentKind


class ClinicReplyTemplate(Base):
    __tablename__ = "clinic_reply_templates"
    __table_args__ = (Index("ix_clinic_reply_templates_order", "clinic_id", "created_at", "uuid"),)

    uuid: Mapped[UUID] = mapped_column(primary_key=True, default=uuid6)
    clinic_id: Mapped[UUID]
    title: Mapped[str] = mapped_column(String(120))
    body: Mapped[str] = mapped_column(String(4096))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now)


class ClinicContact(Base):
    __tablename__ = "clinic_contacts"
    __table_args__ = (
        UniqueConstraint("clinic_id", "telegram_user_id", name="uq_clinic_contacts_user"),
        UniqueConstraint("clinic_id", "telegram_chat_id", name="uq_clinic_contacts_chat"),
    )

    uuid: Mapped[UUID] = mapped_column(primary_key=True, default=uuid6)
    clinic_id: Mapped[UUID]
    telegram_user_id: Mapped[int] = mapped_column(BigInteger)
    telegram_chat_id: Mapped[int] = mapped_column(BigInteger)
    profile_name: Mapped[str | None] = mapped_column(Text)
    username: Mapped[str | None] = mapped_column(Text)
    local_name: Mapped[str] = mapped_column(Text)
    client_uuid: Mapped[UUID | None] = mapped_column(ForeignKey("clients.uuid", ondelete="RESTRICT"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now)


class ClinicConversation(Base):
    __tablename__ = "clinic_conversations"
    __table_args__ = (
        UniqueConstraint("clinic_id", "contact_uuid", name="uq_clinic_conversations_contact"),
    )

    uuid: Mapped[UUID] = mapped_column(primary_key=True, default=uuid6)
    clinic_id: Mapped[UUID]
    contact_uuid: Mapped[UUID] = mapped_column(ForeignKey("clinic_contacts.uuid", ondelete="CASCADE"))
    assignee_user_id: Mapped[UUID | None]
    status: Mapped[str] = mapped_column(String(16), server_default="new")
    request_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


EXTERNAL_MESSAGE_IDENTITY = ("bot_id", "telegram_chat_id", "telegram_message_id")
EXTERNAL_MESSAGE_PREDICATE = text(
    "bot_id IS NOT NULL AND telegram_chat_id IS NOT NULL AND telegram_message_id IS NOT NULL"
)


class ConversationMessage(Base):
    __tablename__ = "conversation_messages"
    __table_args__ = (
        CheckConstraint("direction IN ('inbound', 'outbound')", name="ck_conversation_messages_direction"),
        CheckConstraint("channel = 'telegram'", name="ck_conversation_messages_channel"),
        CheckConstraint("body_parse_mode = 'HTML'", name="ck_conversation_messages_body_parse_mode"),
        CheckConstraint("origin IN ('telegram', 'owner_cabinet')", name="ck_conversation_messages_origin"),
        CheckConstraint(
            "NOT is_internal_note OR (delivery_status IS NULL AND telegram_message_id IS NULL "
            "AND target_bot_id IS NULL AND reply_telegram_message_id IS NULL)",
            name="ck_conversation_messages_internal_note",
        ),
        CheckConstraint(
            "attachment_kind IN ('image', 'pdf', 'voice', 'audio', 'document', 'video', 'video_note', "
            "'sticker', 'animated_sticker')",
            name="ck_conversation_messages_attachment_kind",
        ),
        Index(
            "uq_conversation_messages_external", *EXTERNAL_MESSAGE_IDENTITY,
            unique=True, postgresql_where=EXTERNAL_MESSAGE_PREDICATE,
        ),
        Index(
            "uq_conversation_messages_source", "source_chat_message_uuid",
            unique=True, postgresql_where=text("source_chat_message_uuid IS NOT NULL"),
        ),
        CheckConstraint(
            "delivery_status IN ('queued', 'sent', 'failed', 'unconfirmed')",
            name="ck_conversation_messages_delivery_status",
        ),
        Index(
            "uq_conversation_messages_idempotency", "conversation_uuid", "idempotency_key",
            unique=True, postgresql_where=text("idempotency_key IS NOT NULL"),
        ),
        Index(
            "ix_conversation_messages_delivery_queue", "created_at", "uuid",
            postgresql_where=text("delivery_status = 'queued'"),
        ),
        Index(
            "uq_conversation_messages_reply_part", "conversation_uuid", "reply_group", "reply_index",
            unique=True, postgresql_where=text("reply_group IS NOT NULL"),
        ),
        Index(
            "ix_conversation_messages_reply_request", "conversation_uuid", "created_at",
            postgresql_where=text("opens_reply_request OR (direction = 'outbound' AND author_user_id IS NULL)"),
        ),
        Index(
            "ix_conversation_messages_confirmed_staff", "conversation_uuid", "created_at",
            postgresql_where=text("deleted_at IS NULL AND delivery_status = 'sent' AND author_user_id IS NOT NULL"),
        ),
    )

    uuid: Mapped[UUID] = mapped_column(primary_key=True, default=uuid6)
    clinic_id: Mapped[UUID] = mapped_column()
    conversation_uuid: Mapped[UUID] = mapped_column(ForeignKey("clinic_conversations.uuid", ondelete="CASCADE"))
    direction: Mapped[str] = mapped_column(Text)
    channel: Mapped[str] = mapped_column(Text)
    origin: Mapped[str] = mapped_column(Text, server_default="telegram")
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    bot_id: Mapped[int | None] = mapped_column(BigInteger)
    telegram_chat_id: Mapped[int | None] = mapped_column(BigInteger)
    telegram_message_id: Mapped[int | None] = mapped_column(BigInteger)
    source_update_id: Mapped[int | None] = mapped_column(BigInteger)
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    is_internal_note: Mapped[bool] = mapped_column(server_default=false())
    opens_reply_request: Mapped[bool] = mapped_column(server_default=false())
    edit_target_id: Mapped[int | None] = mapped_column(BigInteger)
    reply_telegram_message_id: Mapped[int | None] = mapped_column(BigInteger)
    staff_reply_notice_uuid: Mapped[UUID | None] = mapped_column(
        ForeignKey("staff_telegram_notices.uuid", name="fk_message_staff_reply_notice", use_alter=True),
    )
    reply_source: Mapped[dict | None] = query_expression()
    body: Mapped[str | None] = mapped_column(Text)
    body_parse_mode: Mapped[str | None] = mapped_column(Text)
    attachment_storage_key: Mapped[str | None] = mapped_column(Text)
    attachment_content_type: Mapped[str | None] = mapped_column(Text)
    attachment_byte_size: Mapped[int | None] = mapped_column(BigInteger)
    attachment_kind: Mapped[AttachmentKind | None] = mapped_column(Text)
    attachment_file_name: Mapped[str | None] = mapped_column(Text)
    unsupported_attachment: Mapped[bool] = mapped_column(server_default=false())
    author_user_id: Mapped[UUID | None]
    author_label: Mapped[str | None] = mapped_column(Text)
    source_chat_message_uuid: Mapped[UUID | None]
    patient_uuid: Mapped[UUID | None] = mapped_column(
        ForeignKey("patients.uuid", name="fk_conversation_messages_patient", ondelete="RESTRICT"),
    )
    appointment_uuid: Mapped[UUID | None] = mapped_column(
        ForeignKey("appointments.uuid", ondelete="SET NULL"), index=True,
    )
    patient_current: Mapped[bool] = query_expression()
    linked_encounter_count: Mapped[int] = column_property(
        select(func.count())
        .where(EncounterMessageLink.message_uuid == uuid, EncounterMessageLink.clinic_id == clinic_id)
        .correlate_except(EncounterMessageLink)
        .scalar_subquery(),
    )
    gallery_sources: Mapped[list[GalleryMessageSource]] = relationship(
        primaryjoin=lambda: (
            (ConversationMessage.uuid == foreign(GalleryMessageSource.message_uuid))
            & (ConversationMessage.clinic_id == foreign(GalleryMessageSource.clinic_id))
        ),
        viewonly=True,
        order_by=GalleryMessageSource.uuid.desc(),
    )
    delivery_status: Mapped[str | None] = mapped_column(Text)
    delivery_attempt_count: Mapped[int] = mapped_column(server_default="0")
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    idempotency_key: Mapped[str | None] = mapped_column(Text)
    reply_markup: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    reply_group: Mapped[UUID | None]
    reply_index: Mapped[int | None]
    target_bot_id: Mapped[int | None] = mapped_column(BigInteger)
    delivery_error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)

    @property
    def has_attachment(self) -> bool:
        return self.deleted_at is None and self.attachment_storage_key is not None

    @property
    def gallery_eligible(self) -> bool:
        return (
            self.has_attachment
            and not self.unsupported_attachment
            and self.attachment_kind in {"image", "pdf"}
            and self.attachment_content_type in ALLOWED_CONTENT_TYPES
            and self.attachment_byte_size is not None
            and 0 < self.attachment_byte_size <= MAX_ATTACHMENT_BYTES
        )

    @property
    def gallery_source(self) -> GalleryMessageSource | None:
        return next(
            (source for source in self.gallery_sources if source.patient_uuid == self.patient_uuid),
            self.gallery_sources[0] if self.gallery_sources else None,
        )


class ConversationReadState(Base):
    __tablename__ = "conversation_read_states"
    __table_args__ = (
        UniqueConstraint("clinic_id", "conversation_uuid", "user_id", name="uq_conversation_read_states_user"),
    )

    uuid: Mapped[UUID] = mapped_column(primary_key=True, default=uuid6)
    clinic_id: Mapped[UUID]
    conversation_uuid: Mapped[UUID] = mapped_column(ForeignKey("clinic_conversations.uuid", ondelete="CASCADE"))
    user_id: Mapped[UUID]
    read_through_occurred_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    read_through_message_uuid: Mapped[UUID | None] = mapped_column(
        ForeignKey("conversation_messages.uuid", ondelete="SET NULL"),
    )
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class StaffTelegram(Base):
    __tablename__ = "staff_telegram"
    __table_args__ = (UniqueConstraint("bot_id", "chat_id", name="uq_staff_telegram_chat"),)

    clinic_id: Mapped[UUID] = mapped_column(primary_key=True)
    user_id: Mapped[UUID] = mapped_column(primary_key=True)
    bot_id: Mapped[int] = mapped_column(BigInteger)
    chat_id: Mapped[int | None] = mapped_column(BigInteger)
    challenge: Mapped[str | None] = mapped_column(String(64))
    expires: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    preferences: Mapped[dict] = mapped_column(JSONB)
    linked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class StaffNotice(Base):
    __tablename__ = "staff_telegram_notices"
    __table_args__ = (
        UniqueConstraint("clinic_id", "user_id", "event_key", name="uq_staff_notice"),
        UniqueConstraint("bot_id", "telegram_chat_id", "telegram_message_id", name="uq_staff_notice_telegram"),
    )

    uuid: Mapped[UUID] = mapped_column(primary_key=True, default=uuid6)
    clinic_id: Mapped[UUID]
    user_id: Mapped[UUID]
    conversation_uuid: Mapped[UUID] = mapped_column(ForeignKey("clinic_conversations.uuid", ondelete="CASCADE"))
    source_message_uuid: Mapped[UUID | None] = mapped_column(
        ForeignKey("conversation_messages.uuid", name="fk_staff_notice_source", ondelete="SET NULL"),
    )
    bot_id: Mapped[int | None] = mapped_column(BigInteger)
    telegram_chat_id: Mapped[int | None] = mapped_column(BigInteger)
    telegram_message_id: Mapped[int | None] = mapped_column(BigInteger)
    event_key: Mapped[str] = mapped_column(String(100))
    kind: Mapped[str] = mapped_column(String(16))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
