"""Boundary tests use an isolated SQLite store and a deterministic auth authority."""
import base64
import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

import vetdietderm_api.main  # noqa: F401  # register every mapped table before create_all
from vetdietderm_api import auth
from vetdietderm_api.db import Base
from vetdietderm_api.patients.models import Client, Patient
from vetdietderm_api.tenancy import TenantSession


@pytest.fixture(autouse=True)
def legacy_authority(monkeypatch):
    # This suite stubs /auth/* independently of the developer's OIDC registration.
    monkeypatch.setattr(auth.oidc, "enabled", lambda: False)


@compiles(JSONB, "sqlite")
def jsonb_sqlite(_type, _compiler, **_kw):
    return "JSON"


@pytest.fixture
def engine(request):
    if getattr(request, "param", None) != "postgresql":
        engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        Base.metadata.create_all(engine)
        yield engine
        engine.dispose()
        return
    url = request.getfixturevalue("disposable_postgres_url")
    schema = f"invite_{uuid4().hex}"
    admin = create_engine(url)
    with admin.begin() as connection:
        connection.execute(text(f"CREATE SCHEMA {schema}"))
    engine = create_engine(url, connect_args={"options": f"-csearch_path={schema}"})
    try:
        Base.metadata.create_all(engine)
        yield engine
    finally:
        engine.dispose()
        with admin.begin() as connection:
            connection.execute(text(f"DROP SCHEMA {schema} CASCADE"))
        admin.dispose()


def scoped(engine, tenant, user):
    db = TenantSession(bind=engine, expire_on_commit=False)
    db.info.update(tenant_id=str(tenant), user_id=str(user))
    return db


def test_tenant_identity_lookup_join_and_writes(engine):
    a, b, user = uuid4(), uuid4(), uuid4()
    with scoped(engine, a, user) as db:
        owner = Client(name="private A")
        db.add(owner)
        db.commit()
        patient = Patient(name="A pet", client_uuid=owner.uuid, species="dog")
        db.add(patient)
        db.commit()
        owner_id, patient_id = owner.uuid, patient.uuid
        assert owner.tenant_id == a and owner.created_by == user
    with scoped(engine, b, user) as db:
        assert db.get(Client, owner_id) is None
        assert db.get(Patient, patient_id) is None
        assert db.scalars(select(Client)).all() == []
        assert db.execute(select(Patient.name).join(Client)).all() == []
    with scoped(engine, a, user) as db:
        assert db.get(Client, owner_id).name == "private A"
        db.get(Client, owner_id).tenant_id = b
        with pytest.raises(HTTPException):
            db.commit()


def test_legacy_rows_are_not_claimed(engine):
    with Session(engine) as db:
        row = Client(name="legacy")
        db.add(row)
        db.commit()
    with scoped(engine, uuid4(), uuid4()) as db:
        assert db.scalars(select(Client)).all() == []


@pytest.fixture
def bff(engine, monkeypatch):
    from types import SimpleNamespace
    monkeypatch.setattr(auth, "get_settings", lambda: SimpleNamespace(
        FRONTEND_URL="http://testserver", AUTH_COOKIE_SECURE=False))
    monkeypatch.setattr(auth, "get_session_factory", lambda: sessionmaker(bind=engine, expire_on_commit=False))
    app = FastAPI()
    app.include_router(auth.router)
    with TestClient(app, headers={"X-Vetapp-CSRF": "1", "Origin": "http://testserver"}) as client:
        yield client


def pair(access="access-1", refresh="refresh-1"):
    return dict(access_token=access, refresh_token=refresh, expires_in=900, refresh_token_expires_in=3600)


def membership(clinic, role, status="active"):
    return dict(organization_id=str(clinic), name="Clinic", slug=None, status=status, org_role=role)


def tenant_token(organization_id=None):
    claims = {"sub": "user"} if organization_id is None else {"sub": "user", "tenant_id": str(organization_id)}
    body = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return f"header.{body}.signature"


def token_tenant(token):
    if not token or token.count(".") != 2:
        return None
    body = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4))).get("tenant_id")


def test_cookie_no_tokens_rotation_and_terminal_401(bff, engine, monkeypatch):
    calls = []
    def remote(method, path, body=None, token=None):
        calls.append((path, body, token))
        if path == "/auth/login": return httpx.Response(200, json=pair())
        if path == "/auth/refresh":
            assert body == {"refresh_token": "refresh-1"}
            return httpx.Response(200, json=pair("access-2", "refresh-2"))
        return httpx.Response(401 if token == "access-1" else 200, json={
            "user_id": "11111111-1111-4111-8111-111111111111", "email": "staff@example.com",
            "account_status": "active", "email_verified": True,
            "organization": {"org_id": "22222222-2222-4222-8222-222222222222", "name": "Клиника",
                             "status": "active", "org_role": "owner"}})
    monkeypatch.setattr(auth, "upstream", remote)
    result = bff.post("/auth-service/auth/login", json={"email": "a@example.com", "password": "secret"})
    assert result.json() == {"ok": True}
    assert "HttpOnly" in result.headers["set-cookie"]
    assert "refresh-1" not in result.text and "access-1" not in result.headers["set-cookie"]
    assert bff.get("/auth-service/me").status_code == 200
    assert [p for p, *_ in calls].count("/auth/refresh") == 1
    with Session(engine) as db:
        assert db.scalar(select(auth.BrowserSession)).refresh_token == "refresh-2"
    monkeypatch.setattr(auth, "upstream", lambda *a, **kw: httpx.Response(401, json={"detail": "expired"}))
    assert bff.get("/auth-service/me").status_code == 401
    with Session(engine) as db:
        assert db.scalar(select(auth.BrowserSession)) is None


def test_rotated_pair_survives_following_upstream_failure(bff, engine, monkeypatch):
    def remote(method, path, body=None, token=None):
        if path == "/auth/login": return httpx.Response(200, json=pair())
        if path == "/auth/refresh": return httpx.Response(200, json=pair("new", "successor"))
        raise HTTPException(503, "offline")
    monkeypatch.setattr(auth, "upstream", remote)
    bff.post("/auth-service/auth/login", json={})
    with Session(engine) as db:
        row = db.scalar(select(auth.BrowserSession)); row.access_expires = 0; db.commit()
    assert bff.get("/auth-service/me").status_code == 503
    with Session(engine) as db:
        assert db.scalar(select(auth.BrowserSession)).refresh_token == "successor"


def test_csrf_and_proxy_allowlist(bff):
    assert bff.post("/auth-service/auth/login", headers={"Origin": "https://evil.example"}, json={}).status_code == 403
    assert bff.get("/auth-service/admin/secrets").status_code == 404
    assert bff.get("/auth-service/me").status_code == 401


def test_viewer_cannot_mutate_and_missing_clinic_is_forbidden(monkeypatch):
    from starlette.requests import Request
    monkeypatch.setattr(auth, "ensure_clinic", lambda request, profile: profile)
    monkeypatch.setattr("vetdietderm_api.tenancy.rehome_personal_rows", lambda *args, **kwargs: None)
    monkeypatch.setattr(auth, "ensure_clinic_link", lambda request, user: None)
    def req(path, method):
        return Request({"type": "http", "path": path, "method": method, "headers": [(b"x-vetapp-workspace", b"personal")]})
    user = {"user_id": str(uuid4()), "organization": {"org_id": str(uuid4()), "status": "active", "org_role": "viewer"}}
    with pytest.raises(HTTPException) as error:
        auth.require_clinical_access(req("/patients", "POST"), user)
    assert error.value.status_code == 403
    auth.require_clinical_access(req("/patients", "GET"), user)
    auth.require_clinical_access(req("/assessments/energy-estimate", "POST"), user)
    request = req("/clients", "GET")
    auth.require_clinical_access(request, user)
    assert request.state.tenant_id == user["organization"]["org_id"]
    with pytest.raises(HTTPException) as missing:
        auth.require_clinical_access(req("/patients", "GET"), {"user_id": str(uuid4())})
    assert missing.value.status_code == 403
    assert missing.value.detail == "Клиника недоступна"


