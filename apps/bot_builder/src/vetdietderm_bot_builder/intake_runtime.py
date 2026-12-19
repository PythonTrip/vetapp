"""Apply an event under the caller's Telegram update transaction."""
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from vetdietderm_api.clock import utc_now
from vetdietderm_api.messaging.models import ClinicConversation, ConversationMessage
from vetdietderm_api.owners.bot_commands import BOT_AUTHOR, CONTACT_ACKNOWLEDGEMENT, EXACT_COMMAND, active_commands, read_unknown_reply
from vetdietderm_api.owners.models import ClinicBot, ClinicBotCommandFile
from vetdietderm_api.owners.command_replies import reply_parse_mode
from vetdietderm_api.telegram.models import TelegramUpdate
from vetdietderm_bot_builder.intake_flow import (
    IntakeEvent, IntakeFlow, IntakeState, advance, confirmed_intake, enter, handoff_success_text, present,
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
    group = None
    offset = 0
    if entry is not None:
        version = published_version(db, bot.clinic_id)
        flow = IntakeFlow.model_validate(version.definition) if version else None
        if entry.startswith("cmd:") and (not flow or entry not in flow.starts()):
            return False
        source = next((c for c in active_commands(db, bot.clinic_id) if c.enabled and c.name == entry), None)
        if command and not source and not read_unknown_reply(db, bot.clinic_id).enabled:
            return False
        if run:
            stop_run(run)
            db.flush()
        if not flow or entry not in flow.starts():
            return False
        if not entry.startswith("cmd:") and not source:
            return False
        if source and entry in flow.introductions:
            from vetdietderm_api.messaging.intake import _queue_command_parts
            group = uuid4()
            offset = len(source.files) + int(bool(source.reply_text))
            _queue_command_parts(db, event, conversation.uuid, chat_id, group,
                                 f"intro:{event.bot_id}:{event.update_id}:{entry}", source)
        state = IntakeState(path=[])
        enter(flow, state, flow.starts()[entry])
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
    if state.destination:
        db.flush()
        return navigate_command(db, bot, conversation, event, chat_id, state.destination)
    questionnaire = bool(state.path and state.path[0].step in version.definition.get("questionnaire_starts", []))
    result = confirmed_intake(flow, state, questionnaire=questionnaire)
    if result is not None:
        from vetdietderm_api.messaging.staff_telegram import needs_reply
        needs_reply(db, conversation, event)
        run.result = result.model_dump(mode="json")
        lines = [f"{a.label}: {a.value}" for a in result.answers]
        reason = f"Причина: {result.reason or 'не указана'}"
        has_form = any(flow.steps[visit.step].form_id for visit in state.current_branch())
        if not questionnaire and (result.reason is not None or not has_form) and reason not in lines:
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
            telegram_chat_id=chat_id, target_bot_id=event.bot_id,
            body=handoff_success_text(flow, state) or CONTACT_ACKNOWLEDGEMENT,
            edit_target_id=event.callback_message_id,
            delivery_status="queued", idempotency_key=f"handoff-ack:{run.uuid}",
        ))
        return True
    prompt = present(flow, state)
    keyboard = [[{"text": b.text, **({"url": b.url} if b.url else {
        "callback_data": f"intake:{run.cursor}:{b.value}"})}] for b in prompt.buttons]
    step = flow.steps[state.path[-1].step]
    message = (step.action, state.status) in (("message", "active"), ("end", "ended"))
    mode = reply_parse_mode(step.document) if message and step.document else None
    files = step.file_ids if message else []
    if files and not group:
        group = uuid4()
    for i, file_id in enumerate(files):
        file = db.get_one(ClinicBotCommandFile, file_id)
        if file.clinic_id != bot.clinic_id:
            raise ValueError("Invalid dialogue attachment")
        db.add(ConversationMessage(
            clinic_id=bot.clinic_id, conversation_uuid=conversation.uuid, direction="outbound",
            channel="telegram", origin="telegram", occurred_at=utc_now(), author_label=BOT_AUTHOR,
            telegram_chat_id=chat_id, target_bot_id=event.bot_id, delivery_status="queued",
            attachment_storage_key=file.storage_key, attachment_content_type=file.content_type,
            attachment_byte_size=file.byte_size, attachment_kind=file.attachment_kind,
            attachment_file_name=file.file_name, reply_group=group, reply_index=offset+i,
            reply_markup={"inline_keyboard": keyboard} if not prompt.text and i == len(files)-1 else None,
            idempotency_key=f"intake:{event.bot_id}:{event.update_id}:file{i}",
        ))
    chunks = [prompt.text[start:start + 4096] for start in range(0, len(prompt.text), 4096)]
    for i, chunk in enumerate(chunks):
        db.add(ConversationMessage(
            clinic_id=bot.clinic_id, conversation_uuid=conversation.uuid, direction="outbound",
            channel="telegram", origin="telegram", occurred_at=utc_now(), author_label=BOT_AUTHOR,
            telegram_chat_id=chat_id, target_bot_id=event.bot_id, body=chunk, body_parse_mode=mode, delivery_status="queued",
            edit_target_id=event.callback_message_id if not group and len(chunks) == 1 else None,
            reply_group=group, reply_index=offset+len(files)+i if group else None,
            reply_markup={"inline_keyboard": keyboard} if keyboard and i == len(chunks) - 1 else None,
            idempotency_key=f"intake:{event.bot_id}:{event.update_id}:{i}",
        ))
    return True


def navigate_command(db: Session, bot: ClinicBot, conversation: ClinicConversation,
                     event: TelegramUpdate, chat_id: int, name: str) -> bool:
    from vetdietderm_api.messaging.intake import _queue_bot_reply, _queue_command_parts
    # Legacy command buttons opened the saved reply unless their callback was
    # itself bound to intake. Unified publications use the command's full path.
    version = published_version(db, bot.clinic_id)
    if version and version.definition.get("routes") and guided_transition(
        db, bot, conversation, event, chat_id, None, None, entry=name,
    ):
        return True
    interrupt_intake(db, conversation.uuid)
    target = next((c for c in active_commands(db, bot.clinic_id) if c.enabled and c.name == name), None)
    key = f"callback-reply:{event.bot_id}:{event.update_id}"
    if target:
        _queue_command_parts(db, event, conversation.uuid, chat_id, event.uuid, key, target)
    else:
        _queue_bot_reply(db, event, conversation.uuid, chat_id, key, "Этот раздел больше недоступен.")
    return True
