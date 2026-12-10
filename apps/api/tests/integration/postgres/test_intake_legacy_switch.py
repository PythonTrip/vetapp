from uuid import UUID, uuid4

from sqlalchemy import select

from tests.postgres_auth_stub import CLINIC_ID
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.messaging import delivery
from vetdietderm_api.messaging.intake import _consume_update
from vetdietderm_api.messaging.models import ConversationMessage
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.owners import telegram
from vetdietderm_api.telegram.models import TelegramUpdate
from vetdietderm_bot_builder.models import BotDialog, IntakeRun
from vetdietderm_bot_builder.intake_runtime import PROMPT_EXPIRED


def receive_text(factory, integration, number, text):
    with factory.begin() as db:
        event = TelegramUpdate(
            clinic_id=UUID(CLINIC_ID), bot_id=86, integration_id=integration, update_id=number,
            update_kind="message", payload={"message": {
                "chat": {"id": 71, "type": "private"}, "from": {"id": 71},
                "message_id": number, "date": 1600000000 + number, "text": text,
            }},
        )
        db.add(event)
        _consume_update(db, event)


def test_legacy_entry_takes_over_an_intake_question(api_app, staff_client):
    clinic = UUID(CLINIC_ID)
    integration = uuid4()
    factory = get_session_factory()
    with factory.begin() as db:
        db.add(ClinicBot(
            clinic_id=clinic, bot_id=86, username="ClinicBot", integration_id=integration,
            status="connected", flow_running=True, flow={
                "entries": {"help": "menu"},
                "states": {"menu": {"text": "Menu", "transitions": {"Details": "details"}},
                           "details": {"text": "Legacy details"}},
            },
        ))

    with staff_client(api_app) as staff:
        path = "/clinic-bot/intake"
        draft = staff.get(path).json()["template"]
        draft.update(entry="start", first="visit")
        assert staff.post(path + "/publish", json={"revision": 0, "draft": draft}).status_code == 200

    receive_text(factory, integration, 1, "/start")
    receive_text(factory, integration, 2, "/help@OtherBot")
    receive_text(factory, integration, 3, "/unbound")
    with factory() as db:
        assert db.scalars(select(IntakeRun)).one().active
    receive_text(factory, integration, 4, "/help@ClinicBot")
    receive_text(factory, integration, 5, "Details")
    with factory() as db:
        run = db.scalars(select(IntakeRun)).one()
        assert not run.active and run.state["status"] == "cancelled"
        assert run.state["path"][-1]["answer"] is None
        assert db.get(BotDialog, run.conversation_uuid).state == "details"
        replies = db.scalars(select(ConversationMessage.body).where(
            ConversationMessage.direction == "outbound",
        ).order_by(ConversationMessage.occurred_at)).all()
        assert replies[-2:] == ["Menu", "Legacy details"]


def test_restart_suppresses_both_chunks_of_delayed_review(api_app, staff_client, monkeypatch):
    factory = get_session_factory()
    integration = uuid4()
    with factory.begin() as db:
        db.add(ClinicBot(clinic_id=UUID(CLINIC_ID), bot_id=86, integration_id=integration, status="connected"))
    with staff_client(api_app) as staff:
        draft = staff.get("/clinic-bot/intake").json()["template"]
        draft.update(entry="start", first="visit")
        assert staff.post("/clinic-bot/intake/publish", json={"revision": 0, "draft": draft}).status_code == 200

    sent = []
    def send(_token, _secret, _chat, body, *_args, **_kwargs):
        sent.append(body)
        if len(sent) == 2:
            return telegram.BotSendResult("retry", retry_after=3600)
        return telegram.BotSendResult("sent", message_id=200 + len(sent))

    monkeypatch.setattr(delivery, "decrypt_credential", lambda *_: "test")
    monkeypatch.setattr(telegram, "send_bot_message", send)
    receive_text(factory, integration, 1, "/start")
    assert delivery.process_next_delivery(factory)
    receive_text(factory, integration, 2, "А" * 4096)
    assert delivery.process_next_delivery(factory)
    receive_text(factory, integration, 3, "/start")
    while delivery.process_next_delivery(factory):
        pass
    delayed_review = select(ConversationMessage).where(
        ConversationMessage.idempotency_key.startswith("intake:86:2:"),
    ).order_by(ConversationMessage.idempotency_key)
    with factory.begin() as db:
        first, last = db.scalars(delayed_review).all()
        assert first.delivery_status == "queued" and first.next_attempt_at is not None
        assert last.delivery_error == PROMPT_EXPIRED
        first.next_attempt_at = None
    assert delivery.process_next_delivery(factory)
    with factory() as db:
        assert all(m.delivery_error == PROMPT_EXPIRED for m in db.scalars(delayed_review))
    assert len(sent) == 3 and sent[0] == sent[2] == draft["steps"]["visit"]["text"]