def test_personal_rows_move_into_the_clinic_once(engine, monkeypatch):
    from vetdietderm_api.db import Base
    from vetdietderm_api.encounter_templates.models import EncounterTemplate
    from vetdietderm_api.ids import uuid6
    from vetdietderm_api.owners.models import JoinCode, OwnerAccount
    from vetdietderm_api.tenancy import rehome_personal_rows
    Base.metadata.create_all(engine)
    user, other, solo, clinic = uuid4(), uuid4(), uuid4(), uuid4()
    personal_code_id, clinic_code_id, solo_code_id = uuid6(), uuid6(), uuid6()
    account_id, solo_account_id = uuid6(), uuid6()
    with Session(engine) as db:
        personal = Client(name="Personal", tenant_id=None, created_by=user)
        untouched = Client(name="Other", tenant_id=None, created_by=other)
        standard = EncounterTemplate(scope="standard", section="anamnesis", specialty="general",
                                     title="Standard", body="text", tenant_id=None, created_by=None)
        owned_standard = EncounterTemplate(scope="standard", section="anamnesis", specialty="general",
                                           title="Owned", body="text", tenant_id=None, created_by=user)
        db.add_all([
            personal, untouched, standard, owned_standard,
            JoinCode(uuid=personal_code_id, code="personal-code", doctor_user_id=user, doctor_label="Doc",
                     workspace="personal", tenant_id=None),
            JoinCode(uuid=clinic_code_id, code="clinic-code", doctor_user_id=user, doctor_label="Doc",
                     workspace="organization", tenant_id=clinic, organization_name="Клиника"),
            OwnerAccount(uuid=account_id, name="Owner", phone="1", doctor_user_id=user,
                         join_code_uuid=personal_code_id, workspace="personal", tenant_id=None),
            JoinCode(uuid=solo_code_id, code="solo-code", doctor_user_id=solo, doctor_label="Solo",
                     workspace="personal", tenant_id=None),
            OwnerAccount(uuid=solo_account_id, name="Solo owner", phone="2", doctor_user_id=solo,
                         join_code_uuid=solo_code_id, workspace="personal", tenant_id=None),
        ])
        db.commit()
        personal_id, untouched_id = personal.uuid, untouched.uuid
        standard_id, owned_id = standard.uuid, owned_standard.uuid
    with Session(engine) as db:
        rehome_personal_rows(db, user, clinic, organization_name="Клиника")
        rehome_personal_rows(db, solo, clinic, organization_name="Клиника Соло")
    with Session(engine) as db:
        with monkeypatch.context() as patch:
            execute = db.execute

            def read_only(statement, *args, **kwargs):
                assert statement.is_select
                return execute(statement, *args, **kwargs)

            def unexpected_commit():
                pytest.fail("A completed rehome must not commit")

            patch.setattr(db, "execute", read_only)
            patch.setattr(db, "commit", unexpected_commit)
            rehome_personal_rows(db, user, clinic, organization_name="Клиника")
        assert db.get(Client, personal_id).tenant_id == clinic
        assert db.get(Client, untouched_id).tenant_id is None
        assert db.get(EncounterTemplate, standard_id).tenant_id is None
        assert db.get(EncounterTemplate, standard_id).created_by is None
        assert db.get(EncounterTemplate, owned_id).tenant_id is None
        assert db.get(JoinCode, personal_code_id) is None
        moved = db.get(OwnerAccount, account_id)
        assert moved.join_code_uuid == clinic_code_id
        assert moved.tenant_id == clinic and moved.workspace == "organization"
        solo_row = db.get(JoinCode, solo_code_id)
        assert solo_row.tenant_id == clinic and solo_row.workspace == "organization"
        assert solo_row.organization_name == "Клиника Соло"
        assert db.get(OwnerAccount, solo_account_id).tenant_id == clinic
        assert db.get(OwnerAccount, solo_account_id).workspace == "organization"
    with pytest.raises(HTTPException) as missing:
        with TenantSession(bind=engine, expire_on_commit=False) as db:
            db.info.update(tenant_id=None, user_id=str(user))
            db.scalars(select(Client)).all()
    assert missing.value.status_code == 403
    assert missing.value.detail == "Клиника недоступна"
    with scoped(engine, clinic, user) as db:
        assert db.get(Client, personal_id).name == "Personal"
        assert db.get(Client, untouched_id) is None
        assert db.get(EncounterTemplate, owned_id) is None
        loaded = db.get(EncounterTemplate, standard_id)
        assert loaded.title == "Standard"
        loaded.title = "Changed"
        with pytest.raises(HTTPException):
            db.commit()


def test_owner_rows_survive_when_clinic_link_belongs_to_another_doctor(engine):
    from datetime import datetime, timezone

    from sqlalchemy import func

    from vetdietderm_api.chat.models import ChatMessage, ChatThread
    from vetdietderm_api.ids import uuid6
    from vetdietderm_api.owners.models import (
        ClinicLink, JoinCode, OwnerAccount, OwnerAnimal, OwnerRegistration, TelegramIdentity,
    )
    from vetdietderm_api.tenancy import rehome_personal_rows
    from vetdietderm_api.visits.models import VisitRequest

    doctor, other, stranger = uuid4(), uuid4(), uuid4()
    clinic, elsewhere = uuid4(), uuid4()
    personal_code_id, clinic_code_id, stranger_code_id = uuid6(), uuid6(), uuid6()
    account_id, conflict_id, kept_id, stranger_id = uuid6(), uuid6(), uuid6(), uuid6()
    animal_id, registration_id, thread_id = uuid6(), uuid6(), uuid6()
    message_id, visit_id, elsewhere_id = uuid6(), uuid6(), uuid6()
    with Session(engine) as db:
        db.add_all([
            JoinCode(uuid=personal_code_id, code="personal-code", doctor_user_id=doctor, doctor_label="Doc",
                     workspace="personal", tenant_id=None),
            JoinCode(uuid=clinic_code_id, code="clinic-code", doctor_user_id=other, doctor_label="Other",
                     workspace="organization", tenant_id=clinic, organization_name="Клиника"),
            ClinicLink(clinic_id=clinic, code="clinic-code"),
            OwnerAccount(uuid=account_id, name="Owner", phone="1", doctor_user_id=doctor,
                         join_code_uuid=personal_code_id, workspace="personal", tenant_id=None),
            OwnerRegistration(uuid=registration_id, owner_account_uuid=account_id),
            OwnerAnimal(uuid=animal_id, registration_uuid=registration_id, name="Кот", species="cat"),
            ChatThread(uuid=thread_id, owner_animal_uuid=animal_id),
            ChatMessage(uuid=message_id, thread_uuid=thread_id, author_kind="owner", author_id=account_id,
                        author_label="Owner", body="Раньше чесался"),
            VisitRequest(uuid=visit_id, owner_account_uuid=account_id, owner_animal_uuid=animal_id,
                         visit_type="primary", reason="Осмотр", proposed_starts_at=datetime.now(timezone.utc),
                         answers=[]),
            TelegramIdentity(telegram_user_id="111", tenant_id=None, owner_account_uuid=account_id),
            OwnerAccount(uuid=conflict_id, name="Conflict", phone="2", doctor_user_id=doctor,
                         join_code_uuid=personal_code_id, workspace="personal", tenant_id=None),
            TelegramIdentity(telegram_user_id="333", tenant_id=None, owner_account_uuid=conflict_id),
            OwnerAccount(uuid=kept_id, name="Kept", phone="3", doctor_user_id=other,
                         join_code_uuid=clinic_code_id, workspace="organization", tenant_id=clinic),
            TelegramIdentity(telegram_user_id="333", tenant_id=clinic, owner_account_uuid=kept_id),
            JoinCode(uuid=stranger_code_id, code="stranger-code", doctor_user_id=stranger, doctor_label="Stranger",
                     workspace="personal", tenant_id=None),
            OwnerAccount(uuid=stranger_id, name="Stranger", phone="4", doctor_user_id=stranger,
                         join_code_uuid=stranger_code_id, workspace="personal", tenant_id=None),
            TelegramIdentity(telegram_user_id="777", tenant_id=None, owner_account_uuid=stranger_id),
            Client(uuid=elsewhere_id, name="Elsewhere", tenant_id=elsewhere, created_by=other),
        ])
        db.commit()

    def population(db):
        return (
            db.scalar(select(func.count()).select_from(OwnerAccount)),
            db.scalar(select(func.count()).select_from(TelegramIdentity)),
        )

    with Session(engine) as db:
        rehome_personal_rows(db, doctor, clinic, organization_name="Клиника")
        moved = db.get(OwnerAccount, account_id)
        assert moved.uuid == account_id
        assert moved.join_code_uuid == clinic_code_id
        assert moved.tenant_id == clinic and moved.workspace == "organization"
        assert db.get(TelegramIdentity, account_id).tenant_id == clinic
        assert db.get(JoinCode, personal_code_id) is None
        link = db.get(ClinicLink, clinic)
        canonical = db.scalar(select(JoinCode).where(JoinCode.code == link.code))
        assert link.code == "clinic-code"
        assert canonical.uuid == clinic_code_id and canonical.doctor_user_id == other
        assert db.get(OwnerAccount, conflict_id).tenant_id == clinic
        conflict = db.get(TelegramIdentity, conflict_id)
        assert conflict.owner_account_uuid == conflict_id and conflict.tenant_id is None
        kept = db.get(TelegramIdentity, kept_id)
        assert kept.owner_account_uuid == kept_id and kept.tenant_id == clinic and kept.telegram_user_id == "333"
        assert db.get(OwnerAccount, stranger_id).tenant_id is None
        assert db.get(OwnerAccount, stranger_id).join_code_uuid == stranger_code_id
        assert db.get(TelegramIdentity, stranger_id).tenant_id is None
        assert db.get(Client, elsewhere_id).tenant_id == elsewhere
        before = population(db)
        assert db.get(OwnerAnimal, animal_id).name == "Кот"
        assert db.get(ChatMessage, message_id).body == "Раньше чесался"
        assert db.get(VisitRequest, visit_id).reason == "Осмотр"
        assert population(db) == before
        rehome_personal_rows(db, doctor, clinic, organization_name="Клиника")
        assert population(db) == before
        assert db.get(TelegramIdentity, kept_id).owner_account_uuid == kept_id
        assert db.get(TelegramIdentity, stranger_id).tenant_id is None
        assert db.get(OwnerAccount, stranger_id).join_code_uuid == stranger_code_id
        assert db.get(Client, elsewhere_id).tenant_id == elsewhere
        assert db.get(ClinicLink, clinic).code == "clinic-code"


