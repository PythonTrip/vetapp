from uuid import UUID

from fastapi import HTTPException, UploadFile, status
from loguru import logger
from sqlalchemy import select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from vetdietderm_api.attachments.models import Attachment, GalleryMessageSource, utc_now
from vetdietderm_api.attachments.schemas import AttachmentKind, AttachmentsFromMessages, AttachmentUpdate
from vetdietderm_api.attachments.storage import (
    ALLOWED_CONTENT_TYPES,
    MAX_ATTACHMENT_BYTES,
    delete_file,
    link_stored_file,
    write_bytes,
)
from vetdietderm_api.encounters.repository import get_encounter
from vetdietderm_api.messaging.models import ClinicContact, ConversationMessage
from vetdietderm_api.messaging.repository import clinic_messages, require_contact_patient
from vetdietderm_api.owners.models import JoinCode, OwnerAccount
from vetdietderm_api.owners.repository import registration_for_owner, workspace_filter
from vetdietderm_api.patients.models import Patient
from vetdietderm_api.patients.repository import get_patient


def _not_found(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=detail)


def _bad_request(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=detail)


def list_attachments(session: Session, patient_uuid: UUID) -> list[Attachment]:
    get_patient(session, patient_uuid)
    stmt = (
        select(Attachment)
        .where(Attachment.patient_uuid == patient_uuid)
        .order_by(Attachment.created_at.desc())
    )
    return list(session.scalars(stmt).all())


def get_attachment(session: Session, attachment_uuid: UUID) -> Attachment:
    attachment = session.get(Attachment, attachment_uuid)
    if attachment is None:
        raise _not_found("Файл не найден")
    return attachment


def save_message_attachments(
    session: Session, clinic_id: UUID, patient_uuid: UUID, data: AttachmentsFromMessages,
) -> list[Attachment]:
    message_ids = list(dict.fromkeys(data.message_ids))
    selection = clinic_messages(clinic_id).where(ConversationMessage.uuid.in_(message_ids))
    contact_ids = session.scalars(selection.with_only_columns(ClinicContact.uuid).distinct()).all()
    if not contact_ids:
        raise _not_found("Сообщения не найдены")
    if len(contact_ids) != 1:
        raise _bad_request("Выберите сообщения из одной переписки")

    # Relinking and tagging take the contact lock first. Edits also lock the message
    # before replacing its file, so the selected storage key remains valid through commit.
    contact = session.scalar(select(ClinicContact).where(
        ClinicContact.uuid == contact_ids[0], ClinicContact.clinic_id == clinic_id,
    ).with_for_update())
    if contact is None:
        raise _not_found("Контакт не найден")
    messages = session.scalars(
        selection.where(ClinicContact.uuid == contact.uuid)
        .order_by(ConversationMessage.uuid).with_for_update(of=ConversationMessage)
    ).all()
    if len(messages) != len(message_ids):
        raise _not_found("Сообщения не найдены")
    if contact.client_uuid is None:
        raise _bad_request("Сначала привяжите контакт к клиенту")
    require_contact_patient(session, clinic_id, contact.client_uuid, patient_uuid)
    if any(message.patient_uuid not in (None, patient_uuid) for message in messages):
        raise _bad_request("Выберите сообщения с меткой одного пациента")
    if data.encounter_uuid is not None:
        encounter = get_encounter(session, data.encounter_uuid)
        if encounter.patient_uuid != patient_uuid or encounter.tenant_id != clinic_id:
            raise _bad_request("Приём принадлежит другому пациенту")

    saved = dict(session.execute(
        select(GalleryMessageSource.message_uuid, GalleryMessageSource.attachment_uuid)
        .join(Attachment, Attachment.uuid == GalleryMessageSource.attachment_uuid)
        .where(
            GalleryMessageSource.clinic_id == clinic_id,
            GalleryMessageSource.patient_uuid == patient_uuid,
            GalleryMessageSource.message_uuid.in_(message_ids),
        )
        .with_for_update(read=True, of=Attachment)
    ).tuples().all())
    pending = [message for message in messages if message.uuid not in saved]
    if any(not message.gallery_eligible for message in pending):
        raise _bad_request("В галерею можно добавить изображения и PDF до 8 МБ")
    new_keys = []
    commit_uncertain = False
    try:
        for message in pending:
            try:
                key = link_stored_file(message.attachment_storage_key)
            except FileNotFoundError as exc:
                raise _bad_request("Вложение недоступно") from exc
            new_keys.append(key)
            attachment = Attachment(
                tenant_id=clinic_id, patient_uuid=patient_uuid, encounter_uuid=data.encounter_uuid,
                kind="lesion_photo" if message.attachment_kind == "image" else "document",
                caption=data.caption or None, body_region=data.body_region or None,
                content_type=message.attachment_content_type, byte_size=message.attachment_byte_size,
                storage_key=key, owner_visible=False, uploaded_by_owner=False,
            )
            session.add(attachment)
            session.flush()
            session.add(GalleryMessageSource(
                clinic_id=clinic_id, attachment_uuid=attachment.uuid, message_uuid=message.uuid,
                patient_uuid=patient_uuid, sender_contact_uuid=contact.uuid, received_at=message.occurred_at,
            ))
            saved[message.uuid] = attachment.uuid
        for message in messages:
            if message.patient_uuid is None:
                message.patient_uuid = patient_uuid
        session.flush()
        rows = session.scalars(select(Attachment).where(Attachment.uuid.in_(saved.values()))).all()
        by_id = {row.uuid: row for row in rows}
        result = [by_id[saved[message_id]] for message_id in message_ids]
        try:
            session.commit()
        except DBAPIError as exc:
            # A disconnected commit may already have persisted the attachment rows.
            commit_uncertain = exc.connection_invalidated
            raise
    except Exception:
        session.rollback()
        if not commit_uncertain:
            for key in new_keys:
                try:
                    delete_file(key)
                except OSError as exc:
                    logger.warning("Gallery attachment cleanup failed for {} ({})", key, type(exc).__name__)
        raise
    return result


