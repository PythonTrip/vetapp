from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select

from tests.postgres_auth_stub import CLINIC_ID
from vetdietderm_api import auth
from vetdietderm_api.clock import utc_now
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.encounters.models import EncounterMessageLink
from vetdietderm_api.messaging.models import ClinicContact, ClinicConversation, ConversationMessage

pytestmark = pytest.mark.integration


def body(response, expected):
    assert response.status_code == expected, response.text
    return response.json()


def test_links_replace_only_associations_and_survive_contact_relink(api_app, staff_client, monkeypatch):
    with staff_client(api_app, "editor@example.test") as staff:
        owner = body(staff.post("/clients", json={"name": "Первый владелец"}), 201)["uuid"]
        other_owner = body(staff.post("/clients", json={"name": "Другой владелец"}), 201)["uuid"]
        patient, other_patient = [
            body(staff.post("/patients", json={"client_uuid": client, "name": "Рекс", "species": "dog"}), 201)["uuid"]
            for client in (owner, other_owner)
        ]
        clinical_text = {
            "chief_complaint": "Жалоба", "anamnesis": "Анамнез", "exam": "Осмотр",
            "plan": "План", "diagnoses": ["Диагноз"], "vas_score": 4,
        }
        first, second, foreign_patient = [
            body(staff.post(f"/patients/{tag}/encounters", json=clinical_text), 201)
            for tag in (patient, patient, other_patient)
        ]

        clinic = UUID(CLINIC_ID)
        contact_id, conversation_id = uuid4(), uuid4()
        tagged, another, untagged, mismatched = [uuid4() for _ in range(4)]
        with get_session_factory().begin() as db:
            db.add(ClinicContact(
                uuid=contact_id, clinic_id=clinic, client_uuid=UUID(owner),
                telegram_user_id=201, telegram_chat_id=201, local_name="Владелец",
            ))
            db.flush()
            db.add(ClinicConversation(uuid=conversation_id, clinic_id=clinic, contact_uuid=contact_id))
            db.flush()
            db.add_all(
                ConversationMessage(
                    uuid=message_id, clinic_id=clinic, conversation_uuid=conversation_id,
                    direction="inbound", channel="telegram", body="Сообщение владельца", occurred_at=utc_now(),
                    patient_uuid=UUID(tag) if tag else None,
                )
                for message_id, tag in [(tagged, patient), (another, patient), (untagged, None), (mismatched, other_patient)]
            )

        def replace(message_ids, *encounters):
            return staff.put("/encounter-message-links", json={
                "message_ids": [str(message_id) for message_id in message_ids],
                "encounter_ids": [encounter["uuid"] for encounter in encounters],
            })

        def persisted_pairs():
            with get_session_factory()() as db:
                return set(db.execute(select(EncounterMessageLink.message_uuid, EncounterMessageLink.encounter_uuid)))

        assert replace([tagged, another], first, second).status_code == 204
        assert replace([tagged, another], first, second).status_code == 204
        initial_pairs = {(mid, UUID(enc["uuid"])) for mid in (tagged, another) for enc in (first, second)}
        assert persisted_pairs() == initial_pairs

        for encounter in (first, second):
            path = f"/encounters/{encounter['uuid']}"
            assert body(staff.get(path), 200) == encounter
            links = body(staff.get(f"{path}/message-links"), 200)
            assert {row["uuid"] for row in links} == {str(tagged), str(another)}
            assert all(
                row["contact_uuid"] == str(contact_id)
                and row["body"] == "Сообщение владельца"
                and not row["has_attachment"]
                and row["attachment_kind"] is None
                and row["occurred_at"]
                for row in links
            )
        path = f"/contacts/{contact_id}/messages/page"
        messages = {row["uuid"]: row for row in body(staff.get(path), 200)["messages"]}
        assert messages[str(tagged)]["linked_encounter_count"] == 2
        assert messages[str(untagged)]["linked_encounter_count"] == 0
        assert replace([tagged], foreign_patient).status_code == 422
        assert replace([untagged], first).status_code == 422
        assert replace([tagged, mismatched], first).status_code == 422
        assert staff.patch(f"/messages/{tagged}", json={"patient_uuid": None}).status_code == 422
        assert persisted_pairs() == initial_pairs

        upstream = auth.upstream

        def viewer_upstream(method, path, *args, **kwargs):
            response = upstream(method, path, *args, **kwargs)
            if path == "/me":
                payload = response.json()
                payload["organization"]["org_role"] = "viewer"
                return httpx.Response(200, json=payload)
            return response

        with monkeypatch.context() as viewer:
            viewer.setattr(auth, "upstream", viewer_upstream)
            assert replace([tagged]).status_code == 403
            assert staff.post(f"/patients/{patient}/encounters", json={}).status_code == 403
            assert staff.get(f"/encounters/{first['uuid']}/message-links").status_code == 200
        assert persisted_pairs() == initial_pairs

        body(staff.put(f"/contacts/{contact_id}/client", json={"client_uuid": other_owner}), 200)
        assert persisted_pairs() == initial_pairs
        after_relink = {row["uuid"]: row for row in body(staff.get(path), 200)["messages"]}
        assert after_relink[str(tagged)]["patient_current"] is False
        assert set(body(staff.get("/encounter-message-links", params={"message_ids": str(tagged)}), 200)[str(tagged)]) == {
            first["uuid"], second["uuid"],
        }
        assert replace([tagged], first).status_code == 204
        assert persisted_pairs() == initial_pairs - {(tagged, UUID(second["uuid"]))}
        assert staff.delete(f"/encounters/{first['uuid']}").status_code == 204
        assert persisted_pairs() == {(another, UUID(second["uuid"]))}
        assert body(staff.get(f"/encounters/{second['uuid']}"), 200) == second

        complaint = body(staff.post(f"/patients/{patient}/encounters", json={
            "specialty": "general", "type": "appointment", "status": "draft", "chief_complaint": "Уточнённая жалоба",
        }), 201)
        assert complaint["chief_complaint"] == "Уточнённая жалоба"
        assert body(staff.get(f"/encounters/{complaint['uuid']}/message-links"), 200) == []
        assert persisted_pairs() == {(another, UUID(second["uuid"]))}


