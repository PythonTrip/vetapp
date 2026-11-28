from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from vetdietderm_api.db import get_engine
from vetdietderm_api.messaging.models import ClinicContact, ClinicConversation, ConversationMessage

pytestmark = pytest.mark.integration
CLINIC = UUID("00000000-0000-0000-0000-000000000002")
_NEXT_TELEGRAM = 8100


def _body(response, expected_status: int):
    assert response.status_code == expected_status, response.text
    return response.json() if response.content else None


def _seed(count: int, *, when: datetime | None = None, step: timedelta | None = timedelta(minutes=1)) -> tuple[UUID, list[UUID]]:
    global _NEXT_TELEGRAM
    _NEXT_TELEGRAM += 1
    telegram_id = _NEXT_TELEGRAM
    contact_id = uuid4()
    message_ids = [UUID(f"00000000-0000-4000-8000-{telegram_id:04d}{index + 1:08d}") for index in range(count)]
    base = when or datetime(2026, 11, 1, tzinfo=UTC)
    with Session(get_engine()) as db, db.begin():
        contact = ClinicContact(
            uuid=contact_id,
            clinic_id=CLINIC,
            telegram_user_id=telegram_id,
            telegram_chat_id=telegram_id,
            local_name="Анна",
        )
        db.add(contact)
        db.flush()
        conversation = ClinicConversation(clinic_id=CLINIC, contact_uuid=contact.uuid)
        db.add(conversation)
        db.flush()
        for index, message_id in enumerate(message_ids):
            occurred_at = base if step is None else base + step * index
            db.add(ConversationMessage(
                uuid=message_id,
                clinic_id=CLINIC,
                conversation_uuid=conversation.uuid,
                direction="inbound",
                channel="telegram",
                origin="telegram",
                occurred_at=occurred_at,
                body=f"m{index}",
                unsupported_attachment=False,
            ))
    return contact_id, message_ids


def test_message_page_windows_the_latest_messages_and_keeps_the_full_list(api_client: TestClient) -> None:
    contact_id, message_ids = _seed(55)
    latest = _body(api_client.get(f"/contacts/{contact_id}/messages/page"), 200)
    assert latest["has_earlier"] is True
    assert [row["body"] for row in latest["messages"]] == [f"m{index}" for index in range(5, 55)]
    assert [row["uuid"] for row in latest["messages"]] == [str(message_id) for message_id in message_ids[5:]]

    older = _body(api_client.get(
        f"/contacts/{contact_id}/messages/page",
        params={"before": latest["messages"][0]["uuid"], "limit": 50},
    ), 200)
    assert older["has_earlier"] is False
    assert [row["body"] for row in older["messages"]] == [f"m{index}" for index in range(5)]

    one = _body(api_client.get(f"/contacts/{contact_id}/messages/page", params={"limit": 1}), 200)
    assert one["messages"][0]["body"] == "m54"
    assert one["has_earlier"] is True

    versioned = _body(api_client.get(f"/v1/staff/contacts/{contact_id}/messages/page", params={"limit": 1}), 200)
    assert versioned["messages"][0]["uuid"] == one["messages"][0]["uuid"]

    full = _body(api_client.get(f"/contacts/{contact_id}/messages"), 200)
    assert [row["body"] for row in full] == [f"m{index}" for index in range(55)]
    assert api_client.get(f"/contacts/{contact_id}/messages/page", params={"limit": 0}).status_code == 422
    assert api_client.get(f"/contacts/{contact_id}/messages/page", params={"limit": 51}).status_code == 422


def test_message_page_is_strictly_older_and_hides_foreign_cursors(api_client: TestClient) -> None:
    contact_id, message_ids = _seed(3, when=datetime(2026, 11, 2, tzinfo=UTC), step=None)
    other_id, other_ids = _seed(1)
    page = _body(api_client.get(f"/contacts/{contact_id}/messages/page"), 200)
    assert page["has_earlier"] is False
    assert [row["uuid"] for row in page["messages"]] == [str(message_id) for message_id in message_ids]

    middle = _body(api_client.get(
        f"/contacts/{contact_id}/messages/page",
        params={"before": str(message_ids[1])},
    ), 200)
    assert [row["uuid"] for row in middle["messages"]] == [str(message_ids[0])]
    assert middle["has_earlier"] is False

    empty = _body(api_client.get(
        f"/contacts/{contact_id}/messages/page",
        params={"before": str(message_ids[0])},
    ), 200)
    assert empty == {"messages": [], "has_earlier": False}

    missing = _body(api_client.get(f"/contacts/{uuid4()}/messages/page"), 404)
    assert missing["detail"] == "Запись не найдена"
    foreign_cursor = _body(api_client.get(
        f"/contacts/{contact_id}/messages/page",
        params={"before": str(other_ids[0])},
    ), 404)
    assert foreign_cursor["detail"] == "Запись не найдена"
    assert other_id != contact_id
