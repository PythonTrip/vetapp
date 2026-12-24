from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from threading import Event
from time import monotonic
from uuid import UUID

import pytest
from fastapi import HTTPException
from sqlalchemy import event, text

from vetdietderm_api.catalog.models import FoodNutrientValue
from vetdietderm_api.db import get_engine, get_session_factory


pytestmark = pytest.mark.integration

def body(response, status):
    assert response.status_code == status, response.text
    return response.json()


def overlap(engine, first, second, *, first_write, second_write=None):
    """Park the first real transaction before COMMIT and observe the contender."""
    first_at_commit, second_at_commit, release = Event(), Event(), Event()
    first_pid = None
    writers = set()

    def track_write(conn, _cursor, statement, _params, _context, _many):
        prefix = first_write if first_pid is None else second_write
        if prefix and statement.lstrip().upper().startswith(prefix):
            writers.add(conn)

    def hold_commit(conn):
        nonlocal first_pid
        if conn not in writers:
            return
        writers.remove(conn)
        if first_pid is None:
            first_pid = conn.connection.driver_connection.info.backend_pid
            first_at_commit.set()
            assert release.wait(20), (
                "Timed out waiting to release the first transaction"
            )
        else:
            second_at_commit.set()

    event.listen(engine, "after_cursor_execute", track_write)
    event.listen(engine, "commit", hold_commit)
    try:
        with ThreadPoolExecutor(max_workers=2) as executor:
            first_call = executor.submit(first)
            try:
                deadline = monotonic() + 10
                while not first_at_commit.wait(0.05):
                    if first_call.done():
                        pytest.fail(
                            f"First request finished before reaching COMMIT: {first_call.result()}"
                        )
                    assert monotonic() < deadline, (
                        "First transaction did not reach COMMIT"
                    )
                second_call = executor.submit(second)
                with engine.connect().execution_options(
                    isolation_level="AUTOCOMMIT"
                ) as monitor:
                    deadline = monotonic() + 10
                    while monotonic() < deadline:
                        if second_at_commit.is_set() or monitor.scalar(
                            text("""
                            SELECT EXISTS (
                                SELECT 1 FROM pg_stat_activity
                                WHERE datname = current_database() AND pid <> pg_backend_pid()
                                  AND application_name = current_setting('application_name')
                                  AND :first_pid = ANY(pg_blocking_pids(pid))
                            )
                        """),
                            {"first_pid": first_pid},
                        ):
                            break
                        if second_call.done():
                            pytest.fail(
                                f"Second request finished without overlap: {second_call.result()}"
                            )
                        second_at_commit.wait(0.05)
                    else:
                        pytest.fail(
                            "Second transaction neither reached COMMIT nor waited on the first"
                        )
            finally:
                release.set()
            return first_call.result(timeout=35), second_call.result(timeout=35)
    finally:
        event.remove(engine, "commit", hold_commit)
        event.remove(engine, "after_cursor_execute", track_write)


def test_concurrent_as_fed_replacements(api_app, staff_client, seeded_nutrients):
    """CHECK-API-PG-NUTRIENTS-CONCURRENT"""
    engine = get_engine()
    with (
        staff_client(api_app) as first,
        staff_client(api_app, "editor@example.test") as second,
    ):
        food = body(
            first.post(
                "/foods",
                json={
                    "name": "Synthetic concurrent food",
                    "type": "commercial",
                },
            ),
            201,
        )
        food_id = UUID(food["uuid"])
        assert food["nutrient_values"] == []
        with get_session_factory()() as db:
            db.add(
                FoodNutrientValue(
                    food_uuid=food_id,
                    nutrient_uuid=seeded_nutrients["CP"],
                    value=Decimal("99"),
                    basis="per_100g_dm",
                    value_status="measured",
                )
            )
            db.commit()

        set_a = [("CP", 11, "measured"), ("Ca", 125, "measured")]
        set_b = [("CP", 22, "calculated"), ("P", 240, "estimated")]
        url = f"/foods/{food_id}/nutrient-values"

        def replace(client, values):
            return client.put(
                url,
                json=[
                    {"code": code, "value": value, "value_status": status}
                    for code, value, status in values
                ],
            )

        responses = overlap(
            engine,
            lambda: replace(first, set_a),
            lambda: replace(second, set_b),
            first_write="INSERT INTO FOOD_NUTRIENT_VALUES",
            second_write="INSERT INTO FOOD_NUTRIENT_VALUES",
        )

    for response in responses:
        body(response, 200)
    engine.dispose()
    with engine.connect() as db:
        rows = db.execute(
            text("""
            SELECT n.code, v.value, v.value_status, v.basis, v.source_uuid
            FROM food_nutrient_values v JOIN nutrients n ON n.uuid = v.nutrient_uuid
            WHERE v.food_uuid = :food_id
        """),
            {"food_id": food_id},
        ).all()
    as_fed = [
        (code, value, status, source)
        for code, value, status, basis, source in rows
        if basis == "per_100g_as_fed"
    ]
    allowed = [
        sorted((code, Decimal(value), status, None) for code, value, status in payload)
        for payload in (set_a, set_b)
    ]
    assert [tuple(row) for row in rows if row.basis != "per_100g_as_fed"] == [
        ("CP", Decimal("99"), "measured", "per_100g_dm", None),
    ]
    assert sorted(as_fed, key=lambda row: row[0]) in allowed


