from datetime import timedelta
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Request, Response, UploadFile
from loguru import logger
from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, aliased, selectinload, with_expression

from vetdietderm_api.attachments import storage
from vetdietderm_api.attachments.models import Attachment
from vetdietderm_api import oidc
from vetdietderm_api.auth import organization_members
from vetdietderm_api.clock import utc_now
from vetdietderm_api.db import get_session
from vetdietderm_api.encounters import visit_summary
from vetdietderm_api.encounters.models import Encounter, VisitSummaryArtifact
from vetdietderm_api.messaging import staff_telegram
from vetdietderm_api.messaging.schemas import ConversationStatus
from vetdietderm_api.messaging.audit import change_client_link, list_link_events
from vetdietderm_api.messaging.attachment_kind import AttachmentKind
from vetdietderm_api.messaging.content import (
    MessageFile,
    compose_staff_message,
    message_file_from_storage,
    store_message_file,
    validate_staff_composition,
    validate_staff_text,
)
from vetdietderm_api.messaging.models import ClinicContact, ClinicConversation, ClinicReplyTemplate, ConversationMessage
from vetdietderm_api.messaging.read_state import advance_read_cursor, unread_conversation_count, unread_message_exists
from vetdietderm_api.messaging.repository import clinic_contacts, clinic_messages, require_contact_patient
from vetdietderm_api.messaging.schemas import (
    ContactClientUpdate,
    ContactLinkEventRead,
    ContactRead,
    ContactUpdate,
    ConversationMessagePage,
    ConversationMessageRead,
    ConversationAssignment,
    ConversationReadMark,
    ConversationStaffMember,
    InboxConversationRead,
    InboxUnreadCount,
    MessagePatientUpdate,
    MessageEdit,
    MessagingRecipient,
    MessagingRecipientsRead,
    PatientConversationLink,
    ReplyTemplateCreate,
    ReplyTemplatePatch,
    ReplyTemplateRead,
    StaffNoteCreate,
)
from vetdietderm_api.owners import telegram
from vetdietderm_api.owners.bot_crypto import decrypt_credential
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.owners.schemas import ClinicBotStatus
from vetdietderm_api.patients import repository as patients
from vetdietderm_api.patients.models import Client, Patient
from vetdietderm_api.patients.schemas import ClientCreate
from vetdietderm_api.settings import get_settings
from vetdietderm_bot_builder.intake_runtime import PROMPT_EXPIRED, STAFF_INTERRUPTED, interrupt_intake

router = APIRouter()
contacts = APIRouter(prefix="/contacts", tags=["contacts"])
messages = APIRouter(prefix="/messages", tags=["messages"])
inbox = APIRouter(prefix="/inbox", tags=["inbox"])
reply_templates = APIRouter(prefix="/reply-templates", tags=["reply-templates"])
DatabaseSession = Annotated[Session, Depends(get_session)]


@reply_templates.get("")
def list_reply_templates(request: Request, db: DatabaseSession) -> list[ReplyTemplateRead]:
    if request.state.user["organization"].get("org_role") not in {"owner", "admin", "member"}:
        raise HTTPException(403, "Роль наблюдателя не позволяет использовать шаблоны ответов")
    clinic_id = UUID(str(request.state.tenant_id))
    rows = db.scalars(
        select(ClinicReplyTemplate).where(ClinicReplyTemplate.clinic_id == clinic_id)
        .order_by(ClinicReplyTemplate.created_at, ClinicReplyTemplate.uuid)
    )
    return [ReplyTemplateRead.model_validate(row) for row in rows]


@reply_templates.post("", status_code=201)
def create_reply_template(body: ReplyTemplateCreate, request: Request, db: DatabaseSession) -> ReplyTemplateRead:
    row = ClinicReplyTemplate(clinic_id=UUID(str(request.state.tenant_id)), **body.model_dump())
    db.add(row)
    db.flush()
    result = ReplyTemplateRead.model_validate(row)
    db.commit()
    return result


def get_reply_template_for_update(template_id: UUID, request: Request, db: Session) -> ClinicReplyTemplate:
    row = db.scalar(select(ClinicReplyTemplate).where(
        ClinicReplyTemplate.uuid == template_id,
        ClinicReplyTemplate.clinic_id == UUID(str(request.state.tenant_id)),
    ).with_for_update())
    if row is None:
        raise HTTPException(404, "Шаблон не найден")
    return row


@reply_templates.patch("/{template_id}")
def update_reply_template(
    template_id: UUID, body: ReplyTemplatePatch, request: Request, db: DatabaseSession,
) -> ReplyTemplateRead:
    row = get_reply_template_for_update(template_id, request, db)
    if "title" in body:
        row.title = body["title"]
    if "body" in body:
        row.body = body["body"]
    db.flush()
    result = ReplyTemplateRead.model_validate(row)
    db.commit()
    return result


@reply_templates.delete("/{template_id}", status_code=204)
def delete_reply_template(template_id: UUID, request: Request, db: DatabaseSession) -> Response:
    db.delete(get_reply_template_for_update(template_id, request, db))
    db.commit()
    return Response(status_code=204)


def contact_read(contact: ClinicContact, conversation_uuid: UUID) -> ContactRead:
    return ContactRead(
        uuid=contact.uuid,
        clinic_id=contact.clinic_id,
        telegram_user_id=contact.telegram_user_id,
        telegram_chat_id=contact.telegram_chat_id,
        profile_name=contact.profile_name,
        username=contact.username,
        local_name=contact.local_name,
        client_uuid=contact.client_uuid,
        conversation_uuid=conversation_uuid,
        created_at=contact.created_at,
        updated_at=contact.updated_at,
    )


