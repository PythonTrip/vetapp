"""Deliver queued staff replies through the clinic's Telegram bot."""

import asyncio
from datetime import timedelta
from pathlib import PurePath

from fastapi import HTTPException
from loguru import logger
from sqlalchemy import or_, select
from sqlalchemy.orm import Session, aliased, sessionmaker

from vetdietderm_api.attachments.storage import resolve_file
from vetdietderm_api.clock import utc_now
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.messaging.attachment_kind import INBOUND_ONLY_ERROR, INBOUND_ONLY_KINDS
from vetdietderm_api.messaging.staff_telegram import (
    REPLY_DENIED, REPLY_PERMISSION_UNAVAILABLE, authorize_reply, current_notice_chat, deliver_notice,
    staff_reply_feedback,
)
from vetdietderm_api.messaging.models import ClinicConversation, ConversationMessage, StaffNotice, StaffTelegram
from vetdietderm_api.owners import telegram
from vetdietderm_api.owners.bot_crypto import decrypt_credential
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.owners.schemas import ClinicBotStatus
from vetdietderm_api.settings import get_settings
from vetdietderm_bot_builder.intake_runtime import PROMPT_EXPIRED, STAFF_INTERRUPTED
from vetdietderm_bot_builder.models import IntakeRun

DELIVERY_ATTEMPT_LIMIT = 3
BOT_CHANGED = "Бот клиники изменился"
REPLY_DELIVERY_FAILED = "Ответ не доставлен. Проверьте статус сообщения в переписке Vet Space."
REPLY_DELIVERY_UNCONFIRMED = (
    "Telegram не подтвердил доставку ответа. Сверьте историю в Vet Space перед повторной отправкой, "
    "чтобы не отправить дубликат."
)


def _fail(message: ConversationMessage, error: str | None) -> None:
    message.delivery_status = "failed"
    message.next_attempt_at = None
    message.delivery_error = error


def _claim_next(db: Session) -> tuple[ConversationMessage, bool] | None:
    earlier = aliased(ConversationMessage)
    blocked_by_earlier = select(earlier.uuid).where(
        earlier.conversation_uuid == ConversationMessage.conversation_uuid,
        earlier.reply_group == ConversationMessage.reply_group,
        earlier.reply_index < ConversationMessage.reply_index,
        earlier.delivery_status.is_distinct_from("sent"),
    ).exists()
    return db.execute(
        select(ConversationMessage, ClinicBot.clinic_id.is_not(None))
        .outerjoin(ClinicBot, ClinicBot.clinic_id == ConversationMessage.clinic_id)
        .where(
            ConversationMessage.delivery_status == "queued",
            ~blocked_by_earlier,
            or_(ConversationMessage.next_attempt_at.is_(None), ConversationMessage.next_attempt_at <= utc_now()),
            or_(
                ClinicBot.bot_id.is_(None),
                ClinicBot.bot_id.is_distinct_from(ConversationMessage.target_bot_id),
                ClinicBot.status == ClinicBotStatus.connected,
            ),
        )
        .order_by(ConversationMessage.created_at, ConversationMessage.uuid)
        .limit(1)
        .with_for_update(of=ConversationMessage, skip_locked=True)
    ).tuples().one_or_none()


def _finish_attempt(db: Session, message: ConversationMessage, result: telegram.BotSendResult) -> None:
    message.delivery_error = result.error
    if result.status == "sent":
        message.bot_id = message.target_bot_id
        message.telegram_message_id = result.message_id
        message.delivery_status = "sent"
    elif result.status == "failed":
        _fail(message, result.error)
    elif result.status == "retry":
        if message.delivery_attempt_count >= DELIVERY_ATTEMPT_LIMIT:
            _fail(message, result.error)
            return
        # Serialize the transition back to queued with bot replacement.
        bot = db.get(ClinicBot, message.clinic_id, with_for_update={"read": True}, populate_existing=True)
        if bot is None or bot.bot_id != message.target_bot_id:
            _fail(message, BOT_CHANGED)
            return
        try:
            message.next_attempt_at = utc_now() + timedelta(seconds=result.retry_after)
        except OverflowError:
            _fail(message, result.error)
            return
        message.delivery_status = "queued"


