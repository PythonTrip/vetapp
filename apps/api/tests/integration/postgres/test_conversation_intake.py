import asyncio
import json
from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path
from threading import Event
from uuid import UUID, uuid4

import httpx
import pytest
from alembic import command
from alembic.config import Config
from cryptography.fernet import Fernet
from fastapi import HTTPException, UploadFile
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.exc import IntegrityError
from starlette.datastructures import Headers

from tests.postgres_auth_stub import CLINIC_ID, STAFF_IDS
from vetdietderm_api import auth, main
from vetdietderm_api.attachments.models import Attachment, GalleryMessageSource
from vetdietderm_api.attachments.storage import MAX_ATTACHMENT_BYTES, attachment_root, resolve_file
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.encounters.models import Encounter
from vetdietderm_api.messaging import delivery, intake
from vetdietderm_api.messaging.content import CONVERSATION_MAX_BYTES, MessageFile, validate_staff_composition
from vetdietderm_api.messaging.models import ClinicContact, ClinicConversation, ConversationMessage
from vetdietderm_api.owners import telegram
from vetdietderm_api.owners.bot_crypto import encrypt_secret
from vetdietderm_api.owners.bot_commands import active_commands
from vetdietderm_api.owners.command_replies import reply_parse_mode
from vetdietderm_api.owners.models import ClinicBot, ClinicBotCommand, ClinicBotCommandFile
from vetdietderm_api.patients.models import Client, Patient
from vetdietderm_api.settings import get_settings
from vetdietderm_api.telegram.intake import receive_update
from vetdietderm_api.telegram.models import TelegramUpdate
from vetdietderm_api.visits.models import VisitRequest
from vetdietderm_bot_builder.models import BotDialog

pytestmark = pytest.mark.integration
API_ROOT = Path(__file__).resolve().parents[3]
SENT_AT = 1_790_000_000


def queue_update(update_id, message_id, body, *, edited=False, edit_date=None, sender_id=42, chat_id=42, **fields):
    kind = "edited_message" if edited else "message"
    message = {
        "message_id": message_id,
        "date": SENT_AT,
        "chat": {"id": chat_id, "type": "private"},
        "from": {
            "id": sender_id,
            "first_name": "Анна" if update_id == 1 else "Anna",
            "last_name": "Example",
            "username": f"anna{update_id}",
        },
        **fields,
    }
    if body is not None:
        message["text"] = body
    if edit_date is not None:
        message["edit_date"] = edit_date
    update = TelegramUpdate(
        clinic_id=UUID(CLINIC_ID),
        integration_id=uuid4(),
        bot_id=4321,
        update_id=update_id,
        update_kind=kind,
        payload={kind: message},
        transport_status="complete",
    )
    with get_session_factory().begin() as db:
        db.add(update)
    return update.uuid


def count(db, model):
    return db.scalar(select(func.count()).select_from(model))


def test_inbox_staff_operations_keep_notes_private_and_track_confirmed_replies(api_app, staff_client, monkeypatch):
    factory = get_session_factory()
    key = Fernet.generate_key().decode("ascii")
    monkeypatch.setenv("CLINIC_BOT_ENCRYPTION_KEY", key)
    get_settings.cache_clear()
    with factory.begin() as db:
        db.add(ClinicBot(clinic_id=UUID(CLINIC_ID), bot_id=4321, status="connected",
                         token=encrypt_secret("4321:synthetic-token", key)))

    assignee = STAFF_IDS["editor@example.test"]
    monkeypatch.setattr("vetdietderm_api.messaging.router.organization_members", lambda _: [
        {"user_id": assignee, "org_role": "member", "display_name": "Дежурный"},
    ])
    sent = []

    def send(_token, _secret, chat, body, *_args, **options):
        sent.append((chat, body, options))
        return telegram.BotSendResult("sent", message_id=200)

    monkeypatch.setattr(telegram, "send_bot_message", send)
    queue_update(1, 100, "Вопрос владельца")
    assert intake.process_next_business_update() is not None

    with staff_client(api_app) as staff:
        def inbox_row():
            row, = staff.get("/inbox/conversations").json()
            return row

        contact = f"/contacts/{inbox_row()['contact_uuid']}"
        thread = f"{contact}/messages"
        original, = staff.get(thread).json()
        assert inbox_row()["requires_reply"] is True
        assert staff.put(f"{contact}/assignee", json={"user_id": str(uuid4())}).status_code == 422
        assert staff.put(f"{contact}/assignee", json={"user_id": assignee}).status_code == 200
        assert inbox_row()["assignee_user_id"] == assignee
        note_key = {"Idempotency-Key": str(uuid4())}
        note_body = {"body": "Заметка для смены"}
        note = staff.post(f"{contact}/notes", json=note_body, headers=note_key)
        assert note.status_code == 201 and note.json()["is_internal_note"] is True
        assert staff.post(f"{contact}/notes", json=note_body, headers=note_key).json()["uuid"] == note.json()["uuid"]
        assert not delivery.process_next_delivery(factory)

        reply = staff.post(thread, headers={"Idempotency-Key": str(uuid4())},
                           data={"text": "Ответ", "reply_to_message_uuid": original["uuid"]})
        assert reply.status_code == 201, reply.text
        assert inbox_row()["requires_reply"] is True
        assert delivery.process_next_delivery(factory)
        assert sent == [(42, "Ответ", {"reply_to_message_id": 100})]
        assert inbox_row()["requires_reply"] is False
        message_id = reply.json()["uuid"]
        assert next(m for m in staff.get(thread).json() if m["uuid"] == message_id)["reply_source"]["preview"] == "Вопрос владельца"

        changes = []

        def update_message(_token, method, body):
            changes.append((method, body))
            return "rejected" if method == "deleteMessage" and len(changes) == 2 else "confirmed"

        monkeypatch.setattr(telegram, "update_bot_message", update_message)
        path = f"/messages/{message_id}"
        with staff_client(api_app, "editor@example.test") as editor:
            assert editor.delete(path).status_code == 404
        edited = staff.patch(f"{path}/content", json={"body": "Исправленный ответ"})
        assert edited.status_code == 200 and edited.json()["edited_at"] is not None, edited.text
        assert staff.delete(path).status_code == 409
        deleted = staff.delete(path)
        assert deleted.status_code == 200 and deleted.json()["deleted_at"] and deleted.json()["body"] is None, deleted.text
        assert staff.delete(path).status_code == 200
        assert changes == [
            ("editMessageText", {"chat_id": 42, "message_id": 200, "text": "Исправленный ответ"}),
            ("deleteMessage", {"chat_id": 42, "message_id": 200}),
            ("deleteMessage", {"chat_id": 42, "message_id": 200}),
        ]
        assert inbox_row()["requires_reply"] is True

        queue_update(2, 101, "Ещё вопрос", reply_to_message={"message_id": 200})
        assert intake.process_next_business_update() is not None
        quoted = next(message for message in staff.get(thread).json() if message["telegram_message_id"] == 101)
        assert quoted["reply_source"]["uuid"] == message_id
        assert quoted["reply_source"]["deleted"] is True and quoted["reply_source"]["preview"] is None


