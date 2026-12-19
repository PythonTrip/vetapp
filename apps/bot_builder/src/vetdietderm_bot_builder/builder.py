"""One optimistic revision and transaction for the Telegram dialogue editor."""
from hashlib import sha256
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from vetdietderm_api.auth import require_clinical_access
from vetdietderm_api.owners import bot_commands, clinic_bots
from vetdietderm_api.owners.command_replies import render_reply, validate_https_link
from vetdietderm_api.owners.models import ClinicBot, ClinicBotCommandFile, ClinicBotUnknownReplyFile
from vetdietderm_api.owners.schemas import (
    BotCommandWrite, CommandReplyFile, CommandUrlButton, UnknownCommandReplyWrite,
)
from vetdietderm_api.owners.sessions import DB
from vetdietderm_bot_builder.intake_flow import IntakeFlow, validate_flow, validate_forms
from vetdietderm_bot_builder.models import IntakeDraft, IntakeVersion

router = APIRouter(prefix="/clinic-bot/builder", dependencies=[Depends(require_clinical_access)])


class Workspace(BaseModel):
    commands: list[BotCommandWrite] = Field(min_length=2, max_length=100)
    fallback: UnknownCommandReplyWrite
    flow: IntakeFlow


class BuilderWrite(BaseModel):
    revision: int
    base: str
    draft: Workspace
    publish: bool = False


class BuilderRead(BaseModel):
    revision: int
    published: int | None
    base: str
    draft: Workspace
    files: list[CommandReplyFile]
    occupied: list[str]
    menu_error: str | None
    stale: bool = False


def live(db: DB, clinic: UUID) -> Workspace:
    return Workspace(commands=bot_commands.active_commands(db, clinic),
                     fallback=bot_commands.read_unknown_reply(db, clinic).model_dump(),
                     flow=IntakeFlow(first="", steps={}))


def fingerprint(config: Workspace) -> str:
    # Preserve fingerprints when new configuration fields have their defaults.
    commands = {index: {"plugin"} for index, command in enumerate(config.commands) if command.plugin is None}
    steps = {key: {field for field in ("form_id", "success_text") if not getattr(step, field)}
             for key, step in config.flow.steps.items()}
    flow = {"steps": steps}
    if not config.flow.forms:
        flow["forms"] = True
    return sha256(config.model_dump_json(exclude={"commands": commands, "flow": flow}).encode()).hexdigest()


def attachments(db: DB, clinic: UUID, config: Workspace, lock: bool = False, allow_missing: bool = False):
    steps = {key for step in config.flow.steps.values() for key in step.file_ids}
    commands = {key for cmd in config.commands for key in cmd.file_ids}
    if steps & commands:
        raise HTTPException(422, "Загрузите отдельный файл для шага.")
    files = []
    for model, ids in ((ClinicBotCommandFile, commands | steps),
                       (ClinicBotUnknownReplyFile, set(config.fallback.file_ids))):
        query = select(model).where(model.clinic_id == clinic, model.uuid.in_(ids))
        rows = list(db.scalars(query.with_for_update() if lock else query))
        if not allow_missing and len(rows) != len(ids):
            raise HTTPException(422, "Файл не найден. Загрузите его заново.")
        files.extend(CommandReplyFile.model_validate(r) for r in rows)
    return files


@router.get("")
def load(request: Request, db: DB, published: bool = False) -> BuilderRead:
    clinic = UUID(str(request.state.tenant_id))
    bot = db.get(ClinicBot, clinic, with_for_update={"read": True})
    row = db.get(IntakeDraft, clinic, with_for_update={"read": True})
    config = live(db, clinic)
    base = fingerprint(config)
    stale = False
    if row and published:
        if row.published:
            config.flow = IntakeFlow.model_validate(db.get_one(IntakeVersion, (clinic, row.published)).definition)
    elif row:
        if row.definition.get("workspace"):
            config = Workspace.model_validate(row.definition["workspace"])
            stale = base != row.definition["base"]
        else:
            config.flow = IntakeFlow.model_validate(row.definition)
    return BuilderRead(revision=row.revision if row else 0, published=row.published if row else None,
                       base=base, stale=stale, draft=config, files=attachments(db, clinic, config, allow_missing=stale),
                       occupied=list(bot.flow["entries"]) if bot and bot.flow_running and bot.flow else [],
                       menu_error=bot.command_menu_error if bot else None)


