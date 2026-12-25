import json
import time
from base64 import b64decode
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from email import policy
from email.parser import BytesParser
from threading import Event
from uuid import UUID, uuid4

import httpx
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import sessionmaker

from tests.integration.postgres.test_conversation_intake import queue_update
from tests.postgres_auth_stub import CLINIC_ID, STAFF_IDS
from vetdietderm_api import auth
from vetdietderm_api.auth_models import BrowserSession
from vetdietderm_api.clock import utc_now
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.messaging import delivery, intake, staff_telegram
from vetdietderm_api.messaging.content import CONVERSATION_MAX_BYTES
from vetdietderm_api.messaging.models import ClinicContact, ClinicConversation, ConversationMessage, StaffNotice, StaffTelegram
from vetdietderm_api.owners import telegram
from vetdietderm_api.owners.bot_crypto import encrypt_secret
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.settings import get_settings
from vetdietderm_api.telegram.models import TelegramUpdate

REAL_SEND_BOT_MESSAGE = telegram.send_bot_message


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


# A 40 ms mono Opus recording of silence, encoded in an Ogg container.
VOICE = b64decode(
    "T2dnUwACAAAAAAAAAABt0QsqAAAAAJlDYB0BE09wdXNIZWFkAQE4AYC7AAAAAABPZ2dTAAAAAAAAAAAAAG3RCyoBAAAAHzalRQE8T3B1c1Rh"
    "Z3MMAAAATGF2ZjYzLjEuMTAwAQAAABwAAABlbmNvZGVyPUxhdmM2My4xLjEwMCBsaWJvcHVzT2dnUwAEuAgAAAAAAABt0QsqAgAAAFlkK0sD"
    "AwMD+P/++P/++P/+"
)


@pytest.fixture
def telegram_voice_chat(connected, monkeypatch):
    factory, _ = connected
    clinician, colleague = [UUID(STAFF_IDS[email]) for email in ("owner@example.test", "editor@example.test")]
    monkeypatch.setattr("vetdietderm_api.auth.clinic_members", lambda *_: [
        {"user_id": str(user), "org_role": "member", "display_name": f"Врач {number}"}
        for number, user in enumerate((clinician, colleague), 1)
    ])
    with factory.begin() as db:
        for chat_id, user in ((77, clinician), (78, colleague)):
            db.add(StaffTelegram(clinic_id=UUID(CLINIC_ID), user_id=user, bot_id=4321, chat_id=chat_id,
                                 linked_at=utc_now(), preferences={"new": True, "reply": True}))

    monkeypatch.setattr(telegram, "send_bot_message", REAL_SEND_BOT_MESSAGE)
    calls = []

    def telegram_request(_transport, request):
        assert request.url.host == "api.telegram.org"
        method = request.url.path.rsplit("/", 1)[-1]
        if method == "getFile":
            file_id = request.url.params["file_id"]
            if file_id == "timeout":
                raise httpx.ReadTimeout("test timeout", request=request)
            if file_id == "oversized-rejection":
                return httpx.Response(400, json={"ok": False, "description": "Bad Request: file is too big"})
            result = {"file_path": f"voice/{file_id}"}
            if file_id == "oversized-metadata":
                result["file_size"] = CONVERSATION_MAX_BYTES + 1
            return httpx.Response(200, json={"ok": True, "result": result})
        if request.method == "GET":
            assert method != "oversized-metadata"
            if method == "oversized-stream":
                return httpx.Response(200, content=VOICE.ljust(CONVERSATION_MAX_BYTES + 1))
            return httpx.Response(200, content=b"not Ogg" if method == "invalid" else VOICE)
        if method == "sendVoice":
            content_type = request.headers["Content-Type"].encode("ascii")
            multipart = BytesParser(policy=policy.default).parsebytes(
                b"Content-Type: " + content_type + b"\r\n\r\n" + request.read()
            )
            data = {part.get_param("name", header="content-disposition"): part for part in multipart.iter_parts()}
            voice = data.pop("voice")
            assert voice.get_payload(decode=True) == VOICE
            assert voice.get_content_type() == "audio/ogg"
            assert voice.get_filename().endswith(".ogg")
            fields = {name: part.get_payload(decode=True).decode("utf-8") for name, part in data.items()}
        else:
            assert method == "sendMessage"
            fields = json.loads(request.read())
        calls.append((method, fields))
        return httpx.Response(200, json={"ok": True, "result": {"message_id": 800 + len(calls)}})

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", telegram_request)
    queue_update(1, 1, None, voice={"file_id": "client-voice", "duration": 1})
    assert intake.process_next_business_update()
    assert staff_telegram.deliver_notice(factory)
    assert staff_telegram.deliver_notice(factory)
    assert {data["chat_id"] for method, data in calls if method == "sendVoice"} == {"77", "78"}
    with factory.begin() as db:
        thread = db.scalar(select(ClinicConversation))
        thread.assignee_user_id = clinician
        contact_id = thread.contact_uuid
        quotes = {notice.telegram_chat_id: notice.telegram_message_id for notice in db.scalars(select(StaffNotice))}

    def reply(update_id, file_id, *, chat_id=77, caption=None, **voice_fields):
        queue_update(update_id, update_id, None, sender_id=chat_id, chat_id=chat_id,
                     reply_to_message={"message_id": quotes[chat_id]}, caption=caption,
                     voice={"file_id": file_id, "duration": 1, **voice_fields})
        assert intake.process_next_business_update()

    return factory, calls, reply, clinician, colleague, contact_id


