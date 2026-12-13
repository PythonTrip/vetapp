"""Personal links use the current staff session and the clinic's private bot."""
from datetime import timedelta
from hashlib import sha256
from secrets import token_urlsafe
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, sessionmaker

from vetdietderm_api.clock import utc_now
from vetdietderm_api.db import get_session
from vetdietderm_api.messaging.models import ClinicConversation, ConversationMessage, StaffNotice, StaffTelegram
from vetdietderm_api.owners import telegram
from vetdietderm_api.owners.bot_crypto import decrypt_credential
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.settings import get_settings
from vetdietderm_api.telegram.models import TelegramUpdate

router = APIRouter(prefix="/telegram")
DB = Annotated[Session, Depends(get_session)]
LABELS = {"new": "Новое обращение", "assigned": "Вам назначено обращение", "reply": "Сообщение требует ответа"}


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
    if linking:
        event.payload = {event.update_kind: {**message, "text": "/start staff_"}}
        bot = db.get(ClinicBot, event.clinic_id, with_for_update=True)
        if event.update_kind != "message" or not bot or bot.bot_id != event.bot_id or bot.status != "connected":
            return True
    existing = db.scalar(select(StaffTelegram).where(*scope, StaffTelegram.chat_id == chat_id).with_for_update())
    if existing:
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


def enqueue(db: Session, conversation: ClinicConversation, kind: str, key: str) -> None:
    clinic = conversation.clinic_id
    query = select(StaffTelegram).where(StaffTelegram.clinic_id == clinic, StaffTelegram.linked_at.is_not(None))
    if conversation.assignee_user_id:
        query = query.where(StaffTelegram.user_id == conversation.assignee_user_id)
    for row in db.scalars(query):
        if row.preferences.get(kind):
            db.execute(insert(StaffNotice).values(clinic_id=clinic, user_id=row.user_id,
                       conversation_uuid=conversation.uuid, event_key=key, kind=kind, due_at=utc_now())
                       .on_conflict_do_nothing(constraint="uq_staff_notice"))


def needs_reply(db: Session, conversation: ClinicConversation, event: TelegramUpdate) -> None:
    conversation = db.get_one(ClinicConversation, conversation.uuid, with_for_update=True, populate_existing=True)
    first = conversation.request_started_at is None or conversation.status == "closed"
    if first:
        conversation.request_started_at = utc_now()
        conversation.status = "new"
    elif conversation.status == "waiting":
        conversation.status = "in_progress"
    enqueue(db, conversation, "new" if first else "reply", f"update:{event.bot_id}:{event.update_id}")


def deliver_notice(factory: sessionmaker[Session]) -> bool:
    from vetdietderm_api.auth import clinic_members, staff_access_tokens

    with factory.begin() as db:
        now = utc_now()
        notice = db.scalar(select(StaffNotice).where(StaffNotice.due_at <= now)
                           .order_by(StaffNotice.due_at).limit(1).with_for_update(skip_locked=True))
        if not notice:
            return False
        notice.due_at = None
        clinic, user = notice.clinic_id, notice.user_id
        bot = db.get(ClinicBot, clinic)
        row = db.get(StaffTelegram, (clinic, user))
        thread = db.get(ClinicConversation, notice.conversation_uuid)
        if (not row or not row.linked_at or row.linked_at > notice.created_at or not row.preferences.get(notice.kind)
                or not bot or bot.bot_id != row.bot_id or not thread or thread.clinic_id != clinic
                or thread.status == "closed" or thread.assignee_user_id not in (None, user)
                or (notice.kind == "assigned" and thread.assignee_user_id != user)):
            return True
        if notice.kind != "assigned" and (thread.status == "waiting" or db.scalar(select(ConversationMessage.uuid).where(
            ConversationMessage.clinic_id == clinic, ConversationMessage.conversation_uuid == thread.uuid,
            ConversationMessage.author_user_id.is_not(None), ConversationMessage.delivery_status == "sent",
            ConversationMessage.deleted_at.is_(None), ConversationMessage.created_at >= notice.created_at,
        ).limit(1))):
            return True
        config = get_settings()
        base = config.FRONTEND_URL.rstrip("/")
        try:
            members = clinic_members(clinic, staff_access_tokens(db))
        except HTTPException:
            if now - notice.created_at < timedelta(hours=24):
                notice.due_at = now + timedelta(minutes=1)
            return True
        if not any(eligible(member) and str(member.get("user_id")) == str(user) for member in members):
            db.delete(row)
            return True
        token = decrypt_credential(bot.token, config.CLINIC_BOT_ENCRYPTION_KEY)
        if not token or bot.status != "connected" or not base.startswith("https://"):
            return True
        chat_id, label = row.chat_id, LABELS[notice.kind]
        button = {"text": "Открыть в Vet Space", "url": f"{base}/messages?contact={thread.contact_uuid}"}
        # Durable claim before transport. Ambiguous sends must never be repeated.
        notice_id = notice.uuid
    result = telegram.send_bot_message(token, None, chat_id, label, None, reply_markup={"inline_keyboard": [[button]]})
    if result.status == "retry":
        with factory.begin() as db:
            notice = db.get(StaffNotice, notice_id)
            if notice and now - notice.created_at < timedelta(hours=24):
                notice.due_at = utc_now() + timedelta(seconds=max(result.retry_after, 10))
    return True
