"""Personal links use the current staff session and the clinic's private bot."""
from datetime import timedelta
from functools import lru_cache
from hashlib import sha256
from pathlib import PurePath
from secrets import token_urlsafe
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ValidationError
from sqlalchemy import create_engine, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.engine import Connection, Engine, URL
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.orm.attributes import set_committed_value
from sqlalchemy.pool import NullPool
from sqlalchemy.sql.functions import Function

from vetdietderm_api.attachments.storage import resolve_file
from vetdietderm_api.clock import utc_now
from vetdietderm_api.db import get_session
from vetdietderm_api.messaging.attachment_kind import INBOUND_ONLY_ERROR, INBOUND_ONLY_KINDS
from vetdietderm_api.messaging.content import (
    CONVERSATION_MAX_BYTES, TelegramAttachmentError, compose_staff_message, has_telegram_file, read_telegram_file,
    store_message_file,
)
from vetdietderm_api.messaging.models import ClinicConversation, ConversationMessage, StaffNotice, StaffTelegram
from vetdietderm_api.messaging.read_state import advance_read_cursor
from vetdietderm_api.owners import telegram
from vetdietderm_api.owners.bot_crypto import decrypt_credential
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.settings import get_settings
from vetdietderm_api.telegram.models import TelegramUpdate

router = APIRouter(prefix="/telegram")
DB = Annotated[Session, Depends(get_session)]
LABELS = {"new": "Новое обращение", "assigned": "Вам назначено обращение", "reply": "Сообщение требует ответа"}
CLAIM_PREFIX = "staff-claim:"
REPLY_DENIED = "Ответ не отправлен. Отвечать может только текущий ответственный с подключённым Telegram."
REPLY_GUIDANCE = "Нажмите «Ответить» на сообщении клиента, которое прислал бот."
ASSIGNED_REPLY_GUIDANCE = (
    "Откройте переписку кнопкой «Открыть в Vet Space» в уведомлении о назначении "
    "или нажмите «Ответить» на сообщении клиента, которое прислал бот."
)
REPLY_PERMISSION_UNAVAILABLE = "Не удалось проверить право на ответ. Попробуйте ещё раз."


class TelegramPreferences(BaseModel):
    new: bool = True
    assigned: bool = True
    reply: bool = True


class TelegramSettings(BaseModel):
    connected: bool = False
    pending_chat: str | None = None
    preferences: TelegramPreferences = TelegramPreferences()


class ConfirmTelegram(BaseModel):
    chat_id: str


def identity(request: Request) -> tuple[UUID, UUID]:
    return UUID(str(request.state.tenant_id)), UUID(str(request.state.user["user_id"]))


def current_link(request: Request, db: Session, *, lock=False) -> StaffTelegram | None:
    key = identity(request)
    bot = db.get(ClinicBot, key[0])
    row = db.get(StaffTelegram, key, with_for_update=lock)
    if row and bot and bot.bot_id == row.bot_id and bot.status == "connected":
        return row
    return None


@router.get("")
def settings(request: Request, db: DB) -> TelegramSettings:
    row = current_link(request, db)
    if row and row.linked_at:
        return TelegramSettings(connected=True, preferences=row.preferences)
    if row and row.chat_id and row.expires and row.expires > utc_now():
        return TelegramSettings(pending_chat=str(row.chat_id))
    return TelegramSettings()


@router.post("/link")
def link(request: Request, response: Response, db: DB) -> dict[str, str]:
    clinic, user = identity(request)
    bot = db.get(ClinicBot, clinic, with_for_update=True)
    if not bot or bot.status != "connected" or not bot.username or not bot.bot_id:
        raise HTTPException(409, "Сначала подключите бота клиники")
    row = db.get(StaffTelegram, (clinic, user), with_for_update=True)
    if row and row.linked_at and row.bot_id == bot.bot_id:
        raise HTTPException(409, "Сначала отключите текущий аккаунт")
    nonce = token_urlsafe(32)
    db.merge(StaffTelegram(clinic_id=clinic, user_id=user, bot_id=bot.bot_id, chat_id=None, linked_at=None,
                           challenge=sha256(nonce.encode()).hexdigest(), expires=utc_now() + timedelta(minutes=5),
                           preferences=TelegramPreferences().model_dump()))
    response.headers["Cache-Control"] = "no-store"
    url = f"https://t.me/{bot.username}?start=staff_{nonce}"
    db.commit()
    return {"url": url}


