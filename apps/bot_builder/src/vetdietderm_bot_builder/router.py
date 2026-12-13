from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Request, Response, UploadFile

from vetdietderm_api.auth import csrf, require_clinical_access
from vetdietderm_bot_builder.schemas import BotFlow, FlowRead, RuntimeWrite
from vetdietderm_api.owners import bot_commands, clinic_bots, telegram
from vetdietderm_api.owners.bot_crypto import decrypt_credential
from vetdietderm_api.owners.command_replies import render_reply
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.owners.schemas import (
    BotCommandsRead, BotCommandsWrite, ClinicBotRead, ClinicBotWrite, CommandReplyFile, CommandReplyPreview,
    ReplyDocument, UnknownCommandReply, UnknownCommandReplyWrite,
)
from vetdietderm_api.owners.sessions import DB
from vetdietderm_api.settings import get_settings
from vetdietderm_bot_builder.builder import router as builder_router
from vetdietderm_bot_builder.intake_routes import router as intake_router
from vetdietderm_bot_builder.intake_runtime import published_version

router = APIRouter(tags=["clinic-bot"], dependencies=[Depends(csrf)])
router.include_router(intake_router)
router.include_router(builder_router)
Version = Annotated[str | None, Header(alias="If-Match", description='Current quoted flow revision')]
DraftId = Annotated[UUID | None, Form(description="Editor draft that owns the upload until it is saved")]


def clinic_uuid(request: Request) -> UUID:
    return UUID(str(request.state.tenant_id))


@router.get("/clinic-bot", response_model=ClinicBotRead, dependencies=[Depends(require_clinical_access)])
def read_clinic_bot(request: Request, db: DB) -> ClinicBotRead:
    return clinic_bots.read_clinic_bot(db, clinic_uuid(request))


@router.put("/clinic-bot", response_model=ClinicBotRead, dependencies=[Depends(require_clinical_access)])
def save_clinic_bot(body: ClinicBotWrite, request: Request, db: DB) -> ClinicBotRead:
    return clinic_bots.save_clinic_bot(body, request.state.user, request.state.tenant_id, db)


@router.get("/clinic-bot/commands", dependencies=[Depends(require_clinical_access)])
def read_bot_commands(request: Request, db: DB) -> BotCommandsRead:
    return bot_commands.read_commands(db, clinic_uuid(request))


@router.put("/clinic-bot/commands", dependencies=[Depends(require_clinical_access)])
def save_bot_commands(body: BotCommandsWrite, request: Request, db: DB) -> BotCommandsRead:
    return clinic_bots.save_commands(body, request.state.user, clinic_uuid(request), db)


@router.post("/clinic-bot/commands/preview", dependencies=[Depends(require_clinical_access)])
def preview_command_reply(document: ReplyDocument) -> CommandReplyPreview:
    return render_reply(document)


@router.post("/clinic-bot/commands/files", dependencies=[Depends(require_clinical_access)])
def upload_command_file(
    request: Request, db: DB, file: Annotated[list[UploadFile], File(min_length=1, max_length=1)],
    draft_id: DraftId = None,
) -> CommandReplyFile:
    clinic_bots.require_bot_admin(request.state.user)
    return bot_commands.upload_command_file(db, clinic_uuid(request), file[0], draft_id=draft_id)


@router.get("/clinic-bot/unknown-command", dependencies=[Depends(require_clinical_access)])
def read_unknown_command(request: Request, db: DB) -> UnknownCommandReply:
    return bot_commands.read_unknown_reply(db, clinic_uuid(request))


@router.put("/clinic-bot/unknown-command", dependencies=[Depends(require_clinical_access)])
def save_unknown_command(body: UnknownCommandReplyWrite, request: Request, db: DB) -> UnknownCommandReply:
    return bot_commands.save_unknown_reply(db, clinic_uuid(request), body)


@router.post("/clinic-bot/unknown-command/files", dependencies=[Depends(require_clinical_access)])
def upload_unknown_command_file(
    request: Request, db: DB, file: Annotated[list[UploadFile], File(min_length=1, max_length=1)],
    draft_id: DraftId = None,
) -> CommandReplyFile:
    return bot_commands.upload_command_file(db, clinic_uuid(request), file[0], unknown_reply=True, draft_id=draft_id)


