"""Apply an event under the caller's Telegram update transaction."""
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from vetdietderm_api.clock import utc_now
from vetdietderm_api.messaging.models import ClinicConversation, ConversationMessage
from vetdietderm_api.owners.bot_commands import BOT_AUTHOR, EXACT_COMMAND
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.telegram.models import TelegramUpdate
from vetdietderm_bot_builder.intake_flow import (
    ConfirmedIntake, IntakeEvent, IntakeFlow, IntakeState, Visit, advance, confirmed_intake, present,
)
from vetdietderm_bot_builder.models import IntakeDraft, IntakeRun, IntakeVersion


def guided_transition(db: Session, bot: ClinicBot, conversation: ClinicConversation, event: TelegramUpdate,
                      chat_id: int, text: str | None, callback: str | None) -> bool | ConfirmedIntake:
    if callback is not None and not callback.startswith("intake:"):
        return False
    run = db.scalar(select(IntakeRun).where(
        IntakeRun.conversation_uuid == conversation.uuid, IntakeRun.clinic_id == bot.clinic_id,
        IntakeRun.bot_id == event.bot_id, IntakeRun.active,
    ).with_for_update())
    if run:
        version = db.get_one(IntakeVersion, (run.clinic_id, run.revision))
        flow = IntakeFlow.model_validate(version.definition)
        state = IntakeState.model_validate(run.state)
        if callback is not None:
            prefix = f"intake:{run.cursor}:"
            if not callback.startswith(prefix):
                return True
            action = IntakeEvent(kind="button", value=callback.removeprefix(prefix))
        elif text is not None:
            action = IntakeEvent(kind="text", value=text)
        else:
            return False
        if not advance(flow, state, action):
            return True
    else:
        command = EXACT_COMMAND.fullmatch(text or "")
        if not command or command[2] and command[2].lower() != (bot.username or "").lower():
            return False
        draft = db.get(IntakeDraft, bot.clinic_id)
        if not draft or draft.published is None:
            return False
        version = db.get_one(IntakeVersion, (bot.clinic_id, draft.published))
        flow = IntakeFlow.model_validate(version.definition)
        if flow.entry != command[1].lower():
            return False
        state = IntakeState(path=[Visit(step=flow.first)])
        run = IntakeRun(uuid=state.run_id, conversation_uuid=conversation.uuid, clinic_id=bot.clinic_id,
                        revision=version.revision, bot_id=event.bot_id)
        db.add(run)
    run.active = state.status in ("active", "review")
    run.state = state.model_dump(mode="json")
    run.cursor = uuid4().hex
    # A confirmed run is the durable handoff payload. Delivery acknowledgement belongs to Inbox registration.
    result = confirmed_intake(flow, state)
    if result is not None:
        run.result = result.model_dump(mode="json")
        return result
    prompt = present(flow, state)
    keyboard = [[{"text": b.text, "callback_data": f"intake:{run.cursor}:{b.value}"}] for b in prompt.buttons]
    chunks = [prompt.text[start:start + 4096] for start in range(0, len(prompt.text), 4096)]
    for i, chunk in enumerate(chunks):
        db.add(ConversationMessage(
            clinic_id=bot.clinic_id, conversation_uuid=conversation.uuid, direction="outbound",
            channel="telegram", origin="telegram", occurred_at=utc_now(), author_label=BOT_AUTHOR,
            telegram_chat_id=chat_id, target_bot_id=event.bot_id, body=chunk, delivery_status="queued",
            reply_markup={"inline_keyboard": keyboard} if keyboard and i == len(chunks) - 1 else None,
            idempotency_key=f"intake:{event.bot_id}:{event.update_id}:{i}",
        ))
    return True