def _slot(client, name="Рекс"):
    owner = body(client.post("/clients", json={"name": "Анна"}), 201)["uuid"]
    patient = body(client.post("/patients", json={
        "client_uuid": owner, "name": name, "species": "dog",
    }), 201)["uuid"]
    appointment = body(client.post("/appointments", json={
        "patient_uuid": patient, "starts_at": "2026-03-10T10:00:00+00:00",
    }), 201)["uuid"]
    return patient, appointment


def _visits(client, patient):
    return [row["uuid"] for row in body(client.get(f"/patients/{patient}/encounters"), 200)]


def test_concurrent_appointment_encounter_creation_links_one_visit(api_app, staff_client):
    engine = get_engine()
    with staff_client(api_app) as first, staff_client(api_app, "editor@example.test") as second:
        patient, appointment = _slot(first)
        url = f"/appointments/{appointment}/encounter?patientId={patient}"
        won, lost = overlap(
            engine,
            lambda: first.post(url, json={"chief_complaint": "Первый"}),
            lambda: second.post(url, json={"chief_complaint": "Второй"}),
            first_write="INSERT INTO ENCOUNTERS",
        )
        visit = body(won, 201)["uuid"]
        body(lost, 409)
        body(second.post(url, json={}), 409)
        assert _visits(first, patient) == [visit]
        assert body(first.get(f"/appointments/{appointment}"), 200)["encounter_uuid"] == visit


def test_appointment_encounter_is_atomic_and_never_relinks(api_app, staff_client, monkeypatch):
    from vetdietderm_api.appointments import repository

    with staff_client(api_app) as staff:
        patient, appointment = _slot(staff)
        other_patient, _ = _slot(staff, "Бим")
        path = f"/appointments/{appointment}"
        url = f"{path}/encounter?patientId={patient}"

        body(staff.post(f"{path}/encounter?patientId={other_patient}", json={}), 400)

        def fail(*_args):
            raise HTTPException(503, "boom")

        with monkeypatch.context() as patched:
            patched.setattr(repository, "_link_sources", fail)
            body(staff.post(url, json={}), 503)
        assert _visits(staff, patient) == [] and _visits(staff, other_patient) == []
        assert body(staff.get(path), 200)["encounter_uuid"] is None

        visit = body(staff.post(url, json={"status": "completed"}), 201)["uuid"]
        saved = body(staff.get(path), 200)
        assert (saved["encounter_uuid"], saved["status"]) == (visit, "completed")
        spare = body(staff.post(f"/patients/{patient}/encounters", json={}), 201)["uuid"]
        body(staff.patch(path, json={"encounter_uuid": spare}), 409)
        body(staff.patch(path, json={"patient_uuid": patient, "encounter_uuid": spare}), 409)
        body(staff.patch(path, json={"encounter_uuid": visit}), 200)
        assert body(staff.get(path), 200)["encounter_uuid"] == visit

        moved = body(staff.post(f"/patients/{other_patient}/encounters", json={}), 201)["uuid"]
        body(staff.patch(path, json={"patient_uuid": other_patient, "encounter_uuid": moved}), 200)
        saved = body(staff.get(path), 200)
        assert (saved["patient_uuid"], saved["encounter_uuid"]) == (other_patient, moved)