def get_clinic_contact(
    contact_id: UUID, clinic_id: UUID, db: Session, *, for_update: bool = False,
) -> tuple[ClinicContact, UUID]:
    statement = clinic_contacts(clinic_id).where(ClinicContact.uuid == contact_id)
    if for_update:
        statement = statement.with_for_update(of=ClinicContact)
    row = db.execute(statement).one_or_none()
    if row is None:
        raise HTTPException(404, "Запись не найдена")
    contact, conversation_uuid = row
    return contact, conversation_uuid


@contacts.get("")
def list_contacts(request: Request, db: DatabaseSession) -> list[ContactRead]:
    rows = db.execute(
        clinic_contacts(UUID(str(request.state.tenant_id))).order_by(ClinicContact.created_at, ClinicContact.uuid)
    )
    return [contact_read(contact, conversation_uuid) for contact, conversation_uuid in rows]


@contacts.get("/{contact_id}")
def get_contact(contact_id: UUID, request: Request, db: DatabaseSession) -> ContactRead:
    return contact_read(*get_clinic_contact(contact_id, UUID(str(request.state.tenant_id)), db))


@contacts.post("/{contact_id}/read")
def mark_contact_read(
    contact_id: UUID, body: ConversationReadMark, request: Request, db: DatabaseSession,
) -> None:
    clinic_id = UUID(str(request.state.tenant_id))
    user_id = UUID(str(request.state.user["user_id"]))
    through = body.through_message_uuid
    _, conversation_uuid = get_clinic_contact(contact_id, clinic_id, db, for_update=through is None)
    messages = clinic_messages(clinic_id, include_notes=True).where(ConversationMessage.conversation_uuid == conversation_uuid)
    message = None
    if through is None:
        if db.scalar(select(messages.exists())):
            raise HTTPException(404, "Запись не найдена")
    else:
        message = db.scalar(messages.where(ConversationMessage.uuid == through))
        if message is None:
            raise HTTPException(404, "Запись не найдена")
    advance_read_cursor(db, clinic_id, user_id, conversation_uuid, message)
    db.commit()


def messages_with_patient(clinic_id: UUID):
    source = aliased(ConversationMessage)
    message = ConversationMessage
    reply_source = select(func.jsonb_build_object(
        "uuid", source.uuid,
        "label", func.coalesce(source.author_label, ClinicContact.local_name),
        "preview", func.left(func.coalesce(
            func.nullif(source.body, ""), source.attachment_file_name,
        ), 180),
        "deleted", source.deleted_at.is_not(None),
    )).where(
        source.clinic_id == message.clinic_id,
        source.conversation_uuid == message.conversation_uuid,
        source.bot_id == func.coalesce(message.bot_id, message.target_bot_id),
        source.telegram_chat_id == message.telegram_chat_id,
        source.telegram_message_id == message.reply_telegram_message_id,
    ).correlate(message, ClinicContact).scalar_subquery()
    return (
        clinic_messages(clinic_id, include_notes=True)
        .outerjoin(
            Patient,
            (Patient.uuid == ConversationMessage.patient_uuid)
            & (Patient.client_uuid == ClinicContact.client_uuid)
            & (Patient.tenant_id == ClinicContact.clinic_id),
        )
        .options(
            with_expression(ConversationMessage.patient_current, Patient.uuid.is_not(None)),
            with_expression(ConversationMessage.reply_source, reply_source),
            selectinload(ConversationMessage.gallery_sources),
        )
    )


