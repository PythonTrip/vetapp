from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from vetdietderm_api.db import get_engine
from vetdietderm_api.patients.models import Client, Patient

pytestmark = pytest.mark.integration


def _body(response, expected_status: int):
    assert response.status_code == expected_status, response.text
    return response.json() if response.content else None


def _patient(client_id: UUID, clinic_id: UUID, name: str) -> Patient:
    return Patient(
        client_uuid=client_id,
        tenant_id=clinic_id,
        name=name,
        species="dog",
        breed="",
        sex="unspecified",
        neutered=False,
        pregnant=False,
        lactating=False,
        allergies=[],
        chronic_conditions=[],
    )


def test_client_uuid_filters_the_current_clinic_and_keeps_name_search(api_client: TestClient) -> None:
    owner = _body(api_client.post("/clients", json={"name": "Владелец"}), 201)
    other = _body(api_client.post("/clients", json={"name": "Другой"}), 201)
    owner_id = UUID(owner["uuid"])
    other_id = UUID(other["uuid"])
    with Session(get_engine()) as db, db.begin():
        stored = db.get(Client, owner_id)
        assert stored is not None and stored.tenant_id is not None
        clinic_id = stored.tenant_id
        db.add_all([
            *[_patient(owner_id, clinic_id, f"{index:04d}") for index in range(201)],
            _patient(other_id, clinic_id, "чужой"),
            _patient(owner_id, uuid4(), "0000-другая-клиника"),
        ])

    listed = _body(api_client.get("/patients", params={"client_uuid": owner["uuid"], "q": "чужой"}), 200)
    assert [row["name"] for row in listed] == [f"{index:04d}" for index in range(200)]
    assert {row["client_uuid"] for row in listed} == {owner["uuid"]}

    other_listed = _body(api_client.get("/patients", params={"client_uuid": other["uuid"]}), 200)
    assert [row["name"] for row in other_listed] == ["чужой"]

    capped = _body(api_client.get("/patients"), 200)
    assert len(capped) == 50
    found = _body(api_client.get("/patients", params={"q": "0199"}), 200)
    assert [row["name"] for row in found] == ["0199"]
