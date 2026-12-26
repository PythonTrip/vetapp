"""Exercise the real SDK and BFF against a local RSA-backed provider double."""

import json
import time
from base64 import urlsafe_b64encode
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from threading import Barrier
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Depends, FastAPI, Request
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from syndex_id.http import HttpResponse, ProviderHttp

from vetdietderm_api import auth, oidc
from vetdietderm_api.auth_models import OidcLogin, OidcSession
from vetdietderm_api.messaging.router import list_assignable_staff
from vetdietderm_api.owners.models import ClinicLink, JoinCode, OwnerAccount, StaffEmailReservation
from vetdietderm_api.settings import LocalClinicBinding, LocalMigration, Settings

ISSUER = "https://identity.test"
CLIENT = "sid_" + "a" * 32
BASE = "/auth-service"
CODE = "a" * 43
CSRF = {"X-Vetapp-CSRF": "1"}


@pytest.fixture
def hosted(monkeypatch, tmp_path):
    engine = create_engine("sqlite:///" + str(tmp_path / "sessions.db"))
    # SQLite has no SELECT FOR UPDATE. Serialize transactions for the rotation test.
    event.listen(engine, "begin", lambda conn: conn.exec_driver_sql("BEGIN IMMEDIATE"))
    for model in (OidcLogin, OidcSession, StaffEmailReservation, JoinCode, ClinicLink, OwnerAccount):
        model.__table__.create(engine)
    factory = sessionmaker(engine, expire_on_commit=False)
    settings = Settings(
        _env_file=None,
        DATABASE_URL="sqlite://",
        FRONTEND_URL="https://clinic.test",
        OIDC_ISSUER=ISSUER,
        OIDC_CLIENT_ID=CLIENT,
        OIDC_CLIENT_SECRET="test-only",
        BFF_SCOPES="openid email organizations offline_access",
    )
    for module in (oidc, auth):
        monkeypatch.setattr(module, "get_settings", lambda: settings)
        monkeypatch.setattr(module, "get_session_factory", lambda: factory)
    oidc.client.cache_clear()
    signing = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    sub, clinic = str(uuid4()), str(uuid4())
    data = dict(
        sub=sub,
        clinic=clinic,
        selected=None,
        refresh=[],
        exchanges=0,
        logout=False,
        scope="openid email organizations offline_access",
    )

    def send(self, method, url, *, fields, bearer, basic):
        path = url.removeprefix(ISSUER)
        if path == "/.well-known/openid-configuration":
            result = dict(
                issuer=ISSUER,
                token_endpoint=ISSUER + "/oauth/token",
                jwks_uri=ISSUER + "/keys",
                userinfo_endpoint=ISSUER + "/userinfo",
                revocation_endpoint=ISSUER + "/oauth/revoke",
                introspection_endpoint=ISSUER + "/oauth/introspect",
                code_challenge_methods_supported=["S256"],
                id_token_signing_alg_values_supported=["RS256"],
                grant_types_supported=["authorization_code", "refresh_token"],
            )
        elif path == "/keys":
            result = {
                "keys": [
                    dict(json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(signing.public_key())), kid="test")
                ]
            }
        elif path == "/oauth/token":
            assert basic and method == "POST"
            if fields["grant_type"] == "authorization_code":
                data["exchanges"] += 1
                assert (
                    urlsafe_b64encode(sha256(fields["code_verifier"].encode()).digest()).decode().rstrip("=")
                    == data["challenge"]
                )
            else:
                data["refresh"].append(fields["refresh_token"])
                if data.get("reject_refresh"):
                    return HttpResponse(400, {}, b'{"error":"invalid_grant"}')
            now = int(time.time())
            claims = dict(iss=ISSUER, aud=CLIENT, sub=sub, iat=now, exp=now + 240)
            identity = jwt.encode(
                dict(claims, nonce=data["nonce"]), signing, "RS256", headers={"kid": "test"}
            )
            claims.update(
                client_id=CLIENT, jti=str(uuid4()), scope=data["scope"], sub=data.get("subject", sub)
            )
            token = jwt.encode(claims, signing, "RS256", headers={"kid": "test", "typ": "at+jwt"})
            result = dict(
                access_token=token,
                id_token=identity,
                expires_in=240,
                token_type="Bearer",
                scope=data["scope"],
                refresh_token="rotate-" + str(len(data["refresh"])),
            )
            if data.get("omit_refresh"):
                result.pop("refresh_token")
        elif path == "/userinfo":
            assert bearer
            if data["scope"] == "openid":
                return HttpResponse(200, {}, json.dumps(dict(sub=sub)).encode())
            if data.get("revoked"):
                return HttpResponse(401, {}, b'{"error":"invalid_token"}')
            result = dict(email_verified=True, email="staff@example.test", sub=sub)
        elif path in ("/oauth/organizations", "/oauth/organizations/switch"):
            if fields:
                data["selected"] = fields["org_id"]
            result = dict(
                memberships=[dict(org_id=clinic, name="Clinic", org_role=data.get("role", "viewer"))],
                selected_organization_id=data["selected"],
            )
        elif urlsplit(path).path == f"/oauth/organizations/{clinic}/members":
            assert bearer and method == "GET"
            if data.get("roster_denied"):
                return HttpResponse(403, {}, b'{"error":"insufficient_scope"}')
            after = parse_qs(urlsplit(path).query).get("after", [None])[0]
            result = data["roster"][after]
        else:
            assert path == "/oauth/logout" and bearer
            data["logout"] = True
            return HttpResponse(204, {}, b"")
        return HttpResponse(200, {}, json.dumps(result).encode())

    monkeypatch.setattr(ProviderHttp, "send", send)
    app = FastAPI()
    app.include_router(auth.router)
    app.add_api_route("/inbox/staff", list_assignable_staff, dependencies=[Depends(auth.require_clinical_access)])

    @app.api_route("/records", methods=["GET", "POST"], dependencies=[Depends(auth.require_clinical_access)])
    def records(request: Request):
        return {"tenant": request.state.tenant_id}

    with TestClient(app, base_url="https://clinic.test", follow_redirects=False) as browser:
        browser.cookies.set(auth.COOKIE, "legacy", domain="clinic.test")
        assert browser.get(BASE + "/me").status_code == 401
        assert browser.post(BASE + "/auth/login", json={}, headers=CSRF).status_code == 403
        start = browser.get(BASE + "/oidc/start")
        query = parse_qs(urlsplit(start.headers["location"]).query)
        assert query["code_challenge_method"] == ["S256"]
        assert query["redirect_uri"] == ["https://clinic.test/api/auth-service/oidc/callback"]
        data.update(nonce=query["nonce"][0], challenge=query["code_challenge"][0])
        yield browser, data, BASE + f"/oidc/callback?code={CODE}&state=" + query["state"][0]
    oidc.client.cache_clear()
    engine.dispose()


