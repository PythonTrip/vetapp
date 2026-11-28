from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from vetdietderm_api.db import get_engine
from vetdietderm_api.messaging.models import ClinicContact, ClinicConversation, ConversationMessage
from vetdietderm_api.patients.models import Client, Patient

pytestmark = pytest.mark.integration
CLINIC = UUID("00000000-0000-0000-0000-000000000002")


def _body(response, expected_status: int):
    assert response.status_code == expected_status, response.text
    return response.json() if response.content else None


def _contact(
    db: Session,
    telegram_id: int,
    local_name: str,
    *,
    created_at: datetime,
    profile_name: str | None = None,
    username: str | None = None,
    client_uuid: UUID | None = None,
    clinic_id: UUID = CLINIC,
) -> tuple[ClinicContact, ClinicConversation]:
    contact = ClinicContact(
        clinic_id=clinic_id,
        telegram_user_id=telegram_id,
        telegram_chat_id=telegram_id,
        profile_name=profile_name,
        username=username,
        local_name=local_name,
        client_uuid=client_uuid,
    )
    db.add(contact)
    db.flush()
    conversation = ClinicConversation(
        clinic_id=clinic_id, contact_uuid=contact.uuid, created_at=created_at,
    )
    db.add(conversation)
    db.flush()
    return contact, conversation


def _message(
    db: Session,
    conversation: ClinicConversation,
    message_id: UUID,
    occurred_at: datetime,
    *,
    body: str | None,
    content_type: str | None = None,
    stored: bool = False,
    unsupported: bool = False,
) -> None:
    db.add(ConversationMessage(
        uuid=message_id,
        clinic_id=conversation.clinic_id,
        conversation_uuid=conversation.uuid,
        direction="inbound",
        channel="telegram",
        origin="telegram",
        occurred_at=occurred_at,
        body=body,
        attachment_storage_key=f"stored/{message_id}" if stored else None,
        attachment_content_type=content_type,
        unsupported_attachment=unsupported,
    ))


