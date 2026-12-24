import asyncio
import json
from datetime import datetime, timedelta
from uuid import UUID, uuid4

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException
from sqlalchemy import delete, event, select, text as sql

from tests.postgres_auth_stub import CLINIC_ID, STAFF_IDS
from vetdietderm_api import auth
from vetdietderm_api.attachments.models import Attachment
from vetdietderm_api.attachments.storage import resolve_file
from vetdietderm_api.clock import utc_now
from vetdietderm_api.db import get_engine, get_session_factory
from vetdietderm_api.encounters.models import VisitSummaryArtifact
from vetdietderm_api.messaging import router
from vetdietderm_api.messaging.content import CONVERSATION_MAX_BYTES
from vetdietderm_api.messaging.delivery import process_next_delivery
from vetdietderm_api.messaging.models import ClinicReplyTemplate, ConversationMessage, ConversationReadState
from vetdietderm_api.messaging.read_state import unread_conversation_count, unread_message_exists
from vetdietderm_api.messaging.repository import open_contact
from vetdietderm_api.owners import telegram
from vetdietderm_api.owners.bot_crypto import encrypt_secret
from vetdietderm_api.owners.models import ClinicBot

pytestmark = pytest.mark.integration
CLINIC = UUID(CLINIC_ID)
BOT_ID = 12345
TOKEN = "12345:synthetic-token"
SECRET = "synthetic-webhook-secret"


@pytest.fixture
def delivery_app(monkeypatch, request):
    async def paused_worker():
        await asyncio.Event().wait()

    key = Fernet.generate_key().decode()
    monkeypatch.setenv("CLINIC_BOT_ENCRYPTION_KEY", key)
    monkeypatch.setenv("TELEGRAM_PUBLIC_BASE_URL", "https://clinic.example.test")
    app = request.getfixturevalue("api_app")
    from vetdietderm_api import main

    monkeypatch.setattr(main, "run_delivery_worker", paused_worker)
    with get_session_factory().begin() as db:
        db.add(ClinicBot(
            clinic_id=CLINIC, bot_id=BOT_ID, status="connected",
            token=encrypt_secret(TOKEN, key), webhook_secret_ciphertext=encrypt_secret(SECRET, key),
        ))
    return app


@pytest.fixture(params=["UTC", "Asia/Kathmandu"])
def session_time_zone(request, delivery_app):
    """Run against database sessions whose offset differs from the UTC values set in Python."""
    engine = get_engine()

    def set_zone(connection, _record):
        with connection.cursor() as cursor:
            cursor.execute(f"SET TIME ZONE '{request.param}'")
        connection.commit()

    event.listen(engine, "connect", set_zone)
    engine.dispose()
    with engine.connect() as db:
        assert db.scalar(sql("SHOW TIME ZONE")) == request.param


def _instants(*items):
    """Compare timestamps by value and every other field exactly."""
    return [
        {key: datetime.fromisoformat(value) if key.endswith("_at") and value else value for key, value in item.items()}
        for item in items
    ]


def _contact(chat_id, *, bot_id=BOT_ID, origin="telegram"):
    with get_session_factory().begin() as db:
        contact, conversation = open_contact(db, CLINIC, chat_id, chat_id, None, None)
        db.add(ConversationMessage(
            clinic_id=CLINIC, conversation_uuid=conversation.uuid, direction="inbound",
            channel="telegram", origin=origin, occurred_at=utc_now(), bot_id=bot_id,
        ))
        return f"/contacts/{contact.uuid}/messages"


def _send(staff, path, key, **kwargs):
    return staff.post(path, headers={"Idempotency-Key": key}, **kwargs)


def _stored(message_id):
    with get_session_factory()() as db:
        return db.get(ConversationMessage, UUID(message_id))


def _owner_contact(chat_id: int, client_id: UUID, name: str, *, inbound: bool = True, bot_id: int = BOT_ID) -> UUID:
    with get_session_factory().begin() as db:
        contact, conversation = open_contact(db, CLINIC, chat_id, chat_id, name, None)
        contact.local_name = name
        contact.client_uuid = client_id
        if inbound:
            db.add(ConversationMessage(
                clinic_id=CLINIC, conversation_uuid=conversation.uuid, direction="inbound",
                channel="telegram", origin="telegram", occurred_at=utc_now(), bot_id=bot_id,
            ))
        return contact.uuid


