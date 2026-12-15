from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from tests.postgres_auth_stub import CLINIC_ID
from tests.integration.postgres.test_intake_legacy_switch import receive_text
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.messaging.intake import _consume_update
from vetdietderm_api.messaging.models import ConversationMessage
from vetdietderm_api.owners import telegram
from vetdietderm_api.telegram.models import TelegramUpdate
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_bot_builder.models import IntakeRun

PATH = "/clinic-bot/builder"


def test_atomic_workspace_and_navigation(api_app, staff_client):
    factory = get_session_factory()
    with staff_client(api_app) as staff:
        initial = staff.get(PATH).json()
        draft = initial["draft"]
        draft["commands"][0]["reply_document"]["blocks"][0]["text"] = "Welcome"
        draft["fallback"]["enabled"] = True
        draft["fallback"]["reply_document"]["blocks"][0]["text"] = "Unknown"
        draft["flow"] = {
            "entry": "start", "first": "ask", "routes": {"start": "ask", "help": "jump"},
            "introductions": ["start"],
            "steps": {
                "ask": {"name": "Question", "action": "question", "text": "Name?", "label": "Name", "target": "finish"},
                "finish": {"name": "Done", "action": "end", "text": "Done"},
                "jump": {"name": "Go", "action": "transition", "text": "", "target": "/start"},
            },
        }
        saved = staff.put(PATH, json=initial)
        assert saved.status_code == 200, saved.text
        assert staff.get(PATH).json()["revision"] == 1
        assert staff.get("/clinic-bot/commands").json()["commands"][0]["reply_text"] != "Welcome"
        assert not staff.get("/clinic-bot/unknown-command").json()["enabled"]
        assert staff.put(PATH, json=initial).status_code == 409
        body = dict(saved.json(), publish=True)
        body["draft"]["flow"]["steps"]["jump"]["target"] = "/help"
        assert staff.put(PATH, json=body).status_code == 422
        assert staff.get(PATH).json()["published"] is None
        body["draft"]["flow"]["steps"]["jump"]["target"] = "/start"
        published = staff.put(PATH, json=body)
        assert published.status_code == 200, published.text
        assert published.json()["published"] == 2
        assert staff.get("/clinic-bot/unknown-command").json()["reply_text"] == "Unknown"
        assert staff.get("/clinic-bot/commands").json()["commands"][0]["reply_text"] == "Welcome"
    with staff_client(api_app, "editor@example.test") as doctor:
        assert doctor.put(PATH, json=published.json()).status_code == 403
    integration = uuid4()
    with factory.begin() as db:
        db.add(ClinicBot(clinic_id=UUID(CLINIC_ID), bot_id=86, integration_id=integration, status="connected"))
    for number, text in enumerate(["/help", "/start", "Bob", "/start", "/other"], 1):
        receive_text(factory, integration, number, text)
    with factory() as db:
        assert not db.scalar(select(IntakeRun).where(IntakeRun.active))
        assert db.scalars(select(ConversationMessage.body).where(
            ConversationMessage.direction == "outbound",
        ).order_by(ConversationMessage.occurred_at)).all() == [
            "Welcome", "Name?", "Welcome", "Name?", "Done", "Welcome", "Name?", "Unknown",
        ]


def test_message_attachments_survive_draft_sweep_and_old_revision(api_app, staff_client):
    from tests.integration.postgres.test_command_draft_files import age, stored, sweep, upload
    from vetdietderm_api.owners.models import ClinicBotCommandFile

    with staff_client(api_app) as staff:
        initial = staff.get(PATH).json()
        file = upload(staff, "/clinic-bot/commands", "result.png", uuid4())
        initial["draft"]["commands"][0]["reply_document"]["blocks"][0]["text"] = ""
        initial["draft"]["flow"] = {
            "entry": "start", "first": "doc", "routes": {"start": "doc"},
            "steps": {
                "doc": {"name": "File", "action": "message", "text": "", "file_ids": [file],
                        "document": {"version": 1, "blocks": [{"text": "Result", "quote": False,
                                      "marks": [{"start": 0, "end": 6, "type": "bold"}]}]},
                        "options": [{"text": "Read", "target": "https://example.org"},
                                    {"text": "OK", "target": "end"}]},
                "end": {"name": "End", "action": "end", "text": "OK"},
            },
        }
        saved = staff.put(PATH, json=initial)
        assert saved.status_code == 200, saved.text
        assert saved.json()["files"][0]["id"] == file
        age(ClinicBotCommandFile, file, hours=999)
        sweep()
        assert stored(ClinicBotCommandFile, file)
        published = staff.put(PATH, json=dict(saved.json(), publish=True))
        assert published.status_code == 200, published.text
        assert published.json()["draft"]["flow"]["steps"]["doc"]["text"] == "<b>Result</b>"
        assert staff.get(PATH, params={"published": True}).json()["draft"] == published.json()["draft"]
        sweep()
        assert stored(ClinicBotCommandFile, file)

    factory = get_session_factory()
    integration = uuid4()
    with factory.begin() as db:
        db.add(ClinicBot(clinic_id=UUID(CLINIC_ID), bot_id=86, integration_id=integration, status="connected"))
    receive_text(factory, integration, 1, "/start")
    receive_text(factory, integration, 2, "/help")
    with factory() as db:
        assert not db.scalar(select(IntakeRun).where(IntakeRun.active))
        attachment, text, simple = db.scalars(select(ConversationMessage).where(
            ConversationMessage.direction == "outbound",
        ).order_by(ConversationMessage.occurred_at)).all()
        assert attachment.attachment_file_name == "result.png"
        assert attachment.reply_group == text.reply_group
        assert text.body == "<b>Result</b>" and text.body_parse_mode == "HTML"
        assert text.reply_markup["inline_keyboard"][0][0]["url"] == "https://example.org"
        assert simple.body


