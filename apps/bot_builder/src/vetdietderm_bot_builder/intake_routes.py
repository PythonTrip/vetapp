from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.dialects.postgresql import insert

from vetdietderm_api.api_errors import error_response, is_v1
from vetdietderm_api.auth import require_clinical_access
from vetdietderm_api.owners import bot_commands, clinic_bots
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.owners.sessions import DB
from vetdietderm_bot_builder.intake_flow import (
    ConfirmedIntake, FieldIssue, IntakeEvent, IntakeFlow, IntakeState, Prompt, Visit, advance, confirmed_intake,
    present, template, validate_flow,
)
from vetdietderm_bot_builder.models import IntakeDraft, IntakeVersion

router = APIRouter(prefix="/clinic-bot/intake", dependencies=[Depends(require_clinical_access)])


class IntakeRead(BaseModel):
    revision: int
    published: int | None
    draft: IntakeFlow | None
    template: IntakeFlow
    entries: list[str]


class IntakeWrite(BaseModel):
    revision: int = Field(ge=0)
    draft: IntakeFlow


class PreviewInput(BaseModel):
    draft: IntakeFlow
    run_id: UUID = Field(default_factory=uuid4)
    events: list[IntakeEvent] = Field(default_factory=list, max_length=512)


class PreviewOutput(BaseModel):
    state: IntakeState
    prompt: Prompt
    emitted: bool
    result: ConfirmedIntake | None


def entries(db: DB, clinic: UUID) -> list[str]:
    return [cmd.name for cmd in bot_commands.active_commands(db, clinic) if cmd.enabled]


def field_error(request: Request, issue: FieldIssue):
    if is_v1(request):
        return error_response(422, issue.message, issue.model_dump())
    return JSONResponse({"detail": issue.model_dump()}, status_code=422, headers={"Cache-Control": "no-store"})


def read(row: IntakeDraft | None, commands: list[str]) -> IntakeRead:
    return IntakeRead(revision=row.revision if row else 0, published=row.published if row else None,
                      draft=row.definition if row else None, template=template(), entries=commands)


@router.get("")
def read_intake(request: Request, db: DB) -> IntakeRead:
    clinic = UUID(str(request.state.tenant_id))
    return read(db.get(IntakeDraft, clinic), entries(db, clinic))


def write(body: IntakeWrite, request: Request, db: DB, publish: bool):
    clinic_bots.require_bot_admin(request.state.user)
    clinic = UUID(str(request.state.tenant_id))
    definition = body.draft.model_dump()
    db.execute(insert(IntakeDraft).values(clinic_id=clinic, revision=0, definition=definition)
               .on_conflict_do_nothing(index_elements=["clinic_id"]))
    row = db.get_one(IntakeDraft, clinic, with_for_update=True)
    if row.revision != body.revision:
        raise HTTPException(409, "Черновик изменён в другой вкладке. Загрузите актуальную версию.")
    commands = entries(db, clinic)
    if publish:
        issue = validate_flow(body.draft, commands)
        if issue:
            db.rollback()
            return field_error(request, issue)
        bot = db.get(ClinicBot, clinic)
        if bot and bot.flow_running and body.draft.entry in (bot.flow or {}).get("entries", {}):
            raise HTTPException(409, f"Команду /{body.draft.entry} использует действующий сценарий.")
    row.revision += 1
    row.definition = definition
    if publish:
        db.add(IntakeVersion(clinic_id=clinic, revision=row.revision, definition=definition))
        row.published = row.revision
    result = read(row, commands)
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
    state = IntakeState(run_id=body.run_id, path=[Visit(step=body.draft.first)])
    emitted = True
    for event in body.events:
        emitted = advance(body.draft, state, event)
    return PreviewOutput(state=state, prompt=present(body.draft, state), emitted=emitted,
                         result=confirmed_intake(body.draft, state))