def test_read_cursor_is_private_and_advances_through_send_replay(delivery_app, staff_client, monkeypatch):
    path = _contact(42)
    mark_path = path.removesuffix("/messages") + "/read"
    author = UUID(STAFF_IDS["editor@example.test"])
    colleague = UUID(STAFF_IDS["owner@example.test"])
    with get_session_factory().begin() as db:
        empty_contact, empty = open_contact(db, CLINIC, 43, 43, None, None)
        first = db.scalars(select(ConversationMessage)).one()
        tied = ConversationMessage(
            clinic_id=CLINIC, conversation_uuid=first.conversation_uuid, direction="inbound",
            channel="telegram", occurred_at=first.occurred_at, bot_id=BOT_ID,
        )
        db.add(tied)
        db.flush()
        older, newer = sorted([first.uuid, tied.uuid])
        conversation_id = first.conversation_uuid

    def unread(user_id):
        with get_session_factory()() as db:
            return unread_message_exists(db, CLINIC, user_id, conversation_id)

    def assert_inbox(client, *, is_unread):
        listed = client.get("/inbox/conversations")
        assert listed.status_code == 200, listed.text
        rows = {row["conversation_uuid"]: row["unread"] for row in listed.json()}
        assert rows == {str(conversation_id): is_unread, str(empty.uuid): False}
        count = client.get("/inbox/unread-count")
        assert count.status_code == 200, count.text
        assert count.json() == {"count": int(is_unread)}

    with (
        staff_client(delivery_app, "editor@example.test") as staff,
        staff_client(delivery_app) as other,
    ):
        assert other.post(f"/contacts/{empty_contact.uuid}/read", json={"through_message_uuid": None}).status_code == 200
        with get_session_factory()() as db:
            cursor = db.scalars(select(ConversationReadState)).one()
            assert cursor.conversation_uuid == empty.uuid
            assert cursor.read_through_occurred_at is cursor.read_through_message_uuid is None
            assert cursor.uuid.version == 6
            assert unread_conversation_count(db, CLINIC, colleague) == 1

        for invalid in (None, str(uuid4())):
            rejected = other.post(mark_path, json={"through_message_uuid": invalid})
            assert rejected.status_code == 404
            assert rejected.json()["detail"] == "Запись не найдена"
        assert other.post(mark_path, json={"through_message_uuid": str(older), "user_id": str(author)}).status_code == 422
        assert other.post(mark_path, json={"through_message_uuid": str(older)}).status_code == 200
        assert unread(colleague)
        assert other.post(mark_path, json={"through_message_uuid": str(newer)}).status_code == 200
        assert not unread(colleague)
        assert unread(author)

        assert_inbox(other, is_unread=False)
        assert_inbox(staff, is_unread=True)

        advance = router.advance_read_cursor

        def fail_after_advancing(*args):
            advance(*args)
            raise HTTPException(503, "Synthetic send failure")

        with monkeypatch.context() as failing_send:
            failing_send.setattr(router, "advance_read_cursor", fail_after_advancing)
            assert _send(staff, path, "reply", data={"text": "Ответ"}).status_code == 503
        assert unread(author)
        assert not unread(colleague)

        sent = _send(staff, path, "reply", data={"text": "Ответ"})
        assert sent.status_code == 201, sent.text
        assert not unread(author)
        assert unread(colleague)
        assert_inbox(staff, is_unread=False)
        assert_inbox(other, is_unread=True)
        with get_session_factory().begin() as db:
            db.execute(delete(ConversationReadState).where(ConversationReadState.user_id == author))
        assert unread(author)
        assert _send(other, path, "reply", data={"text": "Повтор"}).status_code == 200
        assert unread(colleague) and unread(author)
        assert _send(staff, path, "reply", data={"text": "Повтор"}).status_code == 200
        assert not unread(author)

        later = _send(staff, path, "later", data={"text": "Ещё один ответ"})
        assert later.status_code == 201, later.text
        assert _send(staff, path, "reply", data={"text": "Поздний повтор"}).status_code == 200
        assert staff.post(mark_path, json={"through_message_uuid": sent.json()["uuid"]}).status_code == 200
        assert not unread(author)


@pytest.mark.usefixtures("session_time_zone")
@pytest.mark.parametrize(("method", "field"), [("editMessageText", "text"), ("editMessageCaption", "caption")])
def test_staff_edit_reconciles_telegram_after_a_lost_response(delivery_app, staff_client, monkeypatch, method, field):
    thread = _contact(42)
    monkeypatch.setattr(
        telegram, "send_bot_message", lambda *args, **kwargs: telegram.BotSendResult("sent", message_id=200),
    )
    remote_body = "Первый текст"
    lose_response = False

    def edit_telegram(_token, actual_method, payload):
        nonlocal remote_body
        assert actual_method == method
        assert payload["chat_id"] == 42 and payload["message_id"] == 200
        if payload[field] == remote_body:
            return {"ok": False, "error_code": 400, "description": "Bad Request: message is not modified"}
        remote_body = payload[field]
        if lose_response:
            return None
        return {"ok": True, "result": {"message_id": 200}}

    monkeypatch.setattr(telegram, "_call_bot_api", edit_telegram)
    files = {"file": ("sample.pdf", b"%PDF-test", "application/pdf")} if field == "caption" else None
    with staff_client(delivery_app) as staff:
        sent = _send(staff, thread, "reply", data={"text": remote_body}, files=files)
        assert sent.status_code == 201, sent.text
        assert process_next_delivery(get_session_factory())
        message_id = sent.json()["uuid"]
        path = f"/messages/{message_id}/content"

        unchanged = staff.patch(path, json={"body": "Первый текст"})
        assert unchanged.status_code == 200 and unchanged.json()["edited_at"] is None

        lose_response = True
        assert staff.patch(path, json={"body": "Другой текст"}).status_code == 503
        assert remote_body == "Другой текст"
        stored = _stored(message_id)
        assert stored.body == "Первый текст" and stored.edited_at is None

        lose_response = False
        restored = staff.patch(path, json={"body": "Первый текст"})
        assert restored.status_code == 200, restored.text
        assert remote_body == "Первый текст"
        assert restored.json()["edited_at"] is not None

        lose_response = True
        assert staff.patch(path, json={"body": "Другой текст"}).status_code == 503
        assert _stored(message_id).body == "Первый текст"
        confirmed = staff.patch(path, json={"body": "Другой текст"})
        assert confirmed.status_code == 200, confirmed.text
        assert confirmed.json()["body"] == "Другой текст"
        edited_at = confirmed.json()["edited_at"]
        assert edited_at
        edited_at = datetime.fromisoformat(edited_at)
        assert edited_at != datetime.fromisoformat(restored.json()["edited_at"])
        repeated = staff.patch(path, json={"body": "Другой текст"}).json()["edited_at"]
        assert datetime.fromisoformat(repeated) == edited_at