@router.post("/confirm")
def confirm(body: ConfirmTelegram, request: Request, db: DB) -> TelegramSettings:
    row = current_link(request, db, lock=True)
    if not (row and row.expires and row.expires > utc_now() and row.chat_id and str(row.chat_id) == body.chat_id):
        raise HTTPException(409, "Ссылка устарела. Начните подключение заново")
    row.linked_at = utc_now()
    row.expires = None
    db.commit()
    return settings(request, db)


@router.put("")
def preferences(body: TelegramPreferences, request: Request, db: DB) -> TelegramSettings:
    row = current_link(request, db, lock=True)
    if not row or not row.linked_at:
        raise HTTPException(409, "Telegram не подключён")
    row.preferences = body.model_dump()
    db.commit()
    return settings(request, db)


@router.delete("", status_code=204)
def unlink(request: Request, db: DB) -> Response:
    row = db.get(StaffTelegram, identity(request), with_for_update=True)
    if row:
        db.delete(row)
        db.commit()
    return Response(status_code=204)


def consume_staff(db: Session, event: TelegramUpdate) -> bool:
    callback = event.update_kind == "callback_query"
    data = event.payload.get(event.update_kind, {})
    if not isinstance(data, dict):
        return False
    message = data.get("message", {}) if callback else data
    chat = message.get("chat", {}) if isinstance(message, dict) else {}
    sender = data.get("from")
    text = message.get("text") if isinstance(message, dict) and not callback else None
    linking = isinstance(text, str) and text.startswith("/start staff_")
    if not isinstance(chat, dict) or not isinstance(sender, dict) or chat.get("type") != "private":
        return linking
    chat_id = chat.get("id")
    if type(chat_id) is not int or not 0 < chat_id < 2**63 or sender.get("id") != chat_id:
        return linking
    scope = (StaffTelegram.clinic_id == event.clinic_id, StaffTelegram.bot_id == event.bot_id)
    action = data.get("data") if callback else None
    if isinstance(action, str) and action.startswith(CLAIM_PREFIX):
        claim_conversation(db, event, chat_id, message.get("message_id"), action.removeprefix(CLAIM_PREFIX))
        return True
    if linking:
        event.payload = {event.update_kind: {**message, "text": "/start staff_"}}
        bot = db.get(ClinicBot, event.clinic_id, with_for_update=True)
        if event.update_kind != "message" or not bot or bot.bot_id != event.bot_id or bot.status != "connected":
            return True
    if not linking and event.update_kind == "message":
        reply = message.get("reply_to_message")
        if isinstance(reply, dict) and consume_staff_reply(db, event, chat_id, message, reply.get("message_id")):
            return True
    existing = db.scalar(select(StaffTelegram).where(*scope, StaffTelegram.chat_id == chat_id).with_for_update())
    if existing:
        if existing.linked_at and not linking and event.update_kind == "message" and (
            (isinstance(text, str) and not text.startswith("/")) or has_telegram_file(message)
        ):
            current_bot = db.get(ClinicBot, event.clinic_id)
            if current_bot and current_bot.bot_id == event.bot_id:
                staff_reply_feedback(current_bot, chat_id, REPLY_GUIDANCE)
        if existing.linked_at or (existing.expires and existing.expires > utc_now()):
            return True
        db.delete(existing)
        db.flush()
    if linking:
        digest = sha256(text.removeprefix("/start staff_").encode()).hexdigest()
        row = db.scalar(select(StaffTelegram).where(*scope, StaffTelegram.challenge == digest,
                        StaffTelegram.expires > utc_now()).with_for_update())
        if row:
            row.chat_id = chat_id
            row.challenge = None
    return linking


def eligible(member: object) -> bool:
    return (isinstance(member, dict) and member.get("org_role") in {"owner", "admin", "member"}
            and member.get("account_status", "active") == member.get("status", "active") == "active")


class StaffRosterMember(BaseModel):
    user_id: UUID
    org_role: Literal["owner", "admin", "member", "viewer"]
    status: Literal["active", "deactivated", "suspended"] = "active"
    account_status: Literal["active", "blocked", "pending_verification"] = "active"

    def can_receive_notices(self) -> bool:
        return self.org_role != "viewer" and self.status == self.account_status == "active"