def process_next_delivery(factory: sessionmaker[Session]) -> bool:
    with factory() as db:
        claimed = _claim_next(db)
        if claimed is None:
            return False
        message, bot_exists = claimed
        message_id = message.uuid
        try:
            # Bot replacement locks the bot first, then queued messages.
            # Skip its bot lock instead of waiting while holding the message lock.
            bot = db.get(ClinicBot, message.clinic_id, with_for_update={"read": True, "skip_locked": True})
            if bot is None and bot_exists:
                return False
            if bot is None or bot.bot_id is None or bot.bot_id != message.target_bot_id:
                _fail(message, BOT_CHANGED)
            elif bot.status != ClinicBotStatus.connected:
                return False
            else:
                _deliver(db, message, bot)
            db.commit()
        except Exception:
            db.rollback()
            logger.warning("Telegram delivery {} {}", message.uuid, message.delivery_status)
            return False
        logger.info("Telegram delivery {} {}", message.uuid, message.delivery_status)
        if message.staff_reply_notice_uuid is not None and message.delivery_status in {"failed", "unconfirmed"}:
            # Delivery is already recorded. Feedback is attempted once for this outcome.
            try:
                with db.begin():
                    _notify_reply_outcome(db, message)
            except Exception:
                logger.warning("Telegram reply feedback failed for {}", message_id)
        return True


def _notify_reply_outcome(db: Session, message: ConversationMessage) -> None:
    notice = db.get(StaffNotice, message.staff_reply_notice_uuid)
    if (not notice or notice.clinic_id != message.clinic_id or notice.conversation_uuid != message.conversation_uuid
            or notice.user_id != message.author_user_id or notice.bot_id != message.target_bot_id):
        return
    bot = db.get(ClinicBot, message.clinic_id, with_for_update={"read": True}, populate_existing=True)
    if not bot or bot.bot_id != notice.bot_id or bot.status != ClinicBotStatus.connected:
        return
    chat_id = current_notice_chat(db, notice)
    if chat_id is None:
        return
    if message.delivery_status == "unconfirmed":
        label = REPLY_DELIVERY_UNCONFIRMED
    elif message.delivery_error == REPLY_DENIED:
        label = REPLY_DENIED
    elif message.delivery_error == REPLY_PERMISSION_UNAVAILABLE:
        label = REPLY_PERMISSION_UNAVAILABLE
    else:
        label = REPLY_DELIVERY_FAILED
    staff_reply_feedback(bot, chat_id, label)


def _prompt_is_current(db: Session, message: ConversationMessage) -> bool:
    markup = message.reply_markup
    if not markup:
        # Only the final chunk of a question carries its keyboard. A terminal
        # cancellation notice has no keyboard on any chunk and can be delivered.
        event_prefix = message.idempotency_key.rsplit(":", 1)[0] + ":"
        markup = db.scalar(select(ConversationMessage.reply_markup).where(
            ConversationMessage.conversation_uuid == message.conversation_uuid,
            ConversationMessage.author_user_id.is_(None),
            ConversationMessage.idempotency_key.startswith(event_prefix),
            ConversationMessage.reply_markup.is_not(None),
        ))
    if not markup:
        return True
    cursor = db.scalar(select(IntakeRun.cursor).where(
        IntakeRun.conversation_uuid == message.conversation_uuid,
        IntakeRun.bot_id == message.target_bot_id,
        IntakeRun.active,
    ))
    return cursor is not None and any(
        button.get("callback_data", "").startswith(f"intake:{cursor}:")
        for row in markup["inline_keyboard"] for button in row
    )


def _staff_reply_allowed(db: Session, message: ConversationMessage) -> bool:
    # Reacquire the bot and assignment locks after the durable delivery claim.
    bot = db.get(ClinicBot, message.clinic_id, with_for_update={"read": True}, populate_existing=True)
    notice = db.get(StaffNotice, message.staff_reply_notice_uuid)
    if (not bot or bot.bot_id != message.target_bot_id or not notice
            or notice.clinic_id != message.clinic_id or notice.conversation_uuid != message.conversation_uuid
            or notice.user_id != message.author_user_id):
        _fail(message, REPLY_DENIED)
        return False
    try:
        authorized = authorize_reply(db, notice, bot)
    except HTTPException:
        _fail(message, REPLY_PERMISSION_UNAVAILABLE)
    else:
        if authorized:
            return True
        _fail(message, REPLY_DENIED)
    return False


