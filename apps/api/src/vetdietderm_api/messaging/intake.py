"""Consume stored private Telegram updates into clinic conversations."""

import asyncio
from datetime import UTC, datetime, timedelta
from threading import Event
from typing import Literal
from uuid import UUID

from loguru import logger
from sqlalchemy import and_, distinct, func, or_, select, tuple_
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from vetdietderm_api.attachments import storage
from vetdietderm_bot_builder.dialog import consume_callback, transition
from vetdietderm_bot_builder.intake_runtime import guided_transition, interrupt_intake, navigate_command
from vetdietderm_bot_builder.models import IntakeRun
from vetdietderm_api.clock import utc_now
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.messaging.content import has_telegram_file, load_telegram_file, store_message_file
from vetdietderm_api.messaging.models import (
    EXTERNAL_MESSAGE_IDENTITY,
    EXTERNAL_MESSAGE_PREDICATE,
    ClinicConversation,
    ConversationMessage,
)
from vetdietderm_api.messaging.staff_telegram import consume_staff, needs_reply
from vetdietderm_api.messaging.repository import find_callback_conversation, open_contact
from vetdietderm_api.owners.bot_commands import (
    BOT_AUTHOR,
    COMMAND_CALLBACK,
    CONTACT_ACKNOWLEDGEMENT,
    EXACT_COMMAND,
    active_commands,
    command_reply_markup,
    read_unknown_reply,
)
from vetdietderm_api.owners.command_replies import reply_parse_mode
from vetdietderm_api.owners.models import ClinicBot, ClinicBotCommandFile, ClinicBotUnknownReplyFile
from vetdietderm_api.owners.schemas import (
    BotCommand, CommandContactButton, CommandNavigationButton, CommandUrlButton, UnknownCommandReply,
)
from vetdietderm_api.settings import get_settings
from vetdietderm_api.telegram.models import TelegramUpdate
from vetdietderm_api.telegram.worker import pending_business_updates

type QueuePosition = tuple[datetime, UUID]

FALLBACK_START_CALLBACK = "cmd:start"
FALLBACK_START_LABEL = "Главное меню"


def _telegram_id(value: object) -> int | None:
    if type(value) is int and -(2**63) <= value < 2**63:
        return value
    return None