def test_staff_composition_and_send_gate(delivery_app, staff_client, monkeypatch):
    path = _contact(42)
    previous = _contact(43, bot_id=BOT_ID - 1)
    migrated = _contact(44, bot_id=None, origin="owner_cabinet")
    pdf = ("sample.pdf", b"%PDF-test", "application/pdf")
    with staff_client(delivery_app, "editor@example.test") as staff:
        assert staff.post(path, data={"text": "Missing key"}).status_code == 422
        assert _send(staff, path, "empty", data={"text": "  "}).status_code == 422
        assert _send(staff, path, "too-many", files=[("file", pdf), ("file", pdf)]).status_code == 422
        for blocked in (previous, migrated):
            assert _send(staff, blocked, "reply", data={"text": "Hello"}).status_code == 422

        first = _send(staff, path, "reply", data={"text": "Your report"}, files={"file": pdf})
        assert first.status_code == 201, first.text
        message = first.json()
        assert message["delivery_status"] == "queued"
        assert message["delivery_attempt_count"] == 0
        assert message["author_user_id"] == STAFF_IDS["editor@example.test"]
        assert message["author_label"] == "editor@example.test"
        assert message["origin"] == "telegram"
        assert _stored(message["uuid"]).target_bot_id == BOT_ID
        assert staff.get(f"/messages/{message['uuid']}/file").content == pdf[1]

        duplicate = _send(staff, path, "reply", data={"text": "Different body"})
        assert duplicate.status_code == 200
        assert duplicate.json()["uuid"] == message["uuid"]
        assert duplicate.json()["body"] == "Your report"
        assert duplicate.json()["has_attachment"]

        upstream = auth.upstream

        def viewer_upstream(*args, **kwargs):
            response = upstream(*args, **kwargs)
            if args[1] == "/me":
                payload = response.json()
                payload["organization"]["org_role"] = "viewer"
                return httpx.Response(200, json=payload)
            return response

        with monkeypatch.context() as viewer:
            viewer.setattr(auth, "upstream", viewer_upstream)
            contact_path = path.removesuffix("/messages")
            message_path = f"/messages/{message['uuid']}"
            for prefix in ("", "/v1/staff"):
                assert staff.post(
                    f"{prefix}{contact_path}/read", json={"through_message_uuid": message["uuid"]},
                ).status_code == 200
                for method, endpoint, options in (
                    ("POST", path, {"data": {"text": "Forbidden"}, "headers": {"Idempotency-Key": "viewer"}}),
                    ("POST", f"{message_path}/retry", {}),
                    ("PATCH", message_path, {"json": {"patient_uuid": None}}),
                    ("PATCH", contact_path, {"json": {"local_name": "Forbidden"}}),
                    ("PUT", f"{contact_path}/client", {"json": {"client_uuid": None}}),
                    ("POST", f"{contact_path}/client", {}),
                ):
                    rejected = staff.request(method, f"{prefix}{endpoint}", **options)
                    assert rejected.status_code == 403
                    payload = rejected.json()
                    detail = payload["error"]["message"] if prefix else payload["detail"]
                    assert detail == "Роль наблюдателя разрешает только просмотр"
        with get_session_factory()() as db:
            outbound = db.scalars(select(ConversationMessage).where(ConversationMessage.direction == "outbound"))
            assert [str(row.uuid) for row in outbound] == [message["uuid"]]

        def telegram_post(url, **kwargs):
            assert url == f"https://api.telegram.org/bot{TOKEN}/sendDocument"
            assert kwargs["data"] == {"chat_id": "42", "caption": "Your report"}
            assert kwargs["files"]["document"][1:] == pdf[1:]
            return httpx.Response(200, json={"ok": True, "result": {"message_id": 777}})

        monkeypatch.setattr(telegram.httpx, "post", telegram_post)
        assert process_next_delivery(get_session_factory())
        stored = _stored(message["uuid"])
        assert (stored.delivery_status, stored.bot_id, stored.telegram_message_id) == ("sent", BOT_ID, 777)
        assert staff.post(f"/messages/{message['uuid']}/retry").status_code == 409


def test_staff_files_use_the_telegram_method_and_original_name(delivery_app, staff_client, monkeypatch):
    path = _contact(42)
    files = [
        ("photo.png", b"\x89PNG\r\n\x1a\n", "image/png", "image", "sendPhoto", "photo"),
        ("report.pdf", b"%PDF-example", "application/pdf", "pdf", "sendDocument", "document"),
        ("voice.opus", b"OggSexample", "audio/ogg", "voice", "sendVoice", "voice"),
        ("sound.mp3", b"ID3example", "audio/mpeg", "audio", "sendAudio", "audio"),
        ("Отчёт.docx", b"PK\x03\x04example", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
         "document", "sendDocument", "document"),
        ("exam.mp4", b"\0\0\0\x18ftypmp42", "video/mp4", "video", "sendVideo", "video"),
        ("exam.webm", b"\x1a\x45\xdf\xa3example", "video/webm", "video", "sendVideo", "video"),
    ]
    calls = []

    def telegram_post(url, **kwargs):
        calls.append((url.rsplit("/", 1)[-1], kwargs["files"], kwargs["data"]))
        return httpx.Response(200, json={"ok": True, "result": {"message_id": 100 + len(calls)}})

    monkeypatch.setattr(telegram.httpx, "post", telegram_post)
    with staff_client(delivery_app, "editor@example.test") as staff:
        oversized = _send(staff, path, "large", files={
            "file": ("large.txt", b"x" * (CONVERSATION_MAX_BYTES + 1), "text/plain"),
        })
        assert (oversized.status_code, oversized.json()["detail"]) == (413, "Файл больше 20 МБ")
        for index, (name, payload, mime, kind, method, field) in enumerate(files, start=1):
            response = _send(staff, path, str(index), data={"text": "Осмотр"}, files={
                "file": (name, payload, "application/octet-stream"),
            })
            assert response.status_code == 201, response.text
            row = response.json()
            assert (row["attachment_kind"], row["attachment_file_name"], row["attachment_content_type"]) == (
                kind, name, mime,
            )
            assert process_next_delivery(get_session_factory())
            assert calls[-1] == (method, {field: (name, payload, mime)}, {"chat_id": "42", "caption": "Осмотр"})
            assert _stored(row["uuid"]).delivery_status == "sent"

        for kind in ("video_note", "sticker", "animated_sticker"):
            response = _send(staff, path, kind, data={"text": "Сообщение"})
            assert response.status_code == 201
            message_id = response.json()["uuid"]
            with get_session_factory().begin() as db:
                db.get(ConversationMessage, UUID(message_id)).attachment_kind = kind
            assert process_next_delivery(get_session_factory())
            stored = _stored(message_id)
            assert stored.delivery_status == "failed"
            assert stored.delivery_error == "Кружки и стикеры принимаются только от владельца"
        assert len(calls) == len(files)


