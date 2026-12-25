from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Event
from time import monotonic, sleep
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from vetdietderm_api.clock import utc_now
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.telegram import worker
from vetdietderm_api.telegram.models import TelegramUpdate


def update_row(update_id, **state):
    return TelegramUpdate(
        uuid=uuid4(),
        clinic_id=uuid4(),
        integration_id=uuid4(),
        bot_id=1,
        update_id=update_id,
        update_kind="message",
        payload={},
        **state,
    )


def transport_state(row):
    return row.transport_status, row.attempt_count, row.claimed_at


def test_unconsumed_updates_selects_only_pending_completions_in_queue_order(api_app):
    factory = get_session_factory()
    created_at = utc_now()
    with factory.begin() as db:
        queued = update_row(1, created_at=created_at)
        earlier = update_row(2, created_at=created_at - timedelta(seconds=1), transport_status="complete")
        first = update_row(3, created_at=created_at, transport_status="complete")
        second = update_row(4, created_at=created_at, transport_status="complete")
        first.uuid = UUID(int=1)
        second.uuid = UUID(int=2)
        consumed = update_row(5, transport_status="complete", business_consumed_at=created_at)
        db.add_all([second, queued, consumed, first, earlier])

    with factory.begin() as db:
        assert [row.uuid for row in worker.unconsumed_updates(db)] == [earlier.uuid, first.uuid, second.uuid]
        assert worker.claim_next(db) == queued.uuid
        assert worker.claim_next(db) is None
        worker.mark_transport_complete(db, queued.uuid)
        worker.mark_transport_complete(db, queued.uuid)

    with factory() as db:
        expected_ties = sorted([first.uuid, second.uuid, queued.uuid])
        pending = worker.unconsumed_updates(db)
        assert [row.uuid for row in pending] == [earlier.uuid, *expected_ties]
        assert all(row.business_consumed_at is None for row in pending)
        assert db.get(TelegramUpdate, consumed.uuid).business_consumed_at == created_at


def test_claim_skips_a_row_locked_by_another_claimer(api_app):
    factory = get_session_factory()
    with factory.begin() as db:
        created_at = utc_now()
        rows = [update_row(i, created_at=created_at) for i in (1, 2)]
        db.add_all(rows)
    first, second = sorted(row.uuid for row in rows)

    def claim_in_second_session():
        with factory.begin() as db:
            return worker.claim_next(db)

    with ThreadPoolExecutor(max_workers=1) as executor, factory.begin() as db:
        assert worker.claim_next(db) == first
        assert executor.submit(claim_in_second_session).result(timeout=5) == second

    with factory.begin() as db:
        assert worker.claim_next(db) is None
        for uuid in (first, second):
            row = db.get(TelegramUpdate, uuid)
            assert row.transport_status == "claimed" and row.claimed_at is not None


def test_startup_recovers_abandoned_claims_and_preserves_completion(api_app):
    factory = get_session_factory()
    with factory.begin() as db:
        replay = update_row(1, transport_status="claimed", claimed_at=utc_now(), attempt_count=0)
        exhausted = update_row(2, transport_status="claimed", claimed_at=utc_now(), attempt_count=2)
        done = update_row(3, transport_status="complete", transport_completed_at=utc_now())
        db.add_all([replay, exhausted, done])

    # Inspect the intermediate state, then roll back so the lifespan sees the
    # same persisted claims a stopped API process would leave behind.
    with factory() as db:
        worker.release_abandoned_claims(db)
        assert transport_state(db.get(TelegramUpdate, replay.uuid)) == ("queued", 1, None)
        assert transport_state(db.get(TelegramUpdate, exhausted.uuid)) == ("error", 3, None)
        assert transport_state(db.get(TelegramUpdate, done.uuid)) == ("complete", 0, None)

    with TestClient(api_app):
        deadline = monotonic() + 5
        while True:
            with factory() as db:
                row = db.get(TelegramUpdate, replay.uuid)
                if row.transport_status == "complete":
                    assert transport_state(row) == ("complete", 1, None)
                    assert row.transport_completed_at is not None
                    assert transport_state(db.get(TelegramUpdate, exhausted.uuid)) == ("error", 3, None)
                    assert db.get(TelegramUpdate, done.uuid).transport_completed_at == done.transport_completed_at
                    assert {item.uuid for item in worker.unconsumed_updates(db)} == {replay.uuid, done.uuid}
                    break
            assert monotonic() < deadline, "The restarted API did not replay the abandoned claim"
            sleep(0.05)