def test_promoted_personal_code_keeps_the_telegram_identity(engine):
    from sqlalchemy import func

    from vetdietderm_api.ids import uuid6
    from vetdietderm_api.owners.models import JoinCode, OwnerAccount, TelegramIdentity
    from vetdietderm_api.tenancy import rehome_personal_rows

    doctor, clinic = uuid4(), uuid4()
    code_id, account_id = uuid6(), uuid6()
    with Session(engine) as db:
        db.add_all([
            JoinCode(uuid=code_id, code="solo-code", doctor_user_id=doctor, doctor_label="Solo",
                     workspace="personal", tenant_id=None),
            OwnerAccount(uuid=account_id, name="Solo owner", phone="1", doctor_user_id=doctor,
                         join_code_uuid=code_id, workspace="personal", tenant_id=None),
            TelegramIdentity(telegram_user_id="111", tenant_id=None, owner_account_uuid=account_id),
        ])
        db.commit()
    with Session(engine) as db:
        rehome_personal_rows(db, doctor, clinic, organization_name="Соло")
        code = db.get(JoinCode, code_id)
        assert code.tenant_id == clinic and code.workspace == "organization"
        assert code.organization_name == "Соло"
        owner = db.get(OwnerAccount, account_id)
        assert owner.join_code_uuid == code_id and owner.tenant_id == clinic
        identity = db.get(TelegramIdentity, account_id)
        assert identity.tenant_id == clinic and identity.telegram_user_id == "111"
        before = (
            db.scalar(select(func.count()).select_from(OwnerAccount)),
            db.scalar(select(func.count()).select_from(TelegramIdentity)),
            db.scalar(select(func.count()).select_from(JoinCode)),
        )
        rehome_personal_rows(db, doctor, clinic, organization_name="Соло")
        assert (
            db.scalar(select(func.count()).select_from(OwnerAccount)),
            db.scalar(select(func.count()).select_from(TelegramIdentity)),
            db.scalar(select(func.count()).select_from(JoinCode)),
        ) == before
        assert db.get(TelegramIdentity, account_id).owner_account_uuid == account_id
        assert db.get(OwnerAccount, account_id).uuid == account_id


def test_verified_doctor_receives_one_clinic_named_from_the_profile(bff, monkeypatch):
    calls = []
    profile = {"user_id": "11111111-1111-4111-8111-111111111111", "email": "solo@example.com",
               "display_name": "Доктор", "account_status": "active", "email_verified": True}

    def remote(method, path, body=None, token=None):
        calls.append((method, path, body))
        if path == "/auth/login":
            return httpx.Response(200, json=pair())
        if path == "/auth/refresh":
            return httpx.Response(200, json=pair("access-2", "refresh-2"))
        if path == "/organizations" and method == "POST":
            assert body == {"name": "Доктор"}
            profile["organization"] = {"org_id": "33333333-3333-4333-8333-333333333333", "name": "Доктор",
                                       "status": "active", "org_role": "owner"}
            return httpx.Response(201, json=profile["organization"])
        if path == "/me/organizations":
            return httpx.Response(200, json={"organizations": []})
        if path == "/me":
            return httpx.Response(200, json=profile)
        pytest.fail(path)

    monkeypatch.setattr(auth, "upstream", remote)
    assert bff.post("/auth-service/auth/login", json={}).status_code == 200
    created = bff.get("/auth-service/me")
    assert created.status_code == 200
    assert created.json()["organization"]["org_role"] == "owner"
    assert created.json()["organization"]["name"] == "Доктор"
    assert bff.get("/auth-service/me").status_code == 200
    assert [call for call in calls if call[1] == "/organizations"] == [("POST", "/organizations", {"name": "Доктор"})]


def test_empty_display_name_uses_email_and_creation_errors_stay_upstream(bff, monkeypatch):
    def remote(method, path, body=None, token=None):
        if path == "/auth/login":
            return httpx.Response(200, json=pair())
        if path == "/auth/refresh":
            return httpx.Response(200, json=pair("access-2", "refresh-2"))
        if path == "/organizations" and method == "POST":
            assert body == {"name": "solo@example.com"}
            return httpx.Response(429, json={"detail": "Too many organization creation attempts"})
        if path == "/me/organizations":
            return httpx.Response(200, json={"organizations": []})
        if path == "/me":
            return httpx.Response(200, json={
                "user_id": "11111111-1111-4111-8111-111111111111", "email": "solo@example.com",
                "display_name": "", "account_status": "active", "email_verified": True})
        pytest.fail(path)

    monkeypatch.setattr(auth, "upstream", remote)
    assert bff.post("/auth-service/auth/login", json={}).status_code == 200
    denied = bff.get("/auth-service/me")
    assert denied.status_code == 429
    assert denied.json()["detail"] == "Too many organization creation attempts"


@pytest.fixture
def clinic_transfer(bff, engine, monkeypatch):
    from vetdietderm_api.assessments.models import DietPlan
    from vetdietderm_api.clinical_catalog.models import ClinicalCatalogItem
    from vetdietderm_api.encounter_templates.models import EncounterTemplate
    from vetdietderm_api.owners.models import ClinicBot, ClinicLink, JoinCode

    user, source, destination, other = uuid4(), uuid4(), uuid4(), uuid4()
    state = dict(user=user, source=source, destination=destination, other=other,
                 accepted=False, closed=False, fault=None, missing=False, changed=False, calls=[],
                 extra=[], hide_source=False, refresh_token=None, issued=0, refreshes=[])

    def rows():
        """Active memberships in module-auth order: oldest first."""
        found = list(state.get("rows_prefix", []))
        if not state.get("no_source") and not state["closed"] and not state["hide_source"]:
            found.append(membership(source, state.get("source_role", "owner")))
        if state["accepted"] and not state["missing"]:
            found.append(membership(other if state["changed"] else destination, "member"))
        return found + list(state["extra"])

    state["rows"] = rows

    def issue(organization_id=None):
        """Module-auth selects a tenant only when asked or when there is exactly one."""
        current = [row for row in rows() if row["status"] == "active"]
        if organization_id is None and len(current) == 1:
            organization_id = current[0]["organization_id"]
        state["issued"] += 1
        state["refresh_token"] = f"refresh-{state['issued']}"
        return httpx.Response(200, json=pair(tenant_token(organization_id), state["refresh_token"]))

    def remote(method, path, body=None, token=None):
        state["calls"].append((method, path))
        if path == "/auth/login":
            return issue()
        if path == "/auth/refresh":
            state["refreshes"].append(body.get("organization_id"))
            if state["fault"] == "refresh":
                state["fault"] = None
                return httpx.Response(503, json={"detail": "offline"})
            if body["refresh_token"] != state["refresh_token"]:
                return httpx.Response(401, json={"detail": "Invalid or expired session"})
            wanted = body.get("organization_id")
            if wanted and wanted not in {row["organization_id"] for row in rows()}:
                return httpx.Response(404, json={"detail": "Organization not found"})
            return issue(wanted)
        tenant = token_tenant(token)
        if path == "/me":
            profile = {
                "user_id": str(state["user"]), "email": f"{state['user']}@example.com",
                "email_verified": True, "account_status": "active",
            }
            for row in rows():
                if row["organization_id"] == tenant and row["status"] == "active":
                    profile["organization"] = {
                        "org_id": tenant, "name": "Clinic", "status": "active", "org_role": row["org_role"]}
            return httpx.Response(200, json=profile)
        if path == "/me/organizations":
            return httpx.Response(200, json={"organizations": rows()})
        if path == "/invites/accept":
            assert not state["accepted"], "A consumed invitation must never be accepted again"
            state["accepted"] = True
            if state["fault"] == "accept":
                state["fault"] = None
                raise HTTPException(503, "lost acceptance response")
            return httpx.Response(200, json={"user_id": str(user), "org_role": "member"})
        if method == "DELETE" and path == f"/organizations/{source}":
            if tenant is not None and tenant != str(source):
                return httpx.Response(404, json={"detail": "Organization not found"})
            if state["fault"] == "close":
                state["fault"] = None
                return httpx.Response(503, json={"detail": "offline"})
            state["closed"] = True
            if state["fault"] == "close_response":
                state["fault"] = None
                raise HTTPException(503, "lost close response")
            return httpx.Response(204)
        pytest.fail(f"Unexpected upstream call: {method} {path}")

    monkeypatch.setattr(auth, "upstream", remote)
    ids = {}
    with Session(engine) as db:
        for name, tenant, author, scope in [
            ("template", source, user, "doctor"), ("standard", None, None, "standard"),
            ("destination_template", destination, other, "clinic"), ("other_template", source, other, "clinic"),
        ]:
            row = EncounterTemplate(title=name, body="body", section="history", specialty="derm",
                                    scope=scope, tenant_id=tenant, created_by=author)
            db.add(row)
            db.flush()
            ids[name] = row.uuid
        item = ClinicalCatalogItem(kind="field", scope="doctor", key="custom", label="Custom",
                                   tenant_id=source, created_by=user)
        plan = DietPlan(name="Reusable", ration_json=[], assessment_snapshot_json={},
                        tenant_id=source, created_by=user)
        db.add_all([item, plan])
        for clinic, author, code in [(source, user, "source"), (destination, other, "destination")]:
            db.add(JoinCode(code=code, doctor_user_id=author, doctor_label="Doctor",
                            workspace="organization", tenant_id=clinic))
            db.flush()
            db.add_all([ClinicBot(clinic_id=clinic, token=f"fixture-{code}", status="connected"),
                        ClinicLink(clinic_id=clinic, code=code)])
        db.commit()
        ids.update(item=item.uuid, plan=plan.uuid)
    state["ids"] = ids
    assert bff.post("/auth-service/auth/login", json={}).status_code == 200
    return state