def test_staff_voice_replies_use_send_voice_without_file_name(telegram_voice_chat, api_app, staff_client):
    factory, calls, reply, clinician, colleague, contact_id = telegram_voice_chat
    reply(2, "doctor-voice")
    assert delivery.process_next_delivery(factory)
    method, fields = calls[-1]
    assert method == "sendVoice"
    assert json.loads(fields["reply_parameters"]) == {"message_id": 1, "allow_sending_without_reply": False}
    assert {name: value for name, value in fields.items() if name != "reply_parameters"} == {"chat_id": "42"}
    with factory.begin() as db:
        event = db.scalar(select(TelegramUpdate).where(TelegramUpdate.update_id == 2))
        event.business_consumed_at = None
    assert intake.process_next_business_update()
    assert not delivery.process_next_delivery(factory)

    reply(3, "doctor-voice", caption="Рекомендации")
    assert delivery.process_next_delivery(factory)
    assert calls[-1][1]["caption"] == "Рекомендации"
    reply(4, "doctor-voice", chat_id=78)
    assert calls[-1] == ("sendMessage", {"chat_id": 78, "text": staff_telegram.REPLY_DENIED})
    reply(5, "doctor-voice")
    with factory.begin() as db:
        db.scalar(select(ClinicConversation)).assignee_user_id = colleague
    assert delivery.process_next_delivery(factory)
    assert calls[-1] == ("sendMessage", {"chat_id": 77, "text": staff_telegram.REPLY_DENIED})

    with factory() as db:
        answers = db.scalars(select(ConversationMessage).where(ConversationMessage.direction == "outbound")
                            .order_by(ConversationMessage.source_update_id)).all()
        assert [(row.source_update_id, row.body, row.delivery_status) for row in answers] == [
            (2, None, "sent"), (3, "Рекомендации", "sent"), (5, None, "failed"),
        ]
        assert all((row.attachment_kind, row.attachment_file_name, row.author_user_id, row.reply_telegram_message_id)
                   == ("voice", None, clinician, 1) for row in answers)

    with staff_client(api_app) as staff:
        uploaded = staff.post(f"/contacts/{contact_id}/messages", headers={"Idempotency-Key": "voice-upload"},
                              files={"file": ("memo.ogg", VOICE, "audio/ogg")})
        assert uploaded.status_code == 201, uploaded.text
        assert uploaded.json()["attachment_kind"] == "voice"
    assert delivery.process_next_delivery(factory)
    assert calls[-1] == ("sendVoice", {"chat_id": "42"})


@pytest.mark.parametrize(("file_id", "size", "feedback"), [
    ("timeout", None, "Не удалось загрузить вложение из Telegram. Попробуйте отправить его ещё раз."),
    ("invalid", None, "Формат или содержимое вложения не поддерживается. Ответ не отправлен."),
    ("oversized-update", CONVERSATION_MAX_BYTES + 1, "Файл больше 20 МБ. Ответ не отправлен."),
    ("oversized-metadata", None, "Файл больше 20 МБ. Ответ не отправлен."),
    ("oversized-rejection", None, "Файл больше 20 МБ. Ответ не отправлен."),
    ("oversized-stream", None, "Файл больше 20 МБ. Ответ не отправлен."),
])
def test_staff_voice_attachment_error_explains_failure(telegram_voice_chat, file_id, size, feedback):
    factory, calls, reply, *_ = telegram_voice_chat
    reply(2, file_id, caption="Не отправлять отдельно", file_size=size)
    assert calls[-1] == ("sendMessage", {"chat_id": 77, "text": feedback})
    assert not delivery.process_next_delivery(factory)
    assert len(calls) == 3