def test_messages_deduplicate_and_keep_the_newest_edit(
    postgres_database, postgres_application, staff_client, monkeypatch,
):
    app, _ = postgres_application(postgres_database)
    config = Config(str(API_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(API_ROOT / "alembic"))
    command.upgrade(config, "0047_clinic_contact_link_events")
    command.upgrade(config, "head")
    factory = get_session_factory()
    with factory() as db:
        initial_counts = count(db, Client), count(db, Patient)

    first = queue_update(1, 100, "/start")
    intake.process_next_business_update()
    assert intake.process_next_business_update() is None
    with factory.begin() as db:
        contact = db.scalars(select(ClinicContact)).one()
        contact_id = contact.uuid
        contact.local_name = "Clinic alias"
        conversation = db.scalars(select(ClinicConversation)).one()
        message = db.scalars(select(ConversationMessage)).one()
        first_message_id = message.uuid
        assert message.conversation_uuid == conversation.uuid
        assert (message.body, message.direction, message.channel, message.origin) == (
            "/start", "inbound", "telegram", "telegram",
        )
        assert message.occurred_at == datetime.fromtimestamp(SENT_AT, UTC)
        assert (message.author_user_id, message.author_label, message.source_chat_message_uuid) == (None, None, None)
        assert db.get(TelegramUpdate, first).business_consumed_at is not None

    updates = [
        queue_update(2, 100, "Duplicate original"),
        queue_update(3, 100, "New edit", edited=True, edit_date=SENT_AT + 2),
        queue_update(4, 100, "Late original"),
        queue_update(5, 100, "Older edit", edited=True, edit_date=SENT_AT + 1),
        queue_update(7, 100, "Newest edit", edited=True, edit_date=SENT_AT + 2),
        queue_update(6, 100, "Lower update id", edited=True, edit_date=SENT_AT + 2),
        queue_update(8, 101, "Edit first", edited=True, edit_date=SENT_AT + 1),
        queue_update(9, 101, "Original after edit"),
        queue_update(10, 102, None),
        queue_update(11, 103, "No edit date", edited=True),
        queue_update(12, 103, "Newer update id", edited=True),
        queue_update(13, 104, "Original"),
        queue_update(14, 104, "First edit without date", edited=True),
    ]
    for _ in updates:
        assert intake.process_next_business_update() is not None
    assert intake.process_next_business_update() is None
    with factory() as db:
        assert (count(db, Client), count(db, Patient)) == initial_counts
        assert (count(db, ClinicContact), count(db, ClinicConversation)) == (1, 1)
        contact = db.get(ClinicContact, contact_id)
        assert (contact.profile_name, contact.username, contact.local_name) == (
            "Anna Example", "anna14", "Clinic alias",
        )
        messages = db.scalars(select(ConversationMessage).order_by(ConversationMessage.telegram_message_id)).all()
        assert [message.body for message in messages] == [
            "Newest edit", "Edit first", None, "Newer update id", "First edit without date",
        ]
        assert messages[0].uuid == first_message_id
        assert (messages[0].edited_at, messages[0].source_update_id) == (datetime.fromtimestamp(SENT_AT + 2, UTC), 7)
        assert (messages[1].edited_at, messages[1].source_update_id) == (datetime.fromtimestamp(SENT_AT + 1, UTC), 8)
        for uuid in [first, *updates]:
            update = db.get(TelegramUpdate, uuid)
            assert update.business_consumed_at is not None
            assert update.transport_status == "complete"

    path = f"/contacts/{contact_id}/messages"
    clinic_id = CLINIC_ID
    upstream = auth.upstream

    def viewer(method, url, body=None, token=None):
        response = upstream(method, url, body, token)
        if url == "/me":
            payload = response.json()
            payload["organization"].update(org_id=clinic_id, org_role="viewer")
            return httpx.Response(200, json=payload)
        return response

    monkeypatch.setattr(auth, "upstream", viewer)
    with staff_client(app, "editor@example.test") as staff:
        response = staff.get(path)
        assert response.status_code == 200, response.text
        assert [item["uuid"] for item in response.json()] == sorted(str(message.uuid) for message in messages)
        assert staff.get("/v1/staff" + path).json() == response.json()
        clinic_id = str(uuid4())
        assert staff.get(path).status_code == 404


def test_patient_tag_follows_current_client_and_survives_relink(
    postgres_database, postgres_application, staff_client, monkeypatch,
):
    app, _ = postgres_application(postgres_database)
    config = Config(str(API_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(API_ROOT / "alembic"))
    command.upgrade(config, "0049_conversation_attachments")
    queue_update(1, 100, "Inbound before migration")
    # Seed an existing message using the previous schema.
    factory = get_session_factory()
    contact_id, conversation_id, outbound_id = uuid4(), uuid4(), uuid4()
    clinic_id = UUID(CLINIC_ID)
    with factory.begin() as db:
        db.execute(ClinicContact.__table__.insert().values(
            uuid=contact_id, clinic_id=clinic_id,
            telegram_user_id=42, telegram_chat_id=42, local_name="Clinic contact",
        ))
        db.execute(ClinicConversation.__table__.insert().values(
            uuid=conversation_id, clinic_id=clinic_id, contact_uuid=contact_id,
        ))
        db.execute(ConversationMessage.__table__.insert().values(
            uuid=outbound_id, clinic_id=clinic_id, conversation_uuid=conversation_id,
            direction="outbound", channel="telegram", body="Outbound before migration",
            occurred_at=datetime.fromtimestamp(SENT_AT, UTC),
        ))
    command.upgrade(config, "head")
    assert intake.process_next_business_update() is not None

    with factory.begin() as db:
        inbound = db.scalars(select(ConversationMessage).where(ConversationMessage.direction == "inbound")).one()
        inbound_id = inbound.uuid
        assert inbound.patient_uuid is db.get(ConversationMessage, outbound_id).patient_uuid is None
        first_client = Client(name="First", tenant_id=clinic_id)
        second_client = Client(name="Second", tenant_id=clinic_id)
        db.add_all([first_client, second_client])
        db.flush()
        first_client_id, second_client_id = str(first_client.uuid), str(second_client.uuid)
        first = Patient(name="First", species="dog", client_uuid=first_client.uuid, tenant_id=clinic_id)
        replacement = Patient(name="Replacement", species="cat", client_uuid=first_client.uuid, tenant_id=clinic_id)
        other_client = Patient(name="Other client", species="cat", client_uuid=second_client.uuid, tenant_id=clinic_id)
        foreign_clinic = Patient(name="Foreign clinic", species="cat", client_uuid=first_client.uuid, tenant_id=uuid4())
        db.add_all([first, replacement, other_client, foreign_clinic])
        db.flush()
        first_id, replacement_id, other_id, foreign_id = (
            str(patient.uuid) for patient in (first, replacement, other_client, foreign_clinic)
        )

    contact_path = f"/contacts/{contact_id}"
    inbound_path = f"/messages/{inbound_id}"
    outbound_path = f"/v1/staff/messages/{outbound_id}"
    role, request_clinic = "member", CLINIC_ID
    upstream = auth.upstream

    def with_membership(method, url, body=None, token=None):
        response = upstream(method, url, body, token)
        if url == "/me":
            payload = response.json()
            payload["organization"].update(org_role=role, org_id=request_clinic)
            return httpx.Response(200, json=payload)
        return response

    monkeypatch.setattr(auth, "upstream", with_membership)
    with staff_client(app, "editor@example.test") as staff:
        def patch_tag(path, patient_id):
            return staff.patch(path, json={"patient_uuid": patient_id})

        def read_messages():
            response = staff.get(contact_path + "/messages")
            assert response.status_code == 200, response.text
            return {message["uuid"]: message for message in response.json()}

        unlinked = patch_tag(inbound_path, first_id)
        assert unlinked.status_code == 422
        assert unlinked.json() == {"detail": "Пациент не относится к текущему клиенту контакта"}
        assert staff.put(contact_path + "/client", json={"client_uuid": first_client_id}).status_code == 200
        assert patch_tag(inbound_path, other_id).status_code == 422
        assert patch_tag(inbound_path, foreign_id).status_code == 422
        assert patch_tag(f"/messages/{uuid4()}", first_id).status_code == 404
        assert staff.patch(inbound_path, json={}).status_code == 422
        assert staff.patch(inbound_path, json={"patient_uuid": first_id, "body": "Changed"}).status_code == 422

        role = "viewer"
        assert patch_tag(inbound_path, first_id).status_code == 403
        assert read_messages()[str(inbound_id)]["patient_current"] is False
        role = "member"
        request_clinic = str(uuid4())
        assert patch_tag(inbound_path, first_id).status_code == 404
        request_clinic = CLINIC_ID

        for path, message_id in ((inbound_path, inbound_id), (outbound_path, outbound_id)):
            before = read_messages()[str(message_id)]
            tagged = patch_tag(path, first_id)
            assert tagged.status_code == 200, tagged.text
            assert tagged.json() == {**before, "patient_uuid": first_id, "patient_current": True}
        replaced = patch_tag(inbound_path, replacement_id)
        assert replaced.status_code == 200, replaced.text
        assert replaced.json()["patient_uuid"] == replacement_id
        assert read_messages()[str(inbound_id)]["patient_current"] is True
        with factory.begin() as db, pytest.raises(IntegrityError, match="fk_conversation_messages_patient"):
            db.execute(delete(Patient).where(Patient.uuid == UUID(replacement_id)))

        moved = staff.put(contact_path + "/client", json={"client_uuid": second_client_id})
        assert moved.status_code == 200, moved.text
        assert moved.json()["client_uuid"] == second_client_id
        moved_message = read_messages()[str(inbound_id)]
        assert (moved_message["patient_uuid"], moved_message["patient_current"]) == (replacement_id, False)
        assert patch_tag(inbound_path, replacement_id).status_code == 422
        assert staff.post(contact_path + "/client").status_code == 201
        for message_id, patient_id in ((inbound_id, replacement_id), (outbound_id, first_id)):
            message = read_messages()[str(message_id)]
            assert (message["patient_uuid"], message["patient_current"]) == (patient_id, False)

        cleared = patch_tag(inbound_path, None)
        assert cleared.status_code == 200, cleared.text
        assert (cleared.json()["patient_uuid"], cleared.json()["patient_current"]) == (None, False)
        assert patch_tag(inbound_path, replacement_id).status_code == 422
        assert staff.put(contact_path + "/client", json={"client_uuid": None}).status_code == 200
        assert patch_tag(outbound_path, first_id).status_code == 422

        queue_update(2, 101, "New inbound")
        assert intake.process_next_business_update() is not None
        new_inbound = next(message for message in read_messages().values() if message["telegram_message_id"] == 101)
        assert (new_inbound["patient_uuid"], new_inbound["patient_current"]) == (None, False)

    with factory() as db:
        assert db.get(ConversationMessage, inbound_id).patient_uuid is None
        assert db.get(ConversationMessage, outbound_id).patient_uuid == UUID(first_id)


def test_business_worker_rolls_back_on_lifespan_shutdown(api_app, monkeypatch):
    factory = get_session_factory()
    uuid = queue_update(1, 100, "Retry after shutdown")
    transaction_open = Event()
    finish_transaction = Event()
    stopping = Event()
    consume = intake._consume_update

    def hold_transaction(db, update):
        consume(db, update)
        db.flush()
        transaction_open.set()
        assert finish_transaction.wait(5)

    async def release_on_cancellation():
        try:
            assert await asyncio.to_thread(stopping.wait, 5)
        finally:
            finish_transaction.set()

    async def run_and_stop():
        monkeypatch.setattr(intake, "_consume_update", hold_transaction)
        monkeypatch.setattr(intake, "Event", lambda: stopping)
        async with main.lifespan(api_app):
            assert await asyncio.to_thread(transaction_open.wait, 5)
            release = asyncio.create_task(release_on_cancellation())
        await release

    asyncio.run(run_and_stop())
    with factory() as db:
        assert db.get(TelegramUpdate, uuid).business_consumed_at is None
        assert (count(db, ClinicContact), count(db, ConversationMessage)) == (0, 0)

    monkeypatch.setattr(intake, "_consume_update", consume)
    intake.process_next_business_update()
    assert intake.process_next_business_update() is None
    with factory() as db:
        assert db.get(TelegramUpdate, uuid).business_consumed_at is not None
        assert count(db, ConversationMessage) == 1


def test_invalid_update_and_failed_transaction_do_not_block_following_updates(api_app, monkeypatch):
    factory = get_session_factory()
    invalid = queue_update(1, 100, "Missing sender", sender_id=None)
    failing = queue_update(2, 101, "Retry")
    following = queue_update(3, 102, None)
    consume = intake._consume_update

    def fail_after_writing(db, update):
        consume(db, update)
        if update.uuid == failing:
            db.flush()
            raise RuntimeError("simulated failure")

    with monkeypatch.context() as failure:
        failure.setattr(intake, "_consume_update", fail_after_writing)
        position = intake.process_next_business_update()
        assert position[1] == invalid
        position = intake.process_next_business_update(position)
        assert position[1] == failing
        position = intake.process_next_business_update(position)
        assert position[1] == following
        assert intake.process_next_business_update(position) is None

    with factory() as db:
        assert db.get(TelegramUpdate, invalid).business_consumed_at is None
        assert db.get(TelegramUpdate, failing).business_consumed_at is None
        assert db.get(TelegramUpdate, following).business_consumed_at is not None
        assert db.scalars(select(ConversationMessage.telegram_message_id)).all() == [102]
    position = intake.process_next_business_update()
    assert position[1] == invalid
    assert intake.process_next_business_update(position)[1] == failing
    with factory() as db:
        assert db.get(TelegramUpdate, failing).business_consumed_at is not None
        assert count(db, ConversationMessage) == 2


def test_message_files_follow_accepted_versions_and_clinic_access(api_app, staff_client, monkeypatch):
    key = Fernet.generate_key().decode("ascii")
    token = "4321:test-token"
    jpeg = b"\xff\xd8\xffphoto"
    pdf = b"%PDF-replacement"
    monkeypatch.setenv("CLINIC_BOT_ENCRYPTION_KEY", key)
    get_settings.cache_clear()
    factory = get_session_factory()
    with factory.begin() as db:
        db.add(ClinicBot(
            clinic_id=UUID(CLINIC_ID), bot_id=4321, status="connected", token=encrypt_secret(token, key),
        ))

    requested = []
    files = {"best": jpeg, "pdf": pdf, "bad": jpeg, "oversized-download": pdf.ljust(CONVERSATION_MAX_BYTES + 1)}

    def telegram_request(_transport, request):
        assert request.url.host == "api.telegram.org"
        if request.url.path == f"/bot{token}/getFile":
            file_id = request.url.params["file_id"]
            requested.append(file_id)
            if file_id == "failed":
                return httpx.Response(302, headers={"Location": "https://elsewhere.invalid/file"})
            return httpx.Response(200, json={"ok": True, "result": {"file_path": f"files/{file_id}"}})
        file_id = request.url.path.removeprefix(f"/file/bot{token}/files/")
        return httpx.Response(200, content=files[file_id])

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", telegram_request)
    photos = [
        {"file_id": "too-large", "file_size": CONVERSATION_MAX_BYTES + 1},
        {"file_id": "unknown"},
        {"file_id": "small", "file_size": len(jpeg) - 1},
        {"file_id": "best", "file_size": len(jpeg)},
    ]
    initial_update = queue_update(1, 100, None, photo=photos, caption="Фото")
    stopping = Event()
    stopping.set()
    intake.process_next_business_update(stopping=stopping)
    assert list(attachment_root().iterdir()) == []
    with factory() as db:
        assert db.get(TelegramUpdate, initial_update).business_consumed_at is None
    intake.process_next_business_update()
    with factory() as db:
        first = db.scalars(select(ConversationMessage)).one()
        assert (first.body, first.attachment_content_type, first.attachment_byte_size) == ("Фото", "image/jpeg", len(jpeg))
        assert first.has_attachment and not first.unsupported_attachment
        first_key = first.attachment_storage_key
        assert [path.name for path in attachment_root().iterdir()] == [first_key]
        assert count(db, Attachment) == 0
        contact_id = db.scalars(select(ClinicContact.uuid)).one()

    upstream = auth.upstream
    clinic_id = CLINIC_ID

    def viewer(method, url, body=None, token=None):
        response = upstream(method, url, body, token)
        if url == "/me":
            payload = response.json()
            payload["organization"].update(org_id=clinic_id, org_role="viewer")
            return httpx.Response(200, json=payload)
        return response

    monkeypatch.setattr(auth, "upstream", viewer)
    with staff_client(api_app, "editor@example.test") as staff:
        response = staff.get(f"/messages/{first.uuid}/file")
        assert (response.status_code, response.headers["content-type"], response.content) == (200, "image/jpeg", jpeg)

    def document(file_id, size=None):
        return {"file_id": file_id, "mime_type": "application/pdf", "file_size": size}

    queue_update(2, 100, None, edited=True, edit_date=SENT_AT + 1, caption="PDF", document=document("pdf"))
    intake.process_next_business_update(stopping=stopping)
    with factory() as db:
        assert db.get(ConversationMessage, first.uuid).attachment_storage_key == first_key
    assert [path.name for path in attachment_root().iterdir()] == [first_key]
    intake.process_next_business_update()
    queue_update(3, 100, None, photo=photos)
    queue_update(4, 101, None, animation={"file_id": "animation"}, document=document("pdf"))
    queue_update(5, 102, "/start")
    queue_update(6, 103, None, document=document("too-large", CONVERSATION_MAX_BYTES + 1))
    queue_update(7, 104, None, document=document("bad"))
    queue_update(8, 105, None, document=document("failed"))
    queue_update(9, 106, None, location={"latitude": 47.5, "longitude": 19.0})
    queue_update(10, 107, None, document=document("oversized-download"))
    for _ in range(8):
        assert intake.process_next_business_update() is not None
    assert intake.process_next_business_update() is None
    assert requested == ["best", "best", "pdf", "pdf", "bad", "failed", "oversized-download"]
    with factory() as db:
        messages = db.scalars(select(ConversationMessage).order_by(ConversationMessage.telegram_message_id)).all()
        replacement, animation, start, oversized, invalid, unavailable, location, oversized_download, reply = messages
        assert (reply.author_label, reply.delivery_status, reply.idempotency_key) == (
            "Бот клиники", "queued", str(start.uuid),
        )
        assert (replacement.uuid, replacement.body, replacement.attachment_content_type) == (first.uuid, "PDF", "application/pdf")
        assert replacement.attachment_storage_key != first_key
        assert [path.name for path in attachment_root().iterdir()] == [replacement.attachment_storage_key]
        for message in (animation, oversized, invalid, unavailable, location, oversized_download):
            assert message.unsupported_attachment and message.attachment_storage_key is None
        assert not start.unsupported_attachment
        assert count(db, Attachment) == 0
    with staff_client(api_app, "editor@example.test") as staff:
        file_url = f"/messages/{replacement.uuid}/file"
        for url in (file_url, "/v1/staff" + file_url):
            response = staff.get(url)
            assert (response.status_code, response.headers["content-type"], response.content) == (200, "application/pdf", pdf)
        response = staff.get(f"/contacts/{contact_id}/messages")
        item = next(item for item in response.json() if item["uuid"] == str(replacement.uuid))
        assert item["has_attachment"] and item["attachment_content_type"] == "application/pdf"
        assert "attachment_storage_key" not in item
        assert staff.get(f"/messages/{animation.uuid}/file").status_code == 404
        clinic_id = str(uuid4())
        assert staff.get(file_url).status_code == 404

    paths = api_app.openapi()["paths"]
    assert set(paths["/messages/{message_id}/file"]) == {"get"}
    assert set(paths["/messages/{message_id}"]) == {"patch", "delete"}
    assert set(paths["/messages/{message_id}/content"]) == {"patch"}


def _instants(*items):
    """Compare timestamps by value and every other field exactly, whatever the session time zone."""
    return [
        {key: _instants(value)[0] if isinstance(value, dict)
         else datetime.fromisoformat(value) if key.endswith("_at") and value else value
         for key, value in item.items()}
        for item in items
    ]


@pytest.mark.parametrize("copy_mode", ["hardlink", "copy"])
def test_gallery_save_preserves_message_provenance_and_independent_files(
    api_app, staff_client, monkeypatch, tmp_path, copy_mode,
):
    def unavailable_hardlink(_destination, _source):
        raise OSError("Hard links unavailable")

    if copy_mode == "copy":
        monkeypatch.setattr(Path, "hardlink_to", unavailable_hardlink)
    probe = tmp_path / "hardlink-probe"
    probe.write_bytes(b"")
    try:
        (tmp_path / "hardlink-probe-link").hardlink_to(probe)
        shares_inode = True
    except OSError:
        shares_inode = False
    jpeg = b"\xff\xd8\xffphoto"
    pdf = b"%PDF-report"
    replacement = b"%PDF-replacement"
    files = {
        1: MessageFile("image", "image/jpeg", ".jpg", None, jpeg),
        2: MessageFile("pdf", "application/pdf", ".pdf", None, pdf),
        3: MessageFile("voice", "audio/ogg", ".ogg", None, b"OggSvoice"),
        4: MessageFile("sticker", "image/webp", ".webp", None, b"RIFF0000WEBP"),
        5: MessageFile("document", "application/msword", ".doc", None, b"document"),
        6: MessageFile("pdf", "application/pdf", ".pdf", None, pdf.ljust(MAX_ATTACHMENT_BYTES + 1)),
        7: MessageFile("pdf", "application/pdf", ".pdf", None, replacement),
    }
    monkeypatch.setattr(intake, "load_telegram_file", lambda _db, update, _message: files[update.update_id])
    for index in range(1, 7):
        queue_update(index, index, None, caption="Сообщение", document={"file_id": str(index)})
        assert intake.process_next_business_update() is not None

    clinic = UUID(CLINIC_ID)
    factory = get_session_factory()
    with factory.begin() as db:
        client = Client(tenant_id=clinic, name="Клиент")
        other = Client(tenant_id=clinic, name="Другой клиент")
        db.add_all([client, other])
        db.flush()
        patient = Patient(tenant_id=clinic, client_uuid=client.uuid, name="Пациент", species="dog")
        db.add(patient)
        db.flush()
        encounter = Encounter(
            tenant_id=clinic, patient_uuid=patient.uuid, specialty="dermatology", type="initial", status="draft",
        )
        db.add(encounter)
        db.flush()
        contact_id = db.scalars(select(ClinicContact.uuid)).one()
        messages = db.scalars(select(ConversationMessage).order_by(ConversationMessage.telegram_message_id)).all()
        patient_id, client_id, other_id, encounter_id = map(str, (patient.uuid, client.uuid, other.uuid, encounter.uuid))
        messages[0].patient_uuid = patient.uuid

    path = f"/patients/{patient_id}/attachments"
    thread = f"/contacts/{contact_id}/messages"
    ids = [str(message.uuid) for message in messages]
    body = {"message_ids": ids[:2], "caption": "Осмотр", "body_region": "Лапы", "encounter_uuid": encounter_id}
    with staff_client(api_app) as staff:
        unlinked = staff.post(f"{path}/from-messages", json=body)
        assert unlinked.json()["detail"] == "Сначала привяжите контакт к клиенту"
        assert staff.put(f"/contacts/{contact_id}/client", json={"client_uuid": client_id}).status_code == 200
        listed = staff.get(f"{thread}/page").json()["messages"]
        assert [item["gallery_eligible"] for item in listed] == [True, True, False, False, False, False]
        for invalid_message_id in ids[2:]:
            assert staff.post(f"{path}/from-messages", json={"message_ids": [ids[1], invalid_message_id]}).status_code == 400
        assert staff.get(path).json() == []
        saved_response = staff.post(f"{path}/from-messages", json=body)
        assert saved_response.status_code == 200, saved_response.text
        image_row, pdf_row = saved_response.json()
        assert [image_row["kind"], pdf_row["kind"]] == ["lesion_photo", "document"]
        for row, source_id in zip((image_row, pdf_row), ids[:2], strict=True):
            assert (row["caption"], row["body_region"], row["encounter_uuid"], row["vas_score"]) == (
                "Осмотр", "Лапы", encounter_id, None,
            )
            assert (row["owner_visible"], row["uploaded_by_owner"]) == (False, False)
            assert row["message_source"]["message_uuid"] == source_id
            assert row["message_source"]["sender_contact_uuid"] == str(contact_id)
            received_at = datetime.fromisoformat(row["message_source"]["received_at"])
            assert received_at == datetime.fromisoformat(listed[0]["occurred_at"])
        duplicate = staff.post(f"{path}/from-messages", json={**body, "caption": "Новая подпись"})
        assert _instants(*duplicate.json()) == _instants(image_row, pdf_row)
        assert len(staff.get(path).json()) == 2

        with factory() as db:
            image = db.get(Attachment, UUID(image_row["uuid"]))
            original_key = messages[0].attachment_storage_key
            assert image.storage_key != original_key
            assert resolve_file(image.storage_key).read_bytes() == resolve_file(original_key).read_bytes() == jpeg
            assert resolve_file(image.storage_key).samefile(resolve_file(original_key)) is shares_inode

        queue_update(7, 1, None, edited=True, edit_date=SENT_AT + 1, caption="Изменено", document={"file_id": "replacement"})
        assert intake.process_next_business_update() is not None
        assert not (attachment_root() / original_key).exists()
        image_path = f"/attachments/{image_row['uuid']}"
        pdf_path = f"/attachments/{pdf_row['uuid']}"
        assert staff.get(f"{image_path}/file").content == jpeg
        assert _instants(staff.get(image_path).json()) == _instants(image_row)
        assert staff.get(f"/messages/{ids[0]}/file").content == replacement
        assert staff.delete(pdf_path).status_code == 204
        assert staff.get(f"/messages/{ids[1]}/file").content == pdf

        with monkeypatch.context() as patch:
            patch.setattr(Path, "hardlink_to", unavailable_hardlink)
            copied = staff.post(f"{path}/from-messages", json={"message_ids": [ids[1]]})
        assert copied.status_code == 200, copied.text
        copied_id = copied.json()[0]["uuid"]
        with factory() as db:
            copy_path = resolve_file(db.get(Attachment, UUID(copied_id)).storage_key)
            assert copy_path.read_bytes() == pdf
            assert not copy_path.samefile(resolve_file(messages[1].attachment_storage_key))
        assert staff.delete(f"/attachments/{copied_id}").status_code == 204

        assert staff.put(f"/contacts/{contact_id}/client", json={"client_uuid": other_id}).status_code == 200
        first, second, *_ = staff.get(thread).json()
        assert first["patient_uuid"] == second["patient_uuid"] == patient_id
        assert first["patient_current"] is False
        assert first["gallery_source"] == {"attachment_uuid": image_row["uuid"], "patient_uuid": patient_id}
        assert second["gallery_source"] is None
        assert _instants(staff.get(image_path).json()) == _instants(image_row)
        with factory() as db:
            assert count(db, GalleryMessageSource) == 1

    upstream = auth.upstream

    def viewer(method, url, body=None, token=None):
        response = upstream(method, url, body, token)
        if url == "/me":
            payload = response.json()
            payload["organization"]["org_role"] = "viewer"
            return httpx.Response(200, json=payload)
        return response

    monkeypatch.setattr(auth, "upstream", viewer)
    with staff_client(api_app, "editor@example.test") as staff:
        denied = staff.post(f"{path}/from-messages", json=body)
        assert (denied.status_code, denied.json()["detail"]) == (403, "Роль наблюдателя разрешает только просмотр")
        assert staff.get(f"{thread}/page").json()["messages"][0]["gallery_source"]["attachment_uuid"] == image_row["uuid"]


def test_new_inbound_files_are_stored_once_and_previewed(api_app, staff_client, monkeypatch):
    key = Fernet.generate_key().decode("ascii")
    token = "4321:synthetic-token"
    monkeypatch.setenv("CLINIC_BOT_ENCRYPTION_KEY", key)
    get_settings.cache_clear()
    factory = get_session_factory()
    with factory.begin() as db:
        db.add(ClinicBot(
            clinic_id=UUID(CLINIC_ID), bot_id=4321, status="connected", token=encrypt_secret(token, key),
        ))

    files = [
        ("voice", "voice", b"OggS".ljust(CONVERSATION_MAX_BYTES), {}, None, "Голосовое"),
        ("audio", "audio", b"ID3example", {"file_name": "sound.mp3"}, None, "Аудио"),
        ("document", "document", b"PK\x03\x04example", {"file_name": "Отчёт.docx"}, None, "Отчёт.docx"),
        ("video", "video", b"\0\0\0\x18ftypmp42", {}, "Видео осмотра", "Видео осмотра"),
        ("video_note", "video_note", b"\0\0\0\x18ftypmp42", {}, None, "Кружок"),
        ("sticker", "sticker", b"RIFF1234WEBPexample", {}, None, "Стикер"),
        ("sticker", "sticker", b"\x1a\x45\xdf\xa3example", {"is_video": True}, None, "Стикер"),
        ("sticker", "animated_sticker", b"\x1f\x8bexample", {"is_animated": True}, None, "Стикер"),
    ]
    downloaded = []

    def download(bot_token, file_id, *, max_bytes):
        assert (bot_token, max_bytes) == (token, CONVERSATION_MAX_BYTES)
        downloaded.append(file_id)
        return files[int(file_id)][2]

    monkeypatch.setattr("vetdietderm_api.messaging.content.download_bot_file", download)
    for index, (field, _, payload, metadata, caption, _) in enumerate(files):
        queue_update(
            index, 100 + index, None, sender_id=1000 + index, chat_id=1000 + index, caption=caption,
            **{field: {"file_id": str(index), "file_size": len(payload), **metadata}},
        )
        assert intake.process_next_business_update() is not None
    queue_update(100, 100, None, sender_id=1000, chat_id=1000, document={"file_id": "2", "file_name": "Другой.docx"})
    assert intake.process_next_business_update() is not None
    assert downloaded == [str(index) for index in range(len(files))]

    with factory() as db:
        rows = db.execute(
            select(ConversationMessage, ClinicContact.uuid)
            .join(ClinicConversation, ClinicConversation.uuid == ConversationMessage.conversation_uuid)
            .join(ClinicContact, ClinicContact.uuid == ClinicConversation.contact_uuid)
            .order_by(ConversationMessage.telegram_message_id)
        ).all()
        assert count(db, Attachment) == 0
    assert len(rows) == len(list(attachment_root().iterdir())) == len(files)
    with staff_client(api_app, "editor@example.test") as staff:
        previews = {item["contact_uuid"]: item["preview"] for item in staff.get("/inbox/conversations").json()}
        for (row, contact), (_, kind, payload, metadata, caption, preview) in zip(rows, files, strict=True):
            assert (row.attachment_kind, row.attachment_byte_size, row.body) == (kind, len(payload), caption)
            message = staff.get(f"/contacts/{contact}/messages").json()[0]
            assert (message["attachment_kind"], message["attachment_file_name"]) == (kind, metadata.get("file_name"))
            response = staff.get(f"/messages/{row.uuid}/file")
            assert response.status_code == 200
            assert response.content == payload
            assert previews[str(contact)] == preview


def plain_reply(text):
    return {"version": 1, "blocks": [{"text": text, "quote": False, "marks": []}]}


def test_unknown_command_reply_settings_and_delivery(
    postgres_database, postgres_application, staff_client, monkeypatch,
):
    app, _ = postgres_application(postgres_database)
    config = Config(str(API_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(API_ROOT / "alembic"))
    command.upgrade(config, "0064_command_list_flags")
    command.upgrade(config, "head")

    async def idle_worker():
        await asyncio.Event().wait()

    for worker in ("run_business_worker", "run_delivery_worker", "run_worker"):
        monkeypatch.setattr(main, worker, idle_worker)
    key = Fernet.generate_key().decode()
    monkeypatch.setenv("CLINIC_BOT_ENCRYPTION_KEY", key)
    get_settings.cache_clear()
    menu_calls = []
    monkeypatch.setattr(telegram, "set_my_commands", lambda _, menu: menu_calls.append(menu) or True)
    monkeypatch.setattr(intake, "load_telegram_file", lambda *_: None)
    clinic = UUID(CLINIC_ID)
    factory = get_session_factory()
    with factory.begin() as db:
        db.add(ClinicBot(
            clinic_id=clinic, status="connected", bot_id=4321, username="ThisBot",
            token=encrypt_secret("4321:synthetic-token", key),
            webhook_secret_ciphertext=encrypt_secret("test-hook", key),
        ))

    def receive(update_id, body, **fields):
        queue_update(update_id, 100 + update_id, body, **fields)
        assert intake.process_next_business_update() is not None
        with factory() as db:
            inbound = db.scalars(select(ConversationMessage).where(
                ConversationMessage.source_update_id == update_id,
                ConversationMessage.direction == "inbound",
            )).one()
            assert (inbound.body, inbound.telegram_message_id) == (body, 100 + update_id)
            return list(db.scalars(select(ConversationMessage).where(
                ConversationMessage.reply_group == inbound.uuid,
            ).order_by(ConversationMessage.reply_index)))

    path = "/clinic-bot/unknown-command"
    empty = {"enabled": True, "reply_document": plain_reply("")}
    with staff_client(app, "editor@example.test") as member:
        assert member.get(path).json()["enabled"] is False
        assert member.put(path, json=empty).status_code == 403

    with staff_client(app) as staff:
        assert staff.get("/v1/staff" + path).json()["enabled"] is False
        assert receive(1, "/unknown") == []
        response = staff.put(path, json=empty)
        assert (response.status_code, response.json()["detail"]) == (422, "Добавьте текст или файл")
        assert staff.get(path).json()["enabled"] is False
        assert staff.put(path, json={**empty, "enabled": False}).status_code == 200

        commands_path = "/clinic-bot/commands"
        commands = staff.get(commands_path).json()["commands"]
        commands.append(dict(name="archive", menu_label="Архив", enabled=False, reply_document=plain_reply("Архив")))
        response = staff.put(commands_path, json={"commands": commands})
        assert response.status_code == 200, response.text
        assert [[entry["command"] for entry in menu] for menu in menu_calls] == [["start", "help"]]
        file_ids = []
        for name in ("first.png", "second.png"):
            response = staff.post(path + "/files", files={"file": (name, b"\x89PNG\r\n\x1a\n", "image/png")})
            assert response.status_code == 200, response.text
            file_ids.append(response.json()["id"])
        response = staff.put(path, json={
            "enabled": True,
            "reply_document": {"version": 1, "blocks": [{"text": "Подсказка", "quote": True, "marks": []}]},
            "buttons": [{"action": "command", "label": "Помощь", "command_name": "help", "row": 0, "order": 0}],
            "file_ids": file_ids[::-1],
        })
        assert response.status_code == 200, response.text
        saved = response.json()
        callback = "cmd:unknown:" + UUID(saved["buttons"][0]["id"]).hex
        for update_id, body in ((2, "/unknown"), (3, "/archive"), (11, "/unknown@tHiSbOt")):
            parts = receive(update_id, body)
            assert [(part.attachment_file_name, part.body) for part in parts] == [
                ("second.png", None), ("first.png", None), (None, "<blockquote>Подсказка</blockquote>"),
            ]
            assert [(p.reply_index, p.author_label, p.delivery_status) for p in parts] == [
                (index, "Бот клиники", "queued") for index in range(3)
            ]
            assert parts[-1].reply_markup == {"inline_keyboard": [[{"text": "Помощь", "callback_data": callback}]]}
            assert parts[-1].body_parse_mode == "HTML"
        assert receive(4, "здравствуйте") == []
        assert receive(5, "/unknown подробности") == []
        assert receive(6, None, photo=[{"file_id": "synthetic"}]) == []
        assert receive(7, "/unknown@AnotherBot") == []
        assert [part.body for part in receive(8, "/help")] == [commands[1]["reply_text"]]

        with factory.begin() as db:
            db.add(TelegramUpdate(
                clinic_id=clinic, integration_id=uuid4(), bot_id=4321, update_id=12,
                update_kind="callback_query", transport_status="complete",
                payload={"callback_query": {
                    "id": "12", "data": callback, "from": {"id": 42},
                    "message": {"message_id": 500, "chat": {"id": 42, "type": "private"}},
                }},
            ))
        assert intake.process_next_business_update() is not None
        with factory() as db:
            assert db.scalar(select(ConversationMessage.body).where(
                ConversationMessage.idempotency_key == "callback-reply:4321:12",
            )) == commands[1]["reply_text"]

        disabled = {**saved, "enabled": False}
        assert staff.put(path, json=disabled).json() == disabled
        assert receive(9, "/unknown") == []
        assert staff.get(path).json() == disabled
        assert staff.put(path, json=saved).json() == saved
        with factory.begin() as db:
            db.get(ClinicBot, clinic).status = "disconnected"
        assert receive(10, "/unknown") == []
        assert len(menu_calls) == 1

    upstream = auth.upstream

    def viewer(method, url, body=None, token=None):
        response = upstream(method, url, body, token)
        if url != "/me":
            return response
        payload = response.json()
        payload["organization"]["org_role"] = "viewer"
        return httpx.Response(200, json=payload)

    monkeypatch.setattr(auth, "upstream", viewer)
    with staff_client(app, "editor@example.test") as staff:
        assert staff.get(path).json() == saved
        assert staff.put(path, json=disabled).status_code == 403


def test_clinic_commands_menu_and_automatic_replies(api_app, staff_client, monkeypatch):
    from vetdietderm_api.messaging.delivery import process_next_delivery
    from vetdietderm_api.messaging.read_state import advance_read_cursor, unread_message_exists

    async def idle_worker():
        await asyncio.Event().wait()

    for worker in ("run_business_worker", "run_delivery_worker", "run_worker"):
        monkeypatch.setattr(main, worker, idle_worker)
    monkeypatch.setenv("CLINIC_BOT_ENCRYPTION_KEY", Fernet.generate_key().decode())
    monkeypatch.setenv("TELEGRAM_PUBLIC_BASE_URL", "https://example.test")
    get_settings.cache_clear()
    token = "4321:synthetic-token"
    menu_calls = []
    menu_ok = True

    def publish(value, method, body):
        assert value == token
        if method == "setChatMenuButton":
            assert body == {"menu_button": {"type": "commands"}}
            return {"ok": True, "result": True}
        assert method == "setMyCommands"
        menu_calls.append(body["commands"])
        return {"ok": True, "result": True} if menu_ok else {"ok": False, "description": token}

    monkeypatch.setattr(telegram, "_call_bot_api", publish)
    monkeypatch.setattr(telegram, "fetch_bot_identity", lambda _: (4321, "ThisBot"))
    monkeypatch.setattr(telegram, "set_webhook", lambda *_: True)
    monkeypatch.setattr(telegram, "get_webhook_info", lambda _: None)
    monkeypatch.setattr(telegram, "delete_webhook", lambda _: True)
    path = "/clinic-bot/commands"
    preview_path = f"{path}/preview"
    clinic, user = UUID(CLINIC_ID), uuid4()
    factory = get_session_factory()
    formatted = {"version": 1, "blocks": [
        {"text": "🐾 <А> Б & В Г", "quote": True, "marks": [
            {"start": 10, "end": 11, "type": "underline"},
            {"start": 2, "end": 5, "type": "bold"},
            {"start": 6, "end": 7, "type": "italic"},
            {"start": 12, "end": 13, "type": "link", "href": 'https://example.test/?a=1&b="2"'},
        ]},
        {"text": "• Пункт", "quote": False, "marks": []},
    ]}
    html = ('<blockquote>🐾 <b>&lt;А&gt;</b> <i>Б</i> &amp; <u>В</u> '
            '<a href="https://example.test/?a=1&amp;b=&quot;2&quot;">Г</a></blockquote>\n• Пункт')
    unformatted = "  С девяти <10 & >8\r\n🐾  "

    def receive(update, message, body, **fields):
        queue_update(update, message, body, **fields)
        assert intake.process_next_business_update() is not None
        assert intake.process_next_business_update() is None

    with staff_client(api_app) as staff:
        assert staff.put("/clinic-bot", json={"token": token}).status_code == 200
        assert menu_calls == [[{"command": "start", "description": "Начать разговор"},
                               {"command": "help", "description": "Как написать в клинику"}]]
        commands = staff.get(path).json()["commands"]
        receive(1, 101, "/Start")
        receive(2, 102, "/HELP@tHiSbOt")
        commands[0]["reply_document"] = formatted
        commands[0]["reply_text"] = "Подменённый текст"
        commands.append(dict(name="Hours", menu_label="Часы работы", reply_document=plain_reply(unformatted)))
        for prefix in ("", "/v1/staff"):
            response = staff.post(prefix + preview_path, json=formatted)
            assert response.status_code == 200, response.text
            assert response.json() == {"reply_text": html, "parse_mode": "HTML"}
        assert staff.post(preview_path, json=plain_reply(unformatted)).json() == {
            "reply_text": unformatted, "parse_mode": None,
        }
        with factory() as db:
            assert count(db, ClinicBotCommand) == 0
            assert count(db, ConversationMessage) == 4
        menu_ok = False
        saved = staff.put(path, json={"commands": commands})
        assert saved.status_code == 200, saved.text
        assert saved.json()["command_menu_error"] == "Меню Telegram не обновлено"
        assert saved.json()["commands"][-1]["name"] == "hours"
        assert saved.json()["commands"][0]["reply_text"] == html
        assert token not in saved.text
        for invalid in (
            commands[:1], commands + [commands[0]],
            *[[dict(commands[0], **change), *commands[1:]] for change in (
                {"name": "x" * 33}, {"name": "ё"}, {"menu_label": ""}, {"menu_label": "я" * 257},
            )],
        ):
            assert staff.put(path, json={"commands": invalid}).status_code == 422

        def marked_reply(*marks, body="Текст"):
            return {"version": 1, "blocks": [{"text": body, "quote": False, "marks": list(marks)}]}

        bold = {"start": 0, "end": 3, "type": "bold"}
        link = {"start": 0, "end": 3, "type": "link"}
        invalid_document = "Ответ не удаётся показать в Telegram"
        invalid_link = "Ссылка должна быть https и без логина в адресе"
        for document, detail in (
            (plain_reply(" \n "), "Ответ не может быть пустым"),
            (marked_reply(dict(link, href="http://example.test/")), invalid_link),
            (marked_reply(dict(link, href=f"https://{token}@example.test/")), invalid_link),
            (dict(formatted, version=2), invalid_document),
            (marked_reply(dict(bold, type=token)), invalid_document),
            (marked_reply(dict(bold, start=4)), invalid_document),
            (marked_reply(bold, dict(bold, start=2, end=4, type="italic")), invalid_document),
            (plain_reply("я" * 4097), "Ответ не помещается в одно сообщение Telegram"),
            (marked_reply(bold, body="я" * 4096), "Ответ не помещается в одно сообщение Telegram"),
        ):
            invalid = [dict(commands[0], reply_document=document), *commands[1:]]
            validation = (
                (staff.put(path, json={"commands": invalid}),
                 "Добавьте текст или файл" if detail == "Ответ не может быть пустым" else detail),
                (staff.post(preview_path, json=document), detail),
            )
            for response, expected in validation:
                assert response.status_code == 422, response.text
                assert response.json() == {"detail": expected}
                assert token not in response.text
        assert staff.get(path).json() == saved.json()
        receive(3, 103, "/start")
        receive(4, 104, "/HOURS")
        receive(5, 104, "/hours")
        receive(6, 105, "/start extra")
        receive(7, 106, "/unknown")
        receive(8, 107, None, caption="/start", sticker={"file_id": "sticker"})
        receive(9, 105, "/start", edited=True)
        receive(10, 108, "/help@OtherBot")
        with factory.begin() as db:
            convo = db.scalars(select(ClinicConversation)).one()
            assert count(db, ClinicContact) == 1
            assert unread_message_exists(db, clinic, user, convo.uuid)
            inbound = db.scalars(select(ConversationMessage).where(ConversationMessage.direction == "inbound")
                                 .order_by(ConversationMessage.uuid.desc())).first()
            advance_read_cursor(db, clinic, user, convo.uuid, inbound)
            assert not unread_message_exists(db, clinic, user, convo.uuid)
            replies = db.scalars(select(ConversationMessage).where(ConversationMessage.direction == "outbound")
                                 .order_by(ConversationMessage.uuid)).all()
            assert [r.body for r in replies] == [
                "Здравствуйте. Напишите, что случилось с питомцем, и клиника ответит в этом чате.",
                "Напишите сообщение в этот чат. Клиника увидит его и ответит здесь.", html, unformatted,
            ]
            assert [r.body_parse_mode for r in replies] == [None, None, "HTML", None]
            for r in replies:
                assert (r.author_user_id, r.author_label, r.target_bot_id, r.delivery_status) == (
                    None, "Бот клиники", 4321, "queued",
                )
                assert db.get(ConversationMessage, UUID(r.idempotency_key)).conversation_uuid == convo.uuid
        def reject_send(url, **kwargs):
            return httpx.Response(400, json={"ok": False, "description": "Ошибка"})

        monkeypatch.setattr(telegram.httpx, "post", reject_send)
        assert process_next_delivery(factory)
        assert staff.post(f"/messages/{replies[0].uuid}/retry").json()["delivery_status"] == "queued"
        sends = []

        def accept_send(url, *, json, **kwargs):
            assert str(url).endswith("/sendMessage")
            sends.append(json)
            return httpx.Response(200, json={"ok": True, "result": {"message_id": 300 + len(sends)}})

        monkeypatch.setattr(telegram.httpx, "post", accept_send)
        for _ in replies:
            assert process_next_delivery(factory)
        assert sends[2:] == [{"chat_id": 42, "text": html, "parse_mode": "HTML"}, {"chat_id": 42, "text": unformatted}]
        with factory() as db:
            assert db.get(ConversationMessage, replies[0].uuid).delivery_status == "sent"

        menu_ok = True
        assert staff.put(path, json={"commands": commands}).json()["command_menu_status"] == "synced"
        assert staff.post("/clinic-bot/disconnect").status_code == 200
        receive(11, 109, "/help")
        assert staff.put(path, json={"commands": commands}).json()["command_menu_status"] == "unsent"
        assert len(menu_calls) == 3
        assert staff.put("/clinic-bot", json={"token": token}).status_code == 200
        assert len(menu_calls) == 4 and menu_calls[-1][-1]["command"] == "hours"
        with factory() as db:
            assert db.scalar(select(func.count()).select_from(ConversationMessage)
                             .where(ConversationMessage.direction == "outbound")) == 4

        start, help_command, hours = commands
        hours.update(name="hours", enabled=False, show_in_menu=True)
        full = [hours, dict(start, show_in_menu=False, menu_label=""), help_command]
        full.extend(dict(hours, name=f"extra_{i}") for i in range(97))
        full.insert(0, dict(full.pop(), enabled=True, buttons=[{
            "action": "contact_clinic", "label": "Связаться", "row": 0, "order": 0,
        }]))
        saved_full = staff.put(path, json={"commands": full})
        assert saved_full.status_code == 200, saved_full.text
        assert [cmd["name"] for cmd in saved_full.json()["commands"]] == [cmd["name"] for cmd in full]
        assert menu_calls[-1] == [
            {"command": "extra_96", "description": hours["menu_label"]},
            {"command": "help", "description": help_command["menu_label"]},
        ]
        extra = dict(hours, name="one_more")
        for body in ({"commands": [*full, extra]}, {"commands": full, "duplicate_command": "start"}):
            over_limit = staff.put(path, json=body)
            assert (over_limit.status_code, over_limit.json()["detail"]) == (
                422, "Можно сохранить не более 100 команд",
            )
        for invalid in ([cmd for cmd in full if cmd["name"] != "start"],
                        [dict(cmd, enabled=False) if cmd["name"] == "start" else cmd for cmd in full]):
            response = staff.put(path, json={"commands": invalid})
            assert (response.status_code, response.json()["detail"]) == (
                422, "Команды /start и /help всегда включены и их нельзя удалить",
            )
        # Rejected saves leave the full set stored: builtins, hidden, and disabled commands included.
        assert len(staff.get(path).json()["commands"]) == 100
        button_id = UUID(saved_full.json()["commands"][0]["buttons"][0]["id"]).hex
        contact_line = "Кнопка «Связаться»: запрос передан клинике"
        for update_id, message_id, body in (
            (14, 112, "/EXTRA_96"),
            (15, 113, "/extra_96@tHiSbOt"),
            (16, 114, "/extra_96"),
        ):
            receive(update_id, message_id, body)
        for update_id, message_id, body, fields in (
            (17, 115, "/extra_96@OtherBot", {}),
            (18, 116, "/extra_96 please", {}),
            (19, 114, "/EXTRA_96", {"edited": True, "edit_date": SENT_AT + 1}),
            (20, 117, "/hours", {}),
        ):
            receive(update_id, message_id, body, **fields)
        with factory.begin() as db:
            assert count(db, ClinicContact) == count(db, ClinicConversation) == 1
            contact_uuid = db.scalars(select(ClinicContact.uuid)).one()
            conversation_uuid = db.scalars(select(ClinicConversation.uuid)).one()
            outbound = list(db.scalars(select(ConversationMessage).where(
                ConversationMessage.direction == "outbound",
            ).order_by(ConversationMessage.uuid)))
            assert [row.body for row in outbound[-3:]] == [unformatted, unformatted, unformatted]
            assert {row.author_label for row in outbound[-3:]} == {"Бот клиники"}
            inbound = db.scalars(select(ConversationMessage).where(
                ConversationMessage.direction == "inbound",
            ).order_by(ConversationMessage.uuid.desc())).first()
            advance_read_cursor(db, clinic, user, conversation_uuid, inbound)
            assert not unread_message_exists(db, clinic, user, conversation_uuid)
            db.add(TelegramUpdate(
                clinic_id=clinic, integration_id=uuid4(), bot_id=4321, update_id=21,
                update_kind="callback_query", transport_status="complete",
                payload={"callback_query": {
                    "id": "21", "data": f"cmd:{button_id}", "from": {"id": 42},
                    "message": {"message_id": 500, "chat": {"id": 42, "type": "private"}},
                }},
            ))
        assert intake.process_next_business_update() is not None
        assert intake.process_next_business_update() is None
        with factory() as db:
            assert unread_message_exists(db, clinic, user, conversation_uuid)
            assert db.scalar(select(ConversationMessage.body).where(
                ConversationMessage.idempotency_key == "callback-line:4321:21",
            )) == contact_line
            quiet = db.scalar(select(func.count()).select_from(ConversationMessage).where(
                ConversationMessage.direction == "outbound",
            ))
        assert staff.post("/clinic-bot/disconnect").status_code == 200
        receive(22, 118, "/EXTRA_96")
        assert staff.put("/clinic-bot", json={"token": token}).status_code == 200
        with factory() as db:
            assert db.scalar(select(func.count()).select_from(ConversationMessage).where(
                ConversationMessage.direction == "outbound",
            )) == quiet
        hidden = [dict(cmd, show_in_menu=False, menu_label="") for cmd in full[1:4]]
        assert staff.put(path, json={"commands": hidden}).json()["command_menu_status"] == "synced"
        assert menu_calls[-1] == []
        with factory() as db:
            before_hidden_reply = db.scalar(select(func.count()).select_from(ConversationMessage).where(
                ConversationMessage.direction == "outbound",
            ))
        receive(12, 110, "/start")
        receive(13, 111, "/hours")
        with factory() as db:
            replies = db.scalars(select(ConversationMessage).where(ConversationMessage.direction == "outbound")
                                 .order_by(ConversationMessage.uuid)).all()
            assert len(replies) == before_hidden_reply + 1 and replies[-1].body == html

    def assert_read_only():
        with staff_client(api_app, "editor@example.test") as staff:
            for prefix in ("", "/v1/staff"):
                assert staff.put(prefix + path, json={"commands": commands}).status_code == 403
                assert staff.post(prefix + preview_path, json=formatted).status_code == 403
                assert staff.put(prefix + "/clinic-bot/unknown-command", json={
                    "enabled": False, "reply_document": plain_reply(""),
                }).status_code == 403
                assert staff.post(prefix + "/clinic-bot/commands/files", files={
                    "file": ("a.png", b"\x89PNG\r\n\x1a\n", "image/png"),
                }).status_code == 403

    assert_read_only()
    upstream = auth.upstream

    def viewer(method, url, body=None, token=None):
        response = upstream(method, url, body, token)
        if url == "/me":
            payload = response.json()
            payload["organization"]["org_role"] = "viewer"
            return httpx.Response(200, json=payload)
        return response

    monkeypatch.setattr(auth, "upstream", viewer)
    assert_read_only()
    with staff_client(api_app, "editor@example.test") as staff:
        response = staff.get(f"/contacts/{contact_uuid}/messages/page")
        assert response.status_code == 200, response.text
        messages = response.json()["messages"]
        assert any(row["body"] == unformatted and row["author_label"] == "Бот клиники" for row in messages)
        assert any(row["body"] == contact_line and row["author_label"] == "Запрос клиента" for row in messages)


def test_command_keyboards_and_callbacks(api_app, staff_client, monkeypatch):
    from vetdietderm_api.messaging.delivery import process_next_delivery
    from vetdietderm_api.messaging.read_state import advance_read_cursor, unread_message_exists

    async def idle_worker():
        await asyncio.Event().wait()

    for worker in ("run_business_worker", "run_delivery_worker", "run_worker"):
        monkeypatch.setattr(main, worker, idle_worker)
    key = Fernet.generate_key().decode()
    monkeypatch.setenv("CLINIC_BOT_ENCRYPTION_KEY", key)
    get_settings.cache_clear()
    clinic = UUID(CLINIC_ID)
    factory = get_session_factory()
    with factory.begin() as db:
        bot = ClinicBot(
            clinic_id=clinic, status="connected", bot_id=4321,
            token=encrypt_secret("4321:synthetic-token", key),
            webhook_secret_ciphertext=encrypt_secret("test-hook", key),
            flow={"entries": {"help": "idle"}, "states": {"idle": {"text": "Scenario"}}},
            flow_running=True,
        )
        db.add(bot)
        db.flush()
        integration = str(bot.integration_id)
    monkeypatch.setattr(telegram, "set_my_commands", lambda *_: True)

    def press(update_id, data):
        payload = {"update_id": update_id, "callback_query": {
            "id": str(update_id), "data": data, "from": {"id": 42},
            "message": {"message_id": 500, "chat": {"type": "private", "id": 42}},
        }}
        assert receive_update(integration, "test-hook", json.dumps(payload).encode()) == str(update_id)
        with factory.begin() as db:
            db.execute(update(TelegramUpdate).where(TelegramUpdate.update_id == update_id)
                       .values(transport_status="complete"))
        intake.process_next_business_update()
        assert intake.process_next_business_update() is None

    path = "/clinic-bot/commands"
    open_help = dict(id=str(uuid4()), label="Помощь", row=0, order=1, action="command", command_name="help")
    open_start = dict(label="Назад", row=0, order=0, action="command", command_name="/start")
    open_url = dict(label="Сайт", row=0, order=0, action="url", url="https://example.test/?a=1&b=2")
    contact = dict(label="Связаться", row=0, order=2, action="contact_clinic")
    disabled = dict(label="Архив", row=1, order=0, action="command", command_name="archive")
    keyboard = [open_help, open_url, contact, disabled] + [
        dict(contact, row=i // 3, order=i % 3) for i in range(4, 15)
    ]
    with staff_client(api_app) as staff:
        commands = staff.get(path).json()["commands"]
        commands[0].update(reply_document=plain_reply("Начало"), buttons=keyboard)
        commands[1].update(reply_document=plain_reply("Помощь"), buttons=[open_start])
        commands.append(dict(name="archive", menu_label="Архив", enabled=False, reply_document=plain_reply("Архив")))

        def save(drafts):
            response = staff.put(path, json={"commands": drafts})
            assert response.status_code == 200, response.text
            return response.json()["commands"]

        commands = save(commands)
        assert staff.get(path).json()["commands"] == commands
        saved_buttons = commands[0]["buttons"]
        assert len({UUID(button["id"]) for button in saved_buttons}) == 15
        assert [{k: button[k] for k in ("label", "row", "order", "action")} for button in saved_buttons] == [
            {k: button[k] for k in ("label", "row", "order", "action")} for button in keyboard
        ]
        assert saved_buttons[0]["id"] == open_help["id"]
        assert saved_buttons[3]["command_name"] == "archive" and not commands[2]["enabled"]

        limit = "В ответе не больше 15 кнопок, не больше 3 в одном ряду"
        bad_label = "Текст кнопки должен содержать от 1 до 64 символов"
        bad_url = "Ссылка должна быть https и без логина в адресе"
        for buttons, detail in (
            (keyboard + [dict(contact, row=5)], limit),
            (keyboard[:3] + [dict(contact, order=3)], limit),
            *[([dict(contact, label=label)], bad_label) for label in ("", "я" * 65, "a\x00b")],
            ([dict(open_help, command_name="absent")], "Кнопка ссылается на команду, которой нет"),
            ([dict(open_url, url="http://example.test/")], bad_url),
            ([dict(open_url, url="https://user@example.test/")], bad_url),
            ([open_help, dict(open_help, row=1)], "Идентификатор кнопки указан дважды"),
        ):
            response = staff.put(path, json={"commands": [dict(commands[0], buttons=buttons), *commands[1:]]})
            assert response.status_code == 422, response.text
            assert response.json() == {"detail": detail}

        queue_update(1, 100, "/start")
        assert intake.process_next_business_update() is not None
        sends = []

        def send(_token, _secret, chat_id, body, *_args, **options):
            sends.append((chat_id, body, options))
            return telegram.BotSendResult("sent", message_id=500 + len(sends) - 1)

        monkeypatch.setattr(telegram, "send_bot_message", send)
        assert process_next_delivery(factory)
        # Exercise delivery to clients whose previous Telegram screen cannot be edited.
        monkeypatch.setattr(telegram, "update_bot_message", lambda *_: "rejected")
        sent_keyboard = sends[0][2]["reply_markup"]["inline_keyboard"]
        old_help_callback = "cmd:" + UUID(open_help["id"]).hex
        assert sent_keyboard[0] == [
            {"text": "Сайт", "url": open_url["url"]},
            {"text": "Помощь", "callback_data": old_help_callback},
            {"text": "Связаться", "callback_data": "cmd:" + UUID(saved_buttons[2]["id"]).hex},
        ]
        user = UUID(STAFF_IDS["owner@example.test"])
        with factory.begin() as db:
            initial_message = db.scalars(select(ConversationMessage)
                                         .where(ConversationMessage.direction == "outbound")).one()
            assert count(db, ConversationMessage) == 2
            advance_read_cursor(db, clinic, user, initial_message.conversation_uuid, initial_message)
        # A URL button has no callback. Even if its UUID appears in a callback, it queues nothing.
        press(2, "cmd:" + UUID(saved_buttons[1]["id"]).hex)
        press(4, f"{uuid4().hex}:0:0")
        with factory() as db:
            assert count(db, ConversationMessage) == 2

        old_archive_callback = "cmd:" + UUID(saved_buttons[3]["id"]).hex
        press(3, old_archive_callback)
        assert process_next_delivery(factory)
        fallback_keyboard = sends[-1][2]["reply_markup"]["inline_keyboard"]
        assert sends[-1][:2] == (42, "Этот раздел больше недоступен.")
        assert len(fallback_keyboard) == len(fallback_keyboard[0]) == 1
        saved_buttons[0].update(row=5, order=0)
        commands[1]["reply_document"] = plain_reply("Обновлённая помощь")
        commands = save(commands)
        assert commands[0]["buttons"][0]["id"] == open_help["id"]
        assert commands[0]["buttons"][0]["row"] == 5
        press(5, old_help_callback)
        press(5, old_help_callback)
        press(6, "cmd:" + UUID(commands[1]["buttons"][0]["id"]).hex)
        with factory() as db:
            assert not unread_message_exists(db, clinic, user, initial_message.conversation_uuid)
        press(7, sent_keyboard[0][2]["callback_data"])
        press(7, sent_keyboard[0][2]["callback_data"])
        with factory.begin() as db:
            assert unread_message_exists(db, clinic, user, initial_message.conversation_uuid)
            db.execute(update(TelegramUpdate).where(TelegramUpdate.update_id == 7)
                       .values(business_consumed_at=None))
        assert intake.process_next_business_update() is not None
        assert intake.process_next_business_update() is None

        commands[0]["buttons"] = [button for button in commands[0]["buttons"] if button["action"] != "command"
                                  or button["command_name"] != "archive"]
        save(commands[:2])
        press(8, old_archive_callback)
        press(9, sent_keyboard[0][2]["callback_data"])
        press(10, fallback_keyboard[0][0]["callback_data"])

    with factory() as db:
        rows = db.scalars(select(ConversationMessage).where(ConversationMessage.idempotency_key.startswith("callback-")))
        callbacks = {row.idempotency_key: row for row in rows}
        acknowledgement = "Запрос передан клинике. Сотрудник ответит в этом чате."
        contact_line = "Кнопка «Связаться»: запрос передан клинике"
        assert {key: (row.body, row.author_label) for key, row in callbacks.items()} == {
            "callback-line:4321:3": ("Кнопка «Архив»: открыта команда /archive", "Бот клиники"),
            "callback-reply:4321:3": ("Этот раздел больше недоступен.", "Бот клиники"),
            "callback-line:4321:5": ("Кнопка «Помощь»: открыта команда /help", "Бот клиники"),
            "callback-reply:4321:5": ("Обновлённая помощь", "Бот клиники"),
            "callback-line:4321:6": ("Кнопка «Назад»: открыта команда /start", "Бот клиники"),
            "callback-reply:4321:6": ("Начало", "Бот клиники"),
            "callback-line:4321:7": (contact_line, "Запрос клиента"),
            "callback-reply:4321:7": (acknowledgement, "Бот клиники"),
            "callback-line:4321:8": ("Кнопка: раздел больше недоступен", "Бот клиники"),
            "callback-reply:4321:8": ("Этот раздел больше недоступен.", "Бот клиники"),
            "callback-line:4321:9": (contact_line, "Запрос клиента"),
            "callback-reply:4321:9": (acknowledgement, "Бот клиники"),
            "callback-line:4321:10": ("Кнопка «Главное меню»: открыта команда /start", "Бот клиники"),
            "callback-reply:4321:10": ("Начало", "Бот клиники"),
        }
        assert callbacks["callback-reply:4321:6"].reply_markup["inline_keyboard"][-1] == [
            {"text": "Помощь", "callback_data": old_help_callback},
        ]
        assert callbacks["callback-reply:4321:7"].reply_markup is None
        assert callbacks["callback-reply:4321:8"].reply_markup == {"inline_keyboard": fallback_keyboard}
        assert {row.conversation_uuid for row in callbacks.values()} == {initial_message.conversation_uuid}
        assert {(row.direction, row.origin, row.delivery_status) for key, row in callbacks.items()
                if key.startswith("callback-line:")} == {("outbound", "telegram", None)}
        assert count(db, TelegramUpdate) == 10
        assert count(db, ClinicContact) == count(db, ClinicConversation) == 1
        contact_uuid = db.scalars(select(ClinicContact.uuid)).one()
        assert count(db, VisitRequest) == 0
        unchanged = db.get(ConversationMessage, initial_message.uuid)
        assert (unchanged.body, unchanged.reply_markup, unchanged.edited_at) == (
            initial_message.body, initial_message.reply_markup, None,
        )

    upstream = auth.upstream

    def viewer(method, url, body=None, token=None):
        response = upstream(method, url, body, token)
        if url != "/me":
            return response
        payload = response.json()
        payload["organization"]["org_role"] = "viewer"
        return httpx.Response(200, json=payload)

    monkeypatch.setattr(auth, "upstream", viewer)
    with staff_client(api_app, "editor@example.test") as staff:
        response = staff.get(f"/contacts/{contact_uuid}/messages/page")
        assert response.status_code == 200, response.text
        messages = response.json()["messages"]
        assert sum(row["body"] == contact_line and row["author_label"] == "Запрос клиента" for row in messages) == 2
        assert any(row["body"] == "Начало" and row["delivery_status"] == "sent" for row in messages)


def test_command_reply_files_are_queued_in_order_and_survive_retry_and_edit(api_app, staff_client, monkeypatch):
    from vetdietderm_api.messaging.delivery import process_next_delivery
    from vetdietderm_api.messaging.read_state import advance_read_cursor, unread_message_exists

    async def idle_worker():
        await asyncio.Event().wait()

    for worker in ("run_business_worker", "run_delivery_worker", "run_worker"):
        monkeypatch.setattr(main, worker, idle_worker)
    key = Fernet.generate_key().decode()
    monkeypatch.setenv("CLINIC_BOT_ENCRYPTION_KEY", key)
    get_settings.cache_clear()
    monkeypatch.setattr(telegram, "set_my_commands", lambda *_: True)
    factory = get_session_factory()
    clinic = UUID(CLINIC_ID)
    with factory.begin() as db:
        bot = ClinicBot(
            clinic_id=clinic, status="connected", bot_id=4321,
            token=encrypt_secret("4321:synthetic-token", key),
            webhook_secret_ciphertext=encrypt_secret("test-hook", key),
        )
        db.add(bot)
        db.flush()
        integration = str(bot.integration_id)

    calls = []

    def send(url, **kwargs):
        method = url.rsplit("/", 1)[-1]
        calls.append((method, kwargs))
        if len(calls) == 3:
            return httpx.Response(400, json={"ok": False, "description": "Не удалось отправить"})
        return httpx.Response(200, json={"ok": True, "result": {"message_id": 200 + len(calls)}})

    monkeypatch.setattr(telegram.httpx, "post", send)
    path = "/clinic-bot/commands"
    png = b"\x89PNG\r\n\x1a\n"
    with staff_client(api_app, "editor@example.test") as member:
        assert member.post(path + "/files", files={"file": ("a.png", png, "image/png")}).status_code == 403

    def parts():
        with factory() as db:
            return db.scalars(select(ConversationMessage).where(
                ConversationMessage.reply_group.is_not(None),
            ).order_by(ConversationMessage.created_at, ConversationMessage.reply_index)).all()

    with staff_client(api_app) as staff:
        commands = staff.get(path).json()["commands"]
        upload = ("file", ("a.png", png, "image/png"))
        assert staff.post(path + "/files", files=[upload, upload]).status_code == 422
        files = []
        for index in range(7):
            name = f"{index}.png"
            response = staff.post(path + "/files", files={"file": (name, png + bytes([index]), "image/png")})
            assert response.status_code == 200, response.text
            file = response.json()
            assert file == {
                "id": file["id"], "file_name": name, "content_type": "image/png",
                "byte_size": len(png) + 1, "attachment_kind": "image",
            }
            files.append(file)
        start_ids = [file["id"] for file in reversed(files[:5])]
        help_ids = [file["id"] for file in files[5:]]
        navigation = dict(label="Помощь", row=0, order=0, action="command", command_name="help")
        link = dict(label="Сайт", row=0, order=0, action="url", url="https://example.test/")
        commands[0].update(reply_document=plain_reply("Старый ответ"), buttons=[navigation], file_ids=start_ids)
        commands[1].update(reply_document=plain_reply(" "), buttons=[link], file_ids=help_ids, show_in_menu=False)
        for draft, detail in (
            (dict(commands[0], file_ids=[], reply_document=plain_reply(" ")), "Добавьте текст или файл"),
            (dict(commands[0], file_ids=[*start_ids, help_ids[0]]), "К ответу можно прикрепить не более 5 файлов"),
            (dict(commands[0], file_ids=[str(uuid4())]), "Файл не найден"),
        ):
            response = staff.put(path, json={"commands": [draft, commands[1]]})
            assert response.status_code == 422 and response.json()["detail"] == detail
        for name, payload, status, detail in (
            ("large.png", png.ljust(CONVERSATION_MAX_BYTES + 1), 413, "Файл больше 20 МБ"),
            ("voice.ogg", b"OggS", 422,
             "Допустимы изображения JPEG, PNG, WebP и GIF, PDF, документы Word и Excel, TXT, CSV, MP4 и WebM"),
        ):
            response = staff.post(path + "/files", files={"file": (name, payload)})
            assert (response.status_code, response.json()["detail"]) == (status, detail)
        response = staff.put(path, json={"commands": commands})
        assert response.status_code == 200, response.text
        commands = response.json()["commands"]
        assert commands[0]["files"] == list(reversed(files[:5]))
        assert commands[1]["reply_text"] == ""

        queue_update(1, 100, "/start")
        assert intake.process_next_business_update() is not None
        first = parts()
        assert [row.reply_index for row in first] == list(range(6))
        assert [row.body for row in first] == [None] * 5 + ["Старый ответ"]
        assert [row.attachment_file_name for row in first] == [f"{i}.png" for i in reversed(range(5))] + [None]
        assert all(row.author_label == "Бот клиники" for row in first)
        assert not any(row.reply_markup for row in first[:-1])
        with factory.begin() as db:
            inbound = db.scalars(select(ConversationMessage).where(
                ConversationMessage.direction == "inbound",
            )).one()
            assert first[0].reply_group == inbound.uuid
            user = UUID(STAFF_IDS["owner@example.test"])
            advance_read_cursor(db, clinic, user, inbound.conversation_uuid, inbound)
            contact_uuid = db.scalars(select(ClinicContact.uuid)).one()
            assert {row.reply_group for row in first} == {first[0].reply_group}
            source_keys = [db.get_one(ClinicBotCommandFile, UUID(file_id)).storage_key for file_id in start_ids]
            assert [row.attachment_storage_key for row in first[:5]] == source_keys

        for _ in range(3):
            assert process_next_delivery(factory)
        assert [row.delivery_status for row in parts()] == ["sent", "sent", "failed", "queued", "queued", "queued"]
        assert not process_next_delivery(factory)

        commands[0].update(reply_document=plain_reply("Новый ответ"), buttons=[], file_ids=[])
        response = staff.put(path, json={"commands": commands})
        assert response.status_code == 200, response.text
        assert response.json()["commands"][0]["files"] == []
        for storage_key in source_keys:
            assert (attachment_root() / storage_key).exists()
        assert [(row.body, row.attachment_storage_key, row.reply_markup) for row in parts()] == [
            (row.body, row.attachment_storage_key, row.reply_markup) for row in first
        ]
        assert resolve_file(first[0].attachment_storage_key).read_bytes() == png + b"\x04"

        response = staff.post(f"/messages/{first[2].uuid}/retry")
        assert response.status_code == 200, response.text
        for _ in range(4):
            assert process_next_delivery(factory)
        assert not process_next_delivery(factory)
        assert [kwargs["files"]["photo"][0] for _, kwargs in calls[:-1]] == [
            "4.png", "3.png", "2.png", "2.png", "1.png", "0.png",
        ]
        assert calls[-1][1]["json"] == {"chat_id": 42, "text": first[-1].body, "reply_markup": first[-1].reply_markup}
        messages = staff.get(f"/contacts/{contact_uuid}/messages").json()
        assert [(row["author_label"], row["delivery_status"]) for row in messages[1:]] == [
            ("Бот клиники", "sent"),
        ] * 6
        assert messages[1]["attachment_file_name"] == "4.png"
        assert messages[-1]["body"] == "Старый ответ"
        with factory() as db:
            assert not unread_message_exists(db, clinic, user, first[0].conversation_uuid)

        long_name = "x" * 32
        hours = dict(commands[1], name="hours", reply_document=plain_reply("Часы работы"), buttons=[], file_ids=[])
        source = dict(commands[1], name=long_name, buttons=[dict(navigation, command_name="hours")])
        occupied = dict(hours, name=long_name[:30] + "_2")
        commands[1]["file_ids"] = []
        commands[1]["reply_document"] = plain_reply("Помощь")
        commands[1]["buttons"] = [dict(navigation, command_name="hours")]
        response = staff.put(path, json={
            "commands": [*commands, hours, source, occupied], "duplicate_command": long_name,
        })
        assert response.status_code == 200, response.text
        saved = response.json()["commands"]
        original, copy = saved[-3], saved[-1]
        assert (copy["name"], copy["enabled"], copy["show_in_menu"]) == (long_name[:30] + "_3", False, False)
        assert copy["reply_document"] == original["reply_document"]
        assert copy["file_ids"] != original["file_ids"]
        assert copy["buttons"][0]["id"] != original["buttons"][0]["id"]
        assert dict(copy["buttons"][0], id=None) == dict(original["buttons"][0], id=None)
        with factory() as db:
            original_files = [db.get(ClinicBotCommandFile, UUID(file_id)) for file_id in original["file_ids"]]
            copied_files = [db.get(ClinicBotCommandFile, UUID(file_id)) for file_id in copy["file_ids"]]
            assert len(copied_files) == len(original_files) == 2
            for original_file, copied_file in zip(original_files, copied_files, strict=True):
                assert original_file.storage_key != copied_file.storage_key
                assert resolve_file(original_file.storage_key).read_bytes() == resolve_file(copied_file.storage_key).read_bytes()
        blocked = staff.put(path, json={"commands": [cmd for cmd in reversed(saved) if cmd["name"] != "hours"]})
        assert (blocked.status_code, blocked.json()["detail"]) == (
            422, f"Команду нельзя удалить: на неё ссылаются /help, /{long_name}, /{copy['name']}",
        )
        sent = [(row.uuid, row.body, row.attachment_storage_key, row.delivery_status) for row in parts()]
        assert staff.put(path, json={"commands": [cmd for cmd in saved if cmd["name"] != copy["name"]]}).status_code == 200
        assert [(row.uuid, row.body, row.attachment_storage_key, row.delivery_status) for row in parts()] == sent
        for copied_file in copied_files:
            assert not (attachment_root() / copied_file.storage_key).exists()

        # The callback opens the current file-only reply.
        commands[1] = dict(saved[-3], name="help", buttons=[link], enabled=True)
        commands[0]["buttons"] = [navigation]
        response = staff.put(path, json={"commands": commands})
        assert response.status_code == 200, response.text
        button_id = UUID(response.json()["commands"][0]["buttons"][0]["id"])
        payload = {"update_id": 2, "callback_query": {
            "id": "2", "data": f"cmd:{button_id.hex}", "from": {"id": 42},
            "message": {"message_id": 207, "chat": {"type": "private", "id": 42}},
        }}
        for _ in range(2):
            assert receive_update(integration, "test-hook", json.dumps(payload).encode()) == "2"
            with factory.begin() as db:
                db.execute(update(TelegramUpdate).where(TelegramUpdate.update_id == 2)
                           .values(transport_status="complete"))
            intake.process_next_business_update()
        callback = parts()[6:]
        assert [row.reply_index for row in callback] == [0, 1]
        assert [row.body for row in callback] == [None, None]
        assert [row.attachment_file_name for row in callback] == ["5.png", "6.png"]
        assert callback[0].reply_markup is None and callback[1].reply_markup is not None
        assert process_next_delivery(factory) and process_next_delivery(factory)
        assert calls[-2][1]["data"] == {"chat_id": "42"}
        assert "caption" not in calls[-1][1]["data"]
        assert json.loads(calls[-1][1]["data"]["reply_markup"]) == callback[1].reply_markup

        with factory.begin() as db:
            db.get(ClinicBot, clinic).bot_id = 7777
        queue_update(3, 101, "/help")
        assert intake.process_next_business_update() is not None
        with factory.begin() as db:
            bot = db.get(ClinicBot, clinic)
            bot.bot_id, bot.status = 4321, "disconnected"
        queue_update(4, 102, "/help")
        assert intake.process_next_business_update() is not None
        assert len(parts()) == 8


def test_command_reply_files_share_storage_and_replies_are_rate_limited(api_app, staff_client, monkeypatch):
    async def idle_worker():
        await asyncio.Event().wait()

    for worker in ("run_business_worker", "run_delivery_worker", "run_worker"):
        monkeypatch.setattr(main, worker, idle_worker)
    key = Fernet.generate_key().decode()
    monkeypatch.setenv("CLINIC_BOT_ENCRYPTION_KEY", key)
    monkeypatch.setenv("BOT_COMMAND_REPLY_LIMIT", "2")
    monkeypatch.setenv("BOT_COMMAND_REPLY_WINDOW_SECONDS", "60")
    get_settings.cache_clear()
    monkeypatch.setattr(telegram, "set_my_commands", lambda *_: True)
    factory = get_session_factory()
    clinic = UUID(CLINIC_ID)
    with factory.begin() as db:
        bot = ClinicBot(
            clinic_id=clinic, status="connected", bot_id=4321,
            token=encrypt_secret("4321:synthetic-token", key),
            webhook_secret_ciphertext=encrypt_secret("test-hook", key),
        )
        db.add(bot)
        db.flush()
        integration = str(bot.integration_id)

    def press(update_id, data):
        payload = {"update_id": update_id, "callback_query": {
            "id": str(update_id), "data": data, "from": {"id": 42},
            "message": {"message_id": 500, "chat": {"type": "private", "id": 42}},
        }}
        assert receive_update(integration, "test-hook", json.dumps(payload).encode()) == str(update_id)
        with factory.begin() as db:
            db.execute(update(TelegramUpdate).where(TelegramUpdate.update_id == update_id)
                       .values(transport_status="complete"))
        assert intake.process_next_business_update() is not None

    def reply_groups(chat_id=42):
        with factory() as db:
            return db.scalars(select(ConversationMessage.reply_group).where(
                ConversationMessage.reply_group.is_not(None), ConversationMessage.telegram_chat_id == chat_id,
            ).distinct()).all()

    def stored_files():
        return {path.name for path in attachment_root().iterdir()}

    path = "/clinic-bot/commands"
    png = b"\x89PNG\r\n\x1a\n"
    with staff_client(api_app) as staff:
        uploaded = [
            staff.post(path + "/files", files={"file": (f"{name}.png", png + name.encode(), "image/png")}).json()
            for name in ("start", "help", "draft")
        ]
        start_file, help_file, draft_file = uploaded
        commands = staff.get(path).json()["commands"]
        navigation = dict(label="Помощь", row=0, order=0, action="command", command_name="help")
        commands[0].update(file_ids=[start_file["id"]], buttons=[navigation])
        commands[1].update(file_ids=[help_file["id"]])
        response = staff.put(path, json={"commands": commands})
        assert response.status_code == 200, response.text
        commands = response.json()["commands"]
        with factory() as db:
            start_key, help_key = (db.get_one(ClinicBotCommandFile, UUID(file["id"])).storage_key
                                   for file in (start_file, help_file))
        files_before = stored_files()

        # Repeated commands reuse the command file and stop at the per-contact limit.
        for update_id in range(1, 4):
            queue_update(update_id, 100 + update_id, "/start")
            assert intake.process_next_business_update() is not None
        assert len(reply_groups()) == 2
        assert stored_files() == files_before
        with factory() as db:
            file_parts = db.scalars(select(ConversationMessage).where(
                ConversationMessage.attachment_storage_key.is_not(None),
            )).all()
            assert [(row.attachment_storage_key, row.attachment_file_name, row.attachment_byte_size)
                    for row in file_parts] == [(start_key, "start.png", len(png) + 5)] * 2

        # Another contact of the clinic keeps its own allowance.
        queue_update(4, 104, "/start", sender_id=43, chat_id=43)
        assert intake.process_next_business_update() is not None
        assert len(reply_groups(43)) == 1

        # A navigation press counts against the same limit, but its system line is still recorded.
        button_data = "cmd:" + UUID(commands[0]["buttons"][0]["id"]).hex
        press(5, button_data)
        assert len(reply_groups()) == 2
        with factory() as db:
            assert db.scalar(select(ConversationMessage.body).where(
                ConversationMessage.idempotency_key == "callback-line:4321:5",
            )) == "Кнопка «Помощь»: открыта команда /help"
        with factory.begin() as db:
            db.execute(update(ConversationMessage).values(
                created_at=ConversationMessage.created_at - timedelta(seconds=61),
            ))
        press(6, button_data)
        assert len(reply_groups()) == 3
        with factory() as db:
            assert db.scalar(select(ConversationMessage.attachment_storage_key).where(
                ConversationMessage.idempotency_key == "callback-reply:4321:6",
            )) == help_key

        # A rolled-back reply must not remove the shared command file.
        queue_update(7, 107, "/help")
        stopping = Event()
        stopping.set()
        assert intake.process_next_business_update(stopping=stopping) is not None
        assert len(reply_groups()) == 3
        assert resolve_file(help_key).read_bytes() == png + b"help"

        # Replacing command files keeps referenced keys and deletes only unreferenced ones.
        commands[0]["file_ids"] = [draft_file["id"]]
        assert staff.put(path, json={"commands": commands}).status_code == 200
        with factory() as db:
            draft_key = db.get_one(ClinicBotCommandFile, UUID(draft_file["id"])).storage_key
            assert db.get(ClinicBotCommandFile, UUID(start_file["id"])) is None
        assert resolve_file(start_key).read_bytes() == png + b"start"
        commands[0]["file_ids"] = []
        commands[1]["file_ids"] = []
        assert staff.put(path, json={"commands": commands}).status_code == 200
        assert not (attachment_root() / draft_key).exists()
        assert resolve_file(help_key).read_bytes() == png + b"help"
        assert resolve_file(start_key).read_bytes() == png + b"start"


def test_command_reply_migration_preserves_plain_text(postgres_database, configure_postgres_app):
    engine = configure_postgres_app(postgres_database)
    config = Config(str(API_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(API_ROOT / "alembic"))
    previous = "0060_clinic_bot_flows"
    command.upgrade(config, previous)
    clinic = UUID(CLINIC_ID)
    original = '  Привет! 🐾\r\n<b> & "цитата"\n  '
    with engine.begin() as db:
        db.execute(text("""
            INSERT INTO clinic_bot_commands (uuid, clinic_id, name, menu_label, reply_text, sort_order, is_builtin)
            VALUES (:uuid, :clinic, 'start', 'Начать разговор', :reply, 0, true)
        """), {"uuid": uuid4(), "clinic": clinic, "reply": original})
    command.upgrade(config, "head")
    factory = get_session_factory()
    with factory.begin() as db:
        migrated, = active_commands(db, clinic)
        assert migrated.reply_text == original
        assert migrated.reply_document.model_dump() == plain_reply(original)
        assert reply_parse_mode(migrated.reply_document) is None
        assert migrated.buttons == [] and migrated.enabled and migrated.show_in_menu
        db.add(ClinicBot(clinic_id=clinic, bot_id=4321, status="connected"))
    queue_update(1, 100, "/start")
    assert intake.process_next_business_update() is not None
    with factory() as db:
        reply = db.scalars(select(ConversationMessage).where(ConversationMessage.direction == "outbound")).one()
        assert (reply.body, reply.body_parse_mode) == (original, None)
    command.downgrade(config, previous)
    with engine.connect() as db:
        assert db.scalar(text("SELECT reply_text FROM clinic_bot_commands")) == original


def test_running_scenario_claims_only_its_entries_and_buttons(api_app, staff_client, monkeypatch):
    async def idle_worker():
        await asyncio.Event().wait()

    for worker in ("run_business_worker", "run_delivery_worker", "run_worker"):
        monkeypatch.setattr(main, worker, idle_worker)
    key = Fernet.generate_key().decode()
    monkeypatch.setenv("CLINIC_BOT_ENCRYPTION_KEY", key)
    get_settings.cache_clear()
    monkeypatch.setattr(telegram, "set_my_commands", lambda *_args: True)
    clinic = UUID(CLINIC_ID)
    factory = get_session_factory()
    flow = {
        "entries": {"hours": "open"},
        "states": {
            "open": {
                "text": "Открыто",
                "transitions": {},
                "keyboard": [[{"text": "Дальше", "target": "closed"}]],
            },
            "closed": {"text": "Закрыто", "transitions": {}, "keyboard": []},
        },
    }

    def queue_callback(update_id, data):
        update = TelegramUpdate(
            clinic_id=clinic, integration_id=uuid4(), bot_id=4321, update_id=update_id,
            update_kind="callback_query", transport_status="complete",
            payload={"callback_query": {
                "id": str(update_id), "data": data, "from": {"id": 42},
                "message": {"message_id": 500, "chat": {"id": 42, "type": "private"}},
            }},
        )
        with factory.begin() as db:
            db.add(update)

    def consume():
        assert intake.process_next_business_update() is not None
        assert intake.process_next_business_update() is None

    def stored():
        with factory() as db:
            rows = list(db.scalars(select(ConversationMessage).order_by(ConversationMessage.uuid)))
            dialog = db.scalars(select(BotDialog)).one_or_none()
        return rows, dialog

    with staff_client(api_app) as staff:
        assert staff.get("/clinic-bot/commands").json()["flow_running"] is False
        with factory.begin() as db:
            db.add(ClinicBot(
                clinic_id=clinic, status="connected", bot_id=4321, username="ClinicBot",
                token=encrypt_secret("4321:synthetic-token", key),
                webhook_secret_ciphertext=encrypt_secret("test-hook", key),
                flow=flow, flow_revision=4, flow_running=True,
            ))
        loaded = staff.get("/clinic-bot/flow")
        assert loaded.status_code == 200, loaded.text
        assert loaded.headers["etag"] == '"4"'
        assert loaded.json() == {"revision": 4, "running": True, "definition": flow}
        same = staff.put("/clinic-bot/runtime", json={"running": True})
        assert same.status_code == 200, same.text
        assert same.json() == loaded.json()
        blocked = staff.put("/clinic-bot/flow", headers={"If-Match": '"4"'}, json=flow)
        assert blocked.status_code == 409
        assert staff.get("/clinic-bot/flow").json() == loaded.json()

        commands = staff.get("/clinic-bot/commands").json()
        assert commands["flow_running"] is True
        start, help_command = commands["commands"]
        start["buttons"] = [{
            "label": "Цены", "row": 0, "order": 0, "action": "command", "command_name": "prices",
        }]
        drafts = [
            start,
            help_command,
            {"name": "hours", "menu_label": "Часы работы", "enabled": True, "show_in_menu": True,
             "reply_document": plain_reply("Командный ответ часов")},
            {"name": "prices", "menu_label": "", "enabled": True, "show_in_menu": False,
             "reply_document": plain_reply("Цены клиники")},
            {"name": "archive", "menu_label": "Архив", "enabled": False, "show_in_menu": True,
             "reply_document": plain_reply("Архив")},
        ]
        saved = staff.put("/clinic-bot/commands", json={"commands": drafts})
        assert saved.status_code == 200, saved.text
        assert saved.json()["flow_running"] is True
        kept = saved.json()["commands"]
        refused = staff.put("/clinic-bot/commands", json={"commands": [cmd for cmd in kept if cmd["name"] != "hours"]})
        assert (refused.status_code, refused.json()["detail"]) == (409, "Remove the command from the bot flow first")
        assert any(cmd["name"] == "hours" for cmd in staff.get("/clinic-bot/commands").json()["commands"])
        price_button = next(button for button in kept[0]["buttons"] if button["label"] == "Цены")

        queue_update(1, 100, "/hours")
        consume()
        rows, dialog = stored()
        scenario = [row for row in rows if row.direction == "outbound"]
        assert len(scenario) == 1
        assert (scenario[0].body, scenario[0].delivery_status, scenario[0].idempotency_key.startswith("flow:4321:")) == (
            "Открыто", "queued", True,
        )
        assert scenario[0].body != "Командный ответ часов"
        callback = scenario[0].reply_markup["inline_keyboard"][0][0]["callback_data"]
        assert callback == f"{dialog.cursor}:0:0"
        assert dialog.state == "open"
        open_cursor = dialog.cursor

        queue_update(2, 101, "/prices")
        consume()
        rows, dialog = stored()
        outbound = [row for row in rows if row.direction == "outbound"]
        assert [row.body for row in outbound] == ["Открыто", "Цены клиники"]
        assert outbound[1].idempotency_key.startswith("flow:") is False
        assert outbound[1].delivery_status == "queued"
        assert (dialog.state, dialog.cursor) == ("open", open_cursor)

        queue_update(3, 102, "/archive")
        consume()
        rows, dialog = stored()
        assert [row.body for row in rows if row.direction == "outbound"] == ["Открыто", "Цены клиники"]
        assert (dialog.state, dialog.cursor) == ("open", open_cursor)

        queue_callback(4, callback)
        consume()
        rows, dialog = stored()
        outbound = [row for row in rows if row.direction == "outbound"]
        assert [row.body for row in outbound] == ["Открыто", "Цены клиники", "Закрыто"]
        assert outbound[-1].idempotency_key.startswith("flow:4321:")
        assert outbound[-1].delivery_status == "queued"
        assert not any(row.idempotency_key and row.idempotency_key.startswith("callback-") for row in rows)
        assert dialog.state == "closed"
        closed_cursor = dialog.cursor
        assert closed_cursor != open_cursor

        queue_callback(5, "cmd:" + UUID(price_button["id"]).hex)
        consume()
        rows, dialog = stored()
        outbound = [row for row in rows if row.direction == "outbound"]
        assert [row.body for row in outbound] == [
            "Открыто", "Цены клиники", "Закрыто",
            "Кнопка «Цены»: открыта команда /prices", "Цены клиники",
        ]
        assert [row.idempotency_key for row in outbound[-2:]] == [
            "callback-line:4321:5", "callback-reply:4321:5",
        ]
        assert sum(row.idempotency_key.startswith("flow:") for row in outbound) == 2
        assert (dialog.state, dialog.cursor) == ("closed", closed_cursor)

        stopped = staff.put("/clinic-bot/runtime", json={"running": False})
        assert stopped.status_code == 200, stopped.text
        assert stopped.json()["running"] is False
        assert stopped.json()["revision"] == 5
        assert stopped.json()["definition"] == flow
        assert staff.get("/clinic-bot/commands").json()["flow_running"] is False
        queue_update(6, 103, "/hours")
        consume()
        rows, dialog = stored()
        outbound = [row for row in rows if row.direction == "outbound"]
        assert outbound[-1].body == "Командный ответ часов"
        assert outbound[-1].idempotency_key.startswith("flow:") is False
        assert sum(row.body == "Открыто" for row in outbound) == 1
        assert (dialog.state, dialog.cursor) == ("closed", closed_cursor)


def test_staff_composition_requires_text_or_a_supported_file():
    with pytest.raises(HTTPException) as empty:
        validate_staff_composition(None, None)
    assert empty.value.status_code == 422
    assert validate_staff_composition("Ок", None) == ("Ок", None)
    jpeg = b"\xff\xd8\xffphoto"
    file = UploadFile(BytesIO(jpeg), filename="photo.jpg", headers=Headers({"content-type": "image/jpeg"}))
    text, attachment = validate_staff_composition(None, file)
    assert text is None and attachment is not None
    assert (attachment.kind, attachment.content_type, attachment.payload) == ("image", "image/jpeg", jpeg)