def active_member(db: Session, clinic_id: UUID, user_id: UUID) -> dict | None:
    from vetdietderm_api.auth import clinic_members, staff_access_tokens

    members = clinic_members(clinic_id, staff_access_tokens(db))
    seen: set[UUID] = set()
    matched = None
    try:
        for member in members:
            entry = StaffRosterMember.model_validate(member)
            if entry.user_id in seen:
                raise HTTPException(503, "Некорректный состав клиники")
            seen.add(entry.user_id)
            if entry.user_id == user_id and entry.can_receive_notices():
                matched = member
    except ValidationError:
        raise HTTPException(503, "Некорректный состав клиники") from None
    if not seen:
        raise HTTPException(503, "Состав клиники недоступен")
    return matched


def delivered_notice(db: Session, event: TelegramUpdate, chat_id: int, message_id: object) -> StaffNotice | None:
    if type(message_id) is not int or not 0 < message_id < 2**63:
        return None
    return db.scalar(select(StaffNotice).where(
        StaffNotice.clinic_id == event.clinic_id, StaffNotice.bot_id == event.bot_id,
        StaffNotice.telegram_chat_id == chat_id, StaffNotice.telegram_message_id == message_id,
    ))


def authorize_reply(
    db: Session, notice: StaffNotice, bot: ClinicBot,
) -> tuple[ClinicConversation, dict] | None:
    if notice.clinic_id != bot.clinic_id or notice.bot_id != bot.bot_id or bot.status != "connected":
        return None
    thread = db.get(ClinicConversation, notice.conversation_uuid, with_for_update=True, populate_existing=True)
    if not thread or thread.clinic_id != notice.clinic_id or thread.assignee_user_id != notice.user_id:
        return None
    if current_notice_chat(db, notice) is None:
        return None
    member = active_member(db, notice.clinic_id, notice.user_id)
    return (thread, member) if member else None


def current_notice_chat(db: Session, notice: StaffNotice) -> int | None:
    row = db.get(
        StaffTelegram, (notice.clinic_id, notice.user_id), with_for_update={"read": True}, populate_existing=True,
    )
    if (row and row.chat_id == notice.telegram_chat_id and row.bot_id == notice.bot_id
            and row.linked_at and row.linked_at <= notice.created_at):
        return row.chat_id
    return None


def staff_reply_feedback(bot: ClinicBot, chat_id: int, label: str) -> None:
    token = decrypt_credential(bot.token, get_settings().CLINIC_BOT_ENCRYPTION_KEY)
    if token and bot.status == "connected":
        telegram.send_bot_message(token, None, chat_id, label, None)


def consume_staff_reply(
    db: Session, event: TelegramUpdate, chat_id: int, message: dict, quoted_id: object,
) -> bool:
    notice = delivered_notice(db, event, chat_id, quoted_id)
    if not notice and not db.scalar(select(StaffTelegram.user_id).where(
        StaffTelegram.clinic_id == event.clinic_id, StaffTelegram.bot_id == event.bot_id,
        StaffTelegram.chat_id == chat_id, StaffTelegram.linked_at.is_not(None),
    )):
        return False

    bot = db.get(ClinicBot, event.clinic_id, with_for_update={"read": True})
    if not bot or bot.bot_id != event.bot_id or bot.status != "connected":
        return True
    if notice and db.scalar(select(ConversationMessage.uuid).where(
        ConversationMessage.conversation_uuid == notice.conversation_uuid,
        ConversationMessage.source_update_id == event.update_id,
        ConversationMessage.target_bot_id == event.bot_id,
        ConversationMessage.staff_reply_notice_uuid == notice.uuid,
    )):
        return True
    if not notice or not notice.source_message_uuid:
        guidance = ASSIGNED_REPLY_GUIDANCE if notice and notice.kind == "assigned" else REPLY_GUIDANCE
        staff_reply_feedback(bot, chat_id, guidance)
        return True
    try:
        authorized = authorize_reply(db, notice, bot)
    except HTTPException:
        staff_reply_feedback(bot, chat_id, REPLY_PERMISSION_UNAVAILABLE)
        return True
    if not authorized:
        staff_reply_feedback(bot, chat_id, REPLY_DENIED)
        return True
    thread, member = authorized
    source = db.get(ConversationMessage, notice.source_message_uuid, with_for_update={"read": True})
    if (not source or source.clinic_id != notice.clinic_id or source.conversation_uuid != thread.uuid
            or source.bot_id != bot.bot_id or source.direction != "inbound" or source.is_internal_note
            or source.deleted_at is not None or source.telegram_chat_id is None or source.telegram_message_id is None):
        staff_reply_feedback(bot, chat_id, "Исходное сообщение недоступно для ответа.")
        return True
    has_file = has_telegram_file(message)
    try:
        attachment = read_telegram_file(db, event, message) if has_file else None
    except TelegramAttachmentError as exc:
        staff_reply_feedback(bot, chat_id, str(exc))
        return True
    if attachment is not None and attachment.kind in INBOUND_ONLY_KINDS:
        staff_reply_feedback(bot, chat_id, INBOUND_ONLY_ERROR)
        return True
    text = message.get("caption" if has_file else "text")
    try:
        body, attachment = compose_staff_message(text if isinstance(text, str) else None, attachment)
    except HTTPException as exc:
        staff_reply_feedback(bot, chat_id, str(exc.detail))
        return True

    from vetdietderm_bot_builder.intake_runtime import interrupt_intake

    author = member.get("display_name") or member.get("email")
    outgoing = ConversationMessage(
        clinic_id=thread.clinic_id, conversation_uuid=thread.uuid, direction="outbound", origin="telegram",
        channel="telegram", occurred_at=utc_now(), telegram_chat_id=source.telegram_chat_id,
        body=body, author_user_id=notice.user_id, author_label=author if isinstance(author, str) else None,
        target_bot_id=bot.bot_id, reply_telegram_message_id=source.telegram_message_id,
        staff_reply_notice_uuid=notice.uuid, delivery_status="queued",
        source_update_id=event.update_id,
    )
    if attachment is not None:
        db.info["message_attachment_change"] = (None, store_message_file(outgoing, attachment))
    interrupt_intake(db, thread.uuid)
    db.add(outgoing)
    db.flush()
    advance_read_cursor(db, thread.clinic_id, notice.user_id, thread.uuid, outgoing)
    return True