def test_staff_attachment_and_concurrent_claim(connected, monkeypatch):
    factory, sent = connected
    users = [STAFF_IDS[email] for email in ("owner@example.test", "editor@example.test")]
    monkeypatch.setattr("vetdietderm_api.auth.clinic_members", lambda *_: [
        {"user_id": user, "org_role": "member"} for user in users
    ])
    with factory.begin() as db:
        for chat, user in zip((77, 78), users, strict=True):
            db.add(StaffTelegram(
                clinic_id=UUID(CLINIC_ID), user_id=UUID(user), bot_id=4321, chat_id=chat,
                linked_at=utc_now(), preferences={"new": True, "reply": True},
            ))
    pdf = b"%PDF-1.4\nexample"
    monkeypatch.setattr("vetdietderm_api.messaging.content.download_bot_file", lambda *_, **__: pdf)
    sent_files = []
    send = telegram.send_bot_message

    def capture(token, secret, chat, body, attachment, *args, **options):
        if attachment:
            sent_files.append((chat, attachment))
        return send(token, secret, chat, body, attachment, *args, **options)

    monkeypatch.setattr(telegram, "send_bot_message", capture)
    queue_update(1, 1, None, caption="Документ",
                 document={"file_id": "pdf", "file_name": "report.pdf", "file_size": len(pdf)})
    assert intake.process_next_business_update()
    assert staff_telegram.deliver_notice(factory)
    assert staff_telegram.deliver_notice(factory)
    assert sorted(sent_files) == [(77, ("application/pdf", pdf)), (78, ("application/pdf", pdf))]
    assert [body for _, body, _ in sent] == ["Документ", "Документ"]

    with factory.begin() as db:
        notices = db.scalars(select(StaffNotice)).all()
        assert len(notices) == 2 and all(notice.source_message_uuid for notice in notices)
        for update_id, notice in enumerate(notices, 2):
            chat_id = notice.telegram_chat_id
            db.add(TelegramUpdate(
                clinic_id=UUID(CLINIC_ID), integration_id=uuid4(), bot_id=4321, update_id=update_id,
                update_kind="callback_query", transport_status="complete",
                payload={"callback_query": {
                    "id": str(update_id), "from": {"id": chat_id},
                    "data": f"staff-claim:{notice.uuid.hex}",
                    "message": {"chat": {"id": chat_id, "type": "private"}, "message_id": notice.telegram_message_id},
                }},
            ))
    with ThreadPoolExecutor(max_workers=2) as executor:
        claims = [executor.submit(intake.process_next_business_update) for _ in notices]
        assert all(claim.result(timeout=10) for claim in claims)
    assert sorted(body for _, body, _ in sent[2:]) == ["Обращение назначено вам.", "Обращение уже взяли."]
    winner_chat = next(chat for chat, body, _ in sent if body == "Обращение назначено вам.")
    with factory.begin() as db:
        thread = db.scalar(select(ClinicConversation))
        assert thread.assignee_user_id == UUID(users[winner_chat - 77])
        assert thread.status == "in_progress"
    receive(4, "Следующее сообщение")
    assert staff_telegram.deliver_notice(factory)
    assert sent[-1][:2] == (winner_chat, "Следующее сообщение")
    assert not staff_telegram.deliver_notice(factory)


@pytest.fixture
def pending_staff_notice(connected, monkeypatch):
    factory, sent = connected
    user = UUID(STAFF_IDS["owner@example.test"])
    monkeypatch.setattr("vetdietderm_api.auth.clinic_members", lambda *_: [
        {"user_id": str(user), "org_role": "member"},
    ])
    with factory.begin() as db:
        db.add(StaffTelegram(
            clinic_id=UUID(CLINIC_ID), user_id=user, bot_id=4321, chat_id=77,
            linked_at=utc_now(), preferences={"new": True},
        ))
    receive(1, "Вопрос клиента")
    return factory, sent


@pytest.mark.parametrize("reassigned", [False, True])
def test_staff_notice_recovers_after_preparation_failure(pending_staff_notice, monkeypatch, reassigned):
    factory, sent = pending_staff_notice

    def stop_during_preparation(*_):
        raise RuntimeError("interrupted before transport")

    with monkeypatch.context() as failing:
        failing.setattr(staff_telegram, "active_member", stop_during_preparation)
        with pytest.raises(RuntimeError, match="interrupted before transport"):
            staff_telegram.deliver_notice(factory)
    with factory.begin() as db:
        notice = db.scalar(select(StaffNotice))
        assert notice.due_at is not None
        assert notice.telegram_message_id is None
        if reassigned:
            db.scalar(select(ClinicConversation)).assignee_user_id = UUID(STAFF_IDS["editor@example.test"])
    assert not sent
    with ThreadPoolExecutor(max_workers=2) as executor:
        attempts = [executor.submit(staff_telegram.deliver_notice, factory) for _ in range(2)]
        assert sorted(attempt.result(timeout=10) for attempt in attempts) == [False, True]
    assert [entry[:2] for entry in sent] == ([] if reassigned else [(77, "Вопрос клиента")])
    with factory() as db:
        notice = db.scalar(select(StaffNotice))
        assert notice.due_at is None
        assert notice.telegram_message_id == (None if reassigned else 801)


@pytest.mark.parametrize("stop_worker", [False, True])
def test_staff_notice_is_not_retried_after_ambiguous_transport(pending_staff_notice, monkeypatch, stop_worker):
    factory, _ = pending_staff_notice
    requests = []

    def accept_without_response(*args, **kwargs):
        with factory() as db:
            assert db.scalar(select(StaffNotice.due_at)) is None
        requests.append(kwargs["json"]["chat_id"])
        if stop_worker:
            raise RuntimeError("worker stopped after Telegram accepted request")
        raise httpx.ReadTimeout("response lost")

    monkeypatch.setattr(telegram, "send_bot_message", REAL_SEND_BOT_MESSAGE)
    monkeypatch.setattr(httpx, "post", accept_without_response)
    if stop_worker:
        with pytest.raises(RuntimeError, match="worker stopped after Telegram accepted request"):
            staff_telegram.deliver_notice(factory)
    else:
        assert staff_telegram.deliver_notice(factory)
    with ThreadPoolExecutor(max_workers=2) as executor:
        attempts = [executor.submit(staff_telegram.deliver_notice, factory) for _ in range(2)]
        assert not any(attempt.result(timeout=10) for attempt in attempts)
    assert requests == [77]
    with factory() as db:
        notice = db.scalar(select(StaffNotice))
        assert notice.due_at is None
        assert notice.telegram_message_id is None


