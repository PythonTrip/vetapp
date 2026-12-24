import hashlib
import json
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import or_, select, text
from sqlalchemy.orm import Session, joinedload

from vetdietderm_api.patients.models import Client, Patient, utc_now
from vetdietderm_api.patients.schemas import (
    ClientCreate,
    ClientUpdate,
    PatientCreate,
    PatientUpdate,
    PatientWithClientCreate,
    PatientWithClientUpdate,
)

LIST_CAP = 50
CLIENT_LIST_CAP = 200


def _ilike_pattern(query: str) -> str:
    escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _not_found(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=detail)


def get_client(session: Session, client_uuid: UUID) -> Client:
    client = session.get(Client, client_uuid)
    if client is None:
        raise _not_found("Клиент не найден")
    return client


def search_clients(session: Session, query: str) -> list[Client]:
    stmt = select(Client)
    needle = query.strip()
    if needle:
        pattern = _ilike_pattern(needle)
        stmt = stmt.where(
            or_(
                Client.name.ilike(pattern, escape="\\"),
                Client.email.ilike(pattern, escape="\\"),
                Client.phone.ilike(pattern, escape="\\"),
            )
        )
    stmt = stmt.order_by(Client.updated_at.desc()).limit(LIST_CAP)
    return list(session.scalars(stmt).all())


def create_client(session: Session, data: ClientCreate, *, commit: bool = True) -> Client:
    client = Client(**data.model_dump())
    session.add(client)
    if commit:
        session.commit()
        session.refresh(client)
    else:
        session.flush()
    return client


def update_client(session: Session, client_uuid: UUID, data: ClientUpdate) -> Client:
    client = get_client(session, client_uuid)
    for key, value in data.model_dump(exclude_unset=True).items():
        setattr(client, key, value)
    client.updated_at = utc_now()
    session.commit()
    session.refresh(client)
    return client


def _patient_stmt():
    return select(Patient).options(joinedload(Patient.client))


def get_patient(session: Session, patient_uuid: UUID) -> Patient:
    patient = session.scalars(_patient_stmt().where(Patient.uuid == patient_uuid)).unique().one_or_none()
    if patient is None:
        raise _not_found("Пациент не найден")
    return patient


def list_client_patients(session: Session, client_uuid: UUID, clinic_id: UUID) -> list[Patient]:
    stmt = (
        _patient_stmt()
        .where(Patient.client_uuid == client_uuid, Patient.tenant_id == clinic_id)
        .order_by(Patient.name, Patient.uuid)
        .limit(CLIENT_LIST_CAP)
    )
    return list(session.scalars(stmt).unique().all())


def search_patients(session: Session, query: str) -> list[Patient]:
    stmt = _patient_stmt().join(Patient.client)
    needle = query.strip()
    if needle:
        pattern = _ilike_pattern(needle)
        stmt = stmt.where(
            or_(
                Patient.name.ilike(pattern, escape="\\"),
                Client.name.ilike(pattern, escape="\\"),
            )
        )
    stmt = stmt.order_by(Patient.updated_at.desc()).limit(LIST_CAP)
    return list(session.scalars(stmt).unique().all())


def create_patient(session: Session, data: PatientCreate) -> Patient:
    client = get_client(session, data.client_uuid)
    patient = Patient(**data.model_dump())
    patient.client = client
    session.add(patient)
    session.commit()
    return patient


def update_patient(session: Session, patient_uuid: UUID, data: PatientUpdate) -> Patient:
    patient = get_patient(session, patient_uuid)
    payload = data.model_dump(exclude_unset=True)
    if "client_uuid" in payload:
        patient.client = get_client(session, payload["client_uuid"])
    for key, value in payload.items():
        setattr(patient, key, value)
    patient.updated_at = utc_now()
    session.commit()
    return patient


def create_patient_with_client(
    session: Session, data: PatientWithClientCreate, key: UUID, clinic_id: UUID,
) -> tuple[Patient, bool]:
    """Create the owner and the patient in one transaction.

    Returns the pair and whether it was created now. A repeated key returns the
    stored pair; the same key with other data is rejected.
    """
    digest = hashlib.sha256(json.dumps(data.model_dump(mode="json"), sort_keys=True).encode()).hexdigest()
    if session.get_bind().dialect.name == "postgresql":
        # A concurrent request with the same key waits here and then finds the committed row.
        session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                        {"key": f"vetapp:patient-create:{clinic_id}:{key}"})
    existing = session.scalars(_patient_stmt().where(
        Patient.tenant_id == clinic_id, Patient.creation_key == key,
    )).unique().one_or_none()
    if existing is not None:
        if existing.creation_hash != digest:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "Пациент уже сохранён с прежними данными. Найдите его в списке и отредактируйте.",
            )
        return existing, False
    client = create_client(session, data.client, commit=False)
    patient = Patient(**data.patient.model_dump(), client_uuid=client.uuid, creation_key=key, creation_hash=digest)
    patient.client = client
    session.add(patient)
    session.commit()
    return patient, True


def update_patient_with_client(session: Session, patient_uuid: UUID, data: PatientWithClientUpdate) -> Patient:
    """Change the patient and the current owner's contacts in one transaction."""
    changes = data.patient.model_dump(exclude_unset=True)
    for field in ("client_uuid", "name", "species", "breed", "neutered", "pregnant", "lactating"):
        if field in changes and changes[field] is None:
            raise HTTPException(422, "Обязательное поле не может быть пустым")
    if changes.pop("client_uuid", data.client_uuid) != data.client_uuid:
        raise HTTPException(422, "Смена владельца выполняется отдельно от изменения его контактов")
    patient = session.scalar(select(Patient).where(Patient.uuid == patient_uuid).with_for_update())
    if patient is None:
        raise _not_found("Пациент не найден")
    client = session.scalar(select(Client).where(Client.uuid == data.client_uuid).with_for_update())
    if client is None:
        raise _not_found("Клиент не найден")
    if patient.client_uuid != client.uuid:
        raise HTTPException(status.HTTP_409_CONFLICT, "Владелец пациента изменился. Обновите карточку.")
    now = utc_now()
    for row, values in ((client, data.client.model_dump(exclude_unset=True)), (patient, changes)):
        for key, value in values.items():
            setattr(row, key, value)
        row.updated_at = now
    patient.client = client
    session.commit()
    return patient