@router.post("/clinic-bot/verify", response_model=ClinicBotRead, dependencies=[Depends(require_clinical_access)])
def verify_clinic_bot(request: Request, db: DB) -> ClinicBotRead:
    return clinic_bots.verify_clinic_bot(request.state.user, request.state.tenant_id, db)


@router.post("/clinic-bot/disconnect", response_model=ClinicBotRead, dependencies=[Depends(require_clinical_access)])
def disconnect_clinic_bot(request: Request, db: DB) -> ClinicBotRead:
    return clinic_bots.disconnect_clinic_bot(request.state.user, request.state.tenant_id, db)


def flow_result(bot: ClinicBot, response: Response) -> FlowRead:
    response.headers["ETag"] = f'"{bot.flow_revision}"'
    return FlowRead(revision=bot.flow_revision, running=bot.flow_running, definition=bot.flow)


def find_bot(request: Request, db: DB, *, lock: bool = False) -> ClinicBot:
    bot = db.get(ClinicBot, clinic_uuid(request), with_for_update=lock)
    if bot is None:
        raise HTTPException(404, "Clinic bot not configured")
    return bot


@router.get("/clinic-bot/flow", dependencies=[Depends(require_clinical_access)])
def read_flow(request: Request, response: Response, db: DB) -> FlowRead:
    return flow_result(find_bot(request, db), response)


@router.put("/clinic-bot/flow", dependencies=[Depends(require_clinical_access)], responses={
    412: {"description": "The flow revision has changed"}, 428: {"description": "If-Match required"},
})
def replace_flow(body: BotFlow, request: Request, response: Response, db: DB, if_match: Version = None) -> FlowRead:
    clinic_bots.require_bot_admin(request.state.user)
    bot = find_bot(request, db, lock=True)
    if if_match is None:
        raise HTTPException(428, "If-Match required")
    if if_match != f'"{bot.flow_revision}"':
        raise HTTPException(412, "Flow revision changed")
    if bot.flow_running:
        raise HTTPException(409, "Stop the flow before editing")
    available = {cmd.name for cmd in bot_commands.active_commands(db, bot.clinic_id)}
    if not body.entries.keys() <= available:
        raise HTTPException(422, "An entry references an unconfigured command")
    bot.flow = body.model_dump(mode="json")
    bot.flow_revision += 1
    db.commit()
    return flow_result(bot, response)


@router.put("/clinic-bot/runtime", dependencies=[Depends(require_clinical_access)])
def set_flow_runtime(body: RuntimeWrite, request: Request, response: Response, db: DB) -> FlowRead:
    clinic_bots.require_bot_admin(request.state.user)
    bot = find_bot(request, db, lock=True)
    if body.running == bot.flow_running:
        return flow_result(bot, response)
    if body.running:
        if bot.status != "connected" or not bot.flow:
            raise HTTPException(409, "Connect a bot and configure a flow before starting")
        published = published_version(db, bot.clinic_id)
        occupied = set(bot.flow["entries"])
        if published and (overlap := occupied.intersection(published.definition.get("routes") or [published.definition["entry"]])):
            entry = sorted(overlap)[0]
            raise HTTPException(409, f"Команду /{entry} использует опубликованный сценарий обращения.")
        settings = get_settings()
        token = decrypt_credential(bot.token, settings.CLINIC_BOT_ENCRYPTION_KEY)
        secret = decrypt_credential(bot.webhook_secret_ciphertext, settings.CLINIC_BOT_ENCRYPTION_KEY)
        if not token or not secret or not settings.TELEGRAM_PUBLIC_BASE_URL:
            raise HTTPException(409, "Bot credentials or webhook unavailable")
        # Existing installations subscribed only to message and edited_message.
        url = f"{settings.TELEGRAM_PUBLIC_BASE_URL}{clinic_bots.WEBHOOK_PATH}{bot.integration_id}"
        if not telegram.set_webhook(token, url, secret):
            raise HTTPException(502, "Telegram did not enable callback delivery")
    bot.flow_running = body.running
    bot.flow_revision += 1
    db.commit()
    return flow_result(bot, response)
