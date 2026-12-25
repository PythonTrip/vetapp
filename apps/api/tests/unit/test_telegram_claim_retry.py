import asyncio
from contextlib import nullcontext
from unittest.mock import Mock
from uuid import uuid4

import pytest
from sqlalchemy.exc import InterfaceError

from vetdietderm_api.telegram import worker


def test_worker_resumes_after_claim_failure_and_can_be_cancelled(monkeypatch):
    update_id = uuid4()
    session = Mock()
    factory = Mock()
    factory.begin.side_effect = lambda: nullcontext(session)
    monkeypatch.setattr(worker, "get_session_factory", lambda: factory)
    monkeypatch.setattr(worker, "release_abandoned_claims", Mock())
    claim = Mock(side_effect=[ConnectionError(), update_id, None])
    monkeypatch.setattr(worker, "claim_next", claim)
    complete = Mock()
    monkeypatch.setattr(worker, "mark_transport_complete", complete)

    async def exercise():
        idle = asyncio.Event()
        delays = []

        async def sleep(seconds):
            delays.append(seconds)
            if len(delays) == 2:
                idle.set()
                await asyncio.Future()

        monkeypatch.setattr(worker.asyncio, "sleep", sleep)
        task = asyncio.create_task(worker.run_worker())
        try:
            await asyncio.wait_for(idle.wait(), timeout=5)
        finally:
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        assert delays == [1, 1]

    asyncio.run(exercise())
    complete.assert_called_once_with(session, update_id)
    assert claim.call_count == 3


def fake_database(monkeypatch, **operations):
    factory = Mock()
    factory.begin.side_effect = lambda: nullcontext(Mock())
    monkeypatch.setattr(worker, "get_session_factory", lambda: factory)
    for name, operation in operations.items():
        monkeypatch.setattr(worker, name, operation)


def test_recovery_and_result_writes_retry_with_bounded_backoff(monkeypatch):
    update_id = uuid4()
    release = Mock(side_effect=[*(ConnectionError("secret text") for _ in range(7)), None])
    record = Mock(side_effect=[ConnectionError("secret text"), 1])
    fake_database(
        monkeypatch,
        release_abandoned_claims=release,
        claim_next=Mock(side_effect=[update_id, None]),
        mark_transport_complete=Mock(side_effect=ConnectionError("secret text")),
        record_transport_failure=record,
    )
    messages = []
    sink = worker.logger.add(messages.append, format="{message}")

    async def exercise():
        idle = asyncio.Event()
        delays = []

        async def sleep(seconds):
            delays.append(seconds)
            if len(delays) == 9:
                idle.set()
                await asyncio.Future()

        monkeypatch.setattr(worker.asyncio, "sleep", sleep)
        task = asyncio.create_task(worker.run_worker())
        try:
            await asyncio.wait_for(idle.wait(), timeout=5)
            assert not task.done()
        finally:
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        assert delays == [1, 2, 4, 8, 16, 30, 30, 1, 1]

    try:
        asyncio.run(exercise())
    finally:
        worker.logger.remove(sink)
    assert release.call_count == 8
    assert record.call_count == 2
    assert record.call_args.args[1:] == (update_id, ("claimed",))
    output = "".join(messages)
    for stage in ("recovery", "failure record"):
        assert f"Telegram queue {stage} failed (ConnectionError)" in output
    assert "secret text" not in output


@pytest.mark.parametrize("failing,error", [
    ("release_abandoned_claims", ConnectionError()),
    ("record_transport_failure", ConnectionError()),
    ("mark_transport_complete", InterfaceError("", {}, Exception())),
])
def test_cancellation_interrupts_a_retry_delay(monkeypatch, failing, error):
    operations = {
        "release_abandoned_claims": Mock(),
        "claim_next": Mock(return_value=uuid4()),
        "mark_transport_complete": Mock(side_effect=ConnectionError()),
        "record_transport_failure": Mock(),
    }
    operations[failing] = Mock(side_effect=error)
    fake_database(monkeypatch, **operations)
    monkeypatch.setattr(worker, "RETRY_DELAY_SECONDS", 3600)

    async def exercise():
        waiting = asyncio.Event()
        real_sleep = asyncio.sleep

        async def sleep(seconds):
            waiting.set()
            await real_sleep(seconds)

        monkeypatch.setattr(worker.asyncio, "sleep", sleep)
        task = asyncio.create_task(worker.run_worker())
        await asyncio.wait_for(waiting.wait(), timeout=5)
        task.cancel()
        done, _ = await asyncio.wait({task}, timeout=5)
        assert task in done and task.cancelled()

    asyncio.run(exercise())
    operations[failing].assert_called_once()
    if failing == "mark_transport_complete":
        # The row stays claimed for startup recovery; no attempt is counted here.
        operations["record_transport_failure"].assert_not_called()