def test_round_trip(hosted):
    browser, data, callback = hosted
    assert "failed" in browser.get(callback + "x").headers["location"]
    assert data["exchanges"] == 0
    response = browser.get(callback)
    assert response.headers["location"] == "https://clinic.test/"
    assert all(flag in response.headers["set-cookie"] for flag in ("HttpOnly", "Secure", "SameSite=lax"))
    assert "failed" in browser.get(callback).headers["location"]
    assert data["exchanges"] == 1
    profile = browser.get(BASE + "/me")
    assert profile.json()["organization"] is None
    assert browser.get("/records").status_code == 403
    assert "token" not in profile.text and "rotate-" not in str(response.headers)
    assert browser.post(BASE + "/oidc/switch", headers=CSRF, json={"org_id": data["clinic"]}).is_success
    assert browser.get(BASE + "/me").json()["organization"]["org_role"] == "viewer"
    assert browser.get("/records").json() == {"tenant": data["clinic"]}
    assert browser.post("/records", headers=CSRF).status_code == 403
    assert browser.post(BASE + "/auth/logout", headers=CSRF).is_success
    assert data["logout"] and auth.COOKIE not in browser.cookies


def test_local_owner_mapping_requires_live_ownership(hosted):
    browser, data, callback = hosted
    cfg = oidc.get_settings()
    binding = LocalClinicBinding(
        issuer=ISSUER, client_id=CLIENT, local_org=data["clinic"], clinic_id=uuid4(),
        local_owner=uuid4(), staff_id=uuid4(), email="staff@example.test", super_admin=True,
    )
    cfg.BFF_LOCAL_CLINIC = binding
    data["role"] = "owner"
    browser.get(callback)
    assert browser.get(BASE + "/me").json()["role"] == "user"
    clinic_id = str(binding.clinic_id)
    assert browser.post(BASE + "/oidc/switch", headers=CSRF, json={"org_id": clinic_id}).is_success
    assert data["selected"] == data["clinic"]
    assert browser.get(BASE + "/me").json()["role"] == "user"
    binding.local_owner = data["sub"]
    profile = browser.get(BASE + "/me").json()
    assert profile["user_id"] == str(binding.staff_id)
    assert profile["role"] == "super_admin"
    assert browser.get("/inbox/staff").json() == [
        {"user_id": str(binding.staff_id), "label": "staff@example.test"}
    ]
    assert browser.get("/records").json() == {"tenant": clinic_id}
    data["role"] = "viewer"
    assert browser.get("/inbox/staff").json() == []
    assert browser.get(BASE + "/me").json()["role"] == "user"
    assert browser.post("/records", headers=CSRF).status_code == 403
    data["selected"] = None
    assert browser.get("/inbox/staff").status_code == 403
    assert browser.get("/records").status_code == 403


