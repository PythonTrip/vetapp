from datetime import datetime
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from vetdietderm_api.appointments.schemas import AppointmentRead
from vetdietderm_api.attachments.schemas import AttachmentRead
from vetdietderm_api.attachments.storage import MAX_ATTACHMENT_BYTES
from vetdietderm_api.encounters.schemas import EncounterRead
from vetdietderm_api.patients.schemas import ClientRead, PatientRead


pytestmark = pytest.mark.integration
PNG_BYTES = b"\x89PNG\r\n\x1a\nvetapp-integration-test"


def _body(response, expected_status: int):
    assert response.status_code == expected_status, response.text
    return response.json() if response.content else None


def _assert_timezone_aware(value: str) -> None:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    assert parsed.utcoffset() is not None


@pytest.mark.parametrize("prefix", ["", "/v1/staff"])
def test_client_and_gallery_validation_boundaries(api_client: TestClient, prefix: str) -> None:
    clients = f"{prefix}/clients"
    phone = "1" * 64
    client = _body(api_client.post(clients, json={"name": "QA", "phone": phone}), 201)
    _body(api_client.post(clients, json={"name": "QA", "phone": phone + "1"}), 422)
    client_url = f"{clients}/{client['uuid']}"
    _body(api_client.patch(client_url, json={"name": None}), 422)
    updated = _body(api_client.patch(client_url, json={"phone": "  "}), 200)
    assert updated["name"] == "QA" and updated["phone"] is None

    patient = _body(api_client.post(f"{prefix}/patients", json={
        "name": "QA", "species": "dog", "client_uuid": client["uuid"],
    }), 201)
    gallery = f"{prefix}/patients/{patient['uuid']}/attachments"
    files = {"file": ("test.png", PNG_BYTES, "image/png")}
    region = "a" * 128
    _body(api_client.post(gallery, files=files, data={"body_region": region + "a"}), 422)
    attachment = _body(api_client.post(gallery, files=files, data={"body_region": f" {region} "}), 201)
    url = f"{prefix}/attachments/{attachment['uuid']}"
    _body(api_client.patch(url, json={"kind": None}), 422)
    _body(api_client.patch(url, json={"body_region": region + "a"}), 422)
    updated = _body(api_client.patch(url, json={"caption": "updated"}), 200)
    assert updated["kind"] == attachment["kind"] and updated["body_region"] == region