def _notice_lock_key(notice_id: UUID) -> Function[int]:
    return func.hashtextextended(f"staff-notice:{notice_id}", 0)


def claim_conversation(
    db: Session, event: TelegramUpdate, chat_id: int, message_id: object, key: str,
) -> None:
    try:
        notice_id = UUID(hex=key)
    except ValueError:
        return
    # The button can be clicked as soon as Telegram accepts the send. Wait for
    # the delivery transaction to record the corresponding message identity.
    db.execute(select(func.pg_advisory_xact_lock(_notice_lock_key(notice_id))))
    notice = db.get(StaffNotice, notice_id, with_for_update={"read": True})
    if (not notice or notice.clinic_id != event.clinic_id or notice.bot_id != event.bot_id
            or notice.telegram_chat_id != chat_id or notice.telegram_message_id is None
            or notice.telegram_message_id != message_id or notice.kind == "assigned"):
        return
    bot = db.get(ClinicBot, event.clinic_id, with_for_update={"read": True})
    if not bot or bot.bot_id != event.bot_id or bot.status != "connected":
        return
    thread = db.get(ClinicConversation, notice.conversation_uuid, with_for_update=True)
    row = db.get(StaffTelegram, (notice.clinic_id, notice.user_id), with_for_update={"read": True})
    if (not row or row.chat_id != chat_id or row.bot_id != event.bot_id or not row.linked_at
            or row.linked_at > notice.created_at or not thread or thread.clinic_id != notice.clinic_id):
        label = "Подключите Telegram в Vet Space, чтобы взять обращение."
    else:
        try:
            member = active_member(db, notice.clinic_id, row.user_id)
        except HTTPException:
            staff_reply_feedback(bot, chat_id, "Проверка прав временно недоступна. Попробуйте взять обращение позже.")
            return
        if member is None:
            label = "Не удалось подтвердить право взять обращение."
        elif thread.status == "closed":
            label = "Обращение закрыто."
        elif thread.assignee_user_id is None:
            thread.assignee_user_id = row.user_id
            if thread.status == "new":
                thread.status = "in_progress"
            label = "Обращение назначено вам."
        elif thread.assignee_user_id == row.user_id:
            label = "Обращение назначено вам."
        else:
            label = "Обращение уже взяли."
    token = decrypt_credential(bot.token, get_settings().CLINIC_BOT_ENCRYPTION_KEY)
    if token:
        telegram.send_bot_message(token, None, chat_id, label, None)