def test_staff_notice_recovers_after_stop_before_final_checks(pending_staff_notice, monkeypatch):
    factory, sent = pending_staff_notice
    prepared = False
    route = staff_telegram._notice_route
    attachment = staff_telegram._notice_attachment
    member = staff_telegram.active_member

    def prepare(source):
        nonlocal prepared
        payload = attachment(source)
        prepared = True
        return payload

    def interrupt(check, *args):
        if prepared:
            raise SystemExit("worker stopped before last checks")
        return check(*args)

    with monkeypatch.context() as failing:
        failing.setattr(staff_telegram, "_notice_attachment", prepare)
        failing.setattr(staff_telegram, "_notice_route", lambda *args: interrupt(route, *args))
        failing.setattr(staff_telegram, "active_member", lambda *args: interrupt(member, *args))
        with pytest.raises(SystemExit, match="worker stopped before last checks"):
            staff_telegram.deliver_notice(factory)
    assert not sent
    with factory() as db:
        notice = db.scalar(select(StaffNotice))
        assert notice.due_at is not None
        assert notice.telegram_message_id is None
    assert staff_telegram.deliver_notice(factory)
    assert [entry[:2] for entry in sent] == [(77, "Вопрос клиента")]


def test_staff_notice_checks_revocation_after_attachment_preparation(pending_staff_notice, monkeypatch):
    from vetdietderm_api.messaging.content import MessageFile, store_message_file

    factory, sent = pending_staff_notice
    user = STAFF_IDS["owner@example.test"]
    pdf = b"%PDF-1.4\nexample"
    with factory.begin() as db:
        source = db.scalar(select(ConversationMessage))
        store_message_file(source, MessageFile("pdf", "application/pdf", ".pdf", "report.pdf", pdf))
    attachment = staff_telegram._notice_attachment

    def revoke_after_read(source):
        payload = attachment(source)
        assert payload == pdf
        monkeypatch.setattr(auth, "clinic_members", lambda *_: [{"user_id": user, "org_role": "viewer"}])
        return payload

    monkeypatch.setattr(staff_telegram, "_notice_attachment", revoke_after_read)
    assert staff_telegram.deliver_notice(factory)
    assert not sent
    with factory() as db:
        notice = db.scalar(select(StaffNotice))
        assert notice.due_at is None
        assert notice.telegram_message_id is None
        assert db.get(StaffTelegram, (UUID(CLINIC_ID), UUID(user))) is None


def test_staff_notice_claim_works_with_a_single_connection_pool(pending_staff_notice):
    factory, sent = pending_staff_notice
    with factory() as db:
        url = db.connection().engine.url
    engine = create_engine(url, pool_size=1, max_overflow=0, pool_timeout=0.5)
    try:
        one_connection = sessionmaker(bind=engine)
        assert staff_telegram.deliver_notice(one_connection)
        assert [entry[:2] for entry in sent] == [(77, "Вопрос клиента")]
        with one_connection() as db:
            notice = db.scalar(select(StaffNotice))
            assert notice.due_at is None
            assert notice.telegram_message_id == 801
    finally:
        engine.dispose()


def test_staff_notice_callback_waits_for_the_sent_message_id(pending_staff_notice, monkeypatch):
    factory, sent = pending_staff_notice
    user = UUID(STAFF_IDS["owner@example.test"])
    callback_waiting = Event()
    with factory() as db:
        engine = db.connection().engine
        notice_id = db.scalar(select(StaffNotice.uuid))
    original_send = telegram.send_bot_message

    def observe_callback_lock(_conn, _cursor, statement, *_):
        if "pg_advisory_xact_lock(" in statement:
            callback_waiting.set()

    event.listen(engine, "before_cursor_execute", observe_callback_lock)
    try:
        with ThreadPoolExecutor(max_workers=1) as executor:
            callbacks = []

            def start_callback(*args, **kwargs):
                result = original_send(*args, **kwargs)
                if kwargs.get("reply_markup"):
                    with factory.begin() as db:
                        db.add(TelegramUpdate(
                            clinic_id=UUID(CLINIC_ID), integration_id=uuid4(), bot_id=4321, update_id=2,
                            update_kind="callback_query", transport_status="complete",
                            payload={"callback_query": {
                                "id": "2", "from": {"id": 77}, "data": f"staff-claim:{notice_id.hex}",
                                "message": {"chat": {"id": 77, "type": "private"}, "message_id": result.message_id},
                            }},
                        ))
                    callbacks.append(executor.submit(intake.process_next_business_update))
                    assert callback_waiting.wait(timeout=5)
                    assert not callbacks[0].done()
                return result

            monkeypatch.setattr(telegram, "send_bot_message", start_callback)
            assert staff_telegram.deliver_notice(factory)
            assert callbacks[0].result(timeout=10)
    finally:
        event.remove(engine, "before_cursor_execute", observe_callback_lock)
    assert [entry[:2] for entry in sent] == [(77, "Вопрос клиента"), (77, "Обращение назначено вам.")]
    with factory() as db:
        assert db.scalar(select(ClinicConversation.assignee_user_id)) == user