@pytest.mark.parametrize(("name", "kind", "mime", "size", "method", "field"), [
    ("animation.gif", "image", "image/gif", 10, "sendAnimation", "animation"),
    ("image.webp", "image", "image/webp", 10, "sendDocument", "document"),
    ("video.webm", "video", "video/webm", 10, "sendDocument", "document"),
    ("large.png", "image", "image/png", 10 * 1024 * 1024 + 1, "sendDocument", "document"),
])
def test_command_attachment_uses_a_compatible_telegram_method(monkeypatch, name, kind, mime, size, method, field):
    payload = b"x" * size
    markup = {"inline_keyboard": [[{"text": "Клиника", "url": "https://example.test/"}]]}

    def send(url, *, data, files, **kwargs):
        assert url.endswith(f"/{method}")
        assert files == {field: (name, payload, mime)}
        assert json.loads(data["reply_markup"]) == markup
        assert "caption" not in data
        return httpx.Response(200, json={"ok": True, "result": {"message_id": 10}})

    monkeypatch.setattr(telegram.httpx, "post", send)
    result = telegram.send_bot_message(
        TOKEN, SECRET, 42, None, (mime, payload), kind, name, reply_markup=markup, command_file=True,
    )
    assert result.status == "sent"


@pytest.mark.usefixtures("session_time_zone")
def test_clinic_reply_templates_and_sent_message(delivery_app, staff_client, monkeypatch):
    path = "/reply-templates"
    foreign = uuid4()
    with get_session_factory().begin() as db:
        db.add(ClinicReplyTemplate(uuid=foreign, clinic_id=uuid4(), title="Другая клиника", body="Текст"))

    upstream = auth.upstream
    editor_role = "admin"

    def role_upstream(*args, **kwargs):
        response = upstream(*args, **kwargs)
        if args[1] == "/me":
            payload = response.json()
            if payload["email"] == "editor@example.test":
                payload["organization"]["org_role"] = editor_role
                return httpx.Response(200, json=payload)
        return response

    monkeypatch.setattr(auth, "upstream", role_upstream)
    with staff_client(delivery_app) as owner, staff_client(delivery_app, "editor@example.test") as editor:
        assert owner.get(path).json() == []
        first = owner.post(path, json={"title": "Первый", "body": "Привет!\nКак питомец?"})
        assert first.status_code == 201, first.text
        first = first.json()
        item = f"{path}/{first['uuid']}"
        second = editor.post(path, json={"title": "Второй", "body": "Текст"})
        assert second.status_code == 201, second.text
        second = second.json()
        for invalid in (
            {"title": "", "body": "Текст"}, {"title": "Название", "body": ""},
            {"title": "а" * 121, "body": "Текст"}, {"title": "Название", "body": "а" * 4097},
        ):
            rejected = owner.post(path, json=invalid)
            assert rejected.status_code == 422
            assert rejected.json()["detail"].startswith("Введите")
        assert _instants(*owner.get(path).json()) == _instants(first, second)
        text = "  Здравствуйте!\nКак чувствует себя питомец?  "
        response = editor.patch(f"/v1/staff{item}", json={"title": "Уточнение", "body": text})
        assert response.status_code == 200, response.text
        edited = response.json()
        assert (edited["title"], edited["body"]) == ("Уточнение", text)
        assert owner.patch(f"{path}/{foreign}", json={"body": "Чужой"}).status_code == 404
        assert owner.delete(f"{path}/{foreign}").status_code == 404

        editor_role = "member"
        assert _instants(*editor.get(path).json()) == _instants(edited, second)
        for prefix in ("", "/v1/staff"):
            assert editor.post(f"{prefix}{path}", json={"title": "Запрет", "body": "Текст"}).status_code == 403
            assert editor.patch(f"{prefix}{item}", json={"title": "Запрет"}).status_code == 403
            assert editor.delete(f"{prefix}{item}").status_code == 403

        message_path = _contact(42)
        sent_text = f"Добрый день!\n{text.strip()}"
        outbound = _send(editor, message_path, "template-reply", data={"text": sent_text})
        assert outbound.status_code == 201, outbound.text

        def telegram_post(url, **kwargs):
            assert url.endswith("/sendMessage")
            assert kwargs["json"]["text"] == sent_text
            return httpx.Response(200, json={"ok": True, "result": {"message_id": 778}})

        monkeypatch.setattr(telegram.httpx, "post", telegram_post)
        assert process_next_delivery(get_session_factory())
        assert owner.delete(item).status_code == 204
        assert _instants(*editor.get(path).json()) == _instants(second)
        outbound_rows = [row for row in editor.get(message_path).json() if row["direction"] == "outbound"]
        assert [(row["body"], row["delivery_status"]) for row in outbound_rows] == [(sent_text, "sent")]

        editor_role = "viewer"
        for prefix in ("", "/v1/staff"):
            assert editor.get(f"{prefix}{path}").status_code == 403
            assert editor.post(f"{prefix}{path}", json={"title": "Запрет", "body": "Текст"}).status_code == 403
            assert editor.patch(f"{prefix}{item}", json={"title": "Запрет"}).status_code == 403
            assert editor.delete(f"{prefix}{item}").status_code == 403


