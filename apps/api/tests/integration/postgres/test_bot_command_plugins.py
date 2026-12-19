from hashlib import sha256

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from vetdietderm_api.owners.bot_commands import DEFAULTS, retain_omitted_plugins, validated_commands
from vetdietderm_api.owners.command_replies import plain_document
from vetdietderm_api.owners.schemas import BotCommandPlugin, BotCommandWrite
from vetdietderm_bot_builder.builder import Workspace, fingerprint, validate
from vetdietderm_bot_builder.intake_flow import template

BUILDER = "/clinic-bot/builder"
COMMANDS = "/clinic-bot/commands"
PLUGIN = {"type": "welcome", "version": 1, "settings": {}}


@pytest.mark.parametrize("bad_fields", [
    {"type": "custom"},
    {"version": 2},
    {"version": 1.0},
    {"version": True},
    {"settings": {"entry": "start"}},
])
def test_reject_unsupported_plugin_metadata(bad_fields):
    with pytest.raises(ValidationError):
        BotCommandPlugin.model_validate(PLUGIN | bad_fields)


def test_old_workspaces_keep_their_fingerprint():
    config = Workspace.model_validate({
        "commands": DEFAULTS,
        "fallback": {"enabled": False, "reply_document": plain_document("Help")},
        "flow": {"first": "", "steps": {}},
    })
    serialized = config.model_dump_json(exclude={"flow": {"forms"}}).replace(',"plugin":null', "")
    assert fingerprint(config) == sha256(serialized.encode()).hexdigest()


def test_workspace_can_publish_a_form_library_without_routes():
    config = Workspace.model_validate({
        "commands": DEFAULTS,
        "fallback": {"enabled": False, "reply_document": plain_document("Help")},
        "flow": {"first": "", "steps": {}, "forms": {
            "symptoms": {"title": "Симптомы", "questions": [{"text": "Что заметили?", "options": []}]},
        }},
    })
    validate(config, None)
    config.flow.forms["symptoms"].questions[0].options = ["Зуд"]
    with pytest.raises(HTTPException) as exc:
        validate(config, None)
    assert exc.value.status_code == 422


def test_legacy_replacement_retains_plugin_only_when_omitted():
    data = DEFAULTS[0].model_dump(exclude={"plugin"})
    original = BotCommandWrite.model_validate(data | {"plugin": PLUGIN})
    omitted = BotCommandWrite.model_validate(data | {"name": "START"})
    reset = BotCommandWrite.model_validate(data | {"plugin": None})
    retained = retain_omitted_plugins([omitted, DEFAULTS[1]], [original])
    assert validated_commands(retained)[0].plugin == original.plugin
    assert retain_omitted_plugins([reset], [original])[0].plugin is None


def test_visit_requires_route_and_accepts_intake_flow():
    visit = BotCommandWrite.model_validate({
        "name": "visit", "menu_label": "Запись", "reply_document": plain_document("Запись"),
        "plugin": PLUGIN | {"type": "visit"},
    })
    config = Workspace.model_validate({
        "commands": [*DEFAULTS, visit],
        "fallback": {"enabled": False, "reply_document": plain_document("Help")},
        "flow": {"first": "", "steps": {}},
    })
    with pytest.raises(HTTPException) as error:
        validate(config, None)
    assert error.value.status_code == 422
    config.flow = template()
    config.flow.entry = "visit"
    validate(config, None)


def test_plugin_survives_draft_publication_and_legacy_write(api_app, staff_client):
    with staff_client(api_app) as staff:
        initial = staff.get(BUILDER).json()
        assert initial["draft"]["commands"][0]["plugin"] is None
        initial["draft"]["commands"][0]["plugin"] = PLUGIN

        saved = staff.put(BUILDER, json=initial)
        assert saved.status_code == 200, saved.text
        assert saved.json()["draft"]["commands"][0]["plugin"] == PLUGIN
        assert staff.get(COMMANDS).json()["commands"][0]["plugin"] is None
        body = saved.json() | {"publish": True}
        body["draft"]["commands"][0]["plugin"] = PLUGIN | {"type": "visit"}
        assert staff.put(BUILDER, json=body).status_code == 422
        body["draft"]["commands"][0].pop("plugin")
        published = staff.put(BUILDER, json=body)
        assert published.status_code == 200, published.text
        assert staff.get(BUILDER, params={"published": True}).json()["draft"]["commands"][0]["plugin"] == PLUGIN

        legacy = staff.get(COMMANDS).json()
        legacy["commands"][0].pop("plugin")
        preserved = staff.put(COMMANDS, json=legacy)
        assert preserved.status_code == 200, preserved.text
        assert preserved.json()["commands"][0]["plugin"] == PLUGIN
        legacy["commands"][0]["plugin"] = None
        cleared = staff.put(COMMANDS, json=legacy)
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["commands"][0]["plugin"] is None