def _deliver(db: Session, message: ConversationMessage, bot: ClinicBot) -> None:
    if message.attachment_kind in INBOUND_ONLY_KINDS:
        _fail(message, INBOUND_ONLY_ERROR)
        return
    key = get_settings().CLINIC_BOT_ENCRYPTION_KEY
    token = decrypt_credential(bot.token, key)
    secret = decrypt_credential(bot.webhook_secret_ciphertext, key)
    chat_id = message.telegram_chat_id
    if token is None or chat_id is None:
        _fail(message, "Недоступны данные для отправки через Telegram")
        return
    if db.scalar(select(StaffTelegram.user_id).where(
        StaffTelegram.clinic_id == message.clinic_id, StaffTelegram.bot_id == message.target_bot_id,
        StaffTelegram.chat_id == chat_id, StaffTelegram.linked_at.is_not(None),
    )):
        _fail(message, "Этот Telegram-аккаунт подключён для служебных уведомлений")
        return
    attachment = None
    file_name = message.attachment_file_name
    if message.attachment_storage_key and message.attachment_content_type:
        try:
            attachment = (message.attachment_content_type, resolve_file(message.attachment_storage_key).read_bytes())
        except OSError:
            _fail(message, "Файл сообщения недоступен")
            return
        if message.attachment_kind is not None and not file_name:
            file_name = f"attachment{PurePath(message.attachment_storage_key).suffix}"

    message.delivery_status = "unconfirmed"
    message.delivery_attempt_count += 1
    message.next_attempt_at = None
    message.delivery_error = None
    db.commit()
    if message.staff_reply_notice_uuid is not None and not _staff_reply_allowed(db, message):
        return
    if message.author_user_id is None and (message.idempotency_key or "").startswith("intake:"):
        # The durable claim above survives uncertain sends. Hold the same conversation
        # lock as the staff endpoint from the final freshness check through transport.
        db.get_one(ClinicConversation, message.conversation_uuid, with_for_update=True)
        later_reply = select(ConversationMessage.uuid).where(
            ConversationMessage.conversation_uuid == message.conversation_uuid,
            ConversationMessage.author_user_id.is_not(None),
            ConversationMessage.is_internal_note.is_(False),
            ConversationMessage.direction == "outbound",
            ConversationMessage.occurred_at >= message.occurred_at,
        )
        if db.scalar(select(later_reply.exists())):
            _fail(message, STAFF_INTERRUPTED)
            return
        if not _prompt_is_current(db, message):
            _fail(message, PROMPT_EXPIRED)
            return
    options = {"reply_markup": message.reply_markup} if message.reply_markup else {}
    if message.reply_telegram_message_id is not None:
        source = db.scalar(select(ConversationMessage).where(
            ConversationMessage.clinic_id == message.clinic_id,
            ConversationMessage.conversation_uuid == message.conversation_uuid,
            ConversationMessage.bot_id == message.target_bot_id,
            ConversationMessage.telegram_chat_id == message.telegram_chat_id,
            ConversationMessage.telegram_message_id == message.reply_telegram_message_id,
        ).with_for_update(of=ConversationMessage, read=True))
        if source is None or source.deleted_at is not None:
            _fail(message, "Исходное сообщение недоступно")
            return
        options["reply_to_message_id"] = message.reply_telegram_message_id
    if message.body_parse_mode == "HTML":
        options["body_parse_mode"] = "HTML"
    if attachment is not None and message.reply_group is not None and message.author_user_id is None:
        options["command_file"] = True
    if message.edit_target_id and message.author_user_id is None and attachment is None:
        source = db.scalar(select(ConversationMessage).where(
            ConversationMessage.clinic_id == message.clinic_id,
            ConversationMessage.conversation_uuid == message.conversation_uuid,
            ConversationMessage.bot_id == message.target_bot_id,
            ConversationMessage.telegram_chat_id == chat_id,
            ConversationMessage.telegram_message_id == message.edit_target_id,
            ConversationMessage.author_user_id.is_(None),
            ConversationMessage.direction == "outbound",
            ConversationMessage.delivery_status == "sent",
            ConversationMessage.attachment_storage_key.is_(None),
            ConversationMessage.deleted_at.is_(None),
        ).with_for_update())
        if source:
            payload = {"chat_id": chat_id, "message_id": message.edit_target_id, "text": message.body,
                       "reply_markup": message.reply_markup or {"inline_keyboard": []}}
            if message.body_parse_mode == "HTML":
                payload["parse_mode"] = "HTML"
            outcome = telegram.update_bot_message(token, "editMessageText", payload)
            if outcome in {"confirmed", "not_modified"}:
                # Keep the original screen in history. Only its latest revision is replyable.
                source.telegram_message_id = None
                db.flush()
                _finish_attempt(db, message, telegram.BotSendResult("sent", message.edit_target_id))
                return
            if outcome != "rejected":
                return  # The edit may already have succeeded. Never send a duplicate.
    result = telegram.send_bot_message(token, secret, chat_id, message.body, attachment,
                                       message.attachment_kind, file_name, **options)
    _finish_attempt(db, message, result)


def _delivery_cycle() -> bool:
    factory = get_session_factory()
    processed = process_next_delivery(factory)
    return deliver_notice(factory) or processed


async def run_delivery_worker() -> None:
    while True:
        future = asyncio.get_running_loop().run_in_executor(None, _delivery_cycle)
        try:
            processed = await asyncio.shield(future)
        except asyncio.CancelledError:
            await asyncio.gather(future, return_exceptions=True)
            raise
        except Exception:
            processed = False
        if not processed:
            await asyncio.sleep(1)