def _consume_update(session: Session, update: TelegramUpdate) -> None:
    if update.business_consumed_at is not None:
        return
    if consume_staff(session, update):
        update.business_consumed_at = utc_now()
        return
    if update.update_kind == "callback_query":
        if not consume_callback(session, update):
            _consume_command_callback(session, update)
        update.business_consumed_at = utc_now()
        return
    message = update.payload.get(update.update_kind)
    if not isinstance(message, dict):
        logger.warning("Telegram business skipped update {}", update.uuid)
        return
    sender = message.get("from")
    chat = message.get("chat")
    user_id = _telegram_id(sender.get("id")) if isinstance(sender, dict) else None
    chat_id = _telegram_id(chat.get("id")) if isinstance(chat, dict) else None
    if user_id is None or chat_id is None or chat.get("type") != "private":
        logger.warning("Telegram business skipped update {}", update.uuid)
        return

    message_id = _telegram_id(message.get("message_id"))
    if message_id is None or type(message.get("date")) is not int:
        raise ValueError("Missing Telegram message identity or date")
    is_edit = update.update_kind == "edited_message"
    edit_date = message.get("edit_date") if is_edit else None
    if edit_date is not None and type(edit_date) is not int:
        raise ValueError("Invalid Telegram edit date")
    profile_name = " ".join(
        name.strip() for name in (sender.get("first_name"), sender.get("last_name"))
        if isinstance(name, str) and name.strip()
    )
    username = sender.get("username")
    _, conversation = open_contact(
        session, update.clinic_id, user_id, chat_id, profile_name or None,
        username if isinstance(username, str) else None,
    )
    body = message.get("text")
    has_file = has_telegram_file(message)
    caption = message.get("caption") if has_file else None
    reply = message.get("reply_to_message")
    table = ConversationMessage.__table__
    statement = insert(table).values(
        clinic_id=update.clinic_id,
        conversation_uuid=conversation.uuid,
        direction="inbound",
        channel="telegram",
        origin="telegram",
        occurred_at=datetime.fromtimestamp(message["date"], UTC),
        bot_id=update.bot_id,
        telegram_chat_id=chat_id,
        telegram_message_id=message_id,
        reply_telegram_message_id=_telegram_id(reply.get("message_id")) if isinstance(reply, dict) else None,
        source_update_id=update.update_id,
        edited_at=datetime.fromtimestamp(edit_date, UTC) if edit_date is not None else None,
        body=body if isinstance(body, str) else caption if isinstance(caption, str) else None,
    )
    identity = {"index_elements": EXTERNAL_MESSAGE_IDENTITY, "index_where": EXTERNAL_MESSAGE_PREDICATE}
    if is_edit:
        incoming = statement.excluded
        stored = table.c
        newer_update = or_(stored.source_update_id.is_(None), incoming.source_update_id > stored.source_update_id)
        if edit_date is None:
            newer = newer_update
        else:
            newer = or_(
                incoming.edited_at > stored.edited_at,
                and_(or_(stored.edited_at.is_(None), incoming.edited_at == stored.edited_at), newer_update),
            )
        statement = statement.on_conflict_do_update(
            **identity,
            set_={
                "body": incoming.body,
                "edited_at": incoming.edited_at,
                "source_update_id": incoming.source_update_id,
            },
            where=and_(
                stored.clinic_id == incoming.clinic_id,
                stored.conversation_uuid == incoming.conversation_uuid,
                stored.direction == "inbound",
                newer,
            ),
        )
    else:
        statement = statement.on_conflict_do_nothing(**identity)
    accepted_id = session.scalar(statement.returning(table.c.uuid))
    if accepted_id is not None:
        stored = session.get_one(ConversationMessage, accepted_id)
        _apply_attachment(session, update, stored, message)
        if not is_edit:
            bot = session.get(ClinicBot, update.clinic_id, with_for_update={"read": True})
            handled = not has_file and bool(session.scalar(select(IntakeRun.uuid).where(
                IntakeRun.conversation_uuid == conversation.uuid, IntakeRun.bot_id == update.bot_id, IntakeRun.active,
            )))
            if bot and isinstance(body, str) and not has_file:
                if transition(session, bot, conversation, update, chat_id, text=body):
                    handled = True
                elif _queue_command_reply(session, update, bot, stored, body):
                    handled = True
            stored.opens_reply_request = not handled
            if not handled:
                needs_reply(session, conversation, update, source_message_uuid=stored.uuid)
    update.business_consumed_at = utc_now()


def _queue_command_reply(
    session: Session, update: TelegramUpdate, bot: ClinicBot, inbound: ConversationMessage, body: str,
) -> bool:
    match = EXACT_COMMAND.fullmatch(body)
    if match is None:
        return False
    if bot.status != "connected" or bot.bot_id != update.bot_id:
        return False
    name, username = match.groups()
    if username and username.lower() != (bot.username or "").lower():
        return False
    command = next((cmd for cmd in active_commands(session, update.clinic_id)
                    if cmd.enabled and cmd.name == name.lower()), None)
    reply = command if command is not None else read_unknown_reply(session, update.clinic_id)
    if reply.enabled:
        _queue_command_parts(
            session, update, inbound.conversation_uuid, inbound.telegram_chat_id,
            inbound.uuid, str(inbound.uuid), reply,
        )
    return reply.enabled