def test_definite_retries_wait_and_stop(delivery_app, staff_client, monkeypatch):
    path = _contact(42)
    with staff_client(delivery_app) as staff:
        reply = _send(staff, path, "connection", data={"text": "Hello"})
        assert reply.status_code == 201, reply.text
        message_id = reply.json()["uuid"]

        def connect_error(*args, **kwargs):
            raise httpx.ConnectError("Unable to connect")

        monkeypatch.setattr(telegram.httpx, "post", connect_error)
        for attempt, status in enumerate(("queued", "queued", "failed"), start=1):
            assert process_next_delivery(get_session_factory())
            stored = _stored(message_id)
            assert (stored.delivery_status, stored.delivery_attempt_count) == (status, attempt)
        assert not process_next_delivery(get_session_factory())

        retried = staff.post(f"/messages/{message_id}/retry")
        assert retried.status_code == 200, retried.text
        assert (retried.json()["uuid"], retried.json()["delivery_status"]) == (message_id, "queued")
        assert retried.json()["delivery_attempt_count"] == 0
        before = utc_now()

        def rate_limited(*args, **kwargs):
            return httpx.Response(429, json={
                "ok": False, "description": f"{TOKEN} {SECRET} {'x' * 600}", "parameters": {"retry_after": 5},
            })

        monkeypatch.setattr(telegram.httpx, "post", rate_limited)
        assert process_next_delivery(get_session_factory())
        stored = _stored(message_id)
        assert stored.delivery_status == "queued"
        assert stored.next_attempt_at >= before + timedelta(seconds=5)
        assert stored.delivery_error == "x" * 500
        assert not process_next_delivery(get_session_factory())

        second = _send(staff, path, "new-key", data={"text": "New message"})
        assert second.status_code == 201 and second.json()["uuid"] != message_id


def test_worker_restart_leaves_unconfirmed(delivery_app, staff_client, monkeypatch):
    path = _contact(42)
    with staff_client(delivery_app) as staff:
        reply = _send(staff, path, "crash", data={"text": "Hello"})
        assert reply.status_code == 201, reply.text
        message_id = reply.json()["uuid"]

        class WorkerStopped(BaseException):
            pass

        def stop_during_send(*args, **kwargs):
            stored = _stored(message_id)
            assert (stored.delivery_status, stored.delivery_attempt_count) == ("unconfirmed", 1)
            assert not process_next_delivery(get_session_factory())
            raise WorkerStopped

        monkeypatch.setattr(telegram.httpx, "post", stop_during_send)
        with pytest.raises(WorkerStopped):
            process_next_delivery(get_session_factory())
        assert not process_next_delivery(get_session_factory())
        assert _stored(message_id).delivery_status == "unconfirmed"
        assert staff.post(f"/messages/{message_id}/retry").status_code == 409


@pytest.mark.parametrize(
    ("response", "status"),
    [
        (httpx.Response(503, json={"ok": False}), "unconfirmed"),
        (httpx.Response(200, text="invalid JSON"), "unconfirmed"),
        (httpx.ReadTimeout("Timed out"), "unconfirmed"),
        (httpx.Response(400, json={"ok": False, "description": "Chat unavailable"}), "failed"),
    ],
)
def test_telegram_classifies_send_outcome(monkeypatch, response, status):
    def telegram_post(url, **kwargs):
        assert url == f"https://api.telegram.org/bot{TOKEN}/sendPhoto"
        assert kwargs["data"] == {"chat_id": "42", "caption": "Photo"}
        assert kwargs["files"]["photo"] == ("attachment.png", b"image", "image/png")
        if isinstance(response, Exception):
            raise response
        return response

    monkeypatch.setattr(telegram.httpx, "post", telegram_post)
    result = telegram.send_bot_message(TOKEN, SECRET, 42, "Photo", ("image/png", b"image"))
    assert result.status == status


def test_disconnect_and_bot_replacement(delivery_app, staff_client, monkeypatch):
    path = _contact(42)
    with staff_client(delivery_app) as staff:
        sent = _send(staff, path, "sent", data={"text": "Accepted"}).json()["uuid"]
        monkeypatch.setattr(telegram.httpx, "post", lambda *args, **kwargs: httpx.Response(
            200, json={"ok": True, "result": {"message_id": 12}},
        ))
        assert process_next_delivery(get_session_factory())
        uncertain = _send(staff, path, "uncertain", data={"text": "Waiting for confirmation"}).json()["uuid"]
        monkeypatch.setattr(telegram.httpx, "post", lambda *args, **kwargs: httpx.Response(503))
        assert process_next_delivery(get_session_factory())
        queued = _send(staff, path, "waiting", data={"text": "Waiting"}).json()["uuid"]

        monkeypatch.setattr(telegram, "delete_webhook", lambda token: True)
        assert staff.post("/clinic-bot/disconnect").status_code == 200
        assert _stored(queued).delivery_status == "queued"
        assert not process_next_delivery(get_session_factory())
        assert _send(staff, path, "waiting", data={"text": "Waiting"}).status_code == 200
        assert _send(staff, path, "disconnected", data={"text": "Waiting"}).status_code == 422

        monkeypatch.setattr(telegram, "fetch_bot_identity", lambda token: (BOT_ID + 1, "replacement_bot"))
        monkeypatch.setattr(telegram, "set_webhook", lambda *args: True)
        monkeypatch.setattr(telegram, "get_webhook_info", lambda token: None)
        replacement = staff.put("/clinic-bot", json={"token": "12346:synthetic-token"})
        assert replacement.status_code == 200, replacement.text
        assert (_stored(queued).delivery_status, _stored(sent).delivery_status) == ("failed", "sent")
        assert _stored(uncertain).delivery_status == "unconfirmed"
        assert not process_next_delivery(get_session_factory())
        assert staff.post(f"/messages/{queued}/retry").json()["delivery_status"] == "queued"
        assert process_next_delivery(get_session_factory())
        assert _stored(queued).delivery_status == "failed"
        assert _stored(queued).delivery_attempt_count == 0


