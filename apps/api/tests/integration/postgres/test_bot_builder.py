"""Exercise both ASGI apps, their HTTP boundary and the real PostgreSQL queue."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Event, Timer
from time import monotonic, sleep
from uuid import UUID, uuid4

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import select, text

from tests.postgres_auth_stub import CLINIC_ID, CSRF, sign_in_staff
from vetdietderm_api.bot_builder_gateway import BuilderGateway
from vetdietderm_api.db import get_engine, get_session_factory
from vetdietderm_api.messaging.content import CONVERSATION_MAX_BYTES
from vetdietderm_api.messaging.models import ConversationMessage
from vetdietderm_api.owners import telegram
from vetdietderm_api.owners.bot_crypto import decrypt_secret
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.telegram import worker
from vetdietderm_api.settings import get_settings
from vetdietderm_api.telegram.models import TelegramUpdate


def test_bot_builder_gateway_flow_and_restart(api_app, monkeypatch):
    from vetdietderm_bot_builder.main import create_app

    key = Fernet.generate_key().decode()
    monkeypatch.setenv("CLINIC_BOT_ENCRYPTION_KEY", key)
    monkeypatch.setenv("TELEGRAM_PUBLIC_BASE_URL", "https://example.test")
    monkeypatch.setenv("BOT_BUILDER_URL", "http://builder")
    get_settings.cache_clear()
    url = []
    sent = []
    delivered = Event()
    monkeypatch.setattr(telegram, "fetch_bot_identity", lambda token: (8921, "ClinicBot"))
    monkeypatch.setattr(telegram, "set_webhook", lambda token, target, secret: url.append(target) or True)
    monkeypatch.setattr(telegram, "set_chat_menu_button", lambda *args: True)
    monkeypatch.setattr(telegram, "get_webhook_info", lambda token: url[-1])
    monkeypatch.setattr(telegram, "set_my_commands", lambda *args: True)

    def send(token, secret, chat_id, body, *args, **kwargs):
        sent.append((chat_id, body, kwargs.get("reply_markup")))
        delivered.set()
        return telegram.BotSendResult("sent", message_id=500 + len(sent))

    monkeypatch.setattr(telegram, "send_bot_message", send)
    builder = create_app()
    api_app.add_middleware(BuilderGateway, base_url="http://builder", transport=httpx.ASGITransport(app=builder))
    path = "/v1/staff/clinic-bot"
    flow = {"entries": {"start": "home"}, "states": {
        "home": {"text": "Menu", "keyboard": [[{"text": "Info", "target": "info"},
                                              {"text": "Web", "url": "https://example.org"}]]},
        "info": {"text": "Details", "transitions": {"Back": "home"}},
    }}
    with TestClient(api_app, headers=CSRF) as client:
        redirect = client.get(path + "/?view=a%2Fb", follow_redirects=False)
        assert redirect.status_code == 307
        assert redirect.headers["location"] == path + "?view=a%2Fb"
        assert client.get(path).status_code == 401
        sign_in_staff(client, "editor@example.test")
        assert client.put(path + "/flow", json=flow).status_code == 403
        sign_in_staff(client)
        upload_path = path + "/commands/files"
        payload = b"x" * CONVERSATION_MAX_BYTES
        uploaded = client.post(upload_path, files={"file": ("large.txt", payload, "text/plain")})
        assert uploaded.status_code == 200 and uploaded.json()["byte_size"] == len(payload)
        oversized = client.post(upload_path, files={"file": ("large.txt", payload + b"x", "text/plain")})
        assert oversized.status_code == 413 and "Файл больше 20 МБ" in oversized.text
        commands_path = path + "/commands"
        commands = client.get(commands_path).json()["commands"]
        reply = {"version": 1, "blocks": [{"text": "🐾" * 3100, "quote": False, "marks": []}]}
        commands += [
            {"name": f"extra_{i}", "menu_label": "", "show_in_menu": False, "reply_document": reply}
            for i in range(98)
        ]
        saved = client.put(commands_path, json={"commands": commands})
        assert saved.status_code == 200, saved.text[:500]
        assert len(saved.json()["commands"]) == 100
        assert client.put(path, json={"token": "8921:synthetic-token"}).status_code == 200
        tag = {"If-Match": client.get(path + "/flow").headers["etag"]}
        assert client.put(path + "/flow", json=flow).status_code == 428
        assert client.put(path + "/flow", headers=tag, json={**flow, "entries": {"start": "missing"}}).status_code == 422
        assert client.put(path + "/flow", headers=tag, json=flow).status_code == 200
        assert client.put(path + "/flow", headers=tag, json=flow).status_code == 412
        assert client.put(path + "/runtime", json={"running": True}).json()["running"]
        with get_session_factory()() as session:
            bot = session.get(ClinicBot, UUID(CLINIC_ID))
            headers = {"X-Telegram-Bot-Api-Secret-Token": decrypt_secret(bot.webhook_secret_ciphertext, key)}
            hook = f"/telegram/webhooks/{bot.integration_id}"

        msg = {"message_id": 37, "date": 1600000000, "chat": {"id": 77, "type": "private"}, "from": {"id": 77}}
        with TestClient(builder) as direct:
            assert direct.get("/ready").status_code == 200
            with pytest.raises(RuntimeError, match="owns this database"):
                with TestClient(create_app()):
                    pass
            assert client.post(hook, json={"update_id": 1, "message": {**msg, "text": "/start"}}, headers=headers).status_code == 200
            assert delivered.wait(10)
            assert sent[-1][:2] == (77, "Menu")
            buttons = sent[-1][2]["inline_keyboard"][0]
            assert buttons[1]["url"] == "https://example.org/"
        delivered.clear()
        with TestClient(create_app()):
            click = {"update_id": 2, "callback_query": {"from": {"id": 77}, "id": "q", "message": msg,
                                                        "data": buttons[0]["callback_data"]}}
            for _ in range(2):
                assert client.post(hook, json=click, headers=headers).json() == {"method": "answerCallbackQuery", "callback_query_id": "q"}
            assert delivered.wait(10)
            assert sent[-1][:2] == (77, "Details")
            delivered.clear()
            client.post(hook, json={**click, "update_id": 3}, headers=headers)
            client.post(hook, json={"update_id": 4, "message": {**msg, "message_id": 38, "text": "Back"}}, headers=headers)
            assert delivered.wait(10)
            assert [body for _, body, _ in sent] == ["Menu", "Details", "Menu"]
            assert client.put(path + "/runtime", json={"running": False}).json()["running"] is False
        with get_session_factory()() as session:
            assert len(session.scalars(select(TelegramUpdate)).all()) == 4
            assert len(session.scalars(select(ConversationMessage).where(ConversationMessage.direction == "outbound")).all()) == 3


LEASE_KEY = 864109317152


def wait_until(condition, message):
    deadline = monotonic() + 10
    while not condition():
        assert monotonic() < deadline, message
        sleep(0.02)


def track_leases(monkeypatch, main, before_acquire=lambda: None):
    """Record every acquired lease with its backend; keep retry delays short."""
    acquire = main.acquire_lease
    leases = []

    def tracked():
        before_acquire()
        connection = acquire()
        leases.append((connection, connection.exec_driver_sql("SELECT pg_backend_pid()").scalar_one()))
        return connection

    monkeypatch.setattr(main, "acquire_lease", tracked)
    monkeypatch.setattr(main, "REACQUIRE_DELAY_SECONDS", 0.01)
    monkeypatch.setattr(main, "MAX_REACQUIRE_DELAY_SECONDS", 0.05)
    return leases


def terminate_backend(postgres_admin, pid):
    with postgres_admin.begin() as db:
        assert db.exec_driver_sql("SELECT pg_terminate_backend(%s)", (pid,)).scalar_one()


@contextmanager
def competing_owner(postgres_admin, lease_pid):
    """Queue for the lease lock, then take it over by terminating its backend."""
    with postgres_admin.connect() as holder, ThreadPoolExecutor(max_workers=1) as executor:
        holder_pid = holder.exec_driver_sql("SELECT pg_backend_pid()").scalar_one()
        locked = executor.submit(holder.exec_driver_sql, f"SELECT pg_advisory_xact_lock({LEASE_KEY})")

        def queued():
            with postgres_admin.connect() as db:
                return db.exec_driver_sql(
                    "SELECT count(*) FROM pg_locks WHERE pid = %s AND locktype = 'advisory' AND NOT granted",
                    (holder_pid,),
                ).scalar_one()

        wait_until(queued, "The competing owner did not queue for the lock")
        terminate_backend(postgres_admin, lease_pid)
        locked.result(timeout=10)
        yield holder


def test_builder_resumes_in_the_same_app_after_lease_loss(api_app, postgres_admin, monkeypatch):
    from vetdietderm_bot_builder import main

    app = main.create_app()
    attempts = []

    def before_acquire():
        # Old workers must be gone before the app asks for the lock again.
        attempts.append(all(worker.done() for worker in getattr(app.state, "workers", ())))

    leases = track_leases(monkeypatch, main, before_acquire)
    with TestClient(app) as client:
        assert client.get("/ready").status_code == 200
        old_workers = app.state.workers
        lease, pid = leases[0]
        with competing_owner(postgres_admin, pid) as holder:
            # The loss is noticed without any readiness poll, and retries continue.
            wait_until(lambda: len(attempts) >= 4, "The lease was not requested again")
            assert all(attempts)
            assert client.get("/ready").status_code == 503
            assert app.state.workers is old_workers
            assert all(worker.cancelled() for worker in old_workers)
            assert lease.closed
            assert len(leases) == 1
            with get_session_factory().begin() as db:
                pending = TelegramUpdate(
                    uuid=uuid4(), clinic_id=uuid4(), integration_id=uuid4(),
                    bot_id=1, update_id=1, update_kind="message", payload={},
                )
                db.add(pending)
            holder.rollback()

        def status():
            with get_session_factory()() as db:
                return db.get(TelegramUpdate, pending.uuid).transport_status

        wait_until(lambda: status() == "complete", "The pending update was not processed")
        assert client.get("/ready").status_code == 200
        assert app.state.workers is not old_workers
        assert not app.state.queue_failing.is_set()
        assert not any(worker.done() for worker in app.state.workers)
        assert len(leases) == 2
    assert all(connection.closed for connection, _ in leases)
    assert all(worker.done() for worker in app.state.workers)


def test_builder_shutdown_interrupts_the_wait_for_the_lease(api_app, postgres_admin, monkeypatch):
    from vetdietderm_bot_builder import main

    leases = track_leases(monkeypatch, main)
    monkeypatch.setattr(main, "REACQUIRE_DELAY_SECONDS", 3600)
    app = main.create_app()
    client = TestClient(app)
    client.__enter__()
    try:
        with competing_owner(postgres_admin, leases[0][1]):
            wait_until(lambda: leases[0][0].closed, "The lost lease was not discarded")
            assert client.get("/ready").status_code == 503
            started = monotonic()
            client.__exit__(None, None, None)
            client = None
            assert monotonic() - started < 5
    finally:
        if client is not None:
            client.__exit__(None, None, None)
    assert len(leases) == 1


def test_builder_releases_a_lease_acquired_during_shutdown(api_app, postgres_admin, monkeypatch):
    from vetdietderm_bot_builder import main

    requested, proceed = Event(), Event()
    proceed.set()

    def before_acquire():
        if not proceed.is_set():
            requested.set()
            assert proceed.wait(10)

    leases = track_leases(monkeypatch, main, before_acquire)
    app = main.create_app()
    with TestClient(app):
        old_workers = app.state.workers
        proceed.clear()
        terminate_backend(postgres_admin, leases[0][1])
        assert requested.wait(10)
        # Let the blocked attempt finish only after shutdown has started.
        Timer(0.5, proceed.set).start()

    assert len(leases) == 2
    assert leases[1][0].closed
    assert app.state.workers is old_workers
    with postgres_admin.begin() as db:
        assert db.exec_driver_sql(f"SELECT pg_try_advisory_xact_lock({LEASE_KEY})").scalar_one()


@pytest.mark.parametrize("broken_write", [
    # Every queue update fails, also on an empty queue: recovery cannot pass.
    "FOR EACH STATEMENT",
    # The claim passes, then neither result write does.
    "FOR EACH ROW WHEN (NEW.transport_status <> 'claimed')",
])
def test_builder_is_not_ready_while_queue_writes_fail(api_app, monkeypatch, broken_write):
    from vetdietderm_bot_builder import main

    leases = track_leases(monkeypatch, main)
    monkeypatch.setattr(worker, "RETRY_DELAY_SECONDS", 0.01)
    monkeypatch.setattr(worker, "MAX_RETRY_DELAY_SECONDS", 0.05)
    pending = TelegramUpdate(
        uuid=uuid4(), clinic_id=uuid4(), integration_id=uuid4(),
        bot_id=1, update_id=1, update_kind="message", payload={},
    )
    with get_session_factory().begin() as db:
        db.add(pending)
        db.flush()
        db.execute(text(
            "CREATE FUNCTION refuse_write() RETURNS trigger LANGUAGE plpgsql "
            "AS $$ BEGIN RAISE EXCEPTION 'private detail'; END $$"
        ))
        db.execute(text(
            f"CREATE TRIGGER refuse_write BEFORE UPDATE ON telegram_updates {broken_write} "
            "EXECUTE FUNCTION refuse_write()"
        ))

    app = main.create_app()
    with TestClient(app) as client:
        workers = app.state.workers
        wait_until(lambda: client.get("/ready").status_code == 503, "A failing queue stayed ready")
        refused = client.get("/ready")
        assert "private" not in refused.text and "telegram" not in refused.text.lower()
        sleep(0.2)
        assert client.get("/ready").status_code == 503
        assert not any(task.done() for task in workers)

        with get_engine().begin() as db:
            db.execute(text("DROP TRIGGER refuse_write ON telegram_updates"))
        wait_until(lambda: client.get("/ready").status_code == 200, "The queue did not become ready")

        def status():
            with get_session_factory()() as db:
                return db.get(TelegramUpdate, pending.uuid).transport_status

        wait_until(lambda: status() == "complete", "The pending update was not processed")
        assert app.state.workers is workers
        assert len(leases) == 1


@pytest.mark.parametrize("errcode,temporary", [("disk_full", True), ("raise_exception", False)])
def test_builder_spends_attempts_only_on_lasting_completion_errors(api_app, monkeypatch, errcode, temporary):
    from vetdietderm_bot_builder import main

    track_leases(monkeypatch, main)
    monkeypatch.setattr(worker, "RETRY_DELAY_SECONDS", 0.01)
    monkeypatch.setattr(worker, "MAX_RETRY_DELAY_SECONDS", 0.05)
    pending = TelegramUpdate(
        uuid=uuid4(), clinic_id=uuid4(), integration_id=uuid4(),
        bot_id=1, update_id=1, update_kind="message", payload={},
    )
    with get_session_factory().begin() as db:
        db.add(pending)
        db.flush()
        # A sequence keeps counting when the refused transaction rolls back.
        db.execute(text("CREATE SEQUENCE completion_tries"))
        db.execute(text(
            "CREATE FUNCTION refuse_completion() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN "
            "PERFORM nextval('completion_tries'); "
            f"RAISE EXCEPTION USING ERRCODE = '{errcode}'; END $$"
        ))
        db.execute(text(
            "CREATE TRIGGER refuse_completion BEFORE UPDATE ON telegram_updates "
            "FOR EACH ROW WHEN (NEW.transport_status = 'complete') EXECUTE FUNCTION refuse_completion()"
        ))

    def stored():
        with get_session_factory()() as db:
            row = db.get(TelegramUpdate, pending.uuid)
            return row.transport_status, row.attempt_count

    def tries():
        with get_session_factory()() as db:
            return db.scalar(text("SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM completion_tries"))

    with TestClient(main.create_app()) as client:
        if temporary:
            wait_until(lambda: tries() > 3, "The completion was not repeated")
            assert client.get("/ready").status_code == 503
            assert stored() == ("claimed", 0)
            with get_engine().begin() as db:
                db.execute(text("DROP TRIGGER refuse_completion ON telegram_updates"))
            wait_until(lambda: stored() == ("complete", 0), "The update was not completed")
        else:
            wait_until(lambda: stored() == ("error", 3), "A lasting error did not reach the limit")
            assert tries() == 3
        wait_until(lambda: client.get("/ready").status_code == 200, "The queue did not become ready")
