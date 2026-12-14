from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse
from loguru import logger
from sqlalchemy.orm import Session

from vetdietderm_api.attachments import storage
from vetdietderm_api.db import get_session
from vetdietderm_api.encounters import repository, visit_summary
from vetdietderm_api.encounters.schemas import (
    EncounterMessageLinksWrite,
    EncounterMessageRead,
    EncounterRead,
    EncounterUpdate,
    EncounterWrite,
    EncounterWorkItem,
    VisitSummaryPreviewRead,
    VisitSummaryPreviewWrite,
)

SessionDep = Annotated[Session, Depends(get_session)]

router = APIRouter()
patient_encounters = APIRouter(tags=["encounters"])
encounters = APIRouter(prefix="/encounters", tags=["encounters"])


@patient_encounters.get("/patients/{patient_id}/encounters", response_model=list[EncounterRead])
@logger.catch(reraise=True)
def list_patient_encounters(patient_id: UUID, session: SessionDep) -> list[EncounterRead]:
    return [EncounterRead.model_validate(row) for row in repository.list_encounters(session, patient_id)]


@patient_encounters.post(
    "/patients/{patient_id}/encounters",
    response_model=EncounterRead,
    status_code=201,
)
@logger.catch(reraise=True)
def create_patient_encounter(
    patient_id: UUID,
    payload: EncounterWrite,
    session: SessionDep,
) -> EncounterRead:
    return EncounterRead.model_validate(repository.create_encounter(session, patient_id, payload))


@encounters.get("", response_model=list[EncounterWorkItem])
def open_work(through: date, session: SessionDep) -> list[EncounterWorkItem]:
    return [EncounterWorkItem.model_validate(row) for row in repository.list_open_work(session, through)]


@encounters.get("/{encounter_id}", response_model=EncounterRead)
@logger.catch(reraise=True)
def read_encounter(encounter_id: UUID, session: SessionDep) -> EncounterRead:
    return EncounterRead.model_validate(repository.get_encounter(session, encounter_id))


@encounters.patch("/{encounter_id}", response_model=EncounterRead)
@logger.catch(reraise=True)
def patch_encounter(
    encounter_id: UUID,
    payload: EncounterUpdate,
    session: SessionDep,
) -> EncounterRead:
    return EncounterRead.model_validate(repository.update_encounter(session, encounter_id, payload))


@encounters.get("/{encounter_id}/message-links")
def read_encounter_message_links(
    encounter_id: UUID, request: Request, session: SessionDep,
) -> list[EncounterMessageRead]:
    return repository.list_linked_messages(session, UUID(str(request.state.tenant_id)), encounter_id)


@encounters.post("/{encounter_id}/visit-summary/preview", status_code=201)
def preview_visit_summary(
    encounter_id: UUID, payload: VisitSummaryPreviewWrite, request: Request, session: SessionDep,
) -> VisitSummaryPreviewRead:
    return visit_summary.create_preview(
        session, UUID(str(request.state.tenant_id)), UUID(str(request.state.user["user_id"])), encounter_id, payload,
    )


@encounters.get(
    "/{encounter_id}/visit-summary/{artifact_id}/file", response_class=FileResponse,
    responses={200: {"content": {"application/pdf": {"schema": {"type": "string", "format": "binary"}}}}},
)
def read_visit_summary_file(
    encounter_id: UUID, artifact_id: UUID, request: Request, session: SessionDep,
) -> FileResponse:
    artifact = visit_summary.get_artifact(session, UUID(str(request.state.tenant_id)), artifact_id)
    if artifact is None or artifact.encounter_uuid != encounter_id:
        raise HTTPException(404, "Предпросмотр не найден")
    try:
        path = storage.resolve_file(artifact.storage_key)
    except FileNotFoundError:
        raise HTTPException(409, visit_summary.PREVIEW_REQUIRED) from None
    return FileResponse(path, media_type=artifact.content_type, filename=visit_summary.PDF_NAME)


@encounters.delete("/{encounter_id}", status_code=204)
@logger.catch(reraise=True)
def remove_encounter(encounter_id: UUID, session: SessionDep) -> Response:
    repository.delete_encounter(session, encounter_id)
    return Response(status_code=204)


router.include_router(patient_encounters)
router.include_router(encounters)


@router.get("/encounter-message-links", tags=["encounters"])
def read_message_encounter_links(
    message_ids: Annotated[list[UUID], Query(min_length=1)], request: Request, session: SessionDep,
) -> dict[UUID, list[UUID]]:
    return repository.list_message_links(session, UUID(str(request.state.tenant_id)), set(message_ids))


@router.put("/encounter-message-links", status_code=204, tags=["encounters"])
def put_encounter_message_links(
    payload: EncounterMessageLinksWrite, request: Request, session: SessionDep,
) -> Response:
    repository.replace_message_links(session, UUID(str(request.state.tenant_id)), payload)
    return Response(status_code=204)