def test_inbox_lists_newest_message_first_with_previews_and_unread_counts(api_client: TestClient) -> None:
    same_time = datetime(2026, 11, 21, 10, tzinfo=UTC)
    high_id = UUID("00000000-0000-4000-8000-000000000020")
    low_id = UUID("00000000-0000-4000-8000-000000000010")
    with Session(get_engine()) as db, db.begin():
        client = Client(tenant_id=CLINIC, name="Клиент Анны")
        other = Client(tenant_id=CLINIC, name="Другой клиент")
        db.add_all([client, other])
        db.flush()
        db.add_all([
            Patient(tenant_id=CLINIC, client_uuid=client.uuid, name="Мурка", species="cat"),
            Patient(tenant_id=CLINIC, client_uuid=client.uuid, name="Барсик", species="cat"),
            Patient(tenant_id=CLINIC, client_uuid=other.uuid, name="Яша", species="dog"),
        ])
        text_contact, text_conversation = _contact(
            db, 9201, "Анна", created_at=datetime(2026, 11, 1, tzinfo=UTC),
            profile_name="Анна Профиль", username="anna_pet", client_uuid=client.uuid,
        )
        _message(
            db, text_conversation, UUID("00000000-0000-4000-8000-000000000001"),
            datetime(2026, 11, 19, 9, tzinfo=UTC), body="старое",
        )
        _message(
            db, text_conversation, low_id, same_time, body="есть\nтекст",
            content_type="image/png", stored=True,
        )
        image_contact, image_conversation = _contact(
            db, 9202, "Борис", created_at=datetime(2026, 11, 2, tzinfo=UTC),
            profile_name="Борис Тг", username="boris",
        )
        _message(
            db, image_conversation, high_id, same_time, body=" \n ",
            content_type="image/jpeg", stored=True,
        )
        pdf_contact, pdf_conversation = _contact(
            db, 9203, "Вера", created_at=datetime(2026, 11, 3, tzinfo=UTC),
        )
        pdf_message = UUID("00000000-0000-4000-8000-000000000030")
        _message(
            db, pdf_conversation, pdf_message, datetime(2026, 11, 22, 8, tzinfo=UTC),
            body="", content_type="application/pdf", stored=True,
        )
        missing_contact, missing_conversation = _contact(
            db, 9204, "Глеб", created_at=datetime(2026, 11, 4, tzinfo=UTC),
        )
        _message(
            db, missing_conversation, UUID("00000000-0000-4000-8000-000000000040"),
            datetime(2026, 11, 18, 8, tzinfo=UTC), body=None, unsupported=True,
        )
        blank_contact, blank_conversation = _contact(
            db, 9205, "Дина", created_at=datetime(2026, 11, 5, tzinfo=UTC),
        )
        _message(
            db, blank_conversation, UUID("00000000-0000-4000-8000-000000000050"),
            datetime(2026, 11, 17, 8, tzinfo=UTC), body=None, content_type="text/plain", stored=True,
        )
        quiet_contact, _quiet = _contact(
            db, 9206, "Ева", created_at=datetime(2026, 11, 10, tzinfo=UTC),
        )
        older_quiet, _older = _contact(
            db, 9207, "Жанна", created_at=datetime(2026, 11, 1, 8, tzinfo=UTC),
        )
        foreign_contact, foreign_conversation = _contact(
            db, 9208, "Чужая", created_at=datetime(2026, 11, 28, tzinfo=UTC), clinic_id=uuid4(),
        )
        _message(
            db, foreign_conversation, UUID("00000000-0000-4000-8000-000000000099"),
            datetime(2026, 11, 28, 12, tzinfo=UTC), body="чужое",
        )
        text_id = str(text_contact.uuid)
        image_id = str(image_contact.uuid)
        pdf_id = str(pdf_contact.uuid)
        missing_id = str(missing_contact.uuid)
        blank_id = str(blank_contact.uuid)
        quiet_id = str(quiet_contact.uuid)
        older_quiet_id = str(older_quiet.uuid)
        foreign_id = str(foreign_contact.uuid)

    listed = _body(api_client.get("/inbox/conversations"), 200)
    assert [row["contact_uuid"] for row in listed] == [
        pdf_id, image_id, text_id, missing_id, blank_id, quiet_id, older_quiet_id,
    ]
    assert foreign_id not in {row["contact_uuid"] for row in listed}
    by_contact = {row["contact_uuid"]: row for row in listed}

    text_row = by_contact[text_id]
    assert text_row["preview"] == "есть текст"
    assert text_row["client_name"] == "Клиент Анны"
    assert text_row["patient_names"] == ["Барсик", "Мурка"]
    assert text_row["profile_name"] == "Анна Профиль"
    assert text_row["username"] == "anna_pet"
    assert text_row["unread"] is True
    assert datetime.fromisoformat(text_row["latest_at"]) == same_time

    assert by_contact[image_id]["preview"] == "Изображение"
    assert by_contact[image_id]["client_uuid"] is None
    assert by_contact[image_id]["client_name"] is None
    assert by_contact[image_id]["patient_names"] == []
    assert by_contact[pdf_id]["preview"] == "PDF"
    assert by_contact[missing_id]["preview"] == "Файл не сохранён"
    assert by_contact[blank_id]["preview"] == "Сообщение без текста"
    assert by_contact[quiet_id]["preview"] is None
    assert by_contact[quiet_id]["latest_at"] is None
    assert by_contact[quiet_id]["unread"] is False

    count = _body(api_client.get("/inbox/unread-count"), 200)
    assert count == {"count": 5}
    versioned = _body(api_client.get("/v1/staff/inbox/conversations"), 200)
    assert [row["conversation_uuid"] for row in versioned] == [row["conversation_uuid"] for row in listed]
    assert _body(api_client.get("/v1/staff/inbox/unread-count"), 200) == {"count": 5}

    marked = api_client.post(f"/contacts/{pdf_id}/read", json={"through_message_uuid": str(pdf_message)})
    assert marked.status_code == 200, marked.text
    refreshed = _body(api_client.get("/inbox/conversations"), 200)
    refreshed_pdf = next(row for row in refreshed if row["contact_uuid"] == pdf_id)
    assert refreshed_pdf["unread"] is False
    assert _body(api_client.get("/inbox/unread-count"), 200) == {"count": 4}
    assert next(row for row in refreshed if row["contact_uuid"] == text_id)["unread"] is True
