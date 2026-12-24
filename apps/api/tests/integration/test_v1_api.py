"""v1 compatibility, schema coverage and real session boundary regressions."""

import pytest
import httpx
from fastapi.testclient import TestClient
from starlette.requests import Request

from tests.integration.staff_app import staff_app as staff_app
from vetdietderm_api import auth
from vetdietderm_api.v1_security import require_staff_identity

TELEGRAM_WEBHOOK = "/telegram/webhooks/{integration_id}"


def without_titles(value):
    if isinstance(value, dict):
        return {key: without_titles(item) for key, item in value.items() if key != "title"}
    if isinstance(value, list):
        return [without_titles(item) for item in value]
    return value


def test_schema_covers_legacy_resources_under_staff_security(staff_app):
    staff, _, _, _ = staff_app
    schema = staff.app.openapi()
    paths = schema["paths"]
    ids = []
    for path, operations in paths.items():
        if path.startswith("/auth-service") or path in {"/health", "/ready", TELEGRAM_WEBHOOK}:
            continue
        if not path.startswith("/v1/"):
            assert not path.startswith("/owner/"), path
            target = "/v1/staff" + path
            assert set(operations) <= set(paths[target]), path
            for method, operation in operations.items():
                assert without_titles(operation["responses"].get("201") or operation["responses"].get("200")) == without_titles(
                    paths[target][method]["responses"].get("201") or paths[target][method]["responses"].get("200")), path
        else:
            for operation in operations.values():
                ids.append(operation["operationId"])
                if path.startswith("/v1/staff/") or path == "/v1/auth/staff/me" or path == "/v1/auth/staff/refresh":
                    assert operation["security"] == [{"StaffSession": []}], path
                else:
                    assert not operation.get("security"), path
                assert operation["responses"]["422"]["content"]["application/json"]["schema"] == {
                    "$ref": "#/components/schemas/ErrorResponse"}
    assert len(ids) == len(set(ids))
    assert set(schema["components"]["securitySchemes"]) == {"StaffSession"}
    assert schema["components"]["securitySchemes"]["StaffSession"]["name"] == auth.COOKIE
    assert "{path}" not in " ".join(path for path in paths if path.startswith("/v1/"))
    assert not [path for path in paths if "/owner/" in path]
    # Staff notification linking is a session API; the webhook remains the only Telegram transport.
    linking = {f"{prefix}/inbox/telegram{suffix}"
               for prefix in ("", "/v1/staff") for suffix in ("", "/link", "/confirm")}
    assert {path for path in paths if "telegram" in path} == {TELEGRAM_WEBHOOK, *linking}
    assert not paths[TELEGRAM_WEBHOOK]["post"].get("security")


def test_clinic_bot_contract_matches_bot_builder(staff_app):
    from vetdietderm_bot_builder.main import create_app as create_builder

    def contract(app):
        schema = app.openapi()

        # Compare referenced bodies by content: upload component names derive from route names.
        def resolved(value, seen=()):
            if isinstance(value, list):
                return [resolved(item, seen) for item in value]
            if not isinstance(value, dict):
                return value
            ref = value.get("$ref")
            if ref and ref not in seen:
                return resolved(schema["components"]["schemas"][ref.rsplit("/", 1)[-1]], (*seen, ref))
            return {key: resolved(item, seen) for key, item in value.items()}

        return {
            (path, method): without_titles(resolved({
                "parameters": sorted(operation.get("parameters", []), key=lambda item: (item["in"], item["name"])),
                "requestBody": operation.get("requestBody"),
                "responses": operation["responses"],
                "security": operation.get("security"),
            }))
            for path, operations in schema["paths"].items() if path.startswith("/v1/staff/clinic-bot")
            for method, operation in operations.items()
        }

    staff, _, _, _ = staff_app
    served = contract(create_builder())
    assert {method for path, method in served if path == "/v1/staff/clinic-bot/builder"} == {"get", "put"}
    assert contract(staff.app) == served


def test_embedded_builder_keeps_session_csrf_and_role_checks(staff_app):
    staff, anonymous, _, _ = staff_app
    path = "/v1/staff/clinic-bot/builder"
    response = anonymous.get(path)
    assert response.status_code == 401, response.text
    assert response.json()["error"]["code"] == "unauthenticated"
    assert staff.put(path, headers={"X-Vetapp-CSRF": "0"}, json={}).status_code == 403
    loaded = staff.get(path)
    assert loaded.status_code == 200, loaded.text
    assert loaded.json() == staff.get("/clinic-bot/builder").json()
    body = {"revision": 0, "base": loaded.json()["base"], "draft": loaded.json()["draft"]}
    response = staff.put(path, json=body)
    assert response.status_code == 403, response.text
    assert response.json()["error"]["code"] == "forbidden"


def test_versions_share_state_and_owner_cookie_grants_no_access(staff_app):
    staff, anonymous, _, _ = staff_app
    assert staff.get("/v1/staff/clients").json() == staff.get("/clients").json() == []
    anonymous.cookies.set("vetapp_owner_session", "revoked-owner-session")
    for path in ("/v1/staff/clients", "/v1/staff/visit-requests", "/v1/auth/staff/me"):
        response = anonymous.get(path)
        assert response.status_code == 401, response.text
        assert response.json()["error"]["code"] == "unauthenticated"
    for path in ("/v1/owner/me", "/v1/owner/animals", "/owner/me", "/owner/login", "/v1/auth/owner/login"):
        assert anonymous.get(path).status_code == 404, path