def enqueue(
    db: Session, conversation: ClinicConversation, kind: str, key: str, *, source_message_uuid: UUID | None = None,
) -> None:
    clinic = conversation.clinic_id
    query = select(StaffTelegram).where(StaffTelegram.clinic_id == clinic, StaffTelegram.linked_at.is_not(None))
    if conversation.assignee_user_id:
        query = query.where(StaffTelegram.user_id == conversation.assignee_user_id)
    for row in db.scalars(query):
        if row.preferences.get(kind):
            db.execute(insert(StaffNotice).values(clinic_id=clinic, user_id=row.user_id,
                       conversation_uuid=conversation.uuid, source_message_uuid=source_message_uuid,
                       bot_id=row.bot_id, event_key=key, kind=kind, due_at=utc_now())
                       .on_conflict_do_nothing(constraint="uq_staff_notice"))


def needs_reply(
    db: Session, conversation: ClinicConversation, event: TelegramUpdate, *, source_message_uuid: UUID | None = None,
) -> None:
    conversation = db.get_one(ClinicConversation, conversation.uuid, with_for_update=True, populate_existing=True)
    first = conversation.request_started_at is None or conversation.status == "closed"
    if first:
        conversation.request_started_at = utc_now()
        conversation.status = "new"
    elif conversation.status == "waiting":
        conversation.status = "in_progress"
    enqueue(db, conversation, "new" if first else "reply", f"update:{event.bot_id}:{event.update_id}",
            source_message_uuid=source_message_uuid)


def _notice_route(db: Session, notice: StaffNotice) -> tuple[ClinicBot, ClinicConversation, StaffTelegram] | None:
    clinic, user = notice.clinic_id, notice.user_id
    bot = db.get(ClinicBot, clinic, with_for_update={"read": True})
    thread = db.get(ClinicConversation, notice.conversation_uuid, with_for_update={"read": True})
    row = db.get(StaffTelegram, (clinic, user), with_for_update=True)
    if (not row or not row.linked_at or row.linked_at > notice.created_at or not row.preferences.get(notice.kind)
            or row.chat_id is None or not bot or bot.status != "connected"
            or bot.bot_id != row.bot_id or (notice.bot_id is not None and notice.bot_id != bot.bot_id)
            or not thread or thread.clinic_id != clinic
            or thread.status == "closed" or thread.assignee_user_id not in (None, user)
            or (notice.kind == "assigned" and thread.assignee_user_id != user)):
        return None
    if not notice.source_message_uuid and notice.kind != "assigned" and (thread.status == "waiting" or db.scalar(select(
        ConversationMessage.uuid,
    ).where(
        ConversationMessage.clinic_id == clinic, ConversationMessage.conversation_uuid == thread.uuid,
        ConversationMessage.author_user_id.is_not(None), ConversationMessage.delivery_status == "sent",
        ConversationMessage.deleted_at.is_(None), ConversationMessage.created_at >= notice.created_at,
    ).limit(1))):
        return None
    return bot, thread, row


def _notice_source(db: Session, notice: StaffNotice) -> ConversationMessage | None:
    if notice.source_message_uuid is None:
        return None
    source = db.get(ConversationMessage, notice.source_message_uuid, with_for_update={"read": True})
    if (not source or source.clinic_id != notice.clinic_id or source.conversation_uuid != notice.conversation_uuid
            or source.direction != "inbound" or source.is_internal_note or source.deleted_at is not None
            or source.bot_id != notice.bot_id):
        return None
    return source


def _notice_attachment(source: ConversationMessage | None) -> bytes:
    if not source or not source.has_attachment or not source.attachment_content_type:
        return b""
    try:
        with resolve_file(source.attachment_storage_key).open("rb") as file:
            payload = file.read(CONVERSATION_MAX_BYTES + 1)
    except OSError:
        return b""
    return payload if len(payload) <= CONVERSATION_MAX_BYTES else b""


def _check_notice_member(db: Session, notice: StaffNotice, row: StaffTelegram) -> bool:
    try:
        member = active_member(db, notice.clinic_id, notice.user_id)
    except HTTPException:
        retry_at = utc_now() + timedelta(minutes=1)
        notice.due_at = retry_at if retry_at < notice.created_at + timedelta(hours=24) else None
        return False
    if member is None:
        db.delete(row)
        notice.due_at = None
        return False
    return True


def _next_notice(db: Session) -> StaffNotice | None:
    now = utc_now()
    notice_id = db.scalar(select(StaffNotice.uuid).where(StaffNotice.due_at <= now)
                          .order_by(StaffNotice.due_at, StaffNotice.uuid).limit(1))
    if notice_id is None:
        return None
    # Reserve the work in this transaction without locking the row needed by
    # the independent transaction that will commit the delivery attempt.
    if not db.scalar(select(func.pg_try_advisory_xact_lock(_notice_lock_key(notice_id)))):
        return None
    notice = db.get(StaffNotice, notice_id, populate_existing=True)
    return notice if notice and notice.due_at is not None and notice.due_at <= now else None