@pytest.mark.parametrize(("retry_after", "elapsed", "expected_delay"), [
    (33, timedelta(hours=1), 33),
    (2, timedelta(hours=1), 10),
    (33, timedelta(hours=24, seconds=-20), None),
])
def test_staff_notice_retry_respects_delay_and_deadline(
    pending_staff_notice, monkeypatch, retry_after, elapsed, expected_delay,
):
    factory, sent = pending_staff_notice
    with factory() as db:
        created = db.scalar(select(StaffNotice.created_at))
    now = created + elapsed
    monkeypatch.setattr(staff_telegram, "utc_now", lambda: now)
    with monkeypatch.context() as retry:
        retry.setattr(telegram, "send_bot_message", lambda *_, **__: telegram.BotSendResult(
            "retry", retry_after=retry_after,
        ))
        assert staff_telegram.deliver_notice(factory)
    with factory() as db:
        notice = db.scalar(select(StaffNotice))
        assert notice.due_at == (now + timedelta(seconds=expected_delay) if expected_delay else None)
        assert notice.telegram_message_id is None
    assert not staff_telegram.deliver_notice(factory)
    if expected_delay:
        now += timedelta(seconds=expected_delay)
        assert staff_telegram.deliver_notice(factory)
        assert [entry[:2] for entry in sent] == [(77, "Вопрос клиента")]
        with factory() as db:
            assert db.scalar(select(StaffNotice.telegram_message_id)) == 801


def test_only_current_assignee_can_reply_with_attachments(connected, monkeypatch):
    factory, sent = connected
    first, second = [UUID(STAFF_IDS[email]) for email in ("owner@example.test", "editor@example.test")]
    monkeypatch.setattr("vetdietderm_api.auth.clinic_members", lambda *_: [
        {"user_id": str(user), "org_role": "member", "display_name": f"Врач {number}"}
        for number, user in enumerate((first, second), 1)
    ])
    with factory.begin() as db:
        for chat, user in ((77, first), (78, second)):
            db.add(StaffTelegram(
                clinic_id=UUID(CLINIC_ID), user_id=user, bot_id=4321, chat_id=chat, linked_at=utc_now(),
                preferences={"new": True, "reply": True},
            ))
    receive(1, "Вопрос клиента")
    assert staff_telegram.deliver_notice(factory)
    assert staff_telegram.deliver_notice(factory)
    with factory.begin() as db:
        thread = db.scalar(select(ClinicConversation))
        thread.assignee_user_id = first
        quoted = {notice.telegram_chat_id: notice.telegram_message_id for notice in db.scalars(select(StaffNotice))}

    def reply(update_id, chat, body=None, **fields):
        queue_update(update_id, update_id, body, sender_id=chat, chat_id=chat,
                     reply_to_message={"message_id": quoted[chat]}, **fields)
        assert intake.process_next_business_update()

    reply(2, 78, "Чужой ответ")
    assert sent[-1][:2] == (78, staff_telegram.REPLY_DENIED)
    reply(3, 77, "Текстовый ответ")
    assert delivery.process_next_delivery(factory)
    assert sent[-1][:2] == (42, "Текстовый ответ")
    assert sent[-1][2]["reply_to_message_id"] == 1

    pdf = b"%PDF-1.4\nexample"
    document = {"file_id": "pdf", "file_name": "report.pdf", "file_size": len(pdf)}
    monkeypatch.setattr("vetdietderm_api.messaging.content.download_bot_file", lambda *_, **__: pdf)
    reply(4, 77, caption="Файл", document=document)
    assert delivery.process_next_delivery(factory)
    assert sent[-1][:2] == (42, "Файл")
    with factory.begin() as db:
        answer = db.scalar(select(ConversationMessage).where(ConversationMessage.body == "Файл"))
        assert (answer.author_user_id, answer.attachment_file_name, answer.delivery_status) == (first, "report.pdf", "sent")
        assert answer.reply_telegram_message_id == 1
        event = db.scalar(select(TelegramUpdate).where(TelegramUpdate.update_id == 4))
        event.business_consumed_at = None
    assert intake.process_next_business_update()
    assert not delivery.process_next_delivery(factory)

    reply(5, 77, caption="Слишком большой", document={**document, "file_size": 21 * 1024 * 1024})
    assert sent[-1][:2] == (77, "Файл больше 20 МБ. Ответ не отправлен.")
    reply(6, 77, "Ответ до смены врача")
    with factory.begin() as db:
        db.scalar(select(ClinicConversation)).assignee_user_id = second
    assert delivery.process_next_delivery(factory)
    assert sent[-1][:2] == (77, staff_telegram.REPLY_DENIED)
    with factory.begin() as db:
        queued = db.scalar(select(ConversationMessage).where(ConversationMessage.body == "Ответ до смены врача"))
        assert queued.delivery_status == "failed"
        db.delete(db.get(StaffTelegram, (UUID(CLINIC_ID), first)))
    reply(7, 77, "Ответ после отключения")
    assert sent[-1][:2] == (77, staff_telegram.REPLY_DENIED)

    send = telegram.send_bot_message

    def unconfirmed(token, secret, chat, body, *args, **options):
        if chat == 42:
            return telegram.BotSendResult("unconfirmed")
        return send(token, secret, chat, body, *args, **options)

    monkeypatch.setattr(telegram, "send_bot_message", unconfirmed)
    reply(8, 78, document=document)
    assert delivery.process_next_delivery(factory)
    assert not delivery.process_next_delivery(factory)
    with factory() as db:
        uncertain = db.scalar(select(ConversationMessage).where(ConversationMessage.attachment_file_name == "report.pdf",
                                                                ConversationMessage.author_user_id == second))
        assert uncertain.delivery_status == "unconfirmed"
        assert db.scalars(select(ClinicContact.telegram_chat_id)).all() == [42]
    assert [body for chat, body, _ in sent if chat == 42] == ["Текстовый ответ", "Файл"]