def assert_transfer_rows(engine, state, *, complete):
    from vetdietderm_api.assessments.models import DietPlan
    from vetdietderm_api.clinical_catalog.models import ClinicalCatalogItem
    from vetdietderm_api.encounter_templates.models import EncounterTemplate
    from vetdietderm_api.owners.models import ClinicBot, ClinicLink

    ids, source, destination = state["ids"], state["source"], state["destination"]
    with Session(engine) as db:
        transfer = db.scalar(select(auth.ClinicInviteTransfer))
        assert transfer.phase == "done" if complete else transfer.phase != "done"
        for model, name in [(EncounterTemplate, "template"), (ClinicalCatalogItem, "item"), (DietPlan, "plan")]:
            row = db.get(model, ids[name])
            assert row.tenant_id == (destination if complete else source)
            if hasattr(row, "scope"):
                assert row.scope == ("clinic" if complete else "doctor")
        assert db.get(EncounterTemplate, ids["standard"]).tenant_id is None
        assert db.get(EncounterTemplate, ids["destination_template"]).tenant_id == destination
        assert db.get(EncounterTemplate, ids["other_template"]).tenant_id == source
        for model in (ClinicBot, ClinicLink):
            assert (db.get(model, source) is None) == complete
            assert db.get(model, destination) is not None
        # Only a one-way digest is retained; neither request nor credential is stored.
        values = str(transfer.__dict__)
        assert "invite-secret" not in values and "refresh-1" not in values and "access-1" not in values


@pytest.mark.parametrize("fault", ["accept", "close", "close_response", "refresh", "commit"])
@pytest.mark.parametrize("recovery", ["session", "request"])
def test_clinic_transfer_recovers_after_restart(bff, engine, monkeypatch, clinic_transfer, fault, recovery):
    from sqlalchemy.exc import OperationalError

    state = clinic_transfer
    state["fault"] = fault
    original_commit = Session.commit

    def failing_commit(db):
        if state["fault"] == "commit" and any(
            isinstance(row, auth.ClinicInviteTransfer) and row.phase == "done" for row in db.dirty
        ):
            state["fault"] = None
            raise OperationalError("injected commit failure", {}, Exception("offline"))
        return original_commit(db)

    monkeypatch.setattr(Session, "commit", failing_commit)
    result = bff.post("/auth-service/invites/accept", json={"token": "invite-secret"})
    assert result.status_code == 503
    assert_transfer_rows(engine, state, complete=False)
    # Fresh application, session factory and browser session: no process-local progress.
    monkeypatch.setattr(auth, "get_session_factory", lambda: sessionmaker(bind=engine, expire_on_commit=False))
    app = FastAPI()
    app.include_router(auth.router)
    with TestClient(app, headers={"X-Vetapp-CSRF": "1"}) as restarted:
        assert restarted.post("/auth-service/auth/login", json={}).status_code == 200
        recovered = (restarted.get("/auth-service/me") if recovery == "session" else
                     restarted.post("/auth-service/invites/accept", json={"token": "invite-secret"}))
        assert recovered.status_code == 200, recovered.text
        assert restarted.get("/auth-service/me").json()["organization"]["org_id"] == str(state["destination"])
        assert_transfer_rows(engine, state, complete=True)
        assert restarted.post("/auth-service/invites/accept", json={"token": "invite-secret"}).status_code == 200
    assert state["calls"].count(("POST", "/invites/accept")) == 1


def test_clinic_transfer_does_not_trust_a_client_destination(bff, engine, clinic_transfer):
    state = clinic_transfer
    result = bff.post("/auth-service/invites/accept", json={
        "token": "invite-secret", "destination_id": str(state["other"]), "tenant_id": str(state["other"])})
    assert result.status_code == 200
    assert_transfer_rows(engine, state, complete=True)


def test_clinic_transfer_requires_durable_progress_before_accept(bff, engine, monkeypatch, clinic_transfer):
    from sqlalchemy.exc import OperationalError

    original = Session.commit

    def fail_progress(db):
        if any(isinstance(row, auth.ClinicInviteTransfer) for row in db.new):
            raise OperationalError("injected progress failure", {}, Exception("offline"))
        return original(db)

    monkeypatch.setattr(Session, "commit", fail_progress)
    assert bff.post("/auth-service/invites/accept", json={"token": "invite-secret"}).status_code == 503
    assert not clinic_transfer["accepted"] and not clinic_transfer["closed"]
    with Session(engine) as db:
        assert db.scalar(select(auth.ClinicInviteTransfer)) is None


def test_clinic_transfer_never_guesses_between_new_memberships(bff, engine, monkeypatch, clinic_transfer):
    state = clinic_transfer
    state["fault"] = "accept"
    assert bff.post("/auth-service/invites/accept", json={"token": "invite-secret"}).status_code == 503
    state["extra"].append(membership(state["other"], "member"))
    assert bff.get("/auth-service/me").status_code == 200
    assert not state["closed"]
    assert pending(engine) is None
    state["extra"].clear()
    # Dropped for good: a later single membership does not revive the transfer.
    assert bff.get("/auth-service/me").status_code == 200
    assert not state["closed"] and accept_count(state) == 1


def test_clinic_transfer_requires_membership_api_before_mutation(bff, engine, monkeypatch, clinic_transfer):
    original = auth.upstream

    def unavailable(*args, **kwargs):
        if args[1] == "/me/organizations":
            return httpx.Response(404, json={"detail": "Not Found"})
        return original(*args, **kwargs)

    monkeypatch.setattr(auth, "upstream", unavailable)
    assert bff.post("/auth-service/invites/accept", json={"token": "invite-secret"}).status_code == 503
    assert not clinic_transfer["accepted"] and not clinic_transfer["closed"]
    with Session(engine) as db:
        assert db.scalar(select(auth.ClinicInviteTransfer)) is None


@pytest.mark.parametrize("change", ["missing", "changed", "user"])
def test_clinic_transfer_cannot_be_redirected(bff, engine, clinic_transfer, change):
    state = clinic_transfer
    state["fault"] = "refresh"
    assert bff.post("/auth-service/invites/accept", json={"token": "invite-secret"}).status_code == 503
    if change == "user":
        state["user"] = uuid4()
    else:
        state[change] = True
    assert bff.post("/auth-service/auth/login", json={}).status_code == 200
    result = bff.get("/auth-service/me")
    assert result.status_code == (200 if change == "user" else 503)
    assert_transfer_rows(engine, state, complete=False)
    assert state["calls"].count(("POST", "/invites/accept")) == 1


