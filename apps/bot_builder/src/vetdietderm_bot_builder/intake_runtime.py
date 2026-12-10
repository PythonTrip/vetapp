"""Apply an event under the caller's Telegram update transaction."""
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from vetdietderm_api.clock import utc_now
from vetdietderm_api.messaging.models import ClinicConversation, ConversationMessage
from vetdietderm_api.owners.bot_commands import BOT_AUTHOR, CONTACT_ACKNOWLEDGEMENT, EXACT_COMMAND, active_commands
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.telegram.models import TelegramUpdate
from vetdietderm_bot_builder.intake_flow import (
    IntakeEvent, IntakeFlow, IntakeState, Visit, advance, confirmed_intake, present,
)
from vetdietderm_bot_builder.models import IntakeDraft, IntakeRun, IntakeVersion

STAFF_INTERRUPTED = "Опрос остановлен ответом сотрудника"
PROMPT_EXPIRED = "Этот шаг опроса уже завершён"


def published_version(db: Session, clinic: UUID) -> IntakeVersion | None:
    draft = db.get(IntakeDraft, clinic)
    return db.get_one(IntakeVersion, (clinic, draft.published)) if draft and draft.published else None


def stop_run(run: IntakeRun) -> None:
    run.active = False
    run.state = {**run.state, "status": "cancelled"}


def interrupt_intake(db: Session, conversation_id: UUID) -> None:
    db.get_one(ClinicConversation, conversation_id, with_for_update=True)
    for run in db.scalars(select(IntakeRun).where(IntakeRun.conversation_uuid == conversation_id, IntakeRun.active)):
        stop_run(run)


def guided_transition(db: Session, bot: ClinicBot, conversation: ClinicConversation, event: TelegramUpdate,
                      chat_id: int, text: str | None, callback: str | None, *, entry: str | None = None) -> bool:
    if callback is not None and not callback.startswith("intake:"):
        return False
    command = EXACT_COMMAND.fullmatch(text or "")
    if command:
        if command[2] and command[2].lower() != (bot.username or "").lower():
            return False
        entry = command[1].lower()
    db.get_one(ClinicConversation, conversation.uuid, with_for_update=True)
    run = db.scalar(select(IntakeRun).where(
        IntakeRun.conversation_uuid == conversation.uuid, IntakeRun.clinic_id == bot.clinic_id,
        IntakeRun.bot_id == event.bot_id, IntakeRun.active,
    ).with_for_update())
    if entry is not None:
        version = published_version(db, bot.clinic_id)
        if not version or version.definition["entry"] != entry:
            return False
        if command and not any(c.enabled and c.name == entry for c in active_commands(db, bot.clinic_id)):
            return False
        if run:
            stop_run(run)
            db.flush()
        flow = IntakeFlow.model_validate(version.definition)
        state = IntakeState(path=[Visit(step=flow.first)])
        run = IntakeRun(uuid=state.run_id, conversation_uuid=conversation.uuid, clinic_id=bot.clinic_id,
                        revision=version.revision, bot_id=event.bot_id)
        db.add(run)
    elif run:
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
        return callback is not None
    run.active = state.status in ("active", "review")
    run.state = state.model_dump(mode="json")
    run.cursor = uuid4().hex
    result = confirmed_intake(flow, state)
    if result is not None:
        run.result = result.model_dump(mode="json")
        lines = [f"{a.label}: {a.value}" for a in result.answers]
        reason = f"Причина: {result.reason or 'не указана'}"
        if reason not in lines:
            lines.insert(0, reason)
        db.add(ConversationMessage(
            clinic_id=bot.clinic_id, conversation_uuid=conversation.uuid, direction="outbound",
            channel="telegram", origin="telegram", occurred_at=utc_now(), author_label="Требует ответа",
            telegram_chat_id=chat_id, body="\n".join(lines), source_update_id=event.update_id,
            idempotency_key=f"handoff:{run.uuid}",
        ))
        db.add(ConversationMessage(
            clinic_id=bot.clinic_id, conversation_uuid=conversation.uuid, direction="outbound",
            channel="telegram", origin="telegram", occurred_at=utc_now(), author_label=BOT_AUTHOR,
            telegram_chat_id=chat_id, target_bot_id=event.bot_id, body=CONTACT_ACKNOWLEDGEMENT,
            delivery_status="queued", idempotency_key=f"handoff-ack:{run.uuid}",
        ))
        return True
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

