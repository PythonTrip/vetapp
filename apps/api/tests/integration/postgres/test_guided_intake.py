"""Exercise editor permissions, isolated preview, and the normal Telegram update consumer."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from itertools import count
from uuid import UUID, uuid4

import httpx
from sqlalchemy import func, select

from tests.integration.postgres.test_conversation_intake import queue_update
from tests.postgres_auth_stub import CLINIC_ID, STAFF_IDS, response_for
from vetdietderm_api import auth
from vetdietderm_api import main
from vetdietderm_api.appointments.models import Appointment
from vetdietderm_api.clock import utc_now
from vetdietderm_api.messaging import delivery, intake, staff_telegram
from vetdietderm_api.owners import telegram
from vetdietderm_api.visits.models import VisitRequest
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.messaging.intake import _consume_update
from vetdietderm_api.messaging.models import ClinicConversation, ConversationMessage, StaffNotice, StaffTelegram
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
        stale_save = second_tab.put(PATH, json=stale_edit)
        assert stale_save.status_code == 409
        assert stale_save.json()["details"]["code"] == "stale_revision"
        assert isinstance(stale_save.json()["detail"], str)
        stale_publish = second_tab.post("/v1/staff" + PATH + "/publish", json=stale_edit)
        assert stale_publish.status_code == 409
        assert stale_publish.json()["error"]["details"]["code"] == "stale_revision"
        assert stale_publish.json()["error"]["message"]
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


def test_menu_handoff_retry_and_staff_interruption(api_app, staff_client, monkeypatch):
    async def idle():
        await asyncio.Event().wait()

    for worker in ("run_business_worker", "run_delivery_worker", "run_worker"):
        monkeypatch.setattr(main, worker, idle)
    factory = get_session_factory()
    clinic = UUID(CLINIC_ID)
    integration = uuid4()
    with factory.begin() as db:
        db.add(ClinicBot(clinic_id=clinic, bot_id=86, integration_id=integration, status="connected",
                         flow_running=True, flow={"entries": {"help": "old"}, "states": {"old": {"text": "Помощь"}}}))
    monkeypatch.setattr(telegram, "set_my_commands", lambda *_: True)
    numbers = count(1)

    def receive(chat, *, text=None, callback=None):
        number = next(numbers)
        msg = {"from": {"id": chat}, "chat": {"type": "private", "id": chat},
               "message_id": number, "date": 1600000000 + number}
        kind = "callback_query" if callback else "message"
        payload = {"from": msg["from"], "message": msg, "data": callback} if callback else {**msg, "text": text}
        with factory.begin() as db:
            event = TelegramUpdate(clinic_id=clinic, bot_id=86, integration_id=integration, update_id=number,
                                   update_kind=kind, payload={kind: payload})
            db.add(event)
            _consume_update(db, event)
            db.flush()
            _consume_update(db, event)

    def button(chat, label):
        with factory() as db:
            msg = db.scalars(select(ConversationMessage).where(
                ConversationMessage.telegram_chat_id == chat, ConversationMessage.reply_markup.is_not(None),
            ).order_by(ConversationMessage.occurred_at.desc())).first()
            return next(b["callback_data"] for row in msg.reply_markup["inline_keyboard"] for b in row if b["text"] == label)

    with staff_client(api_app) as staff:
        commands = staff.get("/clinic-bot/commands").json()["commands"]
        commands[0]["buttons"] = [dict(label=name, action="contact_clinic", row=0, order=i)
                                  for i, name in enumerate(["Опрос", "Связаться"])]
        assert staff.put("/clinic-bot/commands", json={"commands": commands}).status_code == 200
        data = staff.get(PATH).json()
        flow = data["template"]
        flow["entry"] = "help"
        assert data["entry_details"]["help"]["conflict"]
        occupied = staff.post(PATH + "/publish", json={"revision": 0, "draft": flow})
        assert occupied.status_code == 409
        assert occupied.json()["details"]["code"] == "occupied_entry"
        assert "/help" in occupied.json()["detail"]
        assert staff.get(PATH).json()["draft"] is None
        entry = next(k for k, v in data["entry_details"].items() if "Опрос" in v["label"])
        flow["entry"] = entry
        assert "Запрос передан" in data["entry_details"][entry]["replaces"]
        assert staff.post(PATH + "/publish", json={"revision": 0, "draft": flow}).status_code == 200
        for chat in (71, 72):
            receive(chat, text="/start")
            assert button(chat, "Опрос") == entry
            receive(chat, callback=entry)
        stale = button(71, "Хочу на приём")
        rows = staff.get("/inbox/conversations").json()
        paths = {int(r["local_name"]): f"/contacts/{r['contact_uuid']}/messages" for r in rows}
        def reply(chat):
            return staff.post(paths[chat], headers={"Idempotency-Key": str(uuid4())}, data={"text": "Ответ клиники"})
        assert reply(71).status_code == 201
        receive(71, callback=stale)
        receive(71, text="Продолжим в переписке")
        assert sum(m["author_label"] == "Бот клиники" for m in staff.get(paths[71]).json()) == 2
        receive(72, callback=button(72, "Хочу на приём"))
        receive(72, text="Черновой ответ")
        receive(72, callback=button(72, "Исправить"))
        receive(72, text="Актуальный ответ")
        confirm = button(72, "Отправить в клинику")
        receive(72, callback=confirm)
        receive(72, callback=confirm)
        messages = staff.get(paths[72]).json()
        requests = [m for m in messages if m["author_label"] == "Требует ответа"]
        assert len(requests) == 1 and requests[0]["body"] == "Причина: Хочу на приём\nПричина визита: Актуальный ответ"
        ack, = [m for m in messages if m["body"].startswith("Запрос передан")]
        sent = []
        def send(_token, _secret, chat, body, *_args, **_kwargs):
            sent.append((chat, body))
            if body == ack["body"] and sent.count((chat, body)) == 1:
                return telegram.BotSendResult("failed", error="test failure")
            return telegram.BotSendResult("sent", message_id=1000 + len(sent))
        monkeypatch.setattr(delivery, "decrypt_credential", lambda *_: "test")
        monkeypatch.setattr(telegram, "send_bot_message", send)
        while delivery.process_next_delivery(factory):
            pass
        assert (71, flow["steps"][flow["first"]]["text"]) not in sent
        stopped, = [m for m in staff.get(paths[71]).json() if m["delivery_error"] == "Опрос остановлен ответом сотрудника"]
        assert staff.post(f"/messages/{stopped['uuid']}/retry").status_code == 409
        assert any(m["uuid"] == ack["uuid"] and m["delivery_status"] == "failed" for m in staff.get(paths[72]).json())
        assert staff.post(f"/messages/{ack['uuid']}/retry").status_code == 200
        assert delivery.process_next_delivery(factory)
        assert sum(m["author_label"] == "Требует ответа" for m in staff.get(paths[72]).json()) == 1
        assert {r["local_name"] for r in staff.get("/inbox/conversations").json() if r["requires_reply"]} == {"71", "72"}
        assert reply(72).status_code == 201
        assert {r["local_name"] for r in staff.get("/inbox/conversations").json() if r["requires_reply"]} == {"71", "72"}
        assert delivery.process_next_delivery(factory)
        assert {r["local_name"] for r in staff.get("/inbox/conversations").json() if r["requires_reply"]} == {"71"}
        for chat in (71, 72):
            receive(chat, callback=entry)
            receive(chat, callback=button(chat, "Хочу на приём"))
        receive(71, text="Параллельное подтверждение")
        confirm = button(71, "Отправить в клинику")
        with ThreadPoolExecutor() as pool:
            confirmation = pool.submit(receive, 71, callback=confirm)
            assert reply(71).status_code == 201
            confirmation.result()
        receive(71, callback=confirm)
        raced = staff.get(paths[71]).json()
        markers = sum(m["author_label"] == "Требует ответа" for m in raced)
        assert markers <= 1 and sum(m["body"] == ack["body"] for m in raced) == markers
        with factory() as db:
            assert db.scalar(select(func.count()).select_from(IntakeRun).where(IntakeRun.active)) == 1
            for model in (VisitRequest, Appointment):
                assert db.scalar(select(func.count()).select_from(model)) == 0
        receive(71, text="/start")
        receive(71, callback=button(71, "Связаться"))
        assert any(m["author_label"] == "Запрос клиента" for m in staff.get(paths[71]).json())


def test_intake_routes_attachments_to_staff_without_advancing(api_app, staff_client, monkeypatch):
    async def idle():
        await asyncio.Event().wait()

    for worker in ("run_business_worker", "run_delivery_worker", "run_worker"):
        monkeypatch.setattr(main, worker, idle)
    factory = get_session_factory()
    clinic = UUID(CLINIC_ID)
    owner, doctor = [UUID(STAFF_IDS[f"{role}@example.test"]) for role in ("owner", "editor")]
    integration = uuid4()
    with factory.begin() as db:
        db.add(ClinicBot(clinic_id=clinic, bot_id=4321, integration_id=integration, status="connected",
                         token="test"))
        for user, chat, subscribed in ((owner, 77, True), (doctor, 78, True), (uuid4(), 79, False)):
            db.add(StaffTelegram(clinic_id=clinic, user_id=user, bot_id=4321, chat_id=chat,
                                 linked_at=utc_now(), preferences={"new": subscribed, "reply": subscribed}))

    files = {"voice": b"OggSvoice", "photo": b"\xff\xd8\xffphoto"}
    config = staff_telegram.get_settings().model_copy(update={"FRONTEND_URL": "https://vet.example"})
    monkeypatch.setattr(staff_telegram, "get_settings", lambda: config)
    monkeypatch.setattr("vetdietderm_api.messaging.content.decrypt_credential", lambda *_: "test")
    monkeypatch.setattr("vetdietderm_api.messaging.content.download_bot_file",
                        lambda _token, file_id, **_: files[file_id])
    monkeypatch.setattr(staff_telegram, "decrypt_credential", lambda *_: "test")
    monkeypatch.setattr(staff_telegram, "active_member", lambda *_: {"org_role": "member"})
    sent = []

    def send(_token, _secret, chat, body, attachment, *args, **kwargs):
        sent.append((chat, body, attachment))
        return telegram.BotSendResult("sent", message_id=1000 + len(sent))

    monkeypatch.setattr(telegram, "send_bot_message", send)

    with staff_client(api_app) as staff:
        flow = staff.get(PATH).json()["template"]
        flow["entry"] = "help"
        assert staff.post(PATH + "/publish", json={"revision": 0, "draft": flow}).status_code == 200
        queue_update(1, 1, "/help")
        assert intake.process_next_business_update()
        with factory.begin() as db:
            run = db.scalar(select(IntakeRun))
            db.add(TelegramUpdate(
                clinic_id=clinic, bot_id=4321, integration_id=integration, update_id=2,
                update_kind="callback_query", transport_status="complete",
                payload={"callback_query": {
                    "id": "2", "from": {"id": 42}, "data": f"intake:{run.cursor}:option-0",
                    "message": {"chat": {"id": 42, "type": "private"}, "message_id": 101},
                }},
            ))
        assert intake.process_next_business_update()
        with factory() as db:
            run = db.scalar(select(IntakeRun))
            before = (run.revision, run.cursor, run.state)
            assert run.active and run.state["path"][-1]["step"] == "visit"

        voice_id = queue_update(3, 3, None, voice={"file_id": "voice", "file_size": len(files["voice"])})
        assert intake.process_next_business_update()
        with factory.begin() as db:
            db.get_one(TelegramUpdate, voice_id).business_consumed_at = None
        assert intake.process_next_business_update()
        assert staff_telegram.deliver_notice(factory)
        assert staff_telegram.deliver_notice(factory)
        assert not staff_telegram.deliver_notice(factory)
        assert sorted(sent) == [
            (77, None, ("audio/ogg", files["voice"])),
            (78, None, ("audio/ogg", files["voice"])),
        ]

        with factory.begin() as db:
            thread = db.scalar(select(ClinicConversation))
            thread.assignee_user_id = doctor
            contact_id = thread.contact_uuid
        queue_update(
            4, 4, None, caption="Фото пациента", photo=[{"file_id": "photo", "file_size": len(files["photo"])}],
        )
        assert intake.process_next_business_update()
        assert staff_telegram.deliver_notice(factory)
        assert not staff_telegram.deliver_notice(factory)
        assert sent[2:] == [(78, "Фото пациента", ("image/jpeg", files["photo"]))]
        with factory() as db:
            run = db.scalar(select(IntakeRun))
            assert run.active and (run.revision, run.cursor, run.state) == before
            notices = db.execute(
                select(StaffNotice.user_id, ConversationMessage.telegram_message_id,
                       ConversationMessage.opens_reply_request)
                .join(ConversationMessage, ConversationMessage.uuid == StaffNotice.source_message_uuid)
            ).all()
            assert set(notices) == {(owner, 3, True), (doctor, 3, True), (doctor, 4, True)}

        path = f"/contacts/{contact_id}/messages"
        messages = [m for m in staff.get(path).json() if m["has_attachment"]]
        assert {(m["attachment_kind"], m["body"]) for m in messages} == {("voice", None), ("image", "Фото пациента")}
        assert len(messages) == 2
        assert staff.get("/inbox/conversations").json()[0]["requires_reply"]
        queue_update(5, 5, "Причина визита")
        assert intake.process_next_business_update()
        with factory() as db:
            run = db.scalar(select(IntakeRun))
            assert run.active and run.revision == before[0] and run.cursor != before[1]
            visit, = [step for step in run.state["path"] if step["step"] == "visit"]
            assert visit["answer"]["value"] == "Причина визита"
        reply = staff.post(path, headers={"Idempotency-Key": str(uuid4())}, data={"text": "Ответ клиники"})
        assert reply.status_code == 201, reply.text
        with factory() as db:
            run = db.scalar(select(IntakeRun))
            assert not run.active and run.state["status"] == "cancelled"


def test_entry_preview_tracks_published_question_when_draft_is_rebound(api_app, staff_client):
    with staff_client(api_app) as staff:
        commands = staff.get("/clinic-bot/commands").json()["commands"]
        button_id = uuid4()
        commands[0]["buttons"] = [
            {"id": str(button_id), "label": "Связаться", "action": "contact_clinic", "row": 0, "order": 0},
        ]
        assert staff.put("/clinic-bot/commands", json={"commands": commands}).status_code == 200
        button = f"cmd:{button_id.hex}"
        data = staff.get(PATH).json()
        default_entries = data["entry_details"]
        flow = data["template"]
        flow["entry"] = "help"
        opening = flow["steps"][flow["first"]]
        live_reply = " · ".join([opening["text"], *(option["text"] for option in opening["options"]), "Отменить"])
        published = staff.post(PATH + "/publish", json={"revision": 0, "draft": flow})
        assert published.status_code == 200, published.text
        assert published.json()["entry_details"]["help"]["replaces"] == live_reply

        flow["entry"] = button
        opening["text"] = "Новый первый вопрос"
        saved = staff.put(PATH, json={"revision": 1, "draft": flow})
        assert saved.status_code == 200, saved.text
        for response in (saved, staff.get(PATH)):
            entries = response.json()["entry_details"]
            assert entries["help"]["replaces"] == live_reply
            assert entries[button] == default_entries[button]

        rebound = staff.post(PATH + "/publish", json={"revision": 2, "draft": flow})
        assert rebound.status_code == 200, rebound.text
        for response in (rebound, staff.get(PATH)):
            entries = response.json()["entry_details"]
            assert entries["help"] == default_entries["help"]
            assert entries[button]["replaces"].startswith(opening["text"] + " · ")

