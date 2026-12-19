from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.dialects.postgresql import insert

from vetdietderm_api.api_errors import error_response, is_v1
from vetdietderm_api.auth import require_clinical_access
from vetdietderm_api.owners import bot_commands, clinic_bots
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.owners.schemas import CommandUrlButton, CommandNavigationButton
from vetdietderm_api.owners.sessions import DB
from vetdietderm_bot_builder.intake_flow import (
    ConfirmedIntake, FieldIssue, IntakeEvent, IntakeFlow, IntakeState, Prompt, Visit, advance, confirmed_intake,
    enter, present, template, validate_flow,
)
from vetdietderm_bot_builder.models import IntakeDraft, IntakeVersion

router = APIRouter(prefix="/clinic-bot/intake", dependencies=[Depends(require_clinical_access)])


class EntryInfo(BaseModel):
    label: str
    replaces: str
    conflict: bool = False


class IntakeRead(BaseModel):
    revision: int
    published: int | None
    draft: IntakeFlow | None
    template: IntakeFlow
    entries: list[str]
    entry_details: dict[str, EntryInfo]


class IntakeWrite(BaseModel):
    revision: int = Field(ge=0)
    draft: IntakeFlow


class PreviewInput(BaseModel):
    draft: IntakeFlow
    run_id: UUID = Field(default_factory=uuid4)
    events: list[IntakeEvent] = Field(default_factory=list, max_length=512)
    questionnaire: bool = False


class PreviewOutput(BaseModel):
    state: IntakeState
    prompt: Prompt
    emitted: bool
    result: ConfirmedIntake | None


def entries(db: DB, clinic: UUID) -> dict[str, EntryInfo]:
    commands = bot_commands.active_commands(db, clinic)
    bot = db.get(ClinicBot, clinic)
    occupied = (bot.flow or {}).get("entries", {}) if bot and bot.flow_running else {}
    result = {}
    for cmd in commands:
        if cmd.enabled:
            parts = [cmd.reply_text, *(f.file_name for f in cmd.files), *(b.label for b in cmd.buttons)]
            result[cmd.name] = EntryInfo(label=f"/{cmd.name}", replaces=" · ".join(filter(None, parts)),
                                         conflict=cmd.name in occupied)
    unknown = bot_commands.read_unknown_reply(db, clinic)
    sources = [(f"/{cmd.name}", cmd, False) for cmd in commands if cmd.enabled]
    if unknown.enabled:
        sources.append(("Неизвестная команда", unknown, True))
    for label, source, is_unknown in sources:
        for button in source.buttons:
            if isinstance(button, CommandUrlButton) or button.id is None:
                continue
            key = bot_commands.command_callback_data(button.id, unknown_reply=is_unknown)
            replaces = bot_commands.CONTACT_ACKNOWLEDGEMENT
            if isinstance(button, CommandNavigationButton):
                target = result.get(button.command_name)
                replaces = f"/{button.command_name} · {target.replaces}" if target else "Этот раздел больше недоступен."
            result[key] = EntryInfo(label=f"{label} → «{button.label}»", replaces=replaces)
    return result


def field_error(request: Request, issue: FieldIssue):
    if is_v1(request):
        return error_response(422, issue.message, issue.model_dump())
    return JSONResponse({"detail": issue.model_dump()}, status_code=422, headers={"Cache-Control": "no-store"})


def conflict_error(request: Request, code: Literal["stale_revision", "occupied_entry"], message: str) -> JSONResponse:
    details = {"code": code}
    if is_v1(request):
        return error_response(409, message, details)
    return JSONResponse({"detail": message, "details": details}, status_code=409, headers={"Cache-Control": "no-store"})


def read(db: DB, row: IntakeDraft | None, commands: dict[str, EntryInfo]) -> IntakeRead:
    if row and row.published is not None:
        definition = row.definition if row.published == row.revision else db.get_one(
            IntakeVersion, (row.clinic_id, row.published),
        ).definition
        live = IntakeFlow.model_validate(definition)
        if live.entry in commands:
            prompt = present(live, IntakeState(path=[Visit(step=live.first)]))
            commands[live.entry].replaces = " · ".join([prompt.text, *(button.text for button in prompt.buttons)])
    return IntakeRead(revision=row.revision if row else 0, published=row.published if row else None,
                      draft=row.definition if row else None, template=template(),
                      entries=[key for key in commands if not key.startswith("cmd:")],
                      entry_details=commands)


@router.get("")
def read_intake(request: Request, db: DB) -> IntakeRead:
    clinic = UUID(str(request.state.tenant_id))
    return read(db, db.get(IntakeDraft, clinic), entries(db, clinic))


def write(body: IntakeWrite, request: Request, db: DB, publish: bool):
    clinic_bots.require_bot_admin(request.state.user)
    clinic = UUID(str(request.state.tenant_id))
    if body.draft.routes or body.draft.introductions or body.draft.forms or any(
        step.file_ids or step.document or step.target.startswith("/") or any(
            o.target.startswith(("/", "https://")) for o in step.options
        ) for step in body.draft.steps.values()
    ):
        raise HTTPException(422, "Сохраните диалоги в конструкторе.")
    definition = body.draft.model_dump(mode="json")
    if publish:
        db.get(ClinicBot, clinic, with_for_update=True)
    db.execute(insert(IntakeDraft).values(clinic_id=clinic, revision=0, definition=definition)
               .on_conflict_do_nothing(index_elements=["clinic_id"]))
    row = db.get_one(IntakeDraft, clinic, with_for_update=True)
    if row.revision != body.revision:
        db.rollback()
        return conflict_error(request, "stale_revision", "Черновик изменён в другой вкладке.")
    if any(row.definition.get(field) for field in ("workspace", "routes", "questionnaire_starts", "forms")):
        raise HTTPException(409, "Откройте актуальный конструктор диалогов.")
    commands = entries(db, clinic)
    if publish:
        issue = validate_flow(body.draft, list(commands))
        if issue:
            db.rollback()
            return field_error(request, issue)
        if commands[body.draft.entry].conflict:
            label = commands[body.draft.entry].label
            db.rollback()
            return conflict_error(request, "occupied_entry", f"Вход {label} использует действующий сценарий.")
    row.revision += 1
    row.definition = definition
    if publish:
        db.add(IntakeVersion(clinic_id=clinic, revision=row.revision, definition=definition))
        row.published = row.revision
    result = read(db, row, commands)
    db.commit()
    return result


@router.put("", response_model=IntakeRead)
def save_intake(body: IntakeWrite, request: Request, db: DB):
    return write(body, request, db, False)


@router.post("/publish", response_model=IntakeRead)
def publish_intake(body: IntakeWrite, request: Request, db: DB):
    return write(body, request, db, True)


@router.post("/preview", response_model=PreviewOutput)
def preview_intake(body: PreviewInput, request: Request):
    issue = validate_flow(body.draft, None)
    if issue:
        return field_error(request, issue)
    state = IntakeState(run_id=body.run_id, path=[])
    enter(body.draft, state, body.draft.first)
    emitted = True
    for event in body.events:
        emitted = advance(body.draft, state, event)
    return PreviewOutput(state=state, prompt=present(body.draft, state), emitted=emitted,
                         result=confirmed_intake(body.draft, state, questionnaire=body.questionnaire))

