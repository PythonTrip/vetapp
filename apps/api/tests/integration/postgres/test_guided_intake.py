"""Exercise editor permissions, isolated preview, and the normal Telegram update consumer."""
from copy import deepcopy
from itertools import count
from uuid import UUID, uuid4

import httpx
from sqlalchemy import func, select

from tests.postgres_auth_stub import CLINIC_ID, response_for
from vetdietderm_api import auth
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.messaging.intake import _consume_update
from vetdietderm_api.messaging.models import ClinicConversation, ConversationMessage
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.telegram.models import TelegramUpdate
from vetdietderm_bot_builder.models import IntakeDraft, IntakeRun, IntakeVersion

PATH = "/clinic-bot/intake"


def test_editor_permissions_conflict_and_preview(api_app, staff_client):
    with staff_client(api_app) as staff, staff_client(api_app) as second_tab:
        empty = staff.get(PATH).json()
        stale_revision = second_tab.get(PATH).json()["revision"]
        assert empty["draft"] is None
        flow = empty["template"]
        flow["entry"] = "help"
        flow["steps"]["followup"]["text"] = "Что изменилось после визита?"
        body = {"revision": 0, "draft": flow}
        saved = staff.put(PATH, json=body)
        assert saved.status_code == 200 and saved.json()["revision"] == 1
        assert staff.get(PATH).json()["draft"] == flow
        stale_edit = {"revision": stale_revision, "draft": flow}
        assert second_tab.put(PATH, json=stale_edit).status_code == 409
        assert second_tab.post(PATH + "/publish", json=stale_edit).status_code == 409
        body["revision"] = 1
        assert staff.post(PATH + "/publish", json=body).json()["published"] == 2
        broken = deepcopy(flow)
        broken["steps"]["visit"]["target"] = "visit"
        response = staff.post(PATH + "/publish", json={"revision": 2, "draft": broken})
        assert response.status_code == 422 and response.json()["detail"]["step"] == "visit"
        persisted = staff.get(PATH).json()
        assert persisted["draft"] == flow and persisted["revision"] == persisted["published"] == 2

    with staff_client(api_app, "editor@example.test") as doctor:
        for prefix in ("", "/v1/staff"):
            url = prefix + PATH
            loaded = doctor.get(url)
            assert loaded.status_code == 200, loaded.text
            assert loaded.json()["draft"] == flow
            assert doctor.put(url, json=body).status_code == 403
            assert doctor.post(url + "/publish", json=body).status_code == 403
            events = []
            def preview(kind, value):
                events.append({"kind": kind, "value": value})
                result = doctor.post(url + "/preview", json={"draft": flow, "events": events})
                assert result.status_code == 200, result.text
                return result.json()
            assert preview("text", "раз")["emitted"]
            assert not preview("text", "два")["emitted"]
            assert preview("button", "handoff")["state"]["status"] == "review"
            preview("button", "back")
            assert preview("button", "option-0")["prompt"]["text"] == flow["steps"]["visit"]["text"]
            assert "старое" in preview("text", "старое")["prompt"]["text"]
            preview("button", "back")
            preview("button", "back")
            assert preview("button", "option-1")["prompt"]["text"] == flow["steps"]["followup"]["text"]
            summary = preview("text", "актуальное")["prompt"]["text"]
            assert "Вопрос владельца: актуальное" in summary and "старое" not in summary
            assert preview("button", "confirm")["state"]["status"] == "confirmed"
            events.clear()
            preview("button", "option-0")
            cancelled = preview("button", "cancel")
            assert cancelled["state"]["status"] == "cancelled" and cancelled["result"] is None
    with get_session_factory()() as db:
        for model in (IntakeRun, ClinicConversation, ConversationMessage, TelegramUpdate):
            assert db.scalar(select(func.count()).select_from(model)) == 0