@pytest.mark.parametrize("roster_granted", [True, False])
def test_vetapp_default_scopes(hosted, roster_granted):
    browser, data, _ = hosted
    cfg = oidc.get_settings()
    cfg.BFF_SCOPES = Settings.model_fields["BFF_SCOPES"].default
    start = browser.get(BASE + "/oidc/start")
    query = parse_qs(urlsplit(start.headers["location"]).query)
    assert query["scope"] == ["openid email organizations organization_members offline_access"]
    data.update(nonce=query["nonce"][0], challenge=query["code_challenge"][0])
    data["scope"] = cfg.BFF_SCOPES if roster_granted else "openid email organizations"
    response = browser.get(BASE + f"/oidc/callback?code={CODE}&state=" + query["state"][0])
    if not roster_granted:
        assert "failed" in response.headers["location"]
        assert browser.get(BASE + "/me").status_code == 401
        return
    assert browser.get(BASE + "/me").is_success
    key = oidc.digest(browser.cookies[auth.COOKIE])
    for index in range(2):
        with oidc.get_session_factory()() as db:
            row = db.get(OidcSession, key)
            assert row.refresh_token == f"rotate-{index}"
            assert row.expires > row.access_expires
            row.access_expires = time.time() - 1
            db.commit()
        profile = browser.get(BASE + "/me")
        assert profile.is_success and "rotate-" not in profile.text
        assert browser.get(BASE + "/me").is_success
        assert len(data["refresh"]) == index + 1
    assert data["refresh"] == ["rotate-0", "rotate-1"]
    assert browser.post(BASE + "/auth/logout", headers=CSRF).is_success
    assert browser.get(BASE + "/me").status_code == 401


def test_rejected_refresh_ends_session_without_replay(hosted):
    browser, data, callback = hosted
    browser.get(callback)
    key = oidc.digest(browser.cookies[auth.COOKIE])
    data["reject_refresh"] = True
    assert browser.post(BASE + "/auth/refresh", headers=CSRF).status_code == 401
    assert browser.get(BASE + "/me").status_code == 401
    assert data["refresh"] == ["rotate-0"]
    with oidc.get_session_factory()() as db:
        assert db.get(OidcSession, key) is None


