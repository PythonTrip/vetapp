"""Exercise both ASGI apps, their HTTP boundary and the real PostgreSQL queue."""
from threading import Event
from time import monotonic, sleep
from uuid import UUID

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import select

from tests.postgres_auth_stub import CLINIC_ID, CSRF, sign_in_staff
from vetdietderm_api.bot_builder_gateway import BuilderGateway
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.messaging.content import CONVERSATION_MAX_BYTES
from vetdietderm_api.messaging.models import ConversationMessage
from vetdietderm_api.owners import telegram
from vetdietderm_api.owners.bot_crypto import decrypt_secret
from vetdietderm_api.owners.models import ClinicBot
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


def test_builder_stops_workers_after_lease_connection_loss(api_app, postgres_admin, monkeypatch):
    from vetdietderm_api.owners import telegram
    from vetdietderm_bot_builder import main

    monkeypatch.setattr(telegram, "set_webhook", lambda *args: True)
    monkeypatch.setattr(telegram, "set_chat_menu_button", lambda *args: True)
    acquire = main.acquire_lease
    owners = []

    def track_owner():
        connection = acquire()
        owners.append(connection.exec_driver_sql("SELECT pg_backend_pid()").scalar_one())
        return connection

    monkeypatch.setattr(main, "acquire_lease", track_owner)
    first = main.create_app()
    with TestClient(first) as client:
        assert client.get("/ready").status_code == 200
        with postgres_admin.begin() as db:
            assert db.exec_driver_sql("SELECT pg_terminate_backend(%s)", (owners[0],)).scalar_one()
        # Stop autonomously even when no load balancer polls readiness.
        deadline = monotonic() + 10
        while not all(worker.done() for worker in first.state.workers) and monotonic() < deadline:
            sleep(0.05)
        assert all(worker.cancelled() for worker in first.state.workers)
        with TestClient(main.create_app()) as replacement:
            assert replacement.get("/ready").status_code == 200
            assert client.get("/ready").status_code == 503
