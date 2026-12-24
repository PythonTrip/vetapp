from datetime import date
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from vetdietderm_api.encounters.models import Encounter, EncounterMessageLink, utc_now
from vetdietderm_api.encounters.schemas import EncounterMessageRead, EncounterMessageLinksWrite, EncounterUpdate, EncounterWrite
from vetdietderm_api.messaging.models import ClinicContact, ConversationMessage
from vetdietderm_api.messaging.repository import clinic_messages
from vetdietderm_api.patients.models import Patient
from vetdietderm_api.patients.repository import get_patient


def _not_found(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=detail)


def list_open_work(session: Session, through: date):
    due = and_(Encounter.follow_up_on <= through, Encounter.follow_up_done.is_(False))
    return session.execute(
        select(Encounter.uuid, Encounter.patient_uuid, Patient.name.label("patient_name"),
               Encounter.status, Encounter.occurred_at, Encounter.chief_complaint,
               Encounter.follow_up_on, Encounter.follow_up_task, Encounter.follow_up_done)
        .join(Encounter.patient)
        .where(or_(Encounter.status != "completed", due))
        .order_by(Encounter.occurred_at.desc(), Encounter.uuid)
    ).mappings().all()


def list_encounters(session: Session, patient_uuid: UUID) -> list[Encounter]:
    get_patient(session, patient_uuid)
    stmt = (
        select(Encounter)
        .where(Encounter.patient_uuid == patient_uuid)
        .order_by(Encounter.occurred_at.desc(), Encounter.created_at.desc())
    )
    return list(session.scalars(stmt).all())


def get_encounter(session: Session, encounter_uuid: UUID) -> Encounter:
    encounter = session.get(Encounter, encounter_uuid)
    if encounter is None:
        raise _not_found("Приём не найден")
    return encounter


def create_encounter(
    session: Session, patient_uuid: UUID, data: EncounterWrite, *, commit: bool = True,
) -> Encounter:
    get_patient(session, patient_uuid)
    payload = data.model_dump()
    occurred_at = payload.pop("occurred_at") or utc_now()
    anamnesis_data = payload.pop("anamnesis_data")
    prescriptions = payload.pop("prescriptions")
    encounter = Encounter(
        patient_uuid=patient_uuid,
        occurred_at=occurred_at,
        anamnesis_data=anamnesis_data,
        prescriptions=prescriptions,
        **payload,
    )
    session.add(encounter)
    if commit:
        session.commit()
        session.refresh(encounter)
    else:
        session.flush()
    return encounter


def update_encounter(session: Session, encounter_uuid: UUID, data: EncounterUpdate) -> Encounter:
    encounter = get_encounter(session, encounter_uuid)
    payload = data.model_dump(exclude_unset=True)
    if "anamnesis_data" in payload and payload["anamnesis_data"] is not None:
        payload["anamnesis_data"] = payload["anamnesis_data"]
    if "prescriptions" in payload and payload["prescriptions"] is not None:
        payload["prescriptions"] = payload["prescriptions"]
    for key, value in payload.items():
        setattr(encounter, key, value)
    encounter.updated_at = utc_now()
    session.commit()
    session.refresh(encounter)
    return encounter


def delete_encounter(session: Session, encounter_uuid: UUID) -> None:
    encounter = get_encounter(session, encounter_uuid)
    session.delete(encounter)
    session.commit()


def list_linked_messages(session: Session, clinic_id: UUID, encounter_id: UUID) -> list[EncounterMessageRead]:
    if session.scalar(select(Encounter.uuid).where(
        Encounter.uuid == encounter_id, Encounter.tenant_id == clinic_id,
    )) is None:
        raise _not_found("Приём не найден")
    rows = session.execute(
        clinic_messages(clinic_id)
        .add_columns(ClinicContact.uuid)
        .join(EncounterMessageLink, EncounterMessageLink.message_uuid == ConversationMessage.uuid)
        .where(EncounterMessageLink.clinic_id == clinic_id, EncounterMessageLink.encounter_uuid == encounter_id)
        .order_by(ConversationMessage.occurred_at, ConversationMessage.uuid)
    )
    return [
        EncounterMessageRead(
            uuid=message.uuid,
            contact_uuid=contact_id,
            body="Сообщение удалено" if message.deleted_at else message.body,
            has_attachment=message.has_attachment,
            attachment_kind=message.attachment_kind,
            occurred_at=message.occurred_at,
        )
        for message, contact_id in rows
    ]


def _link_rows(session: Session, clinic_id: UUID, message_ids: set[UUID]) -> list[EncounterMessageLink]:
    return list(session.scalars(select(EncounterMessageLink).where(
        EncounterMessageLink.clinic_id == clinic_id, EncounterMessageLink.message_uuid.in_(message_ids),
    )))


def _shared_message_patient(
    session: Session, clinic_id: UUID, message_ids: set[UUID], *, lock: bool = False,
) -> UUID:
    statement = clinic_messages(clinic_id).with_only_columns(
        ConversationMessage.uuid, ConversationMessage.patient_uuid,
    ).where(ConversationMessage.uuid.in_(message_ids)).order_by(ConversationMessage.uuid)
    if lock:
        statement = statement.with_for_update(of=ConversationMessage)
    messages = session.execute(statement).all()
    if len(messages) != len(message_ids):
        raise _not_found("Сообщение не найдено")
    patient_id = messages[0].patient_uuid
    if patient_id is None or any(message.patient_uuid is None for message in messages):
        raise HTTPException(422, "У каждого сообщения должна быть метка пациента")
    if any(message.patient_uuid != patient_id for message in messages):
        raise HTTPException(422, "Выберите сообщения с меткой одного пациента")
    return patient_id


def list_message_links(session: Session, clinic_id: UUID, message_ids: set[UUID]) -> dict[UUID, list[UUID]]:
    _shared_message_patient(session, clinic_id, message_ids)
    links: dict[UUID, list[UUID]] = {message_id: [] for message_id in message_ids}
    for row in _link_rows(session, clinic_id, message_ids):
        links[row.message_uuid].append(row.encounter_uuid)
    return links


def replace_message_links(session: Session, clinic_id: UUID, payload: EncounterMessageLinksWrite) -> None:
    message_ids = set(payload.message_ids)
    encounter_ids = set(payload.encounter_ids)
    patient_id = _shared_message_patient(session, clinic_id, message_ids, lock=True)
    if encounter_ids:
        allowed_ids = set(session.scalars(
            select(Encounter.uuid).where(
                Encounter.uuid.in_(encounter_ids),
                Encounter.tenant_id == clinic_id,
                Encounter.patient_uuid == patient_id,
            ).order_by(Encounter.uuid).with_for_update(read=True, key_share=True)
        ))
        if allowed_ids != encounter_ids:
            raise HTTPException(422, "Выберите приёмы пациента с метки сообщения")

    existing = set()
    for row in _link_rows(session, clinic_id, message_ids):
        if row.encounter_uuid in encounter_ids:
            existing.add((row.message_uuid, row.encounter_uuid))
        else:
            session.delete(row)
    session.add_all(
        EncounterMessageLink(clinic_id=clinic_id, message_uuid=message_id, encounter_uuid=encounter_id)
        for message_id in message_ids
        for encounter_id in encounter_ids
        if (message_id, encounter_id) not in existing
    )
    session.commit()