def _consume_command_callback(session: Session, update: TelegramUpdate) -> None:
    query = update.payload["callback_query"]
    data = query["data"]
    match = COMMAND_CALLBACK.fullmatch(data)
    if match is None and data != FALLBACK_START_CALLBACK:
        return
    bot = session.get(ClinicBot, update.clinic_id, with_for_update={"read": True})
    if bot is None or bot.status != "connected" or bot.bot_id != update.bot_id:
        return
    commands = {command.name: command for command in active_commands(session, update.clinic_id)}
    if match is None:
        enabled_entry = False
        button = CommandNavigationButton(
            action="command", label=FALLBACK_START_LABEL, row=0, order=0, command_name="start",
        )
    else:
        button_id = UUID(hex=match[2])
        sources = (read_unknown_reply(session, update.clinic_id),) if match[1] else commands.values()
        button, enabled_entry = next(((b, source.enabled) for source in sources for b in source.buttons
                                      if b.id == button_id), (None, False))
    if isinstance(button, CommandUrlButton):
        return
    chat_id = query["message"]["chat"]["id"]
    conversation = find_callback_conversation(session, update.clinic_id, chat_id, query["from"]["id"])
    if conversation is None:
        return
    if enabled_entry and guided_transition(
        session, bot, conversation, update, chat_id, None, None, entry=data,
    ):
        return
    callback_id = f"{update.bot_id}:{update.update_id}"
    author = BOT_AUTHOR
    if isinstance(button, CommandContactButton):
        author = "Запрос клиента"
        body = f"Кнопка «{button.label}»: запрос передан клинике"
    elif isinstance(button, CommandNavigationButton):
        body = f"Кнопка «{button.label}»: открыта команда /{button.command_name}"
    else:
        body = "Кнопка: раздел больше недоступен"

    messages = ConversationMessage.__table__
    line = insert(messages).values(
        clinic_id=update.clinic_id, conversation_uuid=conversation.uuid,
        direction="outbound", channel="telegram", origin="telegram", occurred_at=utc_now(),
        telegram_chat_id=chat_id, source_update_id=update.update_id, body=body, author_label=author,
        opens_reply_request=isinstance(button, CommandContactButton),
        idempotency_key=f"callback-line:{callback_id}",
    ).on_conflict_do_nothing(
        index_elements=[messages.c.conversation_uuid, messages.c.idempotency_key],
        index_where=messages.c.idempotency_key.is_not(None),
    ).returning(messages.c.uuid)
    if session.scalar(line) is None:
        return

    key = f"callback-reply:{callback_id}"
    # A callback processed before system lines existed may already have a reply.
    if session.scalar(select(messages.c.uuid).where(
        messages.c.conversation_uuid == conversation.uuid, messages.c.idempotency_key == key,
    )) is not None:
        return

    if isinstance(button, CommandContactButton):
        interrupt_intake(session, conversation.uuid)
        needs_reply(session, conversation, update)
        _queue_bot_reply(session, update, conversation.uuid, chat_id, key, CONTACT_ACKNOWLEDGEMENT)
        return

    target = commands.get(button.command_name) if isinstance(button, CommandNavigationButton) else None
    if target is not None and target.enabled:
        navigate_command(session, bot, conversation, update, chat_id, target.name)
    else:
        _queue_bot_reply(
            session, update, conversation.uuid, chat_id, key, "Этот раздел больше недоступен.",
            reply_markup={"inline_keyboard": [[{"text": FALLBACK_START_LABEL, "callback_data": FALLBACK_START_CALLBACK}]]},
        )


def _reply_limit_reached(session: Session, conversation_uuid: UUID) -> bool:
    settings = get_settings()
    # Typed commands and button presses both lock the conversation before counting.
    session.execute(select(ClinicConversation.uuid).where(
        ClinicConversation.uuid == conversation_uuid,
    ).with_for_update())
    since = utc_now() - timedelta(seconds=settings.BOT_COMMAND_REPLY_WINDOW_SECONDS)
    replies = session.scalar(select(func.count(distinct(ConversationMessage.reply_group))).where(
        ConversationMessage.conversation_uuid == conversation_uuid,
        ConversationMessage.reply_group.is_not(None),
        ConversationMessage.author_user_id.is_(None),
        ConversationMessage.created_at >= since,
    ))
    return replies >= settings.BOT_COMMAND_REPLY_LIMIT


def _queue_command_parts(
    session: Session, update: TelegramUpdate, conversation_uuid: UUID, chat_id: int | None,
    group: UUID, key: str, reply: BotCommand | UnknownCommandReply,
) -> None:
    if _reply_limit_reached(session, conversation_uuid):
        logger.info("Telegram command reply rate limited for update {}", update.uuid)
        return
    unknown_reply = isinstance(reply, UnknownCommandReply)
    markup = command_reply_markup(reply.buttons, unknown_reply=unknown_reply)
    has_text = bool(reply.reply_text)
    if reply.files:
        file_model = ClinicBotUnknownReplyFile if unknown_reply else ClinicBotCommandFile
        files = {file.uuid: file for file in session.scalars(select(file_model).where(
            file_model.clinic_id == update.clinic_id,
            file_model.uuid.in_(reply.file_ids),
        ))}
        for index, file_id in enumerate(reply.file_ids):
            file = files[file_id]
            part = _queue_bot_reply(
                session, update, conversation_uuid, chat_id, key, None,
                reply_markup=markup if not has_text and index == len(reply.files) - 1 else None,
                group=group, index=index,
            )
            # Command saves delete a stored file only after no message references its key.
            part.attachment_storage_key = file.storage_key
            part.attachment_content_type = file.content_type
            part.attachment_byte_size = file.byte_size
            part.attachment_kind = file.attachment_kind
            part.attachment_file_name = file.file_name
    if has_text:
        _queue_bot_reply(
            session, update, conversation_uuid, chat_id, key, reply.reply_text,
            reply_parse_mode(reply.reply_document), markup, group=group, index=len(reply.files),
        )