def test_v1_errors_validation_csrf_and_legacy_compatibility(staff_app):
    staff, client, _, _ = staff_app
    response = client.get("/v1/missing")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"
    response = client.post("/v1/auth/staff/login", json={"password": "DO-NOT-ECHO"})
    assert response.status_code == 422
    assert "DO-NOT-ECHO" not in response.text
    assert response.json()["error"]["details"][0]["loc"] == ["body", "email"]
    assert client.get("/v1/auth/staff/login").status_code == 405
    for headers in ({"X-Vetapp-CSRF": "0"}, {"Origin": "https://evil.example"}):
        response = client.post("/v1/auth/staff/login", headers=headers, json={})
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "forbidden"

    def crash():
        raise RuntimeError("internal secret")

    staff.app.dependency_overrides[require_staff_identity] = crash
    try:
        with TestClient(staff.app, raise_server_exceptions=False) as client:
            response = client.get("/v1/staff/clients")
        assert response.status_code == 500
        assert response.json()["error"]["code"] == "internal_error"
        assert "internal secret" not in response.text
    finally:
        staff.app.dependency_overrides.clear()


def test_v1_login_refresh_and_legacy_session_interoperate(staff_app, monkeypatch):
    _, client, _, user = staff_app
    calls = []

    def remote(method, path, body=None, token=None):
        calls.append(path)
        if path in {"/auth/login", "/auth/refresh"}:
            return httpx.Response(200, json=dict(access_token="new-access", refresh_token="new-refresh",
                expires_in=900, refresh_token_expires_in=3600))
        if path == "/auth/logout":
            return httpx.Response(200, json={"detail": "Logged out"})
        assert path == "/me"
        return httpx.Response(200, json=user)

    monkeypatch.setattr(auth, "upstream", remote)
    response = client.post("/v1/auth/staff/login", json={"email": "doctor@example.com", "password": "secret"})
    assert response.json() == {"ok": True}
    assert "new-access" not in response.text and "new-refresh" not in response.text
    assert client.get("/auth-service/me").status_code == 200
    assert client.post("/v1/auth/staff/refresh").status_code == 200
    assert calls.count("/auth/refresh") == 1
    assert client.post("/v1/auth/staff/logout").status_code == 200
    assert client.get("/auth-service/me").status_code == 401
    assert client.get("/v1/auth/staff/me").status_code == 401


def test_multiple_client_origins_share_cors_csrf_and_secure_cookie_configuration(staff_app, monkeypatch):
    from vetdietderm_api import main
    from vetdietderm_api.settings import Settings

    settings = Settings(_env_file=None, DATABASE_URL="sqlite://",
        FRONTEND_URL="https://primary.example", API_ALLOWED_ORIGINS=["https://second.example/"],
        AUTH_COOKIE_SECURE=True, AUTH_COOKIE_SAMESITE="none")
    monkeypatch.setattr(main, "get_settings", lambda: settings)
    monkeypatch.setattr(auth, "get_settings", lambda: settings)
    with TestClient(main.create_app(), base_url="https://api.example") as client:
        response = client.options("/v1/auth/staff/login", headers={
            "Origin": "https://second.example", "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "X-Vetapp-CSRF,Content-Type"})
        assert response.status_code == 200
        assert response.headers["access-control-allow-origin"] == "https://second.example"
        assert response.headers["access-control-allow-credentials"] == "true"
        response = client.post("/v1/auth/staff/login", json={"email": "doctor@example.com", "password": "secret"},
            headers={"Origin": "https://second.example", "X-Vetapp-CSRF": "1"})
        assert response.status_code == 200
        assert "SameSite=none" in response.headers["set-cookie"] and "Secure" in response.headers["set-cookie"]
        response = client.post("/v1/auth/staff/login", json={},
            headers={"Origin": "https://untrusted.example", "X-Vetapp-CSRF": "1"})
        assert response.status_code == 403
        assert "access-control-allow-origin" not in response.headers
    with pytest.raises(ValueError):
        Settings(_env_file=None, DATABASE_URL="sqlite://", API_ALLOWED_ORIGINS=["*"])
    with pytest.raises(ValueError):
        Settings(_env_file=None, DATABASE_URL="sqlite://", AUTH_COOKIE_SAMESITE="none", AUTH_COOKIE_SECURE=False)

    def crash():
        raise RuntimeError("internal secret")

    app = main.create_app()
    app.dependency_overrides[require_staff_identity] = crash
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/v1/staff/clients", headers={"Origin": "https://second.example"})
        assert response.status_code == 500
        assert response.headers["access-control-allow-origin"] == "https://second.example"
        assert response.headers["access-control-allow-credentials"] == "true"
        assert response.json()["error"]["code"] == "internal_error"


@pytest.mark.parametrize("prefix", ["", "/v1/staff"])
def test_versioned_resource_policies_keep_catalog_and_observer_boundaries(prefix, monkeypatch):
    monkeypatch.setattr(auth, "ensure_clinic", lambda request, profile: profile)
    monkeypatch.setattr("vetdietderm_api.tenancy.rehome_personal_rows", lambda *args, **kwargs: None)
    monkeypatch.setattr(auth, "ensure_clinic_link", lambda request, user: None)
    user = {"user_id": "11111111-1111-4111-8111-111111111111",
            "organization": {"status": "active", "org_id": "org", "org_role": "viewer"}}

    def request(path):
        return Request({"type": "http", "method": "POST", "path": prefix + path,
                        "headers": [(b"x-vetapp-workspace", b"organization")]})

    with pytest.raises(auth.HTTPException) as exc:
        auth.require_clinical_access(request("/patients"), user)
    assert exc.value.status_code == 403
    auth.require_clinical_access(request("/assessments/energy-estimate"), user)
    user["organization"]["org_role"] = "member"
    with pytest.raises(auth.HTTPException) as exc:
        auth.require_clinical_access(request("/foods"), user)
    assert exc.value.status_code == 403
    user["role"] = "super_admin"
    auth.require_clinical_access(request("/foods"), user)
