from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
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


def _counts() -> tuple[int, int]:
    with Session(get_engine()) as db:
        return (db.scalar(select(func.count()).select_from(Client)),
                db.scalar(select(func.count()).select_from(Patient)))


def _pair(**patient: object) -> dict:
    return {"client": {"name": "Анна", "phone": "+7 900"},
            "patient": {"name": "Бонни", "species": "cat", **patient}}


def test_combined_creation_is_atomic_and_replays_by_key(api_client: TestClient) -> None:
    headers = {"Idempotency-Key": str(uuid4())}
    _body(api_client.post("/patients/with-client", json=_pair(litter_size=1.5), headers=headers), 422)
    # A write that fails after the owner row is inserted keeps nothing.
    with pytest.raises(Exception):
        api_client.post("/patients/with-client", json=_pair(name="x" * 256), headers=headers)
    assert _counts() == (0, 0)

    created = _body(api_client.post("/patients/with-client", json=_pair(), headers=headers), 201)
    replayed = _body(api_client.post("/patients/with-client", json=_pair(), headers=headers), 200)
    assert (replayed["uuid"], replayed["client"]["uuid"]) == (created["uuid"], created["client"]["uuid"])
    _body(api_client.post("/patients/with-client", json=_pair(name="Другой"), headers=headers), 409)
    assert _counts() == (1, 1)

    # Same names and phone under another key are a separate pair, not a duplicate to merge.
    _body(api_client.post("/patients/with-client", json=_pair(), headers={"Idempotency-Key": str(uuid4())}), 201)
    existing = {"client_uuid": created["client"]["uuid"], "name": "Второй", "species": "dog"}
    _body(api_client.post("/patients", json=existing), 201)
    assert _counts() == (2, 3)


def test_concurrent_requests_with_one_key_create_one_pair(api_client: TestClient) -> None:
    headers = {"Idempotency-Key": str(uuid4())}
    with ThreadPoolExecutor(max_workers=4) as pool:
        responses = list(pool.map(
            lambda _: api_client.post("/patients/with-client", json=_pair(), headers=headers), range(4),
        ))
    assert sorted(response.status_code for response in responses) == [200, 200, 200, 201]
    assert len({response.json()["uuid"] for response in responses}) == 1
    assert _counts() == (1, 1)


def test_combined_update_changes_both_records_or_neither(api_client: TestClient) -> None:
    created = _body(api_client.post(
        "/patients/with-client", json=_pair(), headers={"Idempotency-Key": str(uuid4())},
    ), 201)
    url = f"/patients/{created['uuid']}/with-client"
    owner_id = created["client"]["uuid"]

    def change(patient: dict, client_uuid: str = owner_id) -> dict:
        return {"client_uuid": client_uuid, "client": {"name": "Новое имя", "phone": None}, "patient": patient}

    _body(api_client.patch(url, json=change({"lactation_week": -1})), 422)
    _body(api_client.patch(url, json=change({"name": None})), 422)
    with pytest.raises(Exception):
        api_client.patch(url, json=change({"name": "x" * 256}))
    other = _body(api_client.post("/clients", json={"name": "Другой"}), 201)
    _body(api_client.patch(url, json=change({"name": "Мурка"}, other["uuid"])), 409)
    _body(api_client.patch(url, json=change({"client_uuid": other["uuid"]})), 422)
    foreign_id = uuid4()
    with Session(get_engine()) as db, db.begin():
        db.add(Client(uuid=foreign_id, tenant_id=uuid4(), name="Чужой"))
    _body(api_client.patch(url, json=change({"name": "Мурка"}, str(foreign_id))), 404)
    unchanged = _body(api_client.get(f"/patients/{created['uuid']}"), 200)
    assert (unchanged["name"], unchanged["client"]["name"], unchanged["client"]["phone"]) == ("Бонни", "Анна", "+7 900")
    assert _body(api_client.get(f"/clients/{other['uuid']}"), 200)["name"] == "Другой"

    saved = _body(api_client.patch(url, json=change({"name": "Мурка"})), 200)
    assert (saved["name"], saved["client"]["name"], saved["client"]["phone"]) == ("Мурка", "Новое имя", None)