@pytest.fixture
def assigned_notice_chat(pending_staff_notice, api_app, staff_client, monkeypatch):
    factory, sent = pending_staff_notice
    user = STAFF_IDS["owner@example.test"]
    monkeypatch.setattr("vetdietderm_api.messaging.router.organization_members", lambda _: [
        {"user_id": user, "org_role": "owner", "display_name": "Doctor"},
    ])
    with factory.begin() as db:
        db.get(StaffTelegram, (UUID(CLINIC_ID), UUID(user))).preferences = {"new": True, "assigned": True}
    assert staff_telegram.deliver_notice(factory)
    with staff_client(api_app) as client:
        contact = client.get("/inbox/conversations").json()[0]["contact_uuid"]
        assert client.put(f"/contacts/{contact}/assignee", json={"user_id": user}).status_code == 200
    assert staff_telegram.deliver_notice(factory)
    with factory() as db:
        quoted = {notice.kind: notice.telegram_message_id for notice in db.scalars(select(StaffNotice))}
    return factory, sent, contact, quoted


def test_reply_to_assignment_explains_where_to_reply(assigned_notice_chat):
    factory, sent, contact, quoted = assigned_notice_chat
    assert sent[-1][2]["reply_markup"]["inline_keyboard"][0][0]["url"].endswith(f"/messages?contact={contact}")
    queue_update(2, 2, "Ответ на назначение", sender_id=77, chat_id=77,
                 reply_to_message={"message_id": quoted["assigned"]})
    assert intake.process_next_business_update()
    assert sent[-1][:2] == (77, staff_telegram.ASSIGNED_REPLY_GUIDANCE)
    assert "Открыть в Vet Space" in sent[-1][1] and "сообщении клиента" in sent[-1][1]
    assert not delivery.process_next_delivery(factory)
    with factory() as db:
        assert db.scalar(select(ConversationMessage).where(ConversationMessage.direction == "outbound")) is None