def test_clinical_records_persist_across_requests_and_attachment_storage(
    api_client: TestClient,
) -> None:
    client = ClientRead.model_validate(
        _body(
            api_client.post(
                "/clients",
                json={
                    "name": "  Ирина Волкова  ",
                    "email": "irina@example.test",
                    "phone": "+7 900 000-00-01",
                },
            ),
            201,
        )
    )
    assert client.name == "Ирина Волкова"
    _assert_timezone_aware(client.created_at.isoformat())

    patient = PatientRead.model_validate(
        _body(
            api_client.post(
                "/patients",
                json={
                    "client_uuid": str(client.uuid),
                    "name": "Бруно",
                    "species": "dog",
                    "breed": "лабрадор",
                    "body_weight_kg": 31.25,
                    "life_stage": "adult",
                    "activity": "low",
                    "neutered": True,
                    "bcs": 6,
                    "allergies": "курица, пшеница",
                    "chronic_conditions": ["атопический дерматит"],
                    "feeding_notes": "  Исключающая диета  ",
                },
            ),
            201,
        )
    )
    assert patient.client_uuid == client.uuid
    assert patient.client.name == client.name
    assert patient.allergies == ["курица", "пшеница"]
    assert patient.feeding_notes == "Исключающая диета"

    persisted_patient = PatientRead.model_validate(
        _body(api_client.get(f"/patients/{patient.uuid}"), 200)
    )
    assert persisted_patient == patient
    patient_search = _body(api_client.get("/patients", params={"q": "Волкова"}), 200)
    assert [row["uuid"] for row in patient_search] == [str(patient.uuid)]

    encounter = EncounterRead.model_validate(
        _body(
            api_client.post(
                f"/patients/{patient.uuid}/encounters",
                json={
                    "specialty": "dermatology",
                    "type": "appointment",
                    "status": "in_progress",
                    "chief_complaint": "Зуд и эритема",
                    "anamnesis_data": {
                        "specialty": "dermatology",
                        "answers": {"seasonality": "круглый год"},
                        "free_text": "Обострение две недели",
                    },
                    "diagnoses": ["  Атопический дерматит  ", ""],
                    "prescriptions": [
                        {
                            "name": "Оклацитиниб",
                            "dosage": "0.5 мг/кг",
                            "frequency": "2 раза/сут",
                            "duration": "14 дней",
                            "instructions": "с кормом",
                        }
                    ],
                    "vas_score": 8,
                    "occurred_at": "2026-09-01T01:30:00Z",
                },
            ),
            201,
        )
    )
    assert encounter.patient_uuid == patient.uuid
    assert encounter.diagnoses == ["Атопический дерматит"]
    assert encounter.anamnesis_data["answers"]["seasonality"] == "круглый год"

    completed_encounter = EncounterRead.model_validate(
        _body(
            api_client.patch(
                f"/encounters/{encounter.uuid}",
                json={"status": "completed", "plan": "  Контроль через 14 дней  ", "vas_score": 4},
            ),
            200,
        )
    )
    assert completed_encounter.status == "completed"
    assert completed_encounter.plan == "Контроль через 14 дней"
    assert completed_encounter.vas_score == 4

    appointment = AppointmentRead.model_validate(
        _body(
            api_client.post(
                "/appointments",
                json={
                    "patient_uuid": str(patient.uuid),
                    "encounter_uuid": str(encounter.uuid),
                    "starts_at": "2026-09-01T01:30:00Z",
                    "duration_min": 45,
                    "visit_type": "secondary",
                    "status": "scheduled",
                    "notes": "Контроль терапии",
                },
            ),
            201,
        )
    )
    assert appointment.patient.uuid == patient.uuid
    assert appointment.encounter_uuid == encounter.uuid
    appointments = _body(
        api_client.get(
            "/appointments",
            params={
                "patientId": str(patient.uuid),
                "from": "2026-09-01T00:00:00Z",
                "to": "2026-09-02T00:00:00Z",
            },
        ),
        200,
    )
    assert [row["uuid"] for row in appointments] == [str(appointment.uuid)]

    other_client = _body(api_client.post("/clients", json={"name": "Другой владелец"}), 201)
    other_patient = _body(
        api_client.post(
            "/patients",
            json={
                "client_uuid": other_client["uuid"],
                "name": "Мия",
                "species": "cat",
            },
        ),
        201,
    )
    other_encounter = _body(
        api_client.post(
            f"/patients/{other_patient['uuid']}/encounters",
            json={"specialty": "general", "type": "note", "status": "draft"},
        ),
        201,
    )

    from vetdietderm_api.settings import get_settings

    attachment_dir = get_settings().ATTACHMENT_DIR
    mismatched = api_client.post(
        f"/patients/{patient.uuid}/attachments",
        data={"encounter_uuid": other_encounter["uuid"]},
        files={"file": ("lesion.png", PNG_BYTES, "image/png")},
    )
    assert mismatched.status_code == 400
    assert mismatched.json() == {"detail": "Приём принадлежит другому пациенту"}
    oversized = api_client.post(
        f"/patients/{patient.uuid}/attachments",
        files={"file": ("lesion.png", PNG_BYTES.ljust(MAX_ATTACHMENT_BYTES + 1), "image/png")},
    )
    assert oversized.status_code == 413
    assert oversized.json() == {"detail": "Файл больше 8 МБ"}
    assert not attachment_dir.exists() or list(attachment_dir.iterdir()) == []

    attachment = AttachmentRead.model_validate(
        _body(
            api_client.post(
                f"/patients/{patient.uuid}/attachments",
                data={
                    "kind": "lesion_photo",
                    "caption": "  Лапа до лечения  ",
                    "body_region": "передняя правая лапа",
                    "vas_score": "4",
                    "encounter_uuid": str(encounter.uuid),
                },
                files={"file": ("lesion.png", PNG_BYTES, "image/png")},
            ),
            201,
        )
    )
    assert attachment.patient_uuid == patient.uuid
    assert attachment.encounter_uuid == encounter.uuid
    assert attachment.caption == "Лапа до лечения"
    assert attachment.byte_size == len(PNG_BYTES)
    stored_files = list(attachment_dir.iterdir())
    assert len(stored_files) == 1
    assert stored_files[0].read_bytes() == PNG_BYTES

    download = api_client.get(f"/attachments/{attachment.uuid}/file")
    assert download.status_code == 200
    assert download.headers["content-type"] == "image/png"
    assert download.content == PNG_BYTES

    updated_attachment = AttachmentRead.model_validate(
        _body(
            api_client.patch(
                f"/attachments/{attachment.uuid}",
                json={"caption": "После 14 дней", "vas_score": 2},
            ),
            200,
        )
    )
    assert updated_attachment.caption == "После 14 дней"
    assert updated_attachment.vas_score == 2

    _body(api_client.delete(f"/attachments/{attachment.uuid}"), 204)
    assert list(attachment_dir.iterdir()) == []
    assert api_client.get(f"/attachments/{attachment.uuid}").status_code == 404

    _body(api_client.delete(f"/appointments/{appointment.uuid}"), 204)
    _body(api_client.delete(f"/encounters/{encounter.uuid}"), 204)
    assert api_client.get(f"/encounters/{encounter.uuid}").status_code == 404
    assert api_client.get(f"/appointments/{appointment.uuid}").status_code == 404

    invalid_uuid = api_client.get("/encounters/not-a-uuid")
    assert invalid_uuid.status_code == 422
    assert api_client.get(f"/patients/{uuid4()}").status_code == 404


@pytest.mark.parametrize("prefix", ["", "/v1/staff"])
def test_clinical_list_updates_distinguish_omission_empty_and_null(
    api_client: TestClient, prefix: str
) -> None:
    client = _body(api_client.post(f"{prefix}/clients", json={"name": "QA"}), 201)
    patient = _body(api_client.post(f"{prefix}/patients", json={
        "name": "QA", "species": "dog", "client_uuid": client["uuid"],
        "allergies": ["курица"], "chronic_conditions": ["дерматит"],
    }), 201)
    encounter = _body(api_client.post(f"{prefix}/patients/{patient['uuid']}/encounters", json={
        "diagnoses": ["Отит"], "prescriptions": [{"name": "Мазь"}],
    }), 201)

    for url, fields in (
        (f"{prefix}/patients/{patient['uuid']}", ("allergies", "chronic_conditions")),
        (f"{prefix}/encounters/{encounter['uuid']}", ("diagnoses", "prescriptions")),
    ):
        stored = _body(api_client.get(url), 200)
        omitted = _body(api_client.patch(url, json={}), 200)
        for field in fields:
            assert stored[field] and omitted[field] == stored[field]
            _body(api_client.patch(url, json={field: None}), 422)
            assert _body(api_client.get(url), 200)[field] == stored[field]
            assert _body(api_client.patch(url, json={field: []}), 200)[field] == []
            assert _body(api_client.get(url), 200)[field] == []
