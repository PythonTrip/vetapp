import asyncio
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, update

from tests.postgres_auth_stub import CLINIC_ID
from vetdietderm_api import main
from vetdietderm_api.attachments.storage import attachment_root
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.owners import bot_commands
from vetdietderm_api.owners.models import ClinicBotCommandFile, ClinicBotUnknownReplyFile
from vetdietderm_api.settings import get_settings

pytestmark = pytest.mark.integration
COMMANDS = "/clinic-bot/commands"
UNKNOWN = "/clinic-bot/unknown-command"
PNG = b"\x89PNG\r\n\x1a\n"


@pytest.fixture(autouse=True)
def idle_workers(monkeypatch):
    async def idle_worker():
        await asyncio.Event().wait()

    for worker in ("run_business_worker", "run_delivery_worker", "run_worker", "run_draft_file_sweeper"):
        monkeypatch.setattr(main, worker, idle_worker)


def upload(client, path, name, draft_id=None):
    data = {"draft_id": str(draft_id)} if draft_id else None
    response = client.post(path + "/files", files={"file": (name, PNG + name.encode(), "image/png")}, data=data)
    assert response.status_code == 200, response.text
    return response.json()["id"]


def stored(model, file_id):
    with get_session_factory()() as db:
        row = db.get(model, UUID(file_id))
        return row.storage_key if row else None


def on_disk():
    return {path.name for path in attachment_root().iterdir()}


def age(model, *file_ids, hours):
    with get_session_factory().begin() as db:
        db.execute(update(model).where(model.uuid.in_([UUID(file_id) for file_id in file_ids]))
                   .values(created_at=model.created_at - timedelta(hours=hours)))


def sweep():
    with get_session_factory()() as db:
        bot_commands.sweep_draft_files(db)


def test_saving_commands_discards_only_the_current_drafts_unused_uploads(api_app, staff_client):
    draft, other_draft = uuid4(), uuid4()
    with staff_client(api_app) as staff:
        kept, dropped = (upload(staff, COMMANDS, name, draft) for name in ("kept.png", "dropped.png"))
        foreign = upload(staff, COMMANDS, "foreign.png", other_draft)
        legacy = upload(staff, COMMANDS, "legacy.png")
        dropped_key = stored(ClinicBotCommandFile, dropped)
        commands = staff.get(COMMANDS).json()["commands"]
        commands[0]["file_ids"] = [kept]

        response = staff.put(COMMANDS, json={"commands": commands, "draft_id": str(draft)})
        assert response.status_code == 200, response.text
        assert stored(ClinicBotCommandFile, dropped) is None
        assert dropped_key not in on_disk()
        for file_id in (kept, foreign, legacy):
            assert stored(ClinicBotCommandFile, file_id) in on_disk()

        # The other editor can still save its upload after the first save.
        commands = response.json()["commands"]
        commands[1]["file_ids"] = [foreign]
        response = staff.put(COMMANDS, json={"commands": commands, "draft_id": str(other_draft)})
        assert response.status_code == 200, response.text
        assert response.json()["commands"][1]["file_ids"] == [foreign]


def test_saving_the_unknown_reply_discards_the_drafts_unused_uploads(api_app, staff_client):
    draft = uuid4()
    with staff_client(api_app) as staff:
        kept, dropped = (upload(staff, UNKNOWN, name, draft) for name in ("kept.png", "dropped.png"))
        foreign = upload(staff, UNKNOWN, "foreign.png", uuid4())
        dropped_key = stored(ClinicBotUnknownReplyFile, dropped)
        reply = staff.get(UNKNOWN).json()
        response = staff.put(UNKNOWN, json={
            "enabled": True, "reply_document": reply["reply_document"], "file_ids": [kept], "draft_id": str(draft),
        })
        assert response.status_code == 200, response.text
        assert response.json()["file_ids"] == [kept]
        assert stored(ClinicBotUnknownReplyFile, dropped) is None
        assert dropped_key not in on_disk()
        assert stored(ClinicBotUnknownReplyFile, foreign) in on_disk()