@pytest.mark.parametrize(("outcome", "expected_status", "expected_label"), [
    ("failed", "failed", delivery.REPLY_DELIVERY_FAILED),
    ("timeout", "unconfirmed", delivery.REPLY_DELIVERY_UNCONFIRMED),
    ("feedback-error", "failed", delivery.REPLY_DELIVERY_FAILED),
    ("retry", "sent", None),
    ("retry-exhausted", "failed", delivery.REPLY_DELIVERY_FAILED),
    ("unlinked", "failed", None),
    ("relinked", "failed", None),
    ("same-chat-relinked", "failed", None),
])
def test_staff_reply_delivery_outcome_feedback(
    assigned_notice_chat, api_app, staff_client, monkeypatch, outcome, expected_status, expected_label,
):
    factory, _, contact, quoted = assigned_notice_chat
    queue_update(2, 2, "Закрытые данные клиента", sender_id=77, chat_id=77,
                 reply_to_message={"message_id": quoted["new"]})
    assert intake.process_next_business_update()
    with factory() as db:
        answer_id = db.scalar(select(ConversationMessage.uuid).where(ConversationMessage.direction == "outbound"))
        assert answer_id is not None

    recipient_calls, feedback_calls = [], []

    def post(_url, *, json, **_kwargs):
        if json["chat_id"] == 42:
            recipient_calls.append(json)
            if outcome == "timeout":
                raise httpx.ReadTimeout("Данные провайдера")
            if outcome == "retry-exhausted" or (outcome == "retry" and len(recipient_calls) == 1):
                return httpx.Response(429, json={"ok": False, "parameters": {"retry_after": 1}})
            if outcome == "retry":
                return httpx.Response(200, json={"ok": True, "result": {"message_id": 850}})
            return httpx.Response(400, json={"ok": False, "description": "Закрытые данные провайдера"})
        with factory() as db:
            assert db.get(ConversationMessage, answer_id).delivery_status == expected_status
        feedback_calls.append(json)
        if outcome == "feedback-error":
            raise RuntimeError("Данные сбоя транспорта обратной связи")
        return httpx.Response(200, json={"ok": True, "result": {"message_id": 851}})

    monkeypatch.setattr(telegram, "send_bot_message", REAL_SEND_BOT_MESSAGE)
    monkeypatch.setattr(telegram.httpx, "post", post)
    if outcome in {"unlinked", "relinked", "same-chat-relinked"}:
        send_feedback = delivery._notify_reply_outcome

        def change_link_before_feedback(db, answer):
            with factory.begin() as other:
                link = other.get(StaffTelegram, (UUID(CLINIC_ID), UUID(STAFF_IDS["owner@example.test"])))
                if outcome == "unlinked":
                    other.delete(link)
                else:
                    link.chat_id = 79 if outcome == "relinked" else 77
                    link.linked_at = utc_now()
            send_feedback(db, answer)

        monkeypatch.setattr(delivery, "_notify_reply_outcome", change_link_before_feedback)

    attempts = {"retry": 2, "retry-exhausted": delivery.DELIVERY_ATTEMPT_LIMIT}.get(outcome, 1)
    for _ in range(attempts - 1):
        assert delivery.process_next_delivery(factory)
        assert not feedback_calls
        with factory.begin() as db:
            answer = db.get(ConversationMessage, answer_id)
            assert answer.delivery_status == "queued"
            answer.next_attempt_at = utc_now()
    assert delivery.process_next_delivery(factory)
    assert len(recipient_calls) == attempts
    assert all(call["reply_parameters"]["message_id"] == 1 for call in recipient_calls)
    assert feedback_calls == ([{"chat_id": 77, "text": expected_label}] if expected_label else [])

    with factory.begin() as db:
        db.scalar(select(TelegramUpdate).where(TelegramUpdate.update_id == 2)).business_consumed_at = None
    assert intake.process_next_business_update()
    assert not delivery.process_next_delivery(factory)
    assert len(recipient_calls) == attempts
    assert len(feedback_calls) == int(expected_label is not None)
    with staff_client(api_app) as client:
        history = client.get(f"/contacts/{contact}/messages")
        history.raise_for_status()
        assert [item["delivery_status"] for item in history.json() if item["direction"] == "outbound"] == [
            expected_status,
        ]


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
        assert len(sent) == 1
        assert sent[0][:2] == (77, "Private client question")
        keyboard = sent[0][2]["reply_markup"]["inline_keyboard"]
        assert keyboard[0][0]["text"] == "Взять обращение"
        assert keyboard[1][0]["url"] == f"https://vet.example/messages?contact={contact}"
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
        assert sent[-1][1] == "More information"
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
        receive(3, "Первый вопрос")
        assert staff_telegram.deliver_notice(factory)
        with factory.begin() as db:
            db.scalar(select(ClinicConversation)).assignee_user_id = UUID(STAFF_IDS["owner@example.test"])
            quoted_id = db.scalar(select(StaffNotice.telegram_message_id))
        old_upstream = auth.upstream

        def viewer_upstream(method, path, body=None, token=None):
            if path == f"/organizations/{CLINIC_ID}/members":
                return httpx.Response(200, json={"members": [
                    {"user_id": STAFF_IDS["owner@example.test"], "org_role": "viewer"},
                ]})
            return old_upstream(method, path, body, token)

        monkeypatch.setattr(auth, "upstream", viewer_upstream)
        queue_update(4, 4, "Ответ без прав", sender_id=77, chat_id=77,
                     reply_to_message={"message_id": quoted_id})
        assert intake.process_next_business_update()
        assert sent[-1][:2] == (77, staff_telegram.REPLY_DENIED)
        assert not delivery.process_next_delivery(factory)
        receive(5, "Закрытый для врача вопрос")
        assert staff_telegram.deliver_notice(factory)
        assert len(sent) == 2
        assert not owner.get(path).json()["connected"]