@contacts.get("/{contact_id}/messages/page")
def get_contact_message_page(
    contact_id: UUID,
    request: Request,
    db: DatabaseSession,
    before: Annotated[UUID | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 50,
) -> ConversationMessagePage:
    clinic_id = UUID(str(request.state.tenant_id))
    _, conversation_uuid = get_clinic_contact(contact_id, clinic_id, db)
    statement = messages_with_patient(clinic_id).where(
        ConversationMessage.conversation_uuid == conversation_uuid,
    )
    if before is not None:
        cursor = db.scalar(statement.where(ConversationMessage.uuid == before))
        if cursor is None:
            raise HTTPException(404, "Запись не найдена")
        statement = statement.where(or_(
            ConversationMessage.occurred_at < cursor.occurred_at,
            and_(
                ConversationMessage.occurred_at == cursor.occurred_at,
                ConversationMessage.uuid < cursor.uuid,
            ),
        ))
    loaded = list(db.scalars(
        statement.order_by(
            ConversationMessage.occurred_at.desc(), ConversationMessage.uuid.desc(),
        ).limit(limit + 1)
    ))
    has_earlier = len(loaded) > limit
    selected = list(reversed(loaded[:limit]))
    return ConversationMessagePage(
        messages=[ConversationMessageRead.model_validate(message) for message in selected],
        has_earlier=has_earlier,
    )


@contacts.get("/{contact_id}/messages")
def get_contact_messages(contact_id: UUID, request: Request, db: DatabaseSession) -> list[ConversationMessageRead]:
    clinic_id = UUID(str(request.state.tenant_id))
    _, conversation_uuid = get_clinic_contact(contact_id, clinic_id, db)
    messages = db.scalars(
        messages_with_patient(clinic_id)
        .where(ConversationMessage.conversation_uuid == conversation_uuid)
        .order_by(ConversationMessage.occurred_at, ConversationMessage.uuid)
    )
    return [ConversationMessageRead.model_validate(message) for message in messages]


def _connected_bot_id(bot: ClinicBot | None) -> int | None:
    if bot is None or bot.bot_id is None or bot.status != ClinicBotStatus.connected:
        return None
    return bot.bot_id


def _heard_current_bot(clinic_id: UUID, conversation_uuid, bot_id: int):
    return select(ConversationMessage.uuid).where(
        ConversationMessage.clinic_id == clinic_id,
        ConversationMessage.conversation_uuid == conversation_uuid,
        ConversationMessage.direction == "inbound",
        ConversationMessage.origin == "telegram",
        ConversationMessage.bot_id == bot_id,
    ).exists()


def _visit_summary_for_send(
    db: Session, clinic_id: UUID, contact: ClinicContact, artifact_id: UUID,
) -> tuple[VisitSummaryArtifact, Encounter]:
    artifact = visit_summary.get_artifact(db, clinic_id, artifact_id, lock=True)
    if artifact is None:
        raise HTTPException(404, "Предпросмотр не найден")
    encounter = db.scalar(select(Encounter).join(Patient, Patient.uuid == Encounter.patient_uuid).where(
        Encounter.uuid == artifact.encounter_uuid,
        Encounter.tenant_id == clinic_id,
        Patient.tenant_id == clinic_id,
        Patient.client_uuid == contact.client_uuid,
    ).with_for_update(read=True, of=(Encounter, Patient)))
    if encounter is None:
        raise HTTPException(404, "Предпросмотр не найден")
    if artifact.sent_message_uuid is not None:
        raise HTTPException(409, "Этот итог приёма уже отправлен")
    return artifact, encounter


def _gallery_for_send(
    db: Session, clinic_id: UUID, contact: ClinicContact, attachment_id: UUID,
) -> Attachment:
    gallery = db.scalar(select(Attachment).join(Patient, Patient.uuid == Attachment.patient_uuid).where(
        Attachment.uuid == attachment_id,
        Attachment.tenant_id == clinic_id,
        Patient.tenant_id == clinic_id,
        Patient.client_uuid == contact.client_uuid,
    ).with_for_update(read=True, of=(Attachment, Patient)))
    if gallery is None:
        raise HTTPException(404, "Файл не найден")
    return gallery


def _visit_summary_file(storage_key: str, name: str) -> MessageFile:
    try:
        return message_file_from_storage(storage_key, file_name=name)
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        raise HTTPException(409, visit_summary.PREVIEW_REQUIRED) from None


@contacts.post(
    "/{contact_id}/messages", status_code=201,
    responses={200: {"model": ConversationMessageRead, "description": "Existing message for this idempotency key"}},
)
def send_contact_message(
    contact_id: UUID,
    request: Request,
    response: Response,
    db: DatabaseSession,
    idempotency_key: Annotated[str, Header(min_length=1, max_length=200)],
    text: Annotated[str | None, Form()] = None,
    file: Annotated[list[UploadFile] | None, File(max_length=1)] = None,
    gallery_attachment_id: Annotated[UUID | None, Form()] = None,
    visit_summary_artifact_id: Annotated[UUID | None, Form()] = None,
    reply_to_message_uuid: Annotated[UUID | None, Form()] = None,
) -> ConversationMessageRead:
    clinic_id = UUID(str(request.state.tenant_id))
    user = request.state.user
    user_id = UUID(str(user["user_id"]))
    if idempotency_key.startswith("note:"):
        raise HTTPException(422, "Недопустимый ключ отправки")
    # Serialize identical sends through file storage and let replays find the row
    # even if its bot has since been disconnected or replaced.
    contact, conversation_uuid = get_clinic_contact(contact_id, clinic_id, db, for_update=True)
    existing = db.scalar(messages_with_patient(clinic_id).where(
        ConversationMessage.conversation_uuid == conversation_uuid,
        ConversationMessage.idempotency_key == idempotency_key,
    ))
    if existing is not None:
        if existing.author_user_id == user_id:
            advance_read_cursor(db, clinic_id, user_id, conversation_uuid, existing)
            db.commit()
        response.status_code = 200
        return ConversationMessageRead.model_validate(existing)

    upload = file[0] if file else None
    if visit_summary_artifact_id is not None and (upload is not None or gallery_attachment_id is not None):
        raise HTTPException(422, "Итог приёма уже содержит выбранные вложения")
    if upload is not None and gallery_attachment_id is not None:
        raise HTTPException(422, "Нельзя одновременно передать файл и вложение галереи")
    artifact = None
    summary_attachments = []
    if visit_summary_artifact_id is not None:
        artifact, encounter = _visit_summary_for_send(db, clinic_id, contact, visit_summary_artifact_id)
        summary_attachments = visit_summary.selected_attachments(
            db, encounter, [UUID(value) for value in artifact.attachment_uuids],
        )
        body, attachment = compose_staff_message(
            text, _visit_summary_file(artifact.storage_key, visit_summary.PDF_NAME),
        )
    elif gallery_attachment_id is not None:
        gallery = _gallery_for_send(db, clinic_id, contact, gallery_attachment_id)
        body, attachment = compose_staff_message(text, message_file_from_storage(gallery.storage_key))
    else:
        body, attachment = validate_staff_composition(text, upload)
    bot_id = _connected_bot_id(db.get(ClinicBot, clinic_id, with_for_update={"read": True}))
    if bot_id is None:
        raise HTTPException(422, "Подключите бота клиники")
    if not db.scalar(select(_heard_current_bot(clinic_id, conversation_uuid, bot_id))):
        raise HTTPException(422, "Контакт ещё не писал текущему боту клиники")
    reply_telegram_message_id = None
    if reply_to_message_uuid is not None:
        reply_telegram_message_id = db.scalar(select(ConversationMessage.telegram_message_id).where(
            ConversationMessage.uuid == reply_to_message_uuid,
            ConversationMessage.clinic_id == clinic_id,
            ConversationMessage.conversation_uuid == conversation_uuid,
            ConversationMessage.telegram_chat_id == contact.telegram_chat_id,
            ConversationMessage.bot_id == bot_id,
            ConversationMessage.deleted_at.is_(None),
            ConversationMessage.is_internal_note.is_(False),
        ).with_for_update(read=True))
        if reply_telegram_message_id is None:
            raise HTTPException(409, "Исходное сообщение недоступно для ответа в Telegram")

    display_name = user.get("display_name")
    storage_keys = []

    def queue_message(
        message_body: str | None, message_file: MessageFile | None, key: str | None,
        reply_id: int | None = None, part: int = 0,
    ) -> ConversationMessage:
        message = ConversationMessage(
            clinic_id=clinic_id,
            conversation_uuid=conversation_uuid,
            direction="outbound",
            origin="telegram",
            channel="telegram",
            occurred_at=utc_now(),
            telegram_chat_id=contact.telegram_chat_id,
            body=message_body,
            author_user_id=user_id,
            author_label=display_name if isinstance(display_name, str) and display_name else user["email"],
            patient_current=False,
            delivery_status="queued",
            idempotency_key=key,
            target_bot_id=bot_id,
            reply_telegram_message_id=reply_id,
            reply_group=artifact.uuid if artifact is not None else None,
            reply_index=part if artifact is not None else None,
        )
        if message_file is not None:
            storage_keys.append(store_message_file(message, message_file))
        db.add(message)
        return message

    committing_message_id = None
    try:
        interrupt_intake(db, conversation_uuid)
        message = queue_message(body, attachment, idempotency_key, reply_telegram_message_id)
        last_message = message
        for index, item in enumerate(summary_attachments, start=1):
            message_file = _visit_summary_file(item.storage_key, visit_summary.attachment_name(index, item.storage_key))
            last_message = queue_message(None, message_file, None, part=index)
        db.flush()
        if artifact is not None:
            artifact.sent_message_uuid = message.uuid
        advance_read_cursor(db, clinic_id, user_id, conversation_uuid, last_message)
        result = ConversationMessageRead.model_validate(message)
        committing_message_id = result.uuid
        db.commit()
    except Exception:
        if storage_keys:
            try:
                persisted_key = None
                if committing_message_id is not None:
                    db.rollback()
                    # Reacquire the send's contact lock to wait for the prior transaction's outcome.
                    db.execute(select(ClinicContact.uuid).where(
                        ClinicContact.uuid == contact_id, ClinicContact.clinic_id == clinic_id,
                    ).with_for_update())
                    persisted_key = db.scalar(select(ConversationMessage.attachment_storage_key).where(
                        ConversationMessage.uuid == committing_message_id,
                        ConversationMessage.clinic_id == clinic_id,
                    ))
                # If the first file was committed, the entire batch was committed.
                if persisted_key != storage_keys[0]:
                    for storage_key in storage_keys:
                        storage.delete_file(storage_key)
            except (SQLAlchemyError, OSError) as exc:
                logger.warning("Outbound attachment cleanup failed for contact {} ({})", contact_id, type(exc).__name__)
        raise
    return result


@contacts.post("/{contact_id}/notes", status_code=201)
def add_internal_note(
    contact_id: UUID, body: StaffNoteCreate, request: Request, db: DatabaseSession,
    idempotency_key: Annotated[UUID, Header()],
) -> ConversationMessageRead:
    clinic_id = UUID(str(request.state.tenant_id))
    user = request.state.user
    user_id = UUID(str(user["user_id"]))
    _, conversation_id = get_clinic_contact(contact_id, clinic_id, db, for_update=True)
    key = f"note:{idempotency_key}"
    note = db.scalar(select(ConversationMessage).where(
        ConversationMessage.clinic_id == clinic_id,
        ConversationMessage.conversation_uuid == conversation_id,
        ConversationMessage.idempotency_key == key,
        ConversationMessage.is_internal_note.is_(True),
    ))
    if note is not None:
        if note.author_user_id != user_id or note.body != body.body:
            raise HTTPException(409, "Ключ уже используется другой заметкой")
        note.patient_current = False
        return ConversationMessageRead.model_validate(note)
    note = ConversationMessage(
        clinic_id=clinic_id, conversation_uuid=conversation_id, direction="outbound", channel="telegram",
        origin="telegram", occurred_at=utc_now(), is_internal_note=True, body=body.body,
        author_user_id=user_id, author_label=user.get("display_name") or user["email"],
        patient_current=False, idempotency_key=key,
    )
    db.add(note)
    db.flush()
    advance_read_cursor(db, clinic_id, user_id, conversation_id, note)
    result = ConversationMessageRead.model_validate(note)
    db.commit()
    return result


@inbox.get("/staff")
def list_assignable_staff(request: Request) -> list[ConversationStaffMember]:
    user = request.state.user
    if user.get("oidc") and not oidc.roster_enabled():
        # The grant discloses only the caller's live membership. Never infer
        # eligibility from previous messages, cached profiles or other sessions.
        org = user.get("organization") or {}
        if org.get("org_id") != request.state.tenant_id:
            return []
        members = [{**user, "status": org.get("status"), "org_role": org.get("org_role")}]
    else:
        members = organization_members(request)
    staff = []
    for member in members:
        if not staff_telegram.eligible(member):
            continue
        label = member.get("display_name") or member.get("email")
        if isinstance(label, str) and label and member.get("user_id"):
            staff.append(ConversationStaffMember(user_id=member["user_id"], label=label))
    return sorted(staff, key=lambda member: member.label.casefold())


@contacts.put("/{contact_id}/assignee")
def assign_conversation(
    contact_id: UUID, body: ConversationAssignment, request: Request, db: DatabaseSession,
) -> ConversationAssignment:
    if body.user_id is not None and all(member.user_id != body.user_id for member in list_assignable_staff(request)):
        raise HTTPException(422, "Выберите действующего сотрудника клиники с правом отвечать")
    _, conversation_id = get_clinic_contact(contact_id, UUID(str(request.state.tenant_id)), db, for_update=True)
    conversation = db.get_one(ClinicConversation, conversation_id, with_for_update=True)
    if conversation.assignee_user_id != body.user_id:
        conversation.assignee_user_id = body.user_id
        if body.user_id:
            if conversation.status == "new":
                conversation.status = "in_progress"
            staff_telegram.enqueue(db, conversation, "assigned", f"assign:{uuid4()}")
    db.commit()
    return body


@contacts.put("/{contact_id}/status")
def change_status(contact_id: UUID, body: ConversationStatus, request: Request, db: DatabaseSession) -> ConversationStatus:
    _, thread = get_clinic_contact(contact_id, UUID(str(request.state.tenant_id)), db, for_update=True)
    conversation = db.get_one(ClinicConversation, thread, with_for_update=True)
    conversation.status = body.status
    db.commit()
    return body


def _change_sent_message(
    message_id: UUID, request: Request, db: Session, edit: MessageEdit | None,
) -> ConversationMessageRead:
    clinic_id = UUID(str(request.state.tenant_id))
    author = UUID(str(request.state.user["user_id"]))
    bot = db.get(ClinicBot, clinic_id, with_for_update={"read": True})
    message = db.scalar(messages_with_patient(clinic_id).where(
        ConversationMessage.uuid == message_id,
        ConversationMessage.author_user_id == author,
        ConversationMessage.direction == "outbound",
        ConversationMessage.origin == "telegram",
        ConversationMessage.is_internal_note.is_(False),
        ConversationMessage.delivery_status == "sent",
    ).with_for_update(of=ConversationMessage))
    if message is None:
        raise HTTPException(404, "Отправленное вами сообщение не найдено")
    if message.deleted_at is not None:
        if edit is None:
            return ConversationMessageRead.model_validate(message)
        raise HTTPException(409, "Сообщение удалено")
    if bot is None or _connected_bot_id(bot) != message.bot_id or not message.bot_id or not message.telegram_message_id:
        raise HTTPException(409, "Сообщение недоступно в текущем боте клиники")
    token = decrypt_credential(bot.token, get_settings().CLINIC_BOT_ENCRYPTION_KEY)
    if token is None or message.telegram_chat_id is None:
        raise HTTPException(409, "Бот клиники недоступен")
    payload = {"chat_id": message.telegram_chat_id, "message_id": message.telegram_message_id}
    method = "deleteMessage"
    body = None
    if edit is not None:
        caption = message.has_attachment
        body = validate_staff_text(edit.body, has_attachment=caption)
        method, field = ("editMessageCaption", "caption") if caption else ("editMessageText", "text")
        payload[field] = body or ""
    result = telegram.update_bot_message(token, method, payload)
    if result == "unconfirmed":
        raise HTTPException(503, "Telegram не подтвердил изменение. Повторите попытку")
    if result == "rejected":
        if edit is None and utc_now() - message.occurred_at >= timedelta(hours=48):
            raise HTTPException(409, "Telegram позволяет удалять сообщения в течение 48 часов после отправки")
        raise HTTPException(409, "Telegram отклонил редактирование" if edit else "Telegram отклонил удаление")
    if result == "not_modified" and body == message.body:
        return ConversationMessageRead.model_validate(message)
    message.body = body
    if edit is not None:
        message.edited_at = utc_now()
    else:
        message.deleted_at = utc_now()
        message.attachment_content_type = None
        message.attachment_file_name = None
        message.attachment_kind = None
        message.unsupported_attachment = False
    updated = ConversationMessageRead.model_validate(message)
    db.commit()
    return updated


@messages.patch("/{message_id}/content")
def edit_sent_message(message_id: UUID, body: MessageEdit, request: Request, db: DatabaseSession) -> ConversationMessageRead:
    return _change_sent_message(message_id, request, db, body)


@messages.delete("/{message_id}")
def delete_sent_message(message_id: UUID, request: Request, db: DatabaseSession) -> ConversationMessageRead:
    return _change_sent_message(message_id, request, db, None)


@messages.post("/{message_id}/retry", responses={409: {"description": "Message is not failed"}})
def retry_message(
    message_id: UUID, request: Request, db: DatabaseSession, without_reply: bool = False,
) -> ConversationMessageRead:
    clinic_id = UUID(str(request.state.tenant_id))
    message = db.scalar(
        messages_with_patient(clinic_id)
        .where(ConversationMessage.uuid == message_id)
        .with_for_update(of=ConversationMessage)
    )
    if message is None:
        raise HTTPException(404, "Запись не найдена")
    if message.delivery_status != "failed":
        raise HTTPException(409, "Повторить можно только неудачную отправку")
    if message.delivery_error in (STAFF_INTERRUPTED, PROMPT_EXPIRED):
        raise HTTPException(409, message.delivery_error)
    if without_reply:
        if message.reply_telegram_message_id is None:
            raise HTTPException(409, "В сообщении нет цитаты")
        message.reply_telegram_message_id = None
        message.reply_source = None
    message.delivery_status = "queued"
    message.delivery_attempt_count = 0
    message.next_attempt_at = None
    message.delivery_error = None
    result = ConversationMessageRead.model_validate(message)
    db.commit()
    return result


@messages.patch("/{message_id}")
def update_message_patient(
    message_id: UUID, body: MessagePatientUpdate, request: Request, db: DatabaseSession,
) -> ConversationMessageRead:
    clinic_id = UUID(str(request.state.tenant_id))
    # Serialize tag validation with relinks and keep the Patient association stable through commit.
    contact = db.execute(
        clinic_messages(clinic_id)
        .with_only_columns(ClinicContact.client_uuid)
        .where(ConversationMessage.uuid == message_id)
        .with_for_update(of=ClinicContact)
    ).one_or_none()
    if contact is None:
        raise HTTPException(404, "Запись не найдена")
    if body.patient_uuid is not None:
        require_contact_patient(db, clinic_id, contact.client_uuid, body.patient_uuid)
    message = db.scalar(
        select(ConversationMessage)
        .where(ConversationMessage.uuid == message_id, ConversationMessage.clinic_id == clinic_id)
        .with_for_update(of=ConversationMessage)
    )
    if message is None:
        raise HTTPException(404, "Запись не найдена")
    # Read the count after locking in case a concurrent transaction just linked the message.
    db.refresh(message, ["linked_encounter_count"])
    if message.patient_uuid != body.patient_uuid and message.appointment_uuid:
        raise HTTPException(422, "Сообщение связано с записью в расписании")
    if message.patient_uuid != body.patient_uuid and message.linked_encounter_count:
        raise HTTPException(422, "Сначала удалите связи сообщения с приёмами")
    message.patient_uuid = body.patient_uuid
    message.patient_current = body.patient_uuid is not None
    db.commit()
    return ConversationMessageRead.model_validate(message)


@messages.get(
    "/{message_id}/file",
    response_class=Response,
    responses={200: {"content": {"application/octet-stream": {"schema": {"type": "string", "format": "binary"}}}}},
)
def get_message_file(message_id: UUID, request: Request, db: DatabaseSession) -> Response:
    # Keep a concurrent edit from replacing the file while this request reads it.
    message = db.scalar(
        select(ConversationMessage)
        .where(ConversationMessage.uuid == message_id, ConversationMessage.clinic_id == UUID(str(request.state.tenant_id)))
        .with_for_update(read=True)
    )
    if message is None or not message.has_attachment:
        raise HTTPException(404, "Файл не найден")
    try:
        payload = storage.resolve_file(message.attachment_storage_key).read_bytes()
    except FileNotFoundError:
        raise HTTPException(404, "Файл не найден") from None
    return Response(
        payload, media_type=message.attachment_content_type,
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@contacts.patch("/{contact_id}")
def update_contact(contact_id: UUID, body: ContactUpdate, request: Request, db: DatabaseSession) -> ContactRead:
    clinic_id = UUID(str(request.state.tenant_id))
    db.execute(
        update(ClinicContact)
        .where(ClinicContact.clinic_id == clinic_id, ClinicContact.uuid == contact_id)
        .values(local_name=body.local_name)
    )
    contact, conversation_uuid = get_clinic_contact(contact_id, clinic_id, db)
    db.commit()
    return contact_read(contact, conversation_uuid)


def save_client_link(db: Session, contact: ClinicContact, client_uuid: UUID | None, request: Request) -> None:
    user = request.state.user
    display_name = user.get("display_name")
    change_client_link(
        db, contact, client_uuid,
        actor_user_id=UUID(str(user["user_id"])),
        actor_label=display_name if isinstance(display_name, str) and display_name else user["email"],
    )
    db.commit()


@contacts.put("/{contact_id}/client")
def set_contact_client(
    contact_id: UUID, body: ContactClientUpdate, request: Request, db: DatabaseSession,
) -> ContactRead:
    clinic_id = UUID(str(request.state.tenant_id))
    contact, conversation_uuid = get_clinic_contact(contact_id, clinic_id, db, for_update=True)
    if body.client_uuid is not None:
        client_uuid = db.scalar(
            select(Client.uuid)
            .where(Client.uuid == body.client_uuid, Client.tenant_id == clinic_id)
            .with_for_update(read=True, key_share=True)
        )
        if client_uuid is None:
            raise HTTPException(404, "Запись не найдена")
    save_client_link(db, contact, body.client_uuid, request)
    return contact_read(contact, conversation_uuid)


@contacts.post("/{contact_id}/client", status_code=201)
def create_contact_client(contact_id: UUID, request: Request, db: DatabaseSession) -> ContactRead:
    clinic_id = UUID(str(request.state.tenant_id))
    contact, conversation_uuid = get_clinic_contact(contact_id, clinic_id, db, for_update=True)
    client = patients.create_client(db, ClientCreate(name=contact.local_name), commit=False)
    save_client_link(db, contact, client.uuid, request)
    return contact_read(contact, conversation_uuid)


@contacts.get("/{contact_id}/link-events")
def get_contact_link_events(contact_id: UUID, request: Request, db: DatabaseSession) -> list[ContactLinkEventRead]:
    clinic_id = UUID(str(request.state.tenant_id))
    get_clinic_contact(contact_id, clinic_id, db)
    return [ContactLinkEventRead.model_validate(event) for event in list_link_events(db, clinic_id, contact_id)]


_ATTACHMENT_PREVIEWS = {
    "image": "Изображение",
    "pdf": "PDF",
    "voice": "Голосовое",
    "audio": "Аудио",
    "video": "Видео",
    "video_note": "Кружок",
    "sticker": "Стикер",
    "animated_sticker": "Стикер",
}


def conversation_preview(
    body: str | None,
    *,
    has_attachment: bool,
    content_type: str | None,
    unsupported_attachment: bool,
    attachment_kind: AttachmentKind | None = None,
    attachment_file_name: str | None = None,
) -> str:
    collapsed = (body or "").replace("\r\n", "\n").replace("\r", "\n").replace("\n", " ")
    if collapsed.strip():
        return collapsed
    if has_attachment:
        if attachment_kind == "document":
            return attachment_file_name or "Документ"
        if attachment_kind is not None:
            return _ATTACHMENT_PREVIEWS[attachment_kind]
        media_type = (content_type or "").split(";", 1)[0].strip().lower()
        if media_type.startswith("image/"):
            return "Изображение"
        if media_type == "application/pdf":
            return "PDF"
    elif unsupported_attachment:
        return "Файл не сохранён"
    return "Сообщение без текста"


def _latest_message_rows(clinic_id: UUID):
    ranked = (
        select(
            ConversationMessage.conversation_uuid.label("conversation_uuid"),
            ConversationMessage.occurred_at.label("occurred_at"),
            ConversationMessage.uuid.label("message_uuid"),
            ConversationMessage.body.label("body"),
            ConversationMessage.deleted_at.label("deleted_at"),
            ConversationMessage.is_internal_note.label("is_internal_note"),
            ConversationMessage.attachment_storage_key.label("attachment_storage_key"),
            ConversationMessage.attachment_content_type.label("attachment_content_type"),
            ConversationMessage.attachment_kind.label("attachment_kind"),
            ConversationMessage.attachment_file_name.label("attachment_file_name"),
            ConversationMessage.unsupported_attachment.label("unsupported_attachment"),
            func.row_number().over(
                partition_by=ConversationMessage.conversation_uuid,
                order_by=(ConversationMessage.occurred_at.desc(), ConversationMessage.uuid.desc()),
            ).label("rank"),
        )
        .where(ConversationMessage.clinic_id == clinic_id)
        .subquery()
    )
    return (
        select(
            ranked.c.conversation_uuid,
            ranked.c.occurred_at,
            ranked.c.message_uuid,
            ranked.c.body,
            ranked.c.deleted_at,
            ranked.c.is_internal_note,
            ranked.c.attachment_storage_key,
            ranked.c.attachment_content_type,
            ranked.c.attachment_kind,
            ranked.c.attachment_file_name,
            ranked.c.unsupported_attachment,
        )
        .where(ranked.c.rank == 1)
        .subquery()
    )


def _patient_names(db: Session, clinic_id: UUID, client_ids: set[UUID]) -> dict[UUID, list[str]]:
    if not client_ids:
        return {}
    names: dict[UUID, list[str]] = {}
    rows = db.execute(
        select(Patient.client_uuid, Patient.name)
        .where(Patient.tenant_id == clinic_id, Patient.client_uuid.in_(client_ids))
        .order_by(Patient.name, Patient.uuid)
    )
    for client_uuid, name in rows:
        names.setdefault(client_uuid, []).append(name)
    return names


@inbox.get("/conversations")
def list_inbox_conversations(request: Request, db: DatabaseSession) -> list[InboxConversationRead]:
    clinic_id = UUID(str(request.state.tenant_id))
    user_id = UUID(str(request.state.user["user_id"]))
    latest = _latest_message_rows(clinic_id)
    incoming = aliased(ConversationMessage)
    reply = aliased(ConversationMessage)
    handoff = and_(incoming.direction == "outbound", incoming.author_user_id.is_(None),
                   incoming.idempotency_key.startswith("handoff:"))
    answered = select(reply.uuid).where(
        reply.clinic_id == incoming.clinic_id,
        reply.conversation_uuid == incoming.conversation_uuid,
        reply.author_user_id.is_not(None),
        reply.delivery_status == "sent",
        reply.deleted_at.is_(None),
        reply.created_at >= incoming.created_at,
    ).correlate(incoming).exists()
    requires_reply = select(incoming.uuid).where(
        incoming.conversation_uuid == ClinicConversation.uuid,
        incoming.clinic_id == clinic_id,
        or_(incoming.opens_reply_request, handoff),
        ~answered,
    ).correlate(ClinicConversation).exists()
    rows = db.execute(
        select(
            ClinicConversation,
            ClinicContact,
            Client.name,
            latest.c.occurred_at,
            latest.c.body,
            latest.c.deleted_at,
            latest.c.is_internal_note,
            latest.c.attachment_storage_key,
            latest.c.attachment_content_type,
            latest.c.attachment_kind,
            latest.c.attachment_file_name,
            latest.c.unsupported_attachment,
            requires_reply,
        )
        .join(
            ClinicContact,
            (ClinicContact.uuid == ClinicConversation.contact_uuid) & (ClinicContact.clinic_id == clinic_id),
        )
        .outerjoin(Client, (Client.uuid == ClinicContact.client_uuid) & (Client.tenant_id == clinic_id))
        .outerjoin(latest, latest.c.conversation_uuid == ClinicConversation.uuid)
        .where(ClinicConversation.clinic_id == clinic_id)
        .order_by(
            latest.c.occurred_at.desc().nulls_last(),
            latest.c.message_uuid.desc().nulls_last(),
            ClinicConversation.created_at.desc(),
            ClinicConversation.uuid.desc(),
        )
    ).all()
    names = _patient_names(db, clinic_id, {contact.client_uuid for _, contact, *_ in rows if contact.client_uuid})
    listed: list[InboxConversationRead] = []
    for conversation, contact, client_name, occurred_at, body, deleted, note, storage_key, content_type, kind, file_name, unsupported, pending in rows:
        preview = None
        if deleted:
            preview = "Сообщение удалено"
        elif note:
            preview = "Внутренняя заметка"
        elif occurred_at:
            preview = conversation_preview(
                body, has_attachment=storage_key is not None, content_type=content_type,
                attachment_kind=kind, attachment_file_name=file_name, unsupported_attachment=bool(unsupported),
            )
        listed.append(InboxConversationRead(
            contact_uuid=contact.uuid,
            conversation_uuid=conversation.uuid,
            requires_reply=bool(pending) and conversation.status not in {"closed", "waiting"},
            status=conversation.status,
            assignee_user_id=conversation.assignee_user_id,
            local_name=contact.local_name,
            profile_name=contact.profile_name,
            username=contact.username,
            client_uuid=contact.client_uuid,
            client_name=client_name,
            patient_names=names.get(contact.client_uuid, []) if contact.client_uuid else [],
            latest_at=occurred_at,
            preview=preview,
            unread=unread_message_exists(db, clinic_id, user_id, conversation.uuid),
        ))
    return listed


@inbox.get("/unread-count")
def get_inbox_unread_count(request: Request, db: DatabaseSession) -> InboxUnreadCount:
    clinic_id = UUID(str(request.state.tenant_id))
    user_id = UUID(str(request.state.user["user_id"]))
    return InboxUnreadCount(count=unread_conversation_count(db, clinic_id, user_id))


patient_conversations = APIRouter(prefix="/patients", tags=["patients"])


def _current_patient_tag(patient_id: UUID, clinic_id: UUID):
    # Same current-client join as messages_with_patient: a historical tag stays false.
    return (
        select(ConversationMessage.uuid)
        .join(
            Patient,
            and_(
                Patient.uuid == ConversationMessage.patient_uuid,
                Patient.uuid == patient_id,
                Patient.client_uuid == ClinicContact.client_uuid,
                Patient.tenant_id == ClinicContact.clinic_id,
            ),
        )
        .where(
            ConversationMessage.conversation_uuid == ClinicConversation.uuid,
            ConversationMessage.clinic_id == clinic_id,
        )
        .exists()
    )


@patient_conversations.get("/{patient_id}/conversations")
def list_patient_conversations(
    patient_id: UUID, request: Request, db: DatabaseSession,
) -> list[PatientConversationLink]:
    clinic_id = UUID(str(request.state.tenant_id))
    patient = db.scalar(select(Patient).where(Patient.uuid == patient_id, Patient.tenant_id == clinic_id))
    if patient is None:
        raise HTTPException(404, "Запись не найдена")
    rows = db.execute(
        clinic_contacts(clinic_id)
        .where(ClinicContact.client_uuid == patient.client_uuid)
        .add_columns(_current_patient_tag(patient.uuid, clinic_id).label("has_current_patient_tag"))
        .order_by(ClinicContact.local_name, ClinicContact.uuid)
    ).all()
    return [
        PatientConversationLink(
            contact_uuid=contact.uuid,
            conversation_uuid=conversation_uuid,
            local_name=contact.local_name,
            has_current_patient_tag=bool(tagged),
        )
        for contact, conversation_uuid, tagged in rows
    ]


client_recipients = APIRouter(tags=["clients"])


@client_recipients.get("/clients/{client_id}/messaging-recipients")
def list_messaging_recipients(
    client_id: UUID, request: Request, db: DatabaseSession,
) -> MessagingRecipientsRead:
    clinic_id = UUID(str(request.state.tenant_id))
    client = db.scalar(select(Client.uuid).where(Client.uuid == client_id, Client.tenant_id == clinic_id))
    if client is None:
        raise HTTPException(404, "Запись не найдена")
    bot_id = _connected_bot_id(db.get(ClinicBot, clinic_id))
    if bot_id is None:
        return MessagingRecipientsRead(bot_connected=False, contacts=[])
    rows = db.execute(
        clinic_contacts(clinic_id)
        .where(ClinicContact.client_uuid == client_id, _heard_current_bot(clinic_id, ClinicConversation.uuid, bot_id))
        .order_by(ClinicContact.local_name, ClinicContact.uuid)
    )
    return MessagingRecipientsRead(
        bot_connected=True,
        contacts=[
            MessagingRecipient(contact_uuid=contact.uuid, local_name=contact.local_name)
            for contact, _conversation_uuid in rows
        ],
    )


router.include_router(contacts)
router.include_router(messages)
inbox.include_router(staff_telegram.router)
router.include_router(inbox)
router.include_router(reply_templates)
router.include_router(patient_conversations)
router.include_router(client_recipients)