def test_failed_save_keeps_the_drafts_uploads(api_app, staff_client, monkeypatch):
    draft = uuid4()
    store_commands = bot_commands._store_commands

    def store_then_fail(*args, **kwargs):
        store_commands(*args, **kwargs)
        raise RuntimeError("commit interrupted")

    with staff_client(api_app) as staff:
        unused = upload(staff, COMMANDS, "unused.png", draft)
        key = stored(ClinicBotCommandFile, unused)
        commands = staff.get(COMMANDS).json()["commands"]
        monkeypatch.setattr(bot_commands, "_store_commands", store_then_fail)
        with pytest.raises(RuntimeError, match="commit interrupted"):
            staff.put(COMMANDS, json={"commands": commands, "draft_id": str(draft)})
        assert stored(ClinicBotCommandFile, unused) == key
        assert key in on_disk()

        monkeypatch.setattr(bot_commands, "_store_commands", store_commands)
        response = staff.put(COMMANDS, json={"commands": [*commands[:1], {**commands[1], "file_ids": [str(uuid4())]}],
                                             "draft_id": str(draft)})
        assert response.status_code == 422
        assert stored(ClinicBotCommandFile, unused) == key
        assert key in on_disk()


def test_sweep_removes_abandoned_drafts_after_the_configured_ttl(api_app, staff_client, monkeypatch):
    monkeypatch.setenv("BOT_COMMAND_DRAFT_FILE_TTL_SECONDS", "3600")
    get_settings.cache_clear()
    abandoned, active = uuid4(), uuid4()
    with staff_client(api_app) as staff:
        attached = upload(staff, COMMANDS, "attached.png", abandoned)
        commands = staff.get(COMMANDS).json()["commands"]
        commands[0]["file_ids"] = [attached]
        assert staff.put(COMMANDS, json={"commands": commands}).status_code == 200
        stale = [upload(staff, COMMANDS, f"stale{i}.png", abandoned) for i in range(2)]
        legacy = upload(staff, COMMANDS, "legacy.png")
        active_old, active_new = (upload(staff, COMMANDS, name, active) for name in ("old.png", "new.png"))
        unknown_stale = upload(staff, UNKNOWN, "unknown.png", abandoned)
        unknown_fresh = upload(staff, UNKNOWN, "fresh.png")
        stale_keys = {stored(ClinicBotCommandFile, file_id) for file_id in [*stale, legacy]}
        stale_keys.add(stored(ClinicBotUnknownReplyFile, unknown_stale))

    age(ClinicBotCommandFile, attached, *stale, legacy, active_old, hours=2)
    age(ClinicBotUnknownReplyFile, unknown_stale, hours=2)
    sweep()

    for file_id in [*stale, legacy]:
        assert stored(ClinicBotCommandFile, file_id) is None
    assert stored(ClinicBotUnknownReplyFile, unknown_stale) is None
    assert stale_keys.isdisjoint(on_disk())
    # An attached file and a draft with a recent upload stay, however old their files are.
    for file_id in (attached, active_old, active_new):
        assert stored(ClinicBotCommandFile, file_id) in on_disk()
    assert stored(ClinicBotUnknownReplyFile, unknown_fresh) in on_disk()

    age(ClinicBotCommandFile, active_new, hours=2)
    sweep()
    assert stored(ClinicBotCommandFile, active_old) is None
    assert stored(ClinicBotCommandFile, active_new) is None


def test_sweep_skips_locked_rows_and_keeps_bytes_that_are_still_referenced(api_app, staff_client):
    with staff_client(api_app) as staff:
        locked, shared = (upload(staff, COMMANDS, name) for name in ("locked.png", "shared.png"))
    age(ClinicBotCommandFile, locked, shared, hours=25)
    shared_key = stored(ClinicBotCommandFile, shared)
    with get_session_factory().begin() as db:
        bot_commands._ensure_unknown_reply(db, UUID(CLINIC_ID))
        db.add(ClinicBotUnknownReplyFile(
            clinic_id=UUID(CLINIC_ID), position=0, storage_key=shared_key, content_type="image/png",
            byte_size=1, attachment_kind="image", file_name="shared.png",
        ))

    # A concurrent save holds the row lock while it attaches the file.
    with get_session_factory()() as saving:
        saving.execute(select(ClinicBotCommandFile).where(ClinicBotCommandFile.uuid == UUID(locked))
                       .with_for_update())
        sweep()
        saving.rollback()

    assert stored(ClinicBotCommandFile, locked) in on_disk()
    assert stored(ClinicBotCommandFile, shared) is None
    assert shared_key in on_disk()
    sweep()
    assert stored(ClinicBotCommandFile, locked) is None
