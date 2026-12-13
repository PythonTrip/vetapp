from uuid import UUID

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import select

from tests.integration.postgres.test_conversation_intake import queue_update
from tests.postgres_auth_stub import CLINIC_ID, STAFF_IDS
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.messaging import delivery, intake, staff_telegram
from vetdietderm_api.messaging.models import ClinicContact, ConversationMessage
from vetdietderm_api.owners import telegram
from vetdietderm_api.owners.bot_crypto import encrypt_secret
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.settings import get_settings
from vetdietderm_api.telegram.models import TelegramUpdate


@pytest.fixture
def connected(api_app, monkeypatch):
    factory = get_session_factory()
    key = Fernet.generate_key().decode()
    monkeypatch.setenv("CLINIC_BOT_ENCRYPTION_KEY", key)
    monkeypatch.setenv("FRONTEND_URL", "https://vet.example")
    get_settings.cache_clear()
    with factory.begin() as db:
        db.add(ClinicBot(clinic_id=UUID(CLINIC_ID), bot_id=4321, username="test_bot", status="connected",
                         token=encrypt_secret("4321:synthetic-token", key)))
    sent = []

    def send(token, secret, chat, body, *args, **options):
        sent.append((chat, body, options))
        return telegram.BotSendResult("sent", 800 + len(sent))

    monkeypatch.setattr(telegram, "send_bot_message", send)
    yield factory, sent
    get_settings.cache_clear()


def receive(number, text, user=42):
    queue_update(number, number, text, sender_id=user, chat_id=user)
    assert intake.process_next_business_update()


def test_staff_link_and_events(connected, api_app, staff_client, monkeypatch):
    factory, sent = connected
    user = STAFF_IDS["owner@example.test"]
    roster = [{"user_id": user, "org_role": "owner", "display_name": "Doctor"}]
    monkeypatch.setattr("vetdietderm_api.messaging.router.organization_members", lambda _: roster)
    monkeypatch.setattr("vetdietderm_api.auth.clinic_members", lambda *_: roster)
    path = "/inbox/telegram"
    with staff_client(api_app) as client:
        link = client.post(path + "/link").json()["url"]
        command = "/start " + link.split("?start=")[1]
        receive(1, command, 77)
        receive(2, command, 78)
        assert client.get(path).json()["pending_chat"] == "77"
        assert client.post(path + "/confirm", json={"chat_id": "78"}).status_code == 409
        assert client.post(path + "/confirm", json={"chat_id": "77"}).json()["connected"]
        receive(3, "/start", 77)
        with factory() as db:
            assert db.scalar(select(ClinicContact)) is None
        receive(4, "Private client question")
        contact = client.get("/inbox/conversations").json()[0]["contact_uuid"]
        assert staff_telegram.deliver_notice(factory)
        assert sent == [(77, "Новое обращение", {"reply_markup": {"inline_keyboard": [[{
            "text": "Открыть в Vet Space", "url": f"https://vet.example/messages?contact={contact}",
        }]]}})]
        thread = f"/contacts/{contact}"
        for _ in range(2):
            assert client.put(thread + "/assignee", json={"user_id": user}).status_code == 200
        assert staff_telegram.deliver_notice(factory)
        assert sent[-1][1] == "Вам назначено обращение"
        assert not staff_telegram.deliver_notice(factory)
        assert client.put(thread + "/status", json={"status": "waiting"}).status_code == 200
        receive(5, "More information")
        assert client.get("/inbox/conversations").json()[0]["status"] == "in_progress"
        assert staff_telegram.deliver_notice(factory)
        assert sent[-1][1] == "Сообщение требует ответа"
        assert client.put(path, json={"reply": False}).status_code == 200
        receive(6, "Another")
        assert not staff_telegram.deliver_notice(factory)
        assert client.put(thread + "/status", json={"status": "closed"}).status_code == 200
        receive(7, "New request")
        assert client.get("/inbox/conversations").json()[0]["status"] == "new"
        assert client.delete(path).status_code == 204
        assert staff_telegram.deliver_notice(factory)
        assert len(sent) == 3
        receive(8, "/start", 77)
        with factory() as db:
            assert db.scalar(select(ClinicContact).where(ClinicContact.telegram_chat_id == 77)) is not None