@pytest.mark.parametrize("omit_refresh", [True, False])
def test_without_offline_access_or_refresh_token(hosted, omit_refresh):
    browser, data, callback = hosted
    data["omit_refresh"] = omit_refresh
    if not omit_refresh:
        data["scope"] = "openid email organizations"
    browser.get(callback)
    assert browser.get(BASE + "/me").is_success
    with oidc.get_session_factory()() as db:
        row = db.get(OidcSession, oidc.digest(browser.cookies[auth.COOKIE]))
        assert row.refresh_token is None and row.expires == row.access_expires
    assert browser.post(BASE + "/auth/refresh", headers=CSRF).status_code == 401
    assert data["refresh"] == []


def test_migrated_roster_uses_local_ids_at_provider_and_original_ids_in_vetapp(hosted):
    browser, data, _ = hosted
    cfg = oidc.get_settings()
    shared_clinic, shared_staff, shared_colleague = (str(uuid4()) for _ in range(3))
    local_colleague, viewer = str(uuid4()), str(uuid4())
    cfg.BFF_LOCAL_MIGRATION = LocalMigration(
        issuer=ISSUER, client_id=CLIENT, organizations={shared_clinic: data["clinic"]},
        users={shared_staff: data["sub"], shared_colleague: local_colleague},
        shared_only_system_roles=[shared_staff], membership_count=3,
    )
    data["scope"] += " organization_members"
    cfg.BFF_SCOPES = data["scope"]
    data.update(role="owner", selected=data["clinic"])
    data["roster"] = {
        None: dict(members=[
            dict(user_id=data["sub"], email="staff@example.test", display_name=None, org_role="owner"),
        ], next_after=data["sub"]),
        data["sub"]: dict(members=[
            dict(user_id=local_colleague, email="vet@example.test", display_name="Vet", org_role="member"),
            dict(user_id=viewer, email="viewer@example.test", display_name=None, org_role="viewer"),
        ], next_after=None),
    }
    query = parse_qs(urlsplit(browser.get(BASE + "/oidc/start").headers["location"]).query)
    data.update(nonce=query["nonce"][0], challenge=query["code_challenge"][0])
    browser.get(BASE + f"/oidc/callback?code={CODE}&state=" + query["state"][0])
    profile = browser.get(BASE + "/me").json()
    assert profile["organization"]["org_id"] == shared_clinic
    assert profile["user_id"] == shared_staff and profile["role"] == "user"
    assert browser.get("/records").json() == {"tenant": shared_clinic}
    assert browser.get(BASE + f"/organizations/{data['clinic']}/members").status_code == 403
    roster = browser.get(BASE + f"/organizations/{shared_clinic}/members").json()["members"]
    assert [member["user_id"] for member in roster] == [shared_staff, shared_colleague, viewer]
    assert [member["user_id"] for member in browser.get("/inbox/staff").json()] == [shared_staff, shared_colleague]
    assert browser.post(BASE + "/oidc/switch", headers=CSRF, json={"org_id": shared_clinic}).is_success
    assert data["selected"] == data["clinic"]
    data["roster_denied"] = True
    assert browser.get("/inbox/staff").status_code == 403


def test_manifest_rejects_merging_staff_ids():
    local_staff = str(uuid4())
    with pytest.raises(ValidationError, match="one-to-one"):
        LocalMigration.model_validate(dict(
            issuer=ISSUER, client_id=CLIENT, organizations={},
            users={str(uuid4()): local_staff, str(uuid4()): local_staff},
            shared_only_system_roles=[], membership_count=0,
        ))