def test_replacement_during_attempt_prevents_automatic_retry(delivery_app, staff_client, monkeypatch):
    path = _contact(42)
    with staff_client(delivery_app) as staff:
        reply = _send(staff, path, "replace-in-flight", data={"text": "Hello"})
        assert reply.status_code == 201, reply.text
        message_id = reply.json()["uuid"]

        def replace_and_rate_limit(*args, **kwargs):
            with get_session_factory().begin() as db:
                db.get(ClinicBot, CLINIC).bot_id = BOT_ID + 1
            return httpx.Response(429, json={"ok": False, "parameters": {"retry_after": 5}})

        monkeypatch.setattr(telegram.httpx, "post", replace_and_rate_limit)
        assert process_next_delivery(get_session_factory())
        stored = _stored(message_id)
        assert stored.delivery_status == "failed"
        assert stored.next_attempt_at is None


def test_gallery_files_queue_without_clinical_metadata(delivery_app, staff_client, monkeypatch):
    jpeg = b"\xff\xd8\xffgallery-jpeg"
    pdf = b"%PDF-gallery"
    with staff_client(delivery_app, "editor@example.test") as staff:
        client = staff.post("/clients", json={"name": "Владелец"}).json()
        patient = staff.post("/patients", json={
            "client_uuid": client["uuid"], "name": "Рекс", "species": "dog",
        }).json()
        encounter = staff.post(f"/patients/{patient['uuid']}/encounters", json={})
        assert encounter.status_code == 201, encounter.text
        encounter_id = encounter.json()["uuid"]
        client_id = UUID(client["uuid"])
        anna = _owner_contact(9101, client_id, "Анна")
        silent = _owner_contact(9102, client_id, "Тихий", inbound=False)
        stale = _owner_contact(9103, client_id, "Старый", bot_id=BOT_ID - 1)

        missing = staff.get(f"/clients/{uuid4()}/messaging-recipients")
        assert missing.status_code == 404
        listed = staff.get(f"/clients/{client['uuid']}/messaging-recipients")
        assert listed.status_code == 200, listed.text
        assert listed.json() == {
            "bot_connected": True,
            "contacts": [{"contact_uuid": str(anna), "local_name": "Анна"}],
        }
        assert str(silent) not in listed.text
        assert str(stale) not in listed.text

        boris = _owner_contact(9104, client_id, "Борис")
        several = staff.get(f"/clients/{client['uuid']}/messaging-recipients").json()
        assert several == {
            "bot_connected": True,
            "contacts": [
                {"contact_uuid": str(anna), "local_name": "Анна"},
                {"contact_uuid": str(boris), "local_name": "Борис"},
            ],
        }

        photo = staff.post(
            f"/patients/{patient['uuid']}/attachments",
            data={
                "kind": "lesion_photo", "caption": "Спина", "body_region": "холка",
                "vas_score": "7", "encounter_uuid": encounter_id,
            },
            files={"file": ("lesion.jpg", jpeg, "image/jpeg")},
        )
        assert photo.status_code == 201, photo.text
        document = staff.post(
            f"/patients/{patient['uuid']}/attachments",
            data={"kind": "document", "caption": "Заключение"},
            files={"file": ("report.pdf", pdf, "application/pdf")},
        )
        assert document.status_code == 201, document.text
        photo_id = photo.json()["uuid"]
        document_id = document.json()["uuid"]
        assert photo.json()["owner_visible"] is False

        path = f"/contacts/{anna}/messages"
        both = _send(
            staff, path, "both",
            data={"text": "нет", "gallery_attachment_id": photo_id},
            files={"file": ("lesion.jpg", jpeg, "image/jpeg")},
        )
        assert both.status_code == 422
        first = _send(staff, path, "photo", data={"text": "Черновик", "gallery_attachment_id": photo_id})
        assert first.status_code == 201, first.text
        second = _send(staff, path, "pdf", data={"gallery_attachment_id": document_id})
        assert second.status_code == 201, second.text
        photo_message = first.json()
        pdf_message = second.json()
        assert (photo_message["body"], pdf_message["body"]) == ("Черновик", None)
        assert photo_message["delivery_status"] == pdf_message["delivery_status"] == "queued"
        assert photo_message["attachment_file_name"] is pdf_message["attachment_file_name"] is None
        for message, forbidden in (
            (photo_message, ("Спина", "холка", encounter_id, photo_id)),
            (pdf_message, ("Заключение", document_id)),
        ):
            encoded = str(message)
            for token in forbidden:
                assert token not in encoded
        assert staff.get(f"/messages/{photo_message['uuid']}/file").content == jpeg
        assert staff.get(f"/messages/{pdf_message['uuid']}/file").content == pdf

        kept = staff.get(f"/attachments/{photo_id}").json()
        assert (kept["caption"], kept["body_region"], kept["vas_score"]) == ("Спина", "холка", 7)
        assert kept["encounter_uuid"] == encounter_id
        assert kept["owner_visible"] is False
        with get_session_factory()() as db:
            gallery_key = db.get(Attachment, UUID(photo_id)).storage_key
            message_key = db.get(ConversationMessage, UUID(photo_message["uuid"])).attachment_storage_key
        assert gallery_key != message_key
        assert resolve_file(gallery_key).read_bytes() == jpeg

        calls = []

        def telegram_post(url, **kwargs):
            calls.append((url, kwargs))
            return httpx.Response(200, json={"ok": True, "result": {"message_id": len(calls)}})

        monkeypatch.setattr(telegram.httpx, "post", telegram_post)
        assert process_next_delivery(get_session_factory())
        assert process_next_delivery(get_session_factory())
        assert calls[0][0].endswith("/sendPhoto")
        assert calls[0][1]["data"] == {"chat_id": "9101", "caption": "Черновик"}
        assert calls[0][1]["files"]["photo"][0] == "attachment.jpg"
        assert calls[0][1]["files"]["photo"][1] == jpeg
        assert calls[1][0].endswith("/sendDocument")
        assert "caption" not in calls[1][1]["data"]
        assert calls[1][1]["files"]["document"][0] == "attachment.pdf"
        assert calls[1][1]["files"]["document"][1] == pdf
        for _url, kwargs in calls:
            payload = str(kwargs)
            for token in ("Спина", "холка", "Заключение", encounter_id, photo_id, document_id):
                assert token not in payload

        with get_session_factory().begin() as db:
            db.get(ClinicBot, CLINIC).status = "disconnected"
            before = len(db.scalars(select(ConversationMessage).where(ConversationMessage.direction == "outbound")).all())
        blocked = staff.get(f"/clients/{client['uuid']}/messaging-recipients")
        assert blocked.json() == {"bot_connected": False, "contacts": []}
        rejected = _send(staff, path, "offline", data={"text": "ещё", "gallery_attachment_id": photo_id})
        assert rejected.status_code == 422
        assert rejected.json()["detail"] == "Подключите бота клиники"
        with get_session_factory()() as db:
            after = len(db.scalars(select(ConversationMessage).where(ConversationMessage.direction == "outbound")).all())
        assert after == before


