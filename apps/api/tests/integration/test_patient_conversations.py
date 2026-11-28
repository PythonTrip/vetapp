from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from vetdietderm_api.db import get_engine
from vetdietderm_api.messaging.models import ClinicContact, ClinicConversation, ConversationMessage
from vetdietderm_api.patients.models import Client, Patient

pytestmark = pytest.mark.integration
CLINIC = UUID("00000000-0000-0000-0000-000000000002")
ANNA_LOW = UUID("00000000-0000-4000-8000-000000000010")
ANNA_HIGH = UUID("00000000-0000-4000-8000-000000000020")
BORIS = UUID("00000000-0000-4000-8000-000000000030")
VERA = UUID("00000000-0000-4000-8000-000000000040")


def _body(response, expected_status: int):
    assert response.status_code == expected_status, response.text
    return response.json() if response.content else None


def _counts() -> dict[str, int]:
    with Session(get_engine()) as db:
        return {
            "contacts": db.scalar(select(func.count()).select_from(ClinicContact)) or 0,
            "clients": db.scalar(select(func.count()).select_from(Client)) or 0,
            "patients": db.scalar(select(func.count()).select_from(Patient)) or 0,
        }


def _contact(
    db: Session,
    contact_id: UUID,
    telegram_id: int,
    local_name: str,
    client_uuid: UUID,
) -> ClinicConversation:
    contact = ClinicContact(
        uuid=contact_id,
        clinic_id=CLINIC,
        telegram_user_id=telegram_id,
        telegram_chat_id=telegram_id,
        local_name=local_name,
        client_uuid=client_uuid,
    )
    db.add(contact)
    db.flush()
    conversation = ClinicConversation(clinic_id=CLINIC, contact_uuid=contact.uuid)
    db.add(conversation)
    db.flush()
    return conversation


def _message(db: Session, conversation: ClinicConversation, patient_uuid: UUID) -> None:
    db.add(ConversationMessage(
        clinic_id=conversation.clinic_id,
        conversation_uuid=conversation.uuid,
        direction="inbound",
        channel="telegram",
        origin="telegram",
        occurred_at=datetime(2026, 11, 20, tzinfo=UTC),
        body="о пациенте",
        patient_uuid=patient_uuid,
    ))


def test_patient_conversations_mark_only_the_current_client_tag(api_client: TestClient) -> None:
    foreign_clinic = uuid4()
    with Session(get_engine()) as db, db.begin():
        owner = Client(tenant_id=CLINIC, name="Владелец")
        other = Client(tenant_id=CLINIC, name="Другой")
        quiet_client = Client(tenant_id=CLINIC, name="Без контакта")
        foreign_client = Client(tenant_id=foreign_clinic, name="Чужая клиника")
        db.add_all([owner, other, quiet_client, foreign_client])
        db.flush()
        bonnie = Patient(tenant_id=CLINIC, client_uuid=owner.uuid, name="Бонни", species="cat")
        moved = Patient(tenant_id=CLINIC, client_uuid=owner.uuid, name="Рекс", species="dog")
        quiet = Patient(tenant_id=CLINIC, client_uuid=quiet_client.uuid, name="Тихий", species="cat")
        foreign = Patient(tenant_id=foreign_clinic, client_uuid=foreign_client.uuid, name="Чужой", species="cat")
        db.add_all([bonnie, moved, quiet, foreign])
        db.flush()
        current = _contact(db, ANNA_LOW, 9301, "Анна", owner.uuid)
        same_name = _contact(db, ANNA_HIGH, 9302, "Анна", owner.uuid)
        historical_other = _contact(db, BORIS, 9303, "Борис", owner.uuid)
        historical_bonnie = _contact(db, VERA, 9304, "Вера", other.uuid)
        _message(db, current, bonnie.uuid)
        _message(db, historical_other, moved.uuid)
        _message(db, historical_bonnie, bonnie.uuid)
        moved.client_uuid = other.uuid
        bonnie_id = str(bonnie.uuid)
        quiet_id = str(quiet.uuid)
        foreign_id = str(foreign.uuid)
        current_conversation = str(current.uuid)
        same_name_conversation = str(same_name.uuid)
        historical_other_conversation = str(historical_other.uuid)

    before = _counts()
    listed = _body(api_client.get(f"/patients/{bonnie_id}/conversations"), 200)
    assert [row["contact_uuid"] for row in listed] == [str(ANNA_LOW), str(ANNA_HIGH), str(BORIS)]
    assert str(VERA) not in {row["contact_uuid"] for row in listed}
    by_contact = {row["contact_uuid"]: row for row in listed}
    assert by_contact[str(ANNA_LOW)] == {
        "contact_uuid": str(ANNA_LOW),
        "conversation_uuid": current_conversation,
        "local_name": "Анна",
        "has_current_patient_tag": True,
    }
    assert by_contact[str(ANNA_HIGH)]["conversation_uuid"] == same_name_conversation
    assert by_contact[str(ANNA_HIGH)]["has_current_patient_tag"] is False
    assert by_contact[str(BORIS)]["conversation_uuid"] == historical_other_conversation
    assert by_contact[str(BORIS)]["has_current_patient_tag"] is False

    assert _body(api_client.get(f"/patients/{quiet_id}/conversations"), 200) == []
    missing = api_client.get(f"/patients/{uuid4()}/conversations")
    assert missing.status_code == 404
    assert missing.json() == {"detail": "Запись не найдена"}
    foreign_response = api_client.get(f"/patients/{foreign_id}/conversations")
    assert foreign_response.status_code == 404
    assert foreign_response.json() == {"detail": "Запись не найдена"}

    versioned = _body(api_client.get(f"/v1/staff/patients/{bonnie_id}/conversations"), 200)
    assert versioned == listed
    assert _counts() == before