def create_attachment(
    session: Session,
    patient_uuid: UUID,
    upload: UploadFile,
    kind: AttachmentKind,
    caption: str | None,
    body_region: str | None,
    vas_score: int | None,
    encounter_uuid: UUID | None,
    *,
    owner_visible: bool = False,
    uploaded_by_owner: bool = False,
    tenant_id: UUID | None = None,
    created_by: UUID | None = None,
    commit: bool = True,
) -> Attachment:
    get_patient(session, patient_uuid)
    if encounter_uuid is not None:
        encounter = get_encounter(session, encounter_uuid)
        if encounter.patient_uuid != patient_uuid:
            raise _bad_request("Приём принадлежит другому пациенту")

    content_type = (upload.content_type or "").split(";")[0].strip().lower()
    if content_type not in ALLOWED_CONTENT_TYPES:
        raise _bad_request("Допустимы JPEG, PNG, WebP, GIF и PDF")

    payload = upload.file.read(MAX_ATTACHMENT_BYTES + 1)
    if not payload:
        raise _bad_request("Файл пустой")
    if len(payload) > MAX_ATTACHMENT_BYTES:
        raise HTTPException(status_code=413, detail="Файл больше 8 МБ")

    storage_key = write_bytes(content_type, payload)
    attachment = Attachment(
        tenant_id=tenant_id,
        created_by=created_by,
        patient_uuid=patient_uuid,
        encounter_uuid=encounter_uuid,
        kind=kind.value,
        caption=caption.strip() if caption and caption.strip() else None,
        body_region=body_region.strip() if body_region and body_region.strip() else None,
        vas_score=vas_score,
        content_type=content_type,
        byte_size=len(payload),
        storage_key=storage_key,
        owner_visible=owner_visible,
        uploaded_by_owner=uploaded_by_owner,
    )
    session.add(attachment)
    try:
        if commit:
            session.commit()
        else:
            session.flush()
    except Exception:
        delete_file(storage_key)
        raise
    if commit:
        session.refresh(attachment)
    return attachment


def update_attachment(
    session: Session,
    attachment_uuid: UUID,
    data: AttachmentUpdate,
) -> Attachment:
    attachment = get_attachment(session, attachment_uuid)
    payload = data.model_dump(exclude_unset=True)
    payload.pop("uploaded_by_owner", None)
    if payload.get("owner_visible") is None:
        payload.pop("owner_visible", None)
    if "encounter_uuid" in payload and payload["encounter_uuid"] is not None:
        encounter = get_encounter(session, payload["encounter_uuid"])
        if encounter.patient_uuid != attachment.patient_uuid:
            raise _bad_request("Приём принадлежит другому пациенту")
    if "kind" in payload and payload["kind"] is not None:
        payload["kind"] = payload["kind"].value
    for key, value in payload.items():
        setattr(attachment, key, value)
    attachment.updated_at = utc_now()
    session.commit()
    session.refresh(attachment)
    return attachment


def _linked_patient(session: Session, owner: OwnerAccount, animal_id: UUID) -> Patient:
    registration = registration_for_owner(session, owner)
    code = session.get(JoinCode, owner.join_code_uuid)
    patient = None
    if registration.client_uuid is not None and code is not None:
        patient = session.scalar(
            select(Patient).where(
                Patient.uuid == animal_id,
                Patient.client_uuid == registration.client_uuid,
                workspace_filter(Patient, code),
            )
        )
    if patient is None:
        raise _not_found("Файл не найден")
    return patient


def list_owner_files(session: Session, owner: OwnerAccount, animal_id: UUID) -> list[Attachment]:
    patient = _linked_patient(session, owner, animal_id)
    stmt = (
        select(Attachment)
        .where(Attachment.patient_uuid == patient.uuid, Attachment.owner_visible.is_(True))
        .order_by(Attachment.created_at.desc(), Attachment.uuid.desc())
    )
    return list(session.scalars(stmt).all())


def get_owner_file(session: Session, owner: OwnerAccount, attachment_id: UUID) -> Attachment:
    registration = registration_for_owner(session, owner)
    code = session.get(JoinCode, owner.join_code_uuid)
    attachment = None
    if registration.client_uuid is not None and code is not None:
        attachment = session.scalar(
            select(Attachment)
            .join(Patient, Attachment.patient_uuid == Patient.uuid)
            .where(
                Attachment.uuid == attachment_id,
                Attachment.owner_visible.is_(True),
                Patient.client_uuid == registration.client_uuid,
                workspace_filter(Patient, code),
            )
        )
    if attachment is None:
        raise _not_found("Файл не найден")
    return attachment


def delete_attachment(session: Session, attachment_uuid: UUID) -> None:
    attachment = get_attachment(session, attachment_uuid)
    storage_key = attachment.storage_key
    session.delete(attachment)
    session.commit()
    delete_file(storage_key)
