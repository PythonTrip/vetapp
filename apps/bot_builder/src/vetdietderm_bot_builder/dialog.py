"""Plan one reply in the same transaction as its Telegram update and conversation state."""
from uuid import uuid4

from sqlalchemy.orm import Session

from vetdietderm_bot_builder.models import BotDialog
from vetdietderm_bot_builder.intake_runtime import guided_transition, interrupt_intake
from vetdietderm_bot_builder.schemas import BotFlow, StateButton, UrlButton
from vetdietderm_api.clock import utc_now
from vetdietderm_api.messaging.models import ClinicConversation, ConversationMessage
from vetdietderm_api.messaging.repository import find_callback_conversation
from vetdietderm_api.owners.bot_commands import BOT_AUTHOR, EXACT_COMMAND
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.telegram.models import TelegramUpdate


def transition(db: Session, bot: ClinicBot, conversation: ClinicConversation, event: TelegramUpdate,
               chat_id: int, *, text: str | None = None, callback: str | None = None) -> bool:
    if bot.status != "connected" or bot.bot_id != event.bot_id:
        return False
    guided = guided_transition(db, bot, conversation, event, chat_id, text, callback)
    if guided:
        return guided
    if not bot.flow_running or not bot.flow:
        return False
    flow = BotFlow.model_validate(bot.flow)
    saved = db.get(BotDialog, conversation.uuid, with_for_update=True)
    current = None
    if saved and saved.bot_id == event.bot_id and saved.revision == bot.flow_revision:
        current = flow.states.get(saved.state)
    target = None
    if callback is not None:
        if current and saved:
            for i, row in enumerate(current.keyboard):
                for j, button in enumerate(row):
                    if isinstance(button, StateButton) and callback == f"{saved.cursor}:{i}:{j}":
                        target = button.target
    elif text is not None:
        match = EXACT_COMMAND.fullmatch(text)
        if match:
            name, username = match.groups()
            if not username or username.lower() == (bot.username or "").lower():
                target = flow.entries.get(name.lower())
                if target is not None:
                    interrupt_intake(db, conversation.uuid)
        elif current:
            target = current.transitions.get(text)
    if target is None:
        return False

    state = flow.states[target]
    cursor = uuid4().hex
    keyboard = []
    for i, row in enumerate(state.keyboard):
        buttons = []
        for j, button in enumerate(row):
            action = {"url": str(button.url)} if isinstance(button, UrlButton) else {"callback_data": f"{cursor}:{i}:{j}"}
            buttons.append({"text": button.text, **action})
        keyboard.append(buttons)
    if saved is None:
        saved = BotDialog(conversation_uuid=conversation.uuid)
        db.add(saved)
    saved.bot_id = event.bot_id
    saved.cursor = cursor
    saved.state = target
    saved.revision = bot.flow_revision
    db.add(ConversationMessage(
        clinic_id=bot.clinic_id, conversation_uuid=conversation.uuid, direction="outbound",
        channel="telegram", origin="telegram", occurred_at=utc_now(), author_label=BOT_AUTHOR,
        telegram_chat_id=chat_id, target_bot_id=event.bot_id, body=state.text, delivery_status="queued",
        reply_markup={"inline_keyboard": keyboard} if keyboard else None,
        edit_target_id=event.callback_message_id,
        idempotency_key=f"flow:{event.bot_id}:{event.update_id}",
    ))
    return True


def consume_callback(db: Session, event: TelegramUpdate) -> bool:
    query = event.payload["callback_query"]
    if query["data"].startswith("cmd:"):
        return False
    bot = db.get(ClinicBot, event.clinic_id, with_for_update={"read": True})
    if not bot:
        return False
    chat_id = query["message"]["chat"]["id"]
    conversation = find_callback_conversation(db, event.clinic_id, chat_id, query["from"]["id"])
    return conversation is not None and transition(db, bot, conversation, event, chat_id, callback=query["data"])