def validate(config: Workspace, bot: ClinicBot | None):
    flow = config.flow
    starts = set(flow.starts())
    if flow.routes and (flow.entry not in flow.routes or flow.routes[flow.entry] != flow.first):
        raise HTTPException(422, "Проверьте первый шаг диалога.")
    commands = bot_commands.validated_commands(config.commands, dialogue_only=starts - set(flow.introductions))
    for command in commands:
        if not command.enabled or command.plugin is None or command.name in starts:
            continue
        if command.plugin.type == "visit":
            raise HTTPException(422, f"/{command.name} · Настройте первый шаг записи.")
        if command.plugin.type == "questionnaire":
            raise HTTPException(422, f"/{command.name} · Настройте первый вопрос анкеты.")
    names = {c.name for c in commands}
    entries = set(names)
    for source in [*commands, config.fallback]:
        for button in source.buttons:
            if button.id and not isinstance(button, CommandUrlButton):
                entries.add(bot_commands.command_callback_data(button.id, unknown_reply=source is config.fallback))
    if not flow.steps and not flow.starts() and not flow.introductions:
        issue = validate_forms(flow)
        if issue:
            raise HTTPException(422, issue.message)
        return
    if set(flow.introductions) - (names & flow.starts().keys()):
        raise HTTPException(422, "Укажите первый шаг после сообщения.")
    if bot and bot.flow_running and bot.flow and set(flow.starts()).intersection(bot.flow["entries"]):
        raise HTTPException(409, "Вход занят действующим сценарием.")
    enabled = {c.name for c in commands if c.enabled}
    for step in flow.steps.values():
        if step.owner and step.owner != "?" and step.owner not in names:
            raise HTTPException(422, f"{step.name} · Команда шага удалена.")
        for target in [step.target, *(o.target for o in step.options)]:
            if target.startswith("/") and target[1:] not in enabled:
                raise HTTPException(422, f"{step.name} · Выберите активную команду.")
        if step.action not in ("message", "end") and (step.document or step.file_ids):
            raise HTTPException(422, "Вложение доступно только для сообщения.")
        if step.document:
            step.text = render_reply(step.document, allow_empty=bool(step.file_ids)).reply_text
        for option in step.options:
            if option.target.startswith("https://"):
                validate_https_link(option.target)
    issue = validate_flow(flow, list(entries))
    if issue:
        name = flow.steps[issue.step].name if issue.step else "Начало диалога"
        raise HTTPException(422, f"{name} · {issue.message}")
    for command in commands:
        if command.enabled and command.plugin and command.plugin.type == "questionnaire":
            validate_questionnaire(flow, command.name)


def validate_questionnaire(flow: IntakeFlow, entry: str) -> None:
    def invalid(message: str) -> HTTPException:
        return HTTPException(422, f"/{entry} · {message}")

    starts = flow.starts()
    cursor = starts[entry]
    questions: set[str] = set()
    while cursor in flow.steps and cursor not in questions:
        step = flow.steps[cursor]
        if step.action == "handoff":
            break
        if step.action not in ("question", "choice"):
            raise invalid("В анкете после запуска доступны только вопросы и отправка в клинику.")
        questions.add(cursor)
        if step.action == "choice":
            if len(step.options) < 2:
                raise invalid("Добавьте хотя бы два варианта ответа.")
            targets = {option.target for option in step.options}
            if len(targets) != 1:
                raise invalid("Все варианты ответа должны вести к одному следующему шагу.")
            cursor = next(iter(targets))
        else:
            cursor = step.target
    else:
        raise invalid("Вопросы анкеты должны идти по порядку и завершаться отправкой в клинику.")
    if not questions:
        raise invalid("Добавьте хотя бы один вопрос анкеты.")

    steps = questions | {cursor}
    if any(start in steps for name, start in starts.items() if name != entry):
        raise invalid("Используйте отдельные шаги для анкеты.")
    for key, step in flow.steps.items():
        if key in steps or step.action in ("handoff", "end"):
            continue
        targets = (option.target for option in step.options) if (
            step.action == "choice" or (step.action == "message" and step.options)
        ) else (step.target,)
        if any(target in steps for target in targets):
            raise invalid("Используйте отдельные шаги для анкеты.")


@router.put("")
def save(body: BuilderWrite, request: Request, db: DB) -> BuilderRead:
    clinic_bots.require_bot_admin(request.state.user)
    clinic = UUID(str(request.state.tenant_id))
    with clinic_bots._lifecycle_lock(clinic):
        bot = db.get(ClinicBot, clinic, with_for_update=True)
        config = body.draft
        db.execute(insert(IntakeDraft).values(clinic_id=clinic, revision=0, definition={})
                   .on_conflict_do_nothing(index_elements=["clinic_id"]))
        row = db.get_one(IntakeDraft, clinic, with_for_update=True)
        published_config = live(db, clinic)
        if row.revision != body.revision or fingerprint(published_config) != body.base:
            raise HTTPException(409, "Настройки изменились. Обновите страницу перед сохранением.")
        previous_draft = row.definition.get("workspace")
        previous_commands = published_config.commands
        if previous_draft:
            previous_commands = bot_commands.retain_omitted_plugins(
                Workspace.model_validate(previous_draft).commands, previous_commands,
            )
        config.commands = bot_commands.retain_omitted_plugins(config.commands, previous_commands)
        files = attachments(db, clinic, config, lock=True)
        config.fallback.draft_id = None
        if body.publish:
            validate(config, bot)
        definition = config.flow.model_dump(mode="json")
        row.revision += 1
        if body.publish:
            definition["retained_files"] = [str(key) for s in config.flow.steps.values() for key in s.file_ids]
            for key in {key for step in config.flow.steps.values() for key in step.file_ids}:
                file = db.get_one(ClinicBotCommandFile, key)
                file.command_uuid = None
            starts = config.flow.starts()
            questionnaire_starts = [
                starts[command.name.lower()] for command in config.commands
                if command.enabled and command.plugin and command.plugin.type == "questionnaire"
            ]
            if questionnaire_starts:
                definition["questionnaire_starts"] = questionnaire_starts
            row.definition = definition
            row.published = row.revision
            db.add(IntakeVersion(clinic_id=clinic, revision=row.revision, definition=definition))
            # This commits the version, commands and fallback before Telegram menu sync.
            bot_commands.replace_commands(db, clinic, config.commands, unknown=config.fallback,
                                          dialogue_only=set(config.flow.starts()) - set(config.flow.introductions))
        else:
            row.definition = dict(definition, workspace=config.model_dump(mode="json"), base=body.base,
                                  retained_files=[str(f.id) for f in files])
            db.commit()
        db.expire_all()
        return load(request, db)