def test_embedded_identity_only(hosted):
    browser, data, _ = hosted
    cfg = oidc.get_settings()
    url = BASE + "/oidc/embedded"
    origin = "https://clinic.test"
    headers = {**CSRF, "Origin": origin}
    assert browser.post(url, headers=headers).status_code == 403
    cfg.BFF_EMBEDDED_LOCAL = True
    cfg.BFF_SCOPES = data["scope"] = "openid"
    assert browser.post(url, headers=CSRF).status_code == 403
    assert browser.post(url, headers={"Origin": origin}).status_code == 403
    response = browser.post(url, headers=headers)
    assert response.headers["cache-control"] == "no-store"
    form = response.json()
    assert form["action"] == ISSUER + "/oauth/embedded"
    assert form["recovery"] == ISSUER + "/oauth/recover?client_id=" + CLIENT
    fields = form["fields"]
    assert fields["scope"] == "openid" and fields["code_challenge_method"] == "S256"
    assert not {"code_verifier", "client_secret", "provider"}.intersection(fields)
    data.update(nonce=fields["nonce"], challenge=fields["code_challenge"])
    callback = BASE + f"/oidc/callback?code={CODE}&state=" + fields["state"]
    assert browser.get(callback).headers["location"] == origin + "/"
    assert browser.get(BASE + "/oidc/config").json()["identity_only"]
    assert browser.get(BASE + "/me").status_code == 401
    assert browser.get("/records").status_code in (401, 403)
    assert browser.post(BASE + "/oidc/switch", headers=CSRF, json={"org_id": data["clinic"]}).status_code == 401
    assert browser.post(BASE + "/auth/logout", headers=CSRF).is_success
    assert data["logout"] and not data["refresh"]


@pytest.mark.parametrize("response", ["code=short", f"code={CODE}&error=access_denied", f"code={CODE}&code={CODE}"])
def test_invalid_callback_consumes_flow(hosted, response):
    browser, data, callback = hosted
    assert "failed" in browser.get(callback.replace(f"code={CODE}", response)).headers["location"]
    assert "failed" in browser.get(callback).headers["location"]
    assert not data["exchanges"]


def test_cancel_consumes_flow(hosted):
    browser, data, callback = hosted
    assert "cancelled" in browser.get(callback.replace(f"code={CODE}", "error=access_denied")).headers["location"]
    assert "failed" in browser.get(callback).headers["location"]
    assert not data["exchanges"]


def test_overlapping_login_flows_and_mobile_callback_require_the_matching_browser_cookie(hosted):
    browser, data, callback = hosted
    second = browser.get(BASE + "/oidc/start")
    assert second.status_code == 303
    state = urlsplit(callback).query.split("state=")[1]
    cookie_name = f"{oidc.FLOW}_{state}"
    cookie_value = browser.cookies.pop(cookie_name)
    assert "failed" in browser.get(callback).headers["location"]
    assert not data["exchanges"]
    browser.cookies.set(cookie_name, cookie_value, domain="clinic.test")
    assert browser.get(callback).headers["location"] == "https://clinic.test/"
    assert data["exchanges"] == 1


@pytest.mark.parametrize("field,value", [("nonce", "other"), ("subject", str(uuid4())), ("scope", "openid")])
def test_invalid_grant(hosted, field, value):
    browser, data, callback = hosted
    data[field] = value
    assert "failed" in browser.get(callback).headers["location"]
    assert browser.get(BASE + "/me").status_code == 401


def test_rotation_and_revocation(hosted, monkeypatch):
    browser, data, callback = hosted
    browser.get(callback)
    read = oidc.session
    barrier = Barrier(2)

    def overlap(key, *, replace=None):
        row = read(key, replace=replace)
        if replace is None:
            barrier.wait(timeout=5)
        return row

    monkeypatch.setattr(oidc, "session", overlap)
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda _: browser.post(BASE + "/auth/refresh", headers=CSRF), range(2)))
    assert all(r.is_success and "token" not in r.text for r in results)
    assert data["refresh"] == ["rotate-0"]
    monkeypatch.setattr(oidc, "session", read)
    data["revoked"] = True
    assert browser.get(BASE + "/me").status_code == 401
    assert browser.get(BASE + "/me").status_code == 401
    assert data["refresh"] == ["rotate-0", "rotate-1"]