@pytest.mark.parametrize("populated", ["patient", "owner", "authority"])
def test_clinic_transfer_refuses_before_acceptance(bff, engine, monkeypatch, clinic_transfer, populated):
    from vetdietderm_api.owners.models import OwnerAccount

    state = clinic_transfer
    with Session(engine) as db:
        if populated == "patient":
            client = Client(name="Owner", tenant_id=state["source"], created_by=state["user"])
            db.add(client)
            db.flush()
            db.add(Patient(name="Patient", species="dog", client_uuid=client.uuid, tenant_id=state["source"]))
        elif populated == "owner":
            db.add(OwnerAccount(name="Owner", phone="1", tenant_id=state["source"]))
        db.commit()
    if populated == "authority":
        upstream = auth.upstream

        def viewer(*args, **kwargs):
            result = upstream(*args, **kwargs)
            if args[1] == "/me/organizations":
                payload = result.json()
                payload["organizations"][0]["org_role"] = "admin"
                return httpx.Response(200, json=payload)
            return result

        monkeypatch.setattr(auth, "upstream", viewer)
    result = bff.post("/auth-service/invites/accept", json={"token": "invite-secret"})
    assert result.status_code == 409
    assert not state["accepted"] and not state["closed"]
    with Session(engine) as db:
        assert db.scalar(select(auth.ClinicInviteTransfer)) is None


def add_attributed_personal_record(engine, state, kind):
    from vetdietderm_api.owners.models import JoinCode, OwnerAccount

    with Session(engine) as db:
        if kind == "patient":
            client = Client(name="Personal client", tenant_id=None, created_by=state["user"])
            db.add(client)
            db.flush()
            row = Patient(name="Personal pet", species="dog", client_uuid=client.uuid,
                          tenant_id=None, created_by=state["user"])
        else:
            code = JoinCode(code="personal-legacy", doctor_user_id=state["user"], doctor_label="Doc",
                            workspace="personal", tenant_id=None)
            db.add(code)
            db.flush()
            row = OwnerAccount(name="Personal owner", phone="9", doctor_user_id=state["user"],
                               join_code_uuid=code.uuid, workspace="personal", tenant_id=None)
        db.add(row)
        db.commit()
        return row.uuid


@pytest.mark.parametrize("kind", ["patient", "owner"])
@pytest.mark.parametrize("no_source", [False, True])
def test_personal_records_refuse_invite_before_clinical_request(bff, engine, clinic_transfer, kind, no_source):
    from starlette.requests import Request
    from vetdietderm_api.owners.models import ClinicBot, ClinicLink, OwnerAccount

    state = clinic_transfer
    state["no_source"] = no_source
    row_id = add_attributed_personal_record(engine, state, kind)
    result = bff.post("/auth-service/invites/accept", json={"token": "invite-secret"})
    assert result.status_code == 409
    assert result.json()["detail"] == auth.EMPTY_CLINIC_REFUSAL
    assert ("POST", "/invites/accept") not in state["calls"]
    assert not any(method == "DELETE" for method, _path in state["calls"])
    assert not state["accepted"] and not state["closed"]
    with Session(engine) as db:
        assert db.scalar(select(auth.ClinicInviteTransfer)) is None
        if kind == "patient":
            row = db.get(Patient, row_id)
            assert row.tenant_id is None and row.created_by == state["user"]
        else:
            assert db.get(OwnerAccount, row_id).tenant_id is None
        if not no_source:
            assert db.get(ClinicBot, state["source"]).token == "fixture-source"
            assert db.get(ClinicLink, state["source"]) is not None
            assert db.get(ClinicBot, state["destination"]).token == "fixture-destination"
    if no_source:
        return
    # The refused invite leaves the source clinic selected, so the next clinical read stays there.
    auth.require_clinical_access(Request({
        "type": "http", "path": "/patients", "method": "GET", "headers": [],
    }), {
        "user_id": str(state["user"]),
        "organization": {"org_id": str(state["source"]), "name": "Clinic", "status": "active", "org_role": "owner"},
    })
    kept = Patient if kind == "patient" else OwnerAccount
    with Session(engine) as db:
        assert db.get(kept, row_id).tenant_id == state["source"]
    assert ("POST", "/invites/accept") not in state["calls"]
    assert not any(method == "DELETE" for method, _path in state["calls"])


def test_invite_without_source_accepts_when_personal_workspace_is_empty(bff, engine, clinic_transfer):
    state = clinic_transfer
    state["no_source"] = True
    result = bff.post("/auth-service/invites/accept", json={"token": "invite-secret"})
    assert result.status_code == 200
    assert state["accepted"] and not state["closed"]
    assert state["calls"].count(("POST", "/invites/accept")) == 1
    assert not any(method == "DELETE" for method, _path in state["calls"])
    with Session(engine) as db:
        assert db.scalar(select(auth.ClinicInviteTransfer)) is None


def test_unrelated_personal_records_do_not_block_invite(bff, engine, clinic_transfer):
    from vetdietderm_api.owners.models import JoinCode, OwnerAccount

    state = clinic_transfer
    other = state["other"]
    with Session(engine) as db:
        client = Client(name="Other client", tenant_id=None, created_by=other)
        db.add(client)
        db.flush()
        patient = Patient(name="Other pet", species="dog", client_uuid=client.uuid,
                          tenant_id=None, created_by=other)
        code = JoinCode(code="other-personal", doctor_user_id=other, doctor_label="Other",
                        workspace="personal", tenant_id=None)
        db.add(code)
        db.flush()
        owner = OwnerAccount(name="Other owner", phone="8", doctor_user_id=other,
                             join_code_uuid=code.uuid, workspace="personal", tenant_id=None)
        db.add_all([patient, owner])
        db.commit()
        patient_id, owner_id = patient.uuid, owner.uuid
    result = bff.post("/auth-service/invites/accept", json={"token": "invite-secret"})
    assert result.status_code == 200
    assert_transfer_rows(engine, state, complete=True)
    with Session(engine) as db:
        assert db.get(Patient, patient_id).tenant_id is None
        assert db.get(OwnerAccount, owner_id).tenant_id is None
        assert db.get(Patient, patient_id).created_by == other


def test_reusable_personal_records_pass_emptiness_check(bff, engine, clinic_transfer):
    from vetdietderm_api.assessments.models import DietPlan
    from vetdietderm_api.clinical_catalog.models import ClinicalCatalogItem
    from vetdietderm_api.encounter_templates.models import EncounterTemplate

    state = clinic_transfer
    with Session(engine) as db:
        template = EncounterTemplate(title="Personal template", body="body", section="history", specialty="derm",
                                     scope="doctor", tenant_id=None, created_by=state["user"])
        item = ClinicalCatalogItem(kind="field", scope="doctor", key="personal-field", label="Field",
                                   tenant_id=None, created_by=state["user"])
        plan = DietPlan(name="Patientless", ration_json=[], assessment_snapshot_json={},
                        tenant_id=None, created_by=state["user"])
        db.add_all([template, item, plan])
        db.commit()
        ids = (template.uuid, item.uuid, plan.uuid)
    result = bff.post("/auth-service/invites/accept", json={"token": "invite-secret"})
    assert result.status_code == 200
    assert_transfer_rows(engine, state, complete=True)
    with Session(engine) as db:
        for model, row_id in zip((EncounterTemplate, ClinicalCatalogItem, DietPlan), ids, strict=True):
            assert db.get(model, row_id).tenant_id is None