def test_working_dialog_is_pinned_to_publication(api_app, staff_client):
    clinic = UUID(CLINIC_ID)
    update_ids = count(1)
    integration = uuid4()

    def deliver(chat, *, text=None, button=None):
        with get_session_factory()() as db:
            number = next(update_ids)
            message = {"from": {"id": chat}, "chat": {"type": "private", "id": chat},
                       "message_id": number, "date": 1600000000 + number}
            if button:
                previous = db.scalars(select(ConversationMessage).where(
                    ConversationMessage.telegram_chat_id == chat, ConversationMessage.direction == "outbound",
                ).order_by(ConversationMessage.occurred_at.desc())).first()
                callback = next(b["callback_data"] for row in previous.reply_markup["inline_keyboard"]
                                for b in row if b["text"] == button)
                kind = "callback_query"
                payload = {"from": {"id": chat}, "message": message, "data": callback}
            else:
                kind = "message"
                payload = {**message, "text": text}
            event = TelegramUpdate(clinic_id=clinic, bot_id=86, integration_id=integration, update_id=number,
                                   update_kind=kind, payload={kind: payload})
            db.add(event)
            _consume_update(db, event)
            db.commit()

    with staff_client(api_app) as staff, get_session_factory()() as db:
        db.add(ClinicBot(clinic_id=clinic, bot_id=86, integration_id=integration, status="connected"))
        db.commit()
        flow = staff.get(PATH).json()["template"]
        flow["entry"] = "help"
        old_question = flow["steps"]["followup"]["text"]
        assert staff.post(PATH + "/publish", json={"revision": 0, "draft": flow}).status_code == 200
        deliver(71, text="/help")
        flow["steps"]["followup"]["text"] = "Новый вопрос"
        assert staff.post(PATH + "/publish", json={"revision": 1, "draft": flow}).status_code == 200
        deliver(72, text="/help")
        for chat, expected in [(71, old_question), (72, "Новый вопрос")]:
            deliver(chat, text="раз")
            deliver(chat, text="два")
            deliver(chat, button="Вопрос после приёма")
            lines = db.scalars(select(ConversationMessage.body).where(ConversationMessage.telegram_chat_id == chat)
                               .order_by(ConversationMessage.occurred_at)).all()
            assert "раз" in lines and "два" in lines and lines[-1] == expected
            assert sum(line.startswith("Выберите вариант ответа.") for line in lines) == 1
        deliver(71, button="Отменить")
        deliver(72, text="старое")
        deliver(72, button="Исправить")
        deliver(72, button="Назад")
        deliver(72, button="Хочу на приём")
        deliver(72, text="актуальное")
        deliver(72, button="Отправить в клинику")
        old, new = db.scalars(select(IntakeRun).order_by(IntakeRun.revision)).all()
        assert not old.active and old.state["status"] == "cancelled"
        assert not new.active and new.state["status"] == "confirmed"
        assert [v["answer"]["value"] for v in new.state["path"] if v["answer"]] == ["Хочу на приём", "актуальное"]
        assert new.state["run_id"] == str(new.uuid)
        assert old.result is None and new.result["run_id"] == str(new.uuid)
        assert new.result["reason"] == "Хочу на приём"
        assert new.result["answers"][-1] == {"label": "Причина визита", "value": "актуальное"}
        assert db.get(IntakeDraft, clinic).published == 2 and db.get(IntakeVersion, (clinic, 1)).definition


def test_drafts_are_clinic_scoped(api_app, staff_client, monkeypatch):
    with staff_client(api_app) as staff:
        flow = staff.get(PATH).json()["template"]
        flow["entry"] = "start"
        assert staff.post(PATH + "/publish", json={"revision": 0, "draft": flow}).status_code == 200
    second = str(uuid4())

    def upstream(method, path, body=None, token=None):
        code, payload = response_for(method, path.replace(second, CLINIC_ID), body, token)
        if path == "/me" and code == 200:
            payload["organization"]["org_id"] = second
            payload["organization"]["org_role"] = "admin"
        return httpx.Response(code, json=payload)

    monkeypatch.setattr(auth, "upstream", upstream)
    with staff_client(api_app, "editor@example.test") as other:
        empty = other.get(PATH, params={"clinic_id": CLINIC_ID}).json()
        assert empty["draft"] is None and empty["published"] is None
        flow["entry"] = "help"
        assert other.put(PATH, json={"revision": 0, "draft": flow, "clinic_id": CLINIC_ID}).status_code == 200
    with get_session_factory()() as db:
        assert db.get(IntakeDraft, UUID(CLINIC_ID)).definition["entry"] == "start"
        assert db.get(IntakeDraft, UUID(second)).definition["entry"] == "help"