@pytest.mark.parametrize("outcome", ["confirmed", "not_modified", "rejected", "unconfirmed"])
def test_inline_edit_and_fallback(connected, api_app, staff_client, monkeypatch, outcome):
    factory, sent = connected
    path = "/clinic-bot/builder"
    with staff_client(api_app) as client:
        body = client.get(path).json()
        body["draft"]["flow"] = {
            "entry": "start", "first": "one", "routes": {"start": "one"},
            "steps": {
                "one": {"name": "Choose", "action": "message", "text": "First", "target": "two"},
                "two": {"name": "Review", "action": "message", "text": "Second", "target": "end"},
                "end": {"name": "Done", "action": "end", "text": "Done"},
            },
        }
        result = client.put(path, json=dict(body, publish=True))
        assert result.status_code == 200, result.text
        receive(1, "/start")
        assert delivery.process_next_delivery(factory)
        draft = result.json()
        draft["draft"]["flow"]["steps"]["two"]["text"] = "Unpublished"
        assert client.put(path, json=draft).status_code == 200
    edits = []
    monkeypatch.setattr(telegram, "update_bot_message", lambda token, method, data: edits.append((method, data)) or outcome)

    def click(number, data):
        with factory.begin() as db:
            bot = db.get(ClinicBot, UUID(CLINIC_ID))
            db.add(TelegramUpdate(clinic_id=bot.clinic_id, integration_id=bot.integration_id, bot_id=4321,
                   update_id=number, update_kind="callback_query", transport_status="complete",
                   payload={"callback_query": {"from": {"id": 42}, "data": data, "message": {
                       "chat": {"id": 42, "type": "private"}, "message_id": 801}}}))
        assert intake.process_next_business_update()

    next_button = sent[0][2]["reply_markup"]["inline_keyboard"][0][0]["callback_data"]
    click(2, next_button)
    click(3, next_button)
    assert delivery.process_next_delivery(factory)
    assert not delivery.process_next_delivery(factory)
    assert edits[0][0] == "editMessageText"
    assert edits[0][1]["text"] == "Second"
    assert len(sent) == (2 if outcome == "rejected" else 1)
    with factory() as db:
        history = db.scalars(select(ConversationMessage).where(ConversationMessage.direction == "outbound")
                             .order_by(ConversationMessage.created_at)).all()
        assert [row.body for row in history] == ["First", "Second"]
        assert history[-1].delivery_status == ("unconfirmed" if outcome == "unconfirmed" else "sent")
    if outcome == "confirmed":
        for number, label in [(4, "Назад"), (5, "Далее"), (6, "Главное меню")]:
            keyboard = edits[-1][1]["reply_markup"]["inline_keyboard"]
            click(number, next(row[0]["callback_data"] for row in keyboard if row[0]["text"] == label))
            assert delivery.process_next_delivery(factory)
        assert [edit[1]["text"] for edit in edits] == ["Second", "First", "Second", "First"]
        assert len(sent) == 1

def test_link_expiry_and_revocation(connected, api_app, staff_client, monkeypatch):
    from datetime import timedelta

    from vetdietderm_api.clock import utc_now
    from vetdietderm_api.messaging.models import StaffTelegram

    factory, sent = connected
    path = "/inbox/telegram"
    with staff_client(api_app) as owner:
        old = owner.post(path + "/link").json()["url"]
        with factory.begin() as db:
            db.scalar(select(StaffTelegram)).expires = utc_now() - timedelta(minutes=1)
        receive(1, "/start " + old.split("?start=")[1], 77)
        assert not owner.get(path).json()["pending_chat"]
        link = owner.post(path + "/link").json()["url"]
        receive(2, "/start " + link.split("?start=")[1], 77)
        with staff_client(api_app, "editor@example.test") as editor:
            assert not editor.get(path).json()["pending_chat"]
            assert editor.post(path + "/confirm", json={"chat_id": "77"}).status_code == 409
        assert owner.post(path + "/confirm", json={"chat_id": "77"}).json()["connected"]
        receive(3, "Private question")
        monkeypatch.setattr("vetdietderm_api.auth.clinic_members", lambda *_: [
            {"user_id": STAFF_IDS["owner@example.test"], "org_role": "viewer"},
        ])
        assert staff_telegram.deliver_notice(factory)
        assert not sent
        assert not owner.get(path).json()["connected"]