@lru_cache(maxsize=16)
def _notice_claim_engine(url: URL) -> Engine:
    # This connection must be available even when delivery workers fill the
    # application pool with the transactions holding their routing locks.
    return create_engine(url, poolclass=NullPool, connect_args={"connect_timeout": 8})


def _claim_notice_attempt(claim: Connection, notice: StaffNotice) -> bool:
    with claim.begin():
        pending = claim.scalar(select(StaffNotice.uuid).where(
            StaffNotice.uuid == notice.uuid, StaffNotice.due_at == notice.due_at,
        ).with_for_update(skip_locked=True))
        if pending is None:
            return False
        claim.execute(update(StaffNotice).where(StaffNotice.uuid == pending).values(due_at=None))
    # The ORM session must use the value committed by the independent connection
    # as the baseline when it records a retry at the original scheduled time.
    set_committed_value(notice, "due_at", None)
    return True


def deliver_notice(factory: sessionmaker[Session]) -> bool:
    with factory.begin() as db:
        notice = _next_notice(db)
        if notice is None:
            return False
        expires_at = notice.created_at + timedelta(hours=24)
        route = _notice_route(db, notice) if utc_now() < expires_at else None
        if route is None:
            notice.due_at = None
            return True
        bot, thread, row = route
        chat_id = row.chat_id
        config = get_settings()
        base = config.FRONTEND_URL.rstrip("/")
        token = decrypt_credential(bot.token, config.CLINIC_BOT_ENCRYPTION_KEY)
        if chat_id is None or not token or not base.startswith("https://"):
            notice.due_at = None
            return True
        source = _notice_source(db, notice)
        if notice.source_message_uuid is not None and source is None:
            notice.due_at = None
            return True
        payload = _notice_attachment(source)
        button = {"text": "Открыть в Vet Space", "url": f"{base}/messages?contact={thread.contact_uuid}"}
        keyboard = [[button]]
        if notice.kind != "assigned" and thread.assignee_user_id is None:
            keyboard.insert(0, [{"text": "Взять обращение", "callback_data": f"{CLAIM_PREFIX}{notice.uuid.hex}"}])

        # Open the second connection before the final membership check. The
        # main transaction retains the route and source locks through transport.
        with _notice_claim_engine(db.connection().engine.url).connect() as claim:
            if not _check_notice_member(db, notice, row):
                return True
            if utc_now() >= expires_at:
                notice.due_at = None
                return True
            if not _claim_notice_attempt(claim, notice):
                return False

        result = _send_notice(notice, source, payload, token, chat_id, keyboard)
        if result.status == "retry":
            now = utc_now()
            delay = max(result.retry_after, 10)
            if delay < (expires_at - now).total_seconds():
                notice.due_at = now + timedelta(seconds=delay)
        elif result.status == "sent" and result.message_id is not None:
            notice.bot_id = bot.bot_id
            notice.telegram_chat_id = chat_id
            notice.telegram_message_id = result.message_id
    return True


def _send_notice(
    notice: StaffNotice, source: ConversationMessage | None, payload: bytes,
    token: str, chat_id: int, keyboard: list,
) -> telegram.BotSendResult:
    markup = {"inline_keyboard": keyboard}
    if source is None:
        return telegram.send_bot_message(token, None, chat_id, LABELS[notice.kind], None, reply_markup=markup)
    if payload and source.attachment_storage_key and source.attachment_content_type:
        file_name = source.attachment_file_name or f"attachment{PurePath(source.attachment_storage_key).suffix}"
        kind = source.attachment_kind
        if kind in INBOUND_ONLY_KINDS or kind == "image":
            kind = "document"
        result = telegram.send_bot_message(token, None, chat_id, source.body,
            (source.attachment_content_type, payload), kind, file_name, reply_markup=markup)
        if result.status != "failed":
            return result
    if source.unsupported_attachment or source.has_attachment:
        fallback = "Вложение недоступно в Telegram. Откройте переписку в Vet Space."
        body = f"{source.body}\n\n{fallback}" if source.body else fallback
        return telegram.send_bot_message(token, None, chat_id, body, None, reply_markup=markup)
    return telegram.send_bot_message(token, None, chat_id, source.body or LABELS[notice.kind], None, reply_markup=markup)