def test_gallery_send_rejects_a_contact_rebound_to_another_client(delivery_app, staff_client):
    jpeg = b"\xff\xd8\xffrebind-jpeg"
    with staff_client(delivery_app, "editor@example.test") as staff:
        owner = staff.post("/clients", json={"name": "Владелец"}).json()
        other = staff.post("/clients", json={"name": "Другой владелец"}).json()
        patient = staff.post("/patients", json={
            "client_uuid": owner["uuid"], "name": "Рекс", "species": "dog",
        }).json()
        photo = staff.post(
            f"/patients/{patient['uuid']}/attachments",
            data={"kind": "lesion_photo", "caption": "Спина"},
            files={"file": ("lesion.jpg", jpeg, "image/jpeg")},
        )
        assert photo.status_code == 201, photo.text
        photo_id = photo.json()["uuid"]
        current = _owner_contact(9301, UUID(owner["uuid"]), "Анна")
        rebound = _owner_contact(9302, UUID(owner["uuid"]), "Борис")
        kept = _send(
            staff, f"/contacts/{current}/messages", "kept",
            data={"gallery_attachment_id": photo_id},
        )
        assert kept.status_code == 201, kept.text
        moved = staff.put(f"/contacts/{rebound}/client", json={"client_uuid": other["uuid"]})
        assert moved.status_code == 200, moved.text
        rejected = _send(
            staff, f"/contacts/{rebound}/messages", "rebound",
            data={"text": "Черновик", "gallery_attachment_id": photo_id},
        )
        assert rejected.status_code == 404
        assert rejected.json()["detail"] == "Файл не найден"
        with get_session_factory()() as db:
            queued = db.scalar(select(ConversationMessage.uuid).where(
                ConversationMessage.telegram_chat_id == 9302,
                ConversationMessage.direction == "outbound",
            ))
            stored = db.get(Attachment, UUID(photo_id))
        assert queued is None
        assert stored.caption == "Спина"
        assert stored.owner_visible is False