def test_clinic_transfer_migration_persists_without_original_engine(tmp_path):
    import importlib.util
    from pathlib import Path
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    path = Path(__file__).parents[2] / "alembic/versions/0038_clinic_invite_transfers.py"
    spec = importlib.util.spec_from_file_location("transfer_migration", path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    url = f"sqlite:///{tmp_path / 'transfer.db'}"
    first = create_engine(url)
    with first.begin() as connection:
        migration.op = Operations(MigrationContext.configure(connection))
        migration.upgrade()
    user, source = uuid4(), uuid4()
    with Session(first) as db:
        db.add(auth.ClinicInviteTransfer(user_id=user, invite_hash="a" * 64, source_id=source,
                                        membership_ids=[str(source)], phase="accepting"))
        db.commit()
    first.dispose()
    second = create_engine(url)
    with Session(second) as db:
        row = db.get(auth.ClinicInviteTransfer, (user, "a" * 64))
        assert row.source_id == source and row.membership_ids == [str(source)] and row.phase == "accepting"
    with second.begin() as connection:
        migration.op = Operations(MigrationContext.configure(connection))
        migration.downgrade()
    second.dispose()


def fail_accept_transport(monkeypatch, state, error):
    """Send the accept through the real module-auth transport and break it there."""
    from vetdietderm_api import auth_client

    stub = auth.upstream

    def transport(*args, **kwargs):
        raise error("offline")

    def remote(method, path, body=None, token=None):
        if path == "/invites/accept":
            state["calls"].append((method, path))
            return auth_client.upstream(method, path, body, token)
        return stub(method, path, body, token)

    monkeypatch.setattr(auth_client.httpx, "request", transport)
    monkeypatch.setattr(auth, "upstream", remote)
    return stub


def staff_request(bff, method):
    from starlette.requests import Request

    cookie = f"{auth.COOKIE}={bff.cookies[auth.COOKIE]}".encode()
    return Request({"type": "http", "path": "/patients", "method": method,
                    "headers": [(b"cookie", cookie), (b"x-vetapp-csrf", b"1")]})


@pytest.mark.parametrize("error", [httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout])
def test_clinic_transfer_unsent_accept_can_be_submitted_again(bff, engine, monkeypatch, clinic_transfer, error):
    state = clinic_transfer
    stub = fail_accept_transport(monkeypatch, state, error)
    assert bff.post("/auth-service/invites/accept", json={"token": "invite-secret"}).status_code == 503
    assert not state["accepted"]
    with Session(engine) as db:
        assert db.scalar(select(auth.ClinicInviteTransfer)) is None
    assert bff.get("/auth-service/me").json()["organization"]["org_id"] == str(state["source"])
    assert auth.require_user(staff_request(bff, "POST"))["organization"]["org_id"] == str(state["source"])
    monkeypatch.setattr(auth, "upstream", stub)
    assert bff.post("/auth-service/invites/accept", json={"token": "invite-secret"}).status_code == 200
    assert_transfer_rows(engine, state, complete=True)


def test_clinic_transfer_unauthorized_accept_leaves_no_progress(bff, engine, monkeypatch, clinic_transfer):
    stub = auth.upstream

    def remote(method, path, body=None, token=None):
        if path == "/invites/accept":
            return httpx.Response(401, json={"detail": "expired"})
        return stub(method, path, body, token)

    monkeypatch.setattr(auth, "upstream", remote)
    assert bff.post("/auth-service/invites/accept", json={"token": "invite-secret"}).status_code == 401
    with Session(engine) as db:
        assert db.scalar(select(auth.ClinicInviteTransfer)) is None


@pytest.mark.parametrize("error", [httpx.ReadTimeout, httpx.WriteError, httpx.RemoteProtocolError])
def test_clinic_transfer_unknown_outcome_keeps_source_read_only(bff, engine, monkeypatch, clinic_transfer, error):
    state = clinic_transfer
    stub = fail_accept_transport(monkeypatch, state, error)
    assert bff.post("/auth-service/invites/accept", json={"token": "invite-secret"}).status_code == 503
    assert_transfer_rows(engine, state, complete=False)
    monkeypatch.setattr(auth, "upstream", stub)

    profile = bff.get("/auth-service/me")
    assert profile.status_code == 200
    assert profile.json()["organization"]["org_id"] == str(state["source"])
    auth.require_clinical_access(staff_request(bff, "GET"), auth.require_user(staff_request(bff, "GET")))
    with pytest.raises(HTTPException) as refused:
        auth.require_user(staff_request(bff, "POST"))
    assert refused.value.status_code == 503
    # Without a token this is not a submission: nothing is sent.
    repeated = bff.post("/auth-service/invites/accept", json={})
    assert repeated.status_code == 503
    assert "ещё не подтверждено" in repeated.json()["detail"]
    assert state["calls"].count(("POST", "/invites/accept")) == 1
    assert_transfer_rows(engine, state, complete=False)

    # The provider applies the original request late: reconciliation finishes it.
    state["accepted"] = True
    recovered = bff.get("/auth-service/me")
    assert recovered.status_code == 200
    assert recovered.json()["organization"]["org_id"] == str(state["destination"])
    assert state["calls"].count(("POST", "/invites/accept")) == 1
    assert_transfer_rows(engine, state, complete=True)


def test_clinic_transfer_unknown_outcome_needs_confirmed_source(bff, engine, monkeypatch, clinic_transfer):
    state = clinic_transfer
    stub = fail_accept_transport(monkeypatch, state, httpx.ReadTimeout)
    assert bff.post("/auth-service/invites/accept", json={"token": "invite-secret"}).status_code == 503

    def without_memberships(method, path, body=None, token=None):
        if path == "/me/organizations":
            return httpx.Response(200, json={"organizations": []})
        return stub(method, path, body, token)

    monkeypatch.setattr(auth, "upstream", without_memberships)
    assert bff.get("/auth-service/me").status_code == 503
    assert_transfer_rows(engine, state, complete=False)


def submit(bff, token="invite-secret"):
    return bff.post("/auth-service/invites/accept", json={"token": token})


def accept_count(state):
    return state["calls"].count(("POST", "/invites/accept"))


def pending(engine):
    with Session(engine) as db:
        return db.scalar(select(auth.ClinicInviteTransfer).where(auth.ClinicInviteTransfer.phase != "done"))


def override_upstream(monkeypatch, path, handler):
    stub = auth.upstream

    def remote(method, requested, body=None, token=None):
        if requested == path:
            return handler(stub, method, requested, body, token)
        return stub(method, requested, body, token)

    monkeypatch.setattr(auth, "upstream", remote)
    return stub


def answer(state, status):
    def handler(stub, method, path, body, token):
        state["calls"].append((method, path))
        return httpx.Response(status, json={"detail": "refused"})

    return handler


def leave_unknown(bff, monkeypatch, state, token="invite-secret"):
    """Submit once with a lost response that the provider never applied."""
    stub = fail_accept_transport(monkeypatch, state, httpx.ReadTimeout)
    assert submit(bff, token).status_code == 503
    monkeypatch.setattr(auth, "upstream", stub)


@pytest.mark.parametrize("failure", [500, 503, httpx.ReadTimeout])
@pytest.mark.parametrize("moment", ["before_accept", "after_401"])
def test_clinic_transfer_refresh_failure_is_not_an_unknown_accept(
        bff, engine, monkeypatch, clinic_transfer, moment, failure):
    state = clinic_transfer
    stub = auth.upstream

    def expire_access():
        with Session(engine) as db:
            db.scalar(select(auth.BrowserSession)).access_expires = 0
            db.commit()

    def remote(method, path, body=None, token=None):
        if path == "/auth/refresh":
            if failure is httpx.ReadTimeout:
                raise HTTPException(503, "offline") from httpx.ReadTimeout("offline")
            return httpx.Response(failure, json={"detail": "offline"})
        if path == "/invites/accept":
            state["calls"].append((method, path))
            return httpx.Response(401, json={"detail": "expired"})
        result = stub(method, path, body, token)
        if path == "/me/organizations" and moment == "before_accept":
            expire_access()
        return result

    monkeypatch.setattr(auth, "upstream", remote)
    assert submit(bff).status_code >= 500
    assert accept_count(state) == (1 if moment == "after_401" else 0)
    assert pending(engine) is None


@pytest.mark.parametrize("token", ["invite-secret", "another-secret"])
def test_clinic_transfer_explicit_resend_succeeds(bff, engine, monkeypatch, clinic_transfer, token):
    state = clinic_transfer
    leave_unknown(bff, monkeypatch, state)
    assert bff.get("/auth-service/me").status_code == 200
    assert accept_count(state) == 1
    assert submit(bff, token).status_code == 200
    assert accept_count(state) == 2
    assert_transfer_rows(engine, state, complete=True)
    with Session(engine) as db:
        row = db.scalar(select(auth.ClinicInviteTransfer))
        assert row.invite_hash == hashlib.sha256(token.encode()).hexdigest()


@pytest.mark.parametrize("status", [400, 403, 404, 409, 422])
def test_clinic_transfer_refused_resend_restores_the_source(bff, engine, monkeypatch, clinic_transfer, status):
    state = clinic_transfer
    leave_unknown(bff, monkeypatch, state)
    override_upstream(monkeypatch, "/invites/accept", answer(state, status))
    assert submit(bff).status_code == status
    assert pending(engine) is None
    assert auth.require_user(staff_request(bff, "POST"))["organization"]["org_id"] == str(state["source"])


def test_clinic_transfer_refused_resend_finishes_a_late_landing(bff, engine, monkeypatch, clinic_transfer):
    state = clinic_transfer
    leave_unknown(bff, monkeypatch, state)

    def already_used(stub, method, path, body, token):
        state["accepted"] = True  # The first request lands while the second is in flight.
        return answer(state, 409)(stub, method, path, body, token)

    override_upstream(monkeypatch, "/invites/accept", already_used)
    assert submit(bff).status_code == 200
    assert_transfer_rows(engine, state, complete=True)


def test_clinic_transfer_submission_after_late_landing_does_not_resend(bff, engine, monkeypatch, clinic_transfer):
    state = clinic_transfer
    leave_unknown(bff, monkeypatch, state)
    state["accepted"] = True
    assert submit(bff, "another-secret").status_code == 200
    assert accept_count(state) == 1
    assert_transfer_rows(engine, state, complete=True)


def test_clinic_transfer_second_unknown_outcome_stays_resubmittable(bff, engine, monkeypatch, clinic_transfer):
    state = clinic_transfer
    leave_unknown(bff, monkeypatch, state)
    leave_unknown(bff, monkeypatch, state, "another-secret")
    assert pending(engine).invite_hash == hashlib.sha256(b"another-secret").hexdigest()
    assert submit(bff, "another-secret").status_code == 200
    assert accept_count(state) == 3
    assert_transfer_rows(engine, state, complete=True)


@pytest.mark.parametrize("outcome", [401, 429, httpx.ConnectError])
def test_clinic_transfer_unprocessed_resend_keeps_the_earlier_attempt(
        bff, engine, monkeypatch, clinic_transfer, outcome):
    state = clinic_transfer
    leave_unknown(bff, monkeypatch, state)
    if outcome is httpx.ConnectError:
        fail_accept_transport(monkeypatch, state, outcome)
    else:
        override_upstream(monkeypatch, "/invites/accept", answer(state, outcome))
    assert submit(bff).status_code == (503 if outcome is httpx.ConnectError else outcome)
    assert pending(engine).phase == "accepting"


def test_clinic_transfer_resend_still_requires_an_empty_clinic(bff, engine, monkeypatch, clinic_transfer):
    from vetdietderm_api.owners.models import OwnerAccount

    state = clinic_transfer
    leave_unknown(bff, monkeypatch, state)
    with Session(engine) as db:
        db.add(OwnerAccount(name="Late owner", phone="1", tenant_id=state["source"]))
        db.commit()
    refused = submit(bff)
    assert refused.status_code == 409 and refused.json()["detail"] == auth.EMPTY_CLINIC_REFUSAL
    assert accept_count(state) == 1
    assert pending(engine) is None


def land_two_invites(bff, monkeypatch, state, *, source_confirmed=True):
    """Invite A's reply is lost, invite B's too, and the provider applies both."""
    leave_unknown(bff, monkeypatch, state)
    leave_unknown(bff, monkeypatch, state, "another-secret")
    state["accepted"] = True
    state["extra"].append(membership(state["other"], "member"))
    state["hide_source"] = not source_confirmed


def fresh_login(bff):
    bff.cookies.clear()
    assert bff.post("/auth-service/auth/login", json={}).status_code == 200
    return bff.get("/auth-service/me")


def test_clinic_transfer_two_landed_invites_do_not_lock_out_a_new_session(
        bff, engine, monkeypatch, clinic_transfer):
    state = clinic_transfer
    land_two_invites(bff, monkeypatch, state)

    profile = fresh_login(bff)
    assert profile.status_code == 200, profile.text
    assert profile.json()["organization"]["org_id"] == str(state["source"])
    assert pending(engine) is None
    assert accept_count(state) == 2  # Only the two explicit submissions.
    assert not any(method == "DELETE" for method, _path in state["calls"])
    writer = staff_request(bff, "POST")
    auth.require_clinical_access(writer, auth.require_user(writer))
    assert writer.state.tenant_id == str(state["source"])
    from vetdietderm_api.encounter_templates.models import EncounterTemplate
    with Session(engine) as db:
        assert db.get(EncounterTemplate, state["ids"]["template"]).tenant_id == state["source"]


def test_clinic_transfer_submission_that_finds_two_memberships_drops_it(
        bff, engine, monkeypatch, clinic_transfer):
    state = clinic_transfer
    land_two_invites(bff, monkeypatch, state)
    abandoned = submit(bff, "another-secret")
    assert abandoned.status_code == 409 and "перенос отменён" in abandoned.json()["detail"]
    assert accept_count(state) == 2
    assert pending(engine) is None
    assert bff.get("/auth-service/me").status_code == 200


def test_clinic_transfer_two_landed_invites_without_the_source_grant_nothing(
        bff, engine, monkeypatch, clinic_transfer):
    state = clinic_transfer
    land_two_invites(bff, monkeypatch, state, source_confirmed=False)
    refused = fresh_login(bff)
    assert refused.status_code == 503 and "администратору" in refused.json()["detail"]
    assert submit(bff).status_code == 503
    assert pending(engine) is not None
    assert accept_count(state) == 2
    assert not any(method == "DELETE" for method, _path in state["calls"])


def test_clinic_transfer_unknown_outcome_survives_a_new_session(bff, engine, monkeypatch, clinic_transfer):
    state = clinic_transfer
    leave_unknown(bff, monkeypatch, state)
    profile = fresh_login(bff)
    assert profile.status_code == 200
    assert profile.json()["organization"]["org_id"] == str(state["source"])
    assert accept_count(state) == 1
    assert submit(bff).status_code == 200
    assert_transfer_rows(engine, state, complete=True)


@pytest.mark.parametrize("engine", ["postgresql"], indirect=True)
def test_clinic_transfer_concurrent_resubmissions_send_once(bff, engine, monkeypatch, clinic_transfer):
    state = clinic_transfer
    leave_unknown(bff, monkeypatch, state)
    sending, release = Event(), Event()

    def slow_lost_response(stub, method, path, body, token):
        state["calls"].append((method, path))
        sending.set()
        assert release.wait(20)
        raise HTTPException(503, "offline") from httpx.ReadTimeout("offline")

    override_upstream(monkeypatch, "/invites/accept", slow_lost_response)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(submit, bff)
        try:
            assert sending.wait(20)
            second = pool.submit(submit, bff).result(timeout=20)
        finally:
            release.set()
        assert first.result(timeout=20).status_code == 503
    assert second.status_code == 409 and second.json()["detail"] == auth.clinic_transfer.TRANSFER_IN_PROGRESS
    assert accept_count(state) == 2  # The original attempt and one resubmission.
    assert pending(engine).phase == "accepting"
    assert bff.get("/auth-service/me").status_code == 200


def test_clinic_transfer_resend_of_a_previously_finished_invite(bff, engine, monkeypatch, clinic_transfer):
    state = clinic_transfer
    with Session(engine) as db:
        db.add(auth.ClinicInviteTransfer(
            user_id=state["user"], invite_hash=hashlib.sha256(b"old-secret").hexdigest(),
            source_id=uuid4(), membership_ids=[], phase="done"))
        db.commit()
    leave_unknown(bff, monkeypatch, state)
    override_upstream(monkeypatch, "/invites/accept", answer(state, 409))
    assert submit(bff, "old-secret").status_code == 409
    assert pending(engine) is None


def add_clinics(state, *roles):
    ids = [uuid4() for _ in roles]
    state["extra"] += [membership(clinic, role) for clinic, role in zip(ids, roles, strict=True)]
    return ids


def working_clinic(bff):
    response = bff.get("/auth-service/me")
    assert response.status_code == 200, response.text
    return response.json()["organization"]["org_id"]


def created_clinics(state):
    return state["calls"].count(("POST", "/organizations"))


def expire_access(engine):
    with Session(engine) as db:
        for row in db.scalars(select(auth.BrowserSession)):
            row.access_expires = 0
        db.commit()


def test_several_memberships_keep_one_clinic_across_login_expiry_and_refresh(bff, engine, clinic_transfer):
    state = clinic_transfer
    add_clinics(state, "member", "owner")  # The source is the oldest owned clinic.
    source = str(state["source"])
    assert fresh_login(bff).json()["organization"]["org_id"] == source
    refreshes = len(state["refreshes"])
    assert working_clinic(bff) == source and working_clinic(bff) == source
    assert len(state["refreshes"]) == refreshes  # No selection on every request.
    expire_access(engine)
    assert working_clinic(bff) == source
    assert state["refreshes"][refreshes:] == [source]
    assert bff.post("/auth-service/auth/refresh").json()["organization"]["org_id"] == source
    assert fresh_login(bff).json()["organization"]["org_id"] == source
    writer = staff_request(bff, "POST")
    auth.require_clinical_access(writer, auth.require_user(writer))
    assert writer.state.tenant_id == source
    assert created_clinics(state) == 0


@pytest.mark.parametrize("roles", [("member", "viewer"), ()])
def test_undecidable_or_inactive_memberships_never_create_a_clinic(bff, clinic_transfer, roles):
    state = clinic_transfer
    state["closed"] = True
    add_clinics(state, *roles)
    if not roles:
        state["extra"].append(membership(uuid4(), "member", status="deactivated"))
    refused = fresh_login(bff)
    assert refused.status_code == 503
    assert refused.json()["detail"] == (
        auth.clinic_transfer.CLINIC_UNDECIDED if roles else auth.clinic_transfer.CLINIC_UNCONFIRMED)
    assert created_clinics(state) == 0


@pytest.mark.parametrize("answer_with", [
    httpx.Response(404, json={"detail": "Not Found"}), httpx.Response(503, json={"detail": "offline"}),
    httpx.Response(200, json={}), httpx.Response(200, json={"organizations": None}),
])
def test_unreadable_membership_list_never_creates_a_clinic(bff, monkeypatch, clinic_transfer, answer_with):
    state = clinic_transfer
    add_clinics(state, "member")  # Two memberships: the token is tenant-neutral.
    override_upstream(monkeypatch, "/me/organizations", lambda *_: answer_with)
    refused = fresh_login(bff)
    assert refused.status_code == 503
    assert refused.json()["detail"] == auth.clinic_transfer.CLINIC_UNREADABLE
    assert created_clinics(state) == 0


def test_unconfirmed_selection_is_refused(bff, monkeypatch, clinic_transfer):
    state = clinic_transfer
    add_clinics(state, "member")

    def neutral(stub, method, path, body, token):
        return stub(method, path, {"refresh_token": body["refresh_token"]}, token)

    override_upstream(monkeypatch, "/auth/refresh", neutral)
    refused = fresh_login(bff)
    assert refused.status_code == 503
    assert refused.json()["detail"] == auth.clinic_transfer.CLINIC_UNCONFIRMED
    assert created_clinics(state) == 0


def test_super_admin_without_an_owned_clinic_works_in_the_oldest(bff, monkeypatch, clinic_transfer):
    state = clinic_transfer
    state["closed"] = True
    oldest, _newer = add_clinics(state, "member", "viewer")

    def admin(stub, method, path, body, token):
        data = stub(method, path, body, token).json()
        return httpx.Response(200, json={**data, "role": "super_admin"})

    override_upstream(monkeypatch, "/me", admin)
    assert fresh_login(bff).json()["organization"]["org_id"] == str(oldest)


def test_completed_transfer_with_other_memberships_stays_in_the_destination(bff, engine, clinic_transfer):
    state = clinic_transfer
    add_clinics(state, "member")
    assert working_clinic(bff) == str(state["source"])
    assert submit(bff).status_code == 200
    assert_transfer_rows(engine, state, complete=True)
    destination = str(state["destination"])
    assert working_clinic(bff) == destination
    expire_access(engine)
    assert working_clinic(bff) == destination
    assert fresh_login(bff).json()["organization"]["org_id"] == destination
    assert created_clinics(state) == 0


@pytest.mark.parametrize("fault", ["accept", "close", "close_response", "refresh"])
def test_transfer_recovers_from_a_new_login_with_other_memberships(bff, engine, clinic_transfer, fault):
    state = clinic_transfer
    add_clinics(state, "member")
    state["fault"] = fault
    assert submit(bff).status_code == 503  # A first submission with a tenant-neutral token.
    profile = fresh_login(bff)
    assert profile.status_code == 200, profile.text
    assert profile.json()["organization"]["org_id"] == str(state["destination"])
    assert_transfer_rows(engine, state, complete=True)
    assert accept_count(state) == 1 and created_clinics(state) == 0


def test_unknown_outcome_with_other_memberships_stays_in_the_source(bff, engine, monkeypatch, clinic_transfer):
    state = clinic_transfer
    add_clinics(state, "owner", "member")
    leave_unknown(bff, monkeypatch, state)
    source = str(state["source"])
    assert fresh_login(bff).json()["organization"]["org_id"] == source
    expire_access(engine)
    assert working_clinic(bff) == source
    assert submit(bff).status_code == 200
    assert_transfer_rows(engine, state, complete=True)
    assert accept_count(state) == 2 and created_clinics(state) == 0


def test_dropped_transfer_selects_the_source_even_when_the_rule_would_not(
        bff, engine, monkeypatch, clinic_transfer):
    state = clinic_transfer
    leave_unknown(bff, monkeypatch, state)

    # An older owned clinic appears: it must not take over from the transfer's source.
    state["rows_prefix"] = [membership(uuid4(), "owner")]
    state["accepted"] = True
    state["extra"].append(membership(state["other"], "member"))
    assert fresh_login(bff).json()["organization"]["org_id"] == str(state["source"])
    assert pending(engine) is None and created_clinics(state) == 0


def test_older_provider_without_clinic_selection_keeps_its_own(bff, engine, monkeypatch, clinic_transfer):
    state = clinic_transfer
    stub = auth.upstream
    refused = []

    def older(method, path, body=None, token=None):
        if path == "/auth/refresh" and "organization_id" in body:
            refused.append(body["organization_id"])
            return httpx.Response(422, json={"detail": "extra_forbidden"})
        if path == "/me/organizations":
            return httpx.Response(404, json={"detail": "Not Found"})
        return stub(method, path, body, token)

    monkeypatch.setattr(auth, "upstream", older)
    source = str(state["source"])
    expire_access(engine)
    assert working_clinic(bff) == source
    assert refused == [source]
    assert created_clinics(state) == 0


def as_super_admin(monkeypatch, state, *, source_role="member"):
    state["source_role"] = source_role

    def admin(stub, method, path, body, token):
        data = stub(method, path, body, token).json()
        return httpx.Response(200, json={**data, "role": "super_admin"})

    override_upstream(monkeypatch, "/me", admin)


def assert_source_untouched(engine, state):
    from vetdietderm_api.encounter_templates.models import EncounterTemplate
    from vetdietderm_api.owners.models import ClinicBot, ClinicLink

    assert accept_count(state) == 0 and not state["closed"]
    assert not any(method == "DELETE" for method, _path in state["calls"])
    with Session(engine) as db:
        assert db.scalar(select(auth.ClinicInviteTransfer)) is None
        assert db.get(ClinicBot, state["source"]).token == "fixture-source"
        assert db.get(ClinicLink, state["source"]) is not None
        assert db.get(EncounterTemplate, state["ids"]["template"]).tenant_id == state["source"]


@pytest.mark.parametrize("token_names_clinic", [False, True])
def test_super_admin_never_closes_an_automatically_chosen_foreign_clinic(
        bff, engine, monkeypatch, clinic_transfer, token_names_clinic):
    state = clinic_transfer
    as_super_admin(monkeypatch, state)
    add_clinics(state, "member")
    source = str(state["source"])  # Another owner's clinic, the oldest membership.
    bff.cookies.clear()
    assert bff.post("/auth-service/auth/login", json={}).status_code == 200
    if token_names_clinic:
        assert working_clinic(bff) == source  # select_clinic put it into the token.
    refused = submit(bff)
    assert refused.status_code == 409
    assert refused.json()["detail"] == auth.clinic_transfer.FOREIGN_CLINIC_REFUSAL
    assert_source_untouched(engine, state)
    assert working_clinic(bff) == source
    writer = staff_request(bff, "POST")
    assert auth.require_user(writer)["organization"]["org_id"] == source


@pytest.mark.parametrize("source_role, others", [("owner", ("member",)), ("member", ())])
def test_super_admin_still_closes_an_owned_or_only_clinic(
        bff, engine, monkeypatch, clinic_transfer, source_role, others):
    state = clinic_transfer
    as_super_admin(monkeypatch, state, source_role=source_role)
    add_clinics(state, *others)
    assert working_clinic(bff) == str(state["source"])
    assert submit(bff).status_code == 200
    assert_transfer_rows(engine, state, complete=True)


def test_pending_transfer_of_a_foreign_clinic_is_dropped_before_closing(
        bff, engine, monkeypatch, clinic_transfer):
    state = clinic_transfer
    as_super_admin(monkeypatch, state)
    (other,) = add_clinics(state, "member")
    state["accepted"] = True
    with Session(engine) as db:
        db.add(auth.ClinicInviteTransfer(
            user_id=state["user"], invite_hash="a" * 64, source_id=state["source"],
            membership_ids=[str(state["source"]), str(other)], phase="accepted"))
        db.commit()
    bff.cookies.clear()
    assert bff.post("/auth-service/auth/login", json={}).status_code == 200
    refused = bff.get("/auth-service/me")
    assert refused.status_code == 409
    assert refused.json()["detail"] == auth.clinic_transfer.FOREIGN_CLINIC_REFUSAL
    assert_source_untouched(engine, state)
    assert bff.get("/auth-service/me").status_code == 200