def test_booking_keeps_request_messages_and_encounter_context(api_app, staff_client):
    with staff_client(api_app, "editor@example.test") as staff:
        owner = body(staff.post("/clients", json={"name": "Анна"}), 201)["uuid"]
        patient, other = [
            body(staff.post("/patients", json={"client_uuid": owner, "name": name, "species": "dog"}), 201)["uuid"]
            for name in ("Рекс", "Бим")
        ]
        clinic = UUID(CLINIC_ID)
        contact, conversation = uuid4(), uuid4()
        ids = [str(uuid4()) for _ in range(3)]
        with get_session_factory().begin() as db:
            db.add(ClinicContact(uuid=contact, clinic_id=clinic, client_uuid=UUID(owner),
                telegram_user_id=203, telegram_chat_id=203, local_name="Анна"))
            db.flush()
            db.add(ClinicConversation(uuid=conversation, clinic_id=clinic, contact_uuid=contact,
                request_started_at=utc_now()))
            db.flush()
            for mid, tag in zip(ids, [patient, None, other], strict=True):
                db.add(ConversationMessage(uuid=UUID(mid), clinic_id=clinic, conversation_uuid=conversation,
                    direction="inbound", channel="telegram", body="Жалоба", occurred_at=utc_now(),
                    patient_uuid=UUID(tag) if tag else None))
        data = {"patient_uuid": patient, "source_message_ids": ids[:2],
                "notes": "Повторный осмотр", "starts_at": utc_now().isoformat()}
        assert staff.post("/appointments", json={**data, "source_message_ids": ids}).status_code == 422
        booking = body(staff.post("/appointments", json=data), 201)
        assert staff.post("/appointments", json=data).status_code == 409
        path = "/appointments/" + booking["uuid"]
        saved = body(staff.get(path), 200)
        assert saved["source_contact_uuid"] == str(contact) and saved["request_started_at"]
        assert set(saved["source_message_ids"]) == set(ids[:2])
        assert staff.patch(path, json={"patient_uuid": other}).status_code == 422
        messages = body(staff.get(f"/contacts/{contact}/messages/page"), 200)["messages"]
        assert {m["uuid"] for m in messages if m["appointment_uuid"] == booking["uuid"]} == set(ids[:2])
        encounter = body(staff.post(f"/patients/{patient}/encounters", json={}), 201)["uuid"]
        for _ in range(2):
            body(staff.patch(path, json={"encounter_uuid": encounter}), 200)
        linked = body(staff.get(f"/encounters/{encounter}/message-links"), 200)
        assert {m["uuid"] for m in linked} == set(ids[:2])
        assert staff.delete(path).status_code == 204
        messages = body(staff.get(f"/contacts/{contact}/messages/page"), 200)["messages"]
        assert all(not m["appointment_uuid"] for m in messages)


def test_open_work_and_owner_recommendations(api_app, staff_client):
    with staff_client(api_app, "editor@example.test") as staff:
        owner = body(staff.post("/clients", json={"name": "Анна"}), 201)["uuid"]
        patient = body(staff.post("/patients", json={
            "client_uuid": owner, "name": "Бим", "species": "dog",
        }), 201)["uuid"]
        path = f"/patients/{patient}/encounters"
        draft = body(staff.post(path, json={"chief_complaint": "Осмотр"}), 201)
        completed = body(staff.post(path, json={
            "status": "completed", "plan": "Внутренний план", "recommendations": "Вести дневник",
            "follow_up_on": "2026-12-13", "follow_up_task": "Проверить дневник",
        }), 201)

        def work(day):
            return {row["uuid"]: row for row in body(staff.get(f"/encounters?through={day}"), 200)}

        assert set(work("2026-12-12")) == {draft["uuid"]}
        due = work("2026-12-13")[completed["uuid"]]
        assert due["patient_name"] == "Бим" and due["follow_up_task"] == "Проверить дневник"
        assert "plan" not in due and completed["uuid"] in work("2026-12-14")
        visit = "/encounters/" + completed["uuid"]
        saved = body(staff.patch(visit, json={"follow_up_done": True}), 200)
        assert saved["recommendations"] == "Вести дневник"
        assert set(work("2026-12-14")) == {draft["uuid"]}
        preview = body(staff.post(visit + "/visit-summary/preview", json={"sections": ["recommendations"]}), 201)
        from vetdietderm_api.encounters.models import VisitSummaryArtifact
        with get_session_factory()() as db:
            artifact = db.get_one(VisitSummaryArtifact, UUID(preview["uuid"]))
            assert artifact.sections == {"recommendations": "Вести дневник"}