def _queue_bot_reply(
    session: Session, update: TelegramUpdate, conversation_uuid: UUID, chat_id: int | None,
    key: str, body: str | None, parse_mode: Literal["HTML"] | None = None, reply_markup: dict | None = None,
    *, group: UUID | None = None, index: int | None = None,
) -> ConversationMessage:
    message = ConversationMessage(
        clinic_id=update.clinic_id, conversation_uuid=conversation_uuid,
        direction="outbound", channel="telegram", origin="telegram", occurred_at=utc_now(),
        telegram_chat_id=chat_id, target_bot_id=update.bot_id, body=body, body_parse_mode=parse_mode,
        author_label=BOT_AUTHOR, delivery_status="queued", idempotency_key=f"{key}:{index}" if index else key,
        edit_target_id=update.callback_message_id if body and not index and not key.startswith("intro:") else None,
        reply_markup=reply_markup, reply_group=group, reply_index=index,
    )
    session.add(message)
    return message


def _apply_attachment(
    session: Session, update: TelegramUpdate, stored: ConversationMessage, message: dict,
) -> None:
    previous_key = stored.attachment_storage_key
    has_file = has_telegram_file(message)
    attachment = load_telegram_file(session, update, message) if has_file else None
    stored.attachment_storage_key = None
    stored.attachment_content_type = None
    stored.attachment_byte_size = None
    stored.attachment_kind = None
    stored.attachment_file_name = None
    stored.unsupported_attachment = has_file and attachment is None
    if attachment is not None:
        store_message_file(stored, attachment)
    if previous_key != stored.attachment_storage_key:
        session.info["message_attachment_change"] = (previous_key, stored.attachment_storage_key)


def process_next_business_update(
    after: QueuePosition | None = None, *, stopping: Event | None = None,
) -> QueuePosition | None:
    position = None
    try:
        with get_session_factory()() as session:
            pending = pending_business_updates()
            if after is not None:
                pending = pending.where(tuple_(TelegramUpdate.created_at, TelegramUpdate.uuid) > after)
            update = session.scalar(pending.limit(1).with_for_update(skip_locked=True))
            if update is None:
                return None
            position = (update.created_at, update.uuid)
            commit_uncertain = committed = False
            try:
                _consume_update(session, update)
                if stopping is None or not stopping.is_set():
                    session.flush()
                    try:
                        session.commit()
                    except DBAPIError as exc:
                        # A lost commit response may mean the new file is already referenced.
                        commit_uncertain = exc.connection_invalidated
                        raise
                    committed = True
            finally:
                previous_key, new_key = session.info.pop("message_attachment_change", (None, None))
                obsolete_key = previous_key if committed else new_key
                if obsolete_key is not None and not commit_uncertain:
                    try:
                        storage.delete_file(obsolete_key)
                    except OSError as exc:
                        logger.warning("Telegram attachment cleanup failed for update {} ({})",
                                       update.uuid, type(exc).__name__)
    except Exception as exc:
        if position is None:
            logger.warning("Telegram business claim failed ({})", type(exc).__name__)
        else:
            logger.warning("Telegram business failed for update {} ({})", position[1], type(exc).__name__)
    return position


@logger.catch
async def run_business_worker() -> None:
    loop = asyncio.get_running_loop()
    stopping = Event()
    position = None
    while True:
        future = loop.run_in_executor(None, lambda: process_next_business_update(position, stopping=stopping))
        try:
            position = await asyncio.shield(future)
        except asyncio.CancelledError:
            stopping.set()
            await asyncio.gather(future, return_exceptions=True)
            raise
        if position is None:
            # A new pass retries rows skipped or rolled back in the previous pass.
            await asyncio.sleep(1)