@pytest.mark.parametrize("questionnaire", [False, True], ids=["visit", "questionnaire"])
def test_published_plugin_hands_one_request_to_inbox(api_app, staff_client, monkeypatch, questionnaire):
    factory = get_session_factory()
    clinic = UUID(CLINIC_ID)
    integration = uuid4()
    with factory.begin() as db:
        db.add(ClinicBot(clinic_id=clinic, bot_id=86, integration_id=integration, status="connected"))
    monkeypatch.setattr(telegram, "set_my_commands", lambda *_: True)

    def press(number, label):
        with factory.begin() as db:
            prompt = db.scalars(select(ConversationMessage)
                .where(ConversationMessage.reply_markup.is_not(None))
                .order_by(ConversationMessage.occurred_at.desc())).first()
            callback = next(b["callback_data"] for row in prompt.reply_markup["inline_keyboard"]
                            for b in row if b["text"] == label)
            sender = {"id": 71}
            event = TelegramUpdate(
                clinic_id=clinic, bot_id=86, integration_id=integration, update_id=number,
                update_kind="callback_query", payload={"callback_query": {
                    "from": sender, "message": {"message_id": number, "chat": {"id": 71, "type": "private"}},
                    "data": callback,
                }},
            )
            db.add(event)
            _consume_update(db, event)
            db.flush()
            _consume_update(db, event)

    with staff_client(api_app) as staff:
        initial = staff.get(PATH).json()
        initial["draft"]["commands"].append({
            "name": "visit", "menu_label": "Запись в клинику", "enabled": True, "show_in_menu": True,
            "reply_document": {"version": 1, "blocks": [{"text": "Запросить запись", "quote": False, "marks": []}]},
        })
        flow = {
            "entry": "visit", "first": "visit_reason", "routes": {"visit": "visit_reason"}, "steps": {
                "visit_reason": {"action": "choice", "text": "Тип визита?", "label": "Причина",
                                 "options": [{"text": "Первичный приём", "target": "visit_pet"},
                                             {"text": "Повторный приём", "target": "visit_pet"}]},
                "visit_pet": {"action": "question", "text": "Кличка и возраст?", "label": "Питомец",
                              "target": "visit_details"},
                "visit_details": {"action": "question", "text": "Жалобы и удобный день?",
                                  "label": "Жалобы и удобное время", "target": "visit_review"},
                "visit_review": {"action": "handoff", "text": "Проверьте анкету."},
            },
        }
        for key, step in flow["steps"].items():
            step.update(name=key, owner="visit")
        if questionnaire:
            initial["draft"]["commands"][-1]["plugin"] = {
                "type": "questionnaire", "version": 1, "settings": {},
            }
            flow["introductions"] = ["visit"]
            reason = flow["steps"]["visit_reason"]
            reason["label"] = "Тип визита"
        initial["draft"]["flow"] = flow
        preview = staff.post("/clinic-bot/intake/preview", json={"draft": flow, "events": []})
        assert preview.status_code == 200 and preview.json()["prompt"]["text"] == "Тип визита?"
        assert staff.get("/inbox/conversations").json() == []
        if questionnaire:
            events = [{"kind": "button", "value": "option-0"}, {"kind": "text", "value": "Бим, 4 года"},
                      {"kind": "text", "value": "Зуд, удобно во вторник"}, {"kind": "button", "value": "confirm"}]
            confirmed = staff.post("/clinic-bot/intake/preview", json={
                "draft": flow, "events": events, "questionnaire": True,
            })
            assert confirmed.status_code == 200, confirmed.text
            assert confirmed.json()["result"]["reason"] is None
            assert confirmed.json()["result"]["answers"][0] == {"label": "Тип визита", "value": "Первичный приём"}
            branch = reason["options"][1]
            branch["target"] = "visit_review"
            assert staff.put(PATH, json={**initial, "publish": True}).status_code == 422
            reason["options"].pop()
            assert staff.put(PATH, json={**initial, "publish": True}).status_code == 422
            reason["options"].append({**branch, "target": "visit_pet"})
        publication = staff.put(PATH, json={**initial, "publish": True})
        assert publication.status_code == 200 and publication.json()["published"], publication.text

        receive_text(factory, integration, 1, "/visit")
        press(2, "Первичный приём")
        receive_text(factory, integration, 3, "Бим, 4 года")
        receive_text(factory, integration, 4, "Зуд, удобно во вторник")
        press(5, "Отправить в клинику")

        dialog, = staff.get("/inbox/conversations").json()
        assert dialog["requires_reply"]
        messages = staff.get(f"/contacts/{dialog['contact_uuid']}/messages").json()
        handoff, = [m for m in messages if m["author_label"] == "Требует ответа"]
        assert "Бим, 4 года" in handoff["body"] and "Зуд, удобно во вторник" in handoff["body"]
        if questionnaire:
            assert any(m["body"] == "Запросить запись" for m in messages)
            assert "Тип визита: Первичный приём" in handoff["body"]
            assert "Причина:" not in handoff["body"]
        else:
            assert "Причина: Первичный приём" in handoff["body"]
        assert staff.get("/appointments").json() == []