def test_staff_telegram_session_expiry_and_recovery(connected, api_app, staff_client, monkeypatch):
    factory, sent = connected
    monkeypatch.setenv("BOT_BUILDER_URL", "http://bot-builder.test")
    get_settings.cache_clear()
    clock = utc_now()
    monkeypatch.setattr(staff_telegram, "utc_now", lambda: clock)
    clinic = UUID(CLINIC_ID)
    user = UUID(STAFF_IDS["owner@example.test"])
    with staff_client(api_app) as owner:
        link = owner.post("/inbox/telegram/link").json()["url"]
        receive(1, "/start " + link.split("?start=")[1], 77)
        assert owner.post("/inbox/telegram/confirm", json={"chat_id": "77"}).json()["connected"]
        receive(2, "Первый вопрос")
        assert staff_telegram.deliver_notice(factory)
        chat, body, options = sent[-1]
        assert (chat, body) == (77, "Первый вопрос")
        callback = options["reply_markup"]["inline_keyboard"][0][0]["callback_data"]
        with factory.begin() as db:
            notice = db.scalar(select(StaffNotice))
            quoted_id = notice.telegram_message_id
            browser_session = db.scalar(select(BrowserSession))
            browser_session.access_expires = time.time() - 1
            assert browser_session.expires > time.time()
        with factory() as db:
            assert not auth.staff_access_tokens(db)

    def claim(update_id):
        with factory.begin() as db:
            db.add(TelegramUpdate(
                clinic_id=clinic, integration_id=uuid4(), bot_id=4321, update_id=update_id,
                update_kind="callback_query", transport_status="complete",
                payload={"callback_query": {
                    "id": str(update_id), "from": {"id": 77}, "data": callback,
                    "message": {"chat": {"id": 77, "type": "private"}, "message_id": quoted_id},
                }},
            ))
        assert intake.process_next_business_update()

    def reply(update_id):
        queue_update(update_id, update_id, "Ответ врача", sender_id=77, chat_id=77,
                     reply_to_message={"message_id": quoted_id})
        assert intake.process_next_business_update()

    claim(3)
    assert sent[-1][:2] == (77, "Проверка прав временно недоступна. Попробуйте взять обращение позже.")
    with factory.begin() as db:
        thread = db.scalar(select(ClinicConversation))
        assert thread.assignee_user_id is None
        thread.assignee_user_id = user
    reply(4)
    assert sent[-1][:2] == (77, "Не удалось проверить право на ответ. Попробуйте ещё раз.")
    assert not delivery.process_next_delivery(factory)

    clock = utc_now()
    receive(5, "Актуальный вопрос")
    assert staff_telegram.deliver_notice(factory)
    with factory() as db:
        assert db.get(StaffTelegram, (clinic, user)).linked_at is not None
        assert db.scalar(select(StaffNotice.due_at).where(StaffNotice.telegram_message_id.is_(None))) == (
            clock + timedelta(minutes=1)
        )
    assert all(body != "Актуальный вопрос" for _, body, _ in sent)

    clock += timedelta(minutes=15)
    with staff_client(api_app) as owner:
        assert owner.get("/inbox/telegram").json()["connected"]
        assert staff_telegram.deliver_notice(factory)
        assert not staff_telegram.deliver_notice(factory)
        assert [item[:2] for item in sent].count((77, "Актуальный вопрос")) == 1
        reply(6)
        assert delivery.process_next_delivery(factory)
        assert sent[-1][:2] == (42, "Ответ врача")
        reply(7)
        with factory.begin() as db:
            for browser_session in db.scalars(select(BrowserSession)):
                browser_session.access_expires = time.time() - 1
        assert delivery.process_next_delivery(factory)
        assert sent[-1][:2] == (77, "Не удалось проверить право на ответ. Попробуйте ещё раз.")
        assert [item[:2] for item in sent].count((42, "Ответ врача")) == 1

    receive(8, "Вопрос перед переназначением")
    assert staff_telegram.deliver_notice(factory)
    with factory.begin() as db:
        assert db.scalar(select(StaffNotice.due_at).where(StaffNotice.telegram_message_id.is_(None))) == (
            clock + timedelta(minutes=1)
        )
        db.scalar(select(ClinicConversation)).assignee_user_id = UUID(STAFF_IDS["editor@example.test"])
    clock += timedelta(minutes=15)
    with staff_client(api_app, "editor@example.test"):
        assert staff_telegram.deliver_notice(factory)
        assert not staff_telegram.deliver_notice(factory)
    assert all(body != "Вопрос перед переназначением" for _, body, _ in sent)
    with factory() as db:
        assert db.get(StaffTelegram, (clinic, user)).linked_at is not None


@pytest.mark.parametrize(("upstream_code", "roster"), [
    (503, None),
    (200, {"members": [{"user_id": STAFF_IDS["owner@example.test"]}]}),
    (200, {"members": [{"user_id": STAFF_IDS["editor@example.test"], "org_role": "member"}, None]}),
    (200, {"members": [{"user_id": STAFF_IDS["owner@example.test"], "org_role": "member", "status": "???"}]}),
    (200, {"members": [
        {"user_id": STAFF_IDS["owner@example.test"], "org_role": "member", "account_status": "???"},
    ]}),
    (200, {"members": [
        {"user_id": STAFF_IDS["owner@example.test"], "org_role": "member"},
        {"user_id": STAFF_IDS["owner@example.test"], "org_role": "viewer"},
    ]}),
])
def test_staff_notice_retains_link_when_roster_unavailable(
    connected, api_app, staff_client, monkeypatch, upstream_code, roster,
):
    factory, sent = connected
    clinic = UUID(CLINIC_ID)
    user = UUID(STAFF_IDS["owner@example.test"])
    old_upstream = auth.upstream

    def upstream(method, path, body=None, token=None):
        if path == f"/organizations/{clinic}/members":
            return httpx.Response(upstream_code, json=roster)
        return old_upstream(method, path, body, token)

    with staff_client(api_app):
        with factory.begin() as db:
            db.add(StaffTelegram(
                clinic_id=clinic, user_id=user, bot_id=4321, chat_id=77,
                linked_at=utc_now(), preferences={"new": True, "reply": True},
            ))
        monkeypatch.setattr(auth, "upstream", upstream)
        receive(1, "Вопрос клиента")
        clock = utc_now()
        monkeypatch.setattr(staff_telegram, "utc_now", lambda: clock)
        assert staff_telegram.deliver_notice(factory)
        with factory() as db:
            assert db.get(StaffTelegram, (clinic, user)).linked_at is not None
            assert db.scalar(select(StaffNotice)).due_at == clock + timedelta(minutes=1)
        clock += timedelta(days=1, minutes=1)
        assert staff_telegram.deliver_notice(factory)
        with factory() as db:
            assert db.get(StaffTelegram, (clinic, user)).linked_at is not None
            assert db.scalar(select(StaffNotice)).due_at is None
        assert not sent
        monkeypatch.setattr(auth, "upstream", old_upstream)
        assert not staff_telegram.deliver_notice(factory)
