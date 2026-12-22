"""Confidential Syndex ID client for staff. Only opaque keys leave the BFF."""

import secrets
import time
from base64 import urlsafe_b64encode
from functools import lru_cache
from hashlib import sha256
from urllib.parse import urlencode
from uuid import UUID

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy import delete
from syndex_id import SyndexIdClient, SyndexIdError, TokenRejected, TokenSet

from vetdietderm_api.auth_models import OidcLogin, OidcSession
from vetdietderm_api.auth_sessions import COOKIE
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.settings import get_settings

FLOW = "vetapp_oidc"
REQUIRED = {"openid", "email", "organizations"}
HEADERS = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}


def enabled() -> bool:
    return bool(getattr(get_settings(), "OIDC_CLIENT_ID", ""))


def callback_url() -> str:
    return get_settings().FRONTEND_URL.rstrip("/") + "/api/auth-service/oidc/callback"


def digest(key: str) -> str:
    cfg = get_settings()
    namespace = f"{cfg.OIDC_ISSUER}\0{cfg.OIDC_CLIENT_ID}"
    if cfg.BFF_SCOPES == "openid":
        namespace += "\0openid"
    return sha256(f"{namespace}\0{key}".encode()).hexdigest()


@lru_cache
def client() -> SyndexIdClient:
    cfg = get_settings()
    return SyndexIdClient(
        issuer=cfg.OIDC_ISSUER,
        client_id=cfg.OIDC_CLIENT_ID,
        client_secret=cfg.OIDC_CLIENT_SECRET,
        redirect_uri=callback_url(),
    )


def cookie(response, name, key, ttl):
    secure = get_settings().AUTH_COOKIE_SECURE or callback_url().startswith("https://")
    response.set_cookie(name, key, max_age=ttl, httponly=True, secure=secure, samesite="lax")


def start():
    return begin_login(embedded=False)


def begin_login(*, embedded: bool):
    if not enabled():
        raise HTTPException(404)
    client()  # Validate configuration before redirecting the browser.
    cfg = get_settings()
    key = secrets.token_urlsafe(32)
    flow = OidcLogin(
        key_hash=digest(key),
        state=secrets.token_urlsafe(32),
        verifier=secrets.token_urlsafe(32),
        nonce=secrets.token_urlsafe(32),
        expires=time.time() + 600,
    )
    fields = dict(
        client_id=cfg.OIDC_CLIENT_ID,
        redirect_uri=callback_url(),
        response_type="code",
        scope=cfg.BFF_SCOPES,
        state=flow.state,
        nonce=flow.nonce,
        code_challenge_method="S256",
        code_challenge=urlsafe_b64encode(sha256(flow.verifier.encode()).digest()).decode().rstrip("="),
    )
    with get_session_factory()() as db:
        db.execute(delete(OidcLogin).where(OidcLogin.expires <= time.time()))
        db.add(flow)
        db.commit()
    issuer = cfg.OIDC_ISSUER.rstrip("/")
    if embedded:
        response = JSONResponse({
            "action": issuer + "/oauth/embedded",
            "fields": fields,
            "recovery": issuer + "/oauth/recover?" + urlencode({"client_id": cfg.OIDC_CLIENT_ID}),
        }, headers=HEADERS)
    else:
        response = RedirectResponse(issuer + "/oauth/authorize?" + urlencode(fields), 303, headers=HEADERS)
    cookie(response, FLOW, key, 600)
    return response


def store(row: OidcSession, tokens: TokenSet):
    access = client().validate_access_token(tokens.access_token)
    requested = get_settings().BFF_SCOPES.split()
    scopes = access.scopes.intersection(tokens.scope.split(), requested)
    if access.sub != row.subject or not REQUIRED.intersection(requested) <= scopes:
        raise TokenRejected("grant")
    row.access_token = tokens.access_token
    row.access_expires = access.exp
    row.refresh_token = tokens.refresh_token if "offline_access" in scopes else None
    if not row.refresh_token:
        row.expires = min(row.expires, access.exp)


def identity(row: OidcSession):
    info = client().userinfo(access_token=row.access_token)
    if info.sub != row.subject:
        raise TokenRejected("subject")
    if get_settings().BFF_SCOPES != "openid" and (not info.email or not info.email_verified):
        raise TokenRejected("identity")
    return info