def test_row_failure_retries_then_worker_continues_with_another_clinic(api_app, monkeypatch):
    factory = get_session_factory()
    with factory.begin() as db:
        # Distinct times: equal ones would leave the queue order to random UUIDs.
        start = utc_now()
        recoverable, failing, next_clinic = (
            update_row(i, created_at=start + timedelta(microseconds=i)) for i in (1, 2, 3)
        )
        db.add_all([recoverable, failing, next_clinic])

    def complete(db, uuid):
        if uuid == failing.uuid:
            raise RuntimeError("simulated handler failure")
        worker_complete(db, uuid)

    worker_complete = worker.mark_transport_complete
    monkeypatch.setattr(worker, "mark_transport_complete", complete)
    with factory.begin() as db:
        assert worker.record_transport_failure(db, recoverable.uuid) == 1
        assert worker.record_transport_failure(db, recoverable.uuid) == 2
        worker.mark_transport_complete(db, recoverable.uuid)
        assert worker.record_transport_failure(db, recoverable.uuid) is None

    with TestClient(api_app):
        deadline = monotonic() + 5
        while True:
            with factory() as db:
                if db.get(TelegramUpdate, next_clinic.uuid).transport_status == "complete":
                    assert transport_state(db.get(TelegramUpdate, failing.uuid)) == ("error", 3, None)
                    assert transport_state(db.get(TelegramUpdate, recoverable.uuid)) == ("complete", 2, None)
                    break
            assert monotonic() < deadline, "A failed update blocked the next clinic"
            sleep(0.05)


def test_worker_survives_database_failures_and_resumes_pending_updates(api_app, monkeypatch):
    factory = get_session_factory()
    with factory.begin() as db:
        abandoned = update_row(1, transport_status="claimed", claimed_at=utc_now())
        db.add(abandoned)

    outage = Event()
    outage.set()
    failures = {"release_abandoned_claims": 0, "mark_transport_complete": 0, "record_transport_failure": 0}

    def fail_during_outage(name):
        operation = getattr(worker, name)

        def run(db, *args):
            result = operation(db, *args)
            if outage.is_set():
                failures[name] += 1
                # A real database error after the write rolls the transaction back.
                db.execute(text("SELECT 1 / 0"))
            return result

        monkeypatch.setattr(worker, name, run)

    for name in failures:
        fail_during_outage(name)
    monkeypatch.setattr(worker, "RETRY_DELAY_SECONDS", 0.01)
    monkeypatch.setattr(worker, "MAX_RETRY_DELAY_SECONDS", 0.05)

    def wait_until(condition, message):
        deadline = monotonic() + 10
        while not condition():
            assert monotonic() < deadline, message
            sleep(0.02)

    def stored(row):
        with factory() as db:
            return transport_state(db.get(TelegramUpdate, row.uuid))

    with TestClient(api_app):
        # Startup recovery fails: nothing is written and the task stays alive.
        wait_until(lambda: failures["release_abandoned_claims"] >= 2, "Recovery was not retried")
        assert stored(abandoned)[:2] == ("claimed", 0)

        # Recovery works, then both result writes fail for the replayed claim.
        outage.clear()
        wait_until(lambda: stored(abandoned)[0] == "complete", "Recovery did not resume")
        assert stored(abandoned) == ("complete", 1, None)
        outage.set()
        with factory.begin() as db:
            pending = update_row(2)
            db.add(pending)
        wait_until(lambda: failures["record_transport_failure"] >= 2, "Failure record was not retried")
        assert failures["mark_transport_complete"] == 1
        assert stored(pending)[:2] == ("claimed", 0)

        outage.clear()
        with factory.begin() as db:
            new = update_row(3)
            db.add(new)
        wait_until(lambda: stored(new)[0] == "complete", "The worker did not resume")
        assert stored(pending) == ("complete", 1, None)
        assert stored(new) == ("complete", 0, None)

    with factory() as db:
        assert [row.uuid for row in worker.unconsumed_updates(db)].count(pending.uuid) == 1


def test_lost_completion_reply_repeats_without_a_second_effect(api_app, monkeypatch):
    factory = get_session_factory()
    with factory.begin() as db:
        row = update_row(1)
        db.add(row)

    transaction = worker._transaction
    completions = []

    async def lose_first_reply(operation, *args):
        result = await transaction(operation, *args)
        if operation is worker.mark_transport_complete:
            with factory() as db:
                completions.append(db.get(TelegramUpdate, row.uuid).transport_completed_at)
            if len(completions) == 1:
                raise OperationalError("", {}, Exception())
        return result

    monkeypatch.setattr(worker, "_transaction", lose_first_reply)
    monkeypatch.setattr(worker, "RETRY_DELAY_SECONDS", 0.01)
    with TestClient(api_app):
        deadline = monotonic() + 5
        while len(completions) < 2:
            assert monotonic() < deadline, "The completion was not repeated"
            sleep(0.02)

    assert completions[0] is not None and completions[0] == completions[1]
    with factory() as db:
        assert transport_state(db.get(TelegramUpdate, row.uuid)) == ("complete", 0, None)