def test_visit_summary_queues_an_immutable_preview_and_gallery_files(delivery_app, staff_client, monkeypatch):
    jpeg = b"\xff\xd8\xffgallery-jpeg"
    with staff_client(delivery_app, "editor@example.test") as staff:
        client = staff.post("/clients", json={"name": "Владелец"}).json()
        patient = staff.post("/patients", json={
            "client_uuid": client["uuid"], "name": "Рекс", "species": "dog",
        }).json()
        encounter = staff.post(f"/patients/{patient['uuid']}/encounters", json={
            "chief_complaint": "Внутренняя жалоба",
            "exam": "Внутренний осмотр",
            "diagnoses": ["Аллергический дерматит"],
            "plan": "Исходный план",
            "prescriptions": [{"name": "Мазь", "dosage": "Два грамма"}],
        }).json()
        visit = f"/encounters/{encounter['uuid']}"
        previews = f"{visit}/visit-summary/preview"
        selected = {"sections": ["diagnoses", "prescriptions"]}
        assert staff.post(previews, json=selected).status_code == 409
        assert staff.patch(visit, json={"status": "completed"}).status_code == 200
        assert staff.post(previews, json={}).status_code == 422

        photo = staff.post(
            f"/patients/{patient['uuid']}/attachments",
            data={
                "kind": "lesion_photo", "caption": "Внутренняя подпись", "body_region": "холка",
                "vas_score": "7", "encounter_uuid": encounter["uuid"],
            },
            files={"file": ("lesion.jpg", jpeg, "image/jpeg")},
        )
        assert photo.status_code == 201, photo.text
        photo_id = photo.json()["uuid"]
        selected["attachment_uuids"] = [photo_id]
        preview = staff.post(previews, json=selected)
        assert preview.status_code == 201, preview.text
        artifact_id = preview.json()["uuid"]
        assert preview.json()["attachments"] == [
            {"uuid": photo_id, "name": "attachment-1.jpg", "content_type": "image/jpeg"},
        ]
        preview_file = f"{visit}/visit-summary/{artifact_id}/file"
        document = staff.get(preview_file)
        assert document.status_code == 200 and document.content.startswith(b"%PDF-")
        assert document.headers["content-type"] == "application/pdf"
        assert staff.patch(visit, json={"diagnoses": ["Новое заключение"], "plan": "Новый план"}).status_code == 200
        assert staff.get(preview_file).content == document.content

        recipient = _owner_contact(9201, UUID(client["uuid"]), "Анна")
        silent = _owner_contact(9202, UUID(client["uuid"]), "Тихий", inbound=False)
        other = _contact(9203)
        path = f"/contacts/{recipient}/messages"
        send = {"visit_summary_artifact_id": artifact_id, "text": "Черновик врача"}

        with get_session_factory()() as db:
            artifact = db.get(VisitSummaryArtifact, UUID(artifact_id))
            assert artifact.sections == {
                "diagnoses": ["Аллергический дерматит"],
                "prescriptions": [{"name": "Мазь", "dosage": "Два грамма"}],
            }
            assert artifact.attachment_uuids == [photo_id]
            pdf_path = resolve_file(artifact.storage_key)
            photo_path = resolve_file(db.get(Attachment, UUID(photo_id)).storage_key)
        assert staff.get(path).json()[0]["direction"] == "inbound"
        assert _send(staff, other, "wrong-client", data=send).status_code == 404
        unheard = _send(staff, f"/contacts/{silent}/messages", "silent", data=send)
        assert unheard.json()["detail"] == "Контакт ещё не писал текущему боту клиники"
        with get_session_factory().begin() as db:
            db.get(ClinicBot, CLINIC).status = "disconnected"
        assert _send(staff, path, "disconnected", data=send).json()["detail"] == "Подключите бота клиники"
        with get_session_factory().begin() as db:
            db.get(ClinicBot, CLINIC).status = "connected"

        for file in (pdf_path, photo_path):
            original = file.read_bytes()
            stored_files = set(file.parent.iterdir())
            file.unlink()
            missing = _send(staff, path, "confirmed", data=send)
            assert missing.status_code == 409
            assert missing.json()["detail"] == "Сначала обновите предпросмотр"
            file.write_bytes(original)
            assert set(file.parent.iterdir()) == stored_files
            with get_session_factory()() as db:
                assert db.get(VisitSummaryArtifact, UUID(artifact_id)).sent_message_uuid is None
                assert db.scalar(select(ConversationMessage).where(ConversationMessage.direction == "outbound")) is None

        source_id = UUID(staff.get(path).json()[0]["uuid"])
        with get_session_factory().begin() as db:
            source = db.get_one(ConversationMessage, source_id)
            source.telegram_chat_id = 9201
            source.telegram_message_id = 10
        queued = _send(staff, path, "confirmed", data={**send, "reply_to_message_uuid": str(source_id)})
        assert queued.status_code == 201, queued.text
        message_id = queued.json()["uuid"]
        assert _send(staff, path, "confirmed", data=send).json()["uuid"] == message_id
        assert _send(staff, path, "repeat", data=send).status_code == 409
        with get_session_factory()() as db:
            assert db.get(VisitSummaryArtifact, UUID(artifact_id)).sent_message_uuid == UUID(message_id)
            messages = db.scalars(select(ConversationMessage).where(
                ConversationMessage.direction == "outbound",
            ).order_by(ConversationMessage.occurred_at, ConversationMessage.uuid)).all()
            assert [(m.body, m.attachment_file_name, m.delivery_status) for m in messages] == [
                ("Черновик врача", "visit-summary.pdf", "queued"),
                (None, "attachment-1.jpg", "queued"),
            ]
            assert [resolve_file(m.attachment_storage_key).read_bytes() for m in messages] == [document.content, jpeg]
            photo_message_id = str(messages[1].uuid)

        attempts = []

        def telegram_post(url, **kwargs):
            file_name = next(iter(kwargs["files"].values()))[0]
            attempts.append(file_name)
            if "reply_parameters" in kwargs["data"]:
                assert json.loads(kwargs["data"]["reply_parameters"])["message_id"] == 10
                return httpx.Response(400, json={"ok": False, "description": "Bad Request: message to be replied not found"})
            if attempts.count("attachment-1.jpg") == 1:
                return httpx.Response(400, json={"ok": False, "description": "Bad Request: photo unavailable"})
            return httpx.Response(200, json={"ok": True, "result": {"message_id": 100 + len(attempts)}})

        monkeypatch.setattr(telegram.httpx, "post", telegram_post)
        assert process_next_delivery(get_session_factory())
        assert _stored(message_id).delivery_status == "failed"
        assert _stored(photo_message_id).delivery_status == "queued"
        assert not process_next_delivery(get_session_factory())
        assert attempts == ["visit-summary.pdf"]

        retry = staff.post(f"/messages/{message_id}/retry?without_reply=true")
        assert retry.status_code == 200, retry.text
        assert retry.json()["reply_telegram_message_id"] is None
        assert retry.json()["reply_source"] is None
        assert process_next_delivery(get_session_factory())
        assert process_next_delivery(get_session_factory())
        assert _stored(message_id).delivery_status == "sent"
        assert _stored(photo_message_id).delivery_status == "failed"

        assert staff.post(f"/messages/{photo_message_id}/retry").status_code == 200
        assert process_next_delivery(get_session_factory())
        assert _stored(photo_message_id).delivery_status == "sent"
        assert attempts == ["visit-summary.pdf", "visit-summary.pdf", "attachment-1.jpg", "attachment-1.jpg"]
        new_preview = staff.post(previews, json={"sections": ["plan"]})
        assert new_preview.status_code == 201 and new_preview.json()["uuid"] != artifact_id
        assert staff.get(preview_file).content == document.content

        upstream = auth.upstream

        def viewer_upstream(method, path, body=None, token=None):
            reply = upstream(method, path, body, token)
            if path == "/me" and reply.is_success:
                profile = reply.json()
                profile["organization"]["org_role"] = "viewer"
                return httpx.Response(200, json=profile)
            return reply

        monkeypatch.setattr(auth, "upstream", viewer_upstream)
        with staff_client(delivery_app) as viewer:
            assert viewer.get(visit).status_code == 200
            assert viewer.post(previews, json=selected).status_code == 403
            assert _send(viewer, path, "viewer", data={
                "visit_summary_artifact_id": new_preview.json()["uuid"],
            }).status_code == 403