def callback(request: Request):
    if not enabled():
        raise HTTPException(404)
    query = request.query_params
    home = get_settings().FRONTEND_URL.rstrip("/") + "/"
    failure = RedirectResponse(home + "?login=failed", 303, headers=HEADERS)
    key_hash = digest(request.cookies.get(FLOW, ""))
    with get_session_factory()() as db:
        flow = db.get(OidcLogin, key_hash, with_for_update=True)
        if (
            not flow
            or flow.expires <= time.time()
            or len(query.getlist("state")) != 1
            or not secrets.compare_digest(flow.state.encode(), query["state"].encode())
        ):
            return failure
        verifier, nonce = flow.verifier, flow.nonce
        db.delete(flow)
        db.commit()
        failure.delete_cookie(FLOW)
        if "error" in query or len(query.getlist("code")) != 1 or not query["code"]:
            return failure
        key = secrets.token_urlsafe(32)
        try:
            tokens = client().exchange_code(code=query["code"], code_verifier=verifier)
            claims = client().validate_id_token(tokens.id_token or "", nonce=nonce)
            row = OidcSession(
                key_hash=digest(key), subject=str(UUID(claims.sub)), expires=time.time() + 30 * 86400
            )
            store(row, tokens)
            identity(row)
        except (SyndexIdError, ValueError):
            return failure
        db.execute(delete(OidcSession).where(OidcSession.expires <= time.time()))
        if request.cookies.get(COOKIE):
            db.execute(delete(OidcSession).where(OidcSession.key_hash == digest(request.cookies[COOKIE])))
        db.add(row)
        ttl = int(row.expires - time.time())
        db.commit()
    response = RedirectResponse(home, 303, headers=HEADERS)
    response.delete_cookie(FLOW)
    cookie(response, COOKIE, key, ttl)
    return response


def session(key: str, *, replace: str | None = None) -> OidcSession:
    """Serialize rotation only. Other requests can use the replacement immediately."""
    with get_session_factory()() as db:
        row = db.get(OidcSession, key, with_for_update=replace is not None)
        if not row or row.expires <= time.time():
            raise HTTPException(401, "Войдите через Syndex ID")
        if replace is not None and row.access_token == replace:
            try:
                if not row.refresh_token:
                    raise TokenRejected("expired")
                store(row, client().refresh(refresh_token=row.refresh_token))
            except SyndexIdError:
                # Never retry an ambiguous exchange with the spent refresh token.
                db.delete(row)
                db.commit()
                raise HTTPException(401, "Войдите снова") from None
            db.commit()
        return row


def discard(key: str):
    with get_session_factory()() as db:
        db.execute(delete(OidcSession).where(OidcSession.key_hash == key))
        db.commit()


def profile(request: Request, *, force=False, org_id=None, logout=False, check_identity=False):
    if not request.cookies.get(COOKIE):
        raise HTTPException(401, "Войдите через Syndex ID")
    key = digest(request.cookies[COOKIE])
    limited = get_settings().BFF_SCOPES == "openid"
    binding = get_settings().BFF_LOCAL_CLINIC
    provider_org = org_id
    if binding and org_id == str(binding.clinic_id):
        provider_org = str(binding.local_org)
    if limited and not (logout or check_identity):
        raise HTTPException(401, "Требуется доступ к почте и организациям")
    try:
        row = session(key)
        rotated = force or row.access_expires <= time.time()
        if rotated:
            row = session(key, replace=row.access_token)
        while True:
            try:
                if logout:
                    client().logout(access_token=row.access_token)
                    return
                info = identity(row)
                if check_identity:
                    return
                if org_id:
                    selection = client().switch_organization(access_token=row.access_token, org_id=provider_org)
                else:
                    selection = client().list_organizations(access_token=row.access_token)
                break
            except SyndexIdError as exc:
                if rotated or exc.status_code != 401 or isinstance(exc, TokenRejected):
                    raise
                row = session(key, replace=row.access_token)
                rotated = True
        memberships = [
            dict(org_id=str(UUID(m.org_id)), name=m.name, org_role=m.org_role, status="active")
            for m in selection.memberships
            if m.org_role in {"owner", "admin", "member", "viewer"}
        ]
        org = next((m for m in memberships if m["org_id"] == selection.selected_organization_id), None)
        staff_id, role = row.subject, "user"
        if binding:
            # Resolve the live provider membership before translating any identifiers.
            for membership in memberships:
                if membership["org_id"] == str(binding.clinic_id):
                    raise HTTPException(403, "Конфликт идентификаторов клиники")
                if membership["org_id"] == str(binding.local_org):
                    membership["org_id"] = str(binding.clinic_id)
                    if org is membership and row.subject == str(binding.local_owner):
                        if info.email.casefold() != binding.email.casefold():
                            raise HTTPException(403, "Проверьте почту владельца клиники")
                        staff_id = str(binding.staff_id)
                        if binding.super_admin and org["org_role"] == "owner":
                            role = "super_admin"
        if org_id and (not org or org["org_id"] != org_id):
            raise HTTPException(403, "Клиника недоступна")
        return dict(
            user_id=staff_id,
            display_name=info.name,
            email=info.email,
            email_verified=True,
            account_status="active",
            role=role,
            organization=org,
            memberships=memberships,
            oidc=True,
        )
    except ValueError:
        raise HTTPException(502, "Некорректный ответ Syndex ID") from None
    except SyndexIdError as exc:
        if exc.status_code == 401:
            if not logout:
                discard(key)
            raise HTTPException(401, "Войдите снова") from None
        if exc.status_code in (403, 404):
            raise HTTPException(403, "Клиника недоступна") from None
        raise HTTPException(503, "Syndex ID недоступен") from None
    finally:
        if logout:
            discard(key)
