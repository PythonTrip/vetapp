"""Confidential Syndex ID client for staff. Only opaque keys leave the BFF."""

import re
import secrets
import time
from base64 import urlsafe_b64encode
from collections.abc import Callable
from functools import lru_cache
from hashlib import sha256
from urllib.parse import urlencode
from uuid import UUID

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse
from loguru import logger
from sqlalchemy import delete
from syndex_id import SyndexIdClient, SyndexIdError, TokenRejected, TokenSet

from vetdietderm_api.auth_models import OidcLogin, OidcSession
from vetdietderm_api.auth_sessions import COOKIE
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.settings import get_settings

FLOW = "vetapp_oidc"
STATE_PATTERN = re.compile(r"[A-Za-z0-9_-]{43}")
LOGIN_TTL = 600
ROSTER_SCOPE = "organization_members"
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
    if roster_enabled():
        namespace += "\0organization_members"
    if cfg.BFF_LOCAL_MIGRATION:
        namespace += "\0" + cfg.BFF_LOCAL_MIGRATION.namespace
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


def recovery_url() -> str:
    cfg = get_settings()
    return cfg.OIDC_ISSUER.rstrip("/") + "/oauth/recover?" + urlencode({"client_id": cfg.OIDC_CLIENT_ID})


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
        expires=time.time() + LOGIN_TTL,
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
            "recovery": recovery_url(),
        }, headers=HEADERS)
    else:
        response = RedirectResponse(issuer + "/oauth/authorize?" + urlencode(fields), 303, headers=HEADERS)
    cookie(response, f"{FLOW}_{fields['state']}", key, LOGIN_TTL)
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
    states = query.getlist("state")
    if len(states) != 1 or not STATE_PATTERN.fullmatch(states[0]):
        logger.info("OIDC callback rejected: invalid state")
        return failure
    flow_cookie = f"{FLOW}_{states[0]}"
    key = request.cookies.get(flow_cookie)
    if not key:
        logger.info("OIDC callback rejected: browser transaction cookie missing")
        return failure
    with get_session_factory()() as db:
        flow = db.get(OidcLogin, digest(key), with_for_update=True)
        if (
            not flow
            or flow.expires <= time.time()
            or not secrets.compare_digest(flow.state, states[0])
        ):
            logger.info("OIDC callback rejected: invalid or expired browser transaction")
            return failure
        verifier, nonce = flow.verifier, flow.nonce
        db.delete(flow)
        db.commit()
        failure.delete_cookie(flow_cookie)
        if "error" in query or len(query.getlist("code")) != 1 or not query["code"]:
            logger.info("OIDC callback rejected: authorization did not return a code")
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
            logger.info("OIDC callback rejected: token exchange or identity validation failed")
            return failure
        db.execute(delete(OidcSession).where(OidcSession.expires <= time.time()))
        if request.cookies.get(COOKIE):
            db.execute(delete(OidcSession).where(OidcSession.key_hash == digest(request.cookies[COOKIE])))
        db.add(row)
        ttl = int(row.expires - time.time())
        db.commit()
    response = RedirectResponse(home, 303, headers=HEADERS)
    response.delete_cookie(flow_cookie)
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


def roster_enabled() -> bool:
    return ROSTER_SCOPE in get_settings().BFF_SCOPES.split()


def provider_clinic_id(clinic_id: str) -> str:
    cfg = get_settings()
    binding = cfg.BFF_LOCAL_CLINIC
    if binding:
        if clinic_id == str(binding.clinic_id):
            return str(binding.local_org)
        if clinic_id == str(binding.local_org):
            raise HTTPException(403, "Используйте идентификатор клиники VetApp")
    migration = cfg.BFF_LOCAL_MIGRATION
    if migration:
        clinic = UUID(clinic_id)
        if clinic in migration.local_organizations:
            raise HTTPException(403, "Используйте идентификатор клиники VetApp")
        return str(migration.organizations.get(clinic, clinic))
    return clinic_id


def vetapp_id(value: str, *, organization: bool = False) -> str:
    cfg = get_settings()
    identifier = UUID(value)
    migration = cfg.BFF_LOCAL_MIGRATION
    if migration:
        forward = migration.organizations if organization else migration.users
        reverse = migration.local_organizations if organization else migration.local_users
        if identifier in forward:
            raise HTTPException(403, "Конфликт идентификаторов Shared и Local")
        identifier = reverse.get(identifier, identifier)
    binding = cfg.BFF_LOCAL_CLINIC
    if organization and binding:
        # Apply the legacy binding to the original provider ID.
        if UUID(value) == binding.clinic_id:
            raise HTTPException(403, "Конфликт идентификаторов клиники")
        if UUID(value) == binding.local_org:
            identifier = binding.clinic_id
    return str(identifier)


def legacy_staff_id(subject: str, email: str, provider_org: str) -> str | None:
    binding = get_settings().BFF_LOCAL_CLINIC
    if binding and provider_org == str(binding.local_org):
        if subject == str(binding.staff_id):
            raise HTTPException(403, "Конфликт идентификаторов сотрудника")
        if subject == str(binding.local_owner):
            if email.casefold() != binding.email.casefold():
                raise HTTPException(403, "Проверьте почту владельца клиники")
            return str(binding.staff_id)
    return None


def read_roster(access_token: str, clinic_id: str) -> list[dict]:
    """Read the full current roster, using only the provider's membership authority."""
    provider_org = provider_clinic_id(clinic_id)
    if vetapp_id(provider_org, organization=True) != clinic_id:
        raise HTTPException(403, "Клиника недоступна")
    members: dict[str, dict] = {}
    cursors: set[str] = set()
    after = None
    while True:
        page = client().list_organization_members(access_token=access_token, org_id=provider_org, after=after)
        for member in page.members:
            subject = str(UUID(member.user_id))
            user_id = legacy_staff_id(subject, member.email, provider_org) or vetapp_id(subject)
            if user_id in members:
                raise HTTPException(502, "Syndex ID вернул повторяющегося сотрудника")
            members[user_id] = dict(member.model_dump(), user_id=user_id, status="active", account_status="active")
        after = page.next_after
        if after is None:
            return list(members.values())
        if not page.members or after in cursors:
            raise HTTPException(502, "Некорректные страницы списка сотрудников Syndex ID")
        cursors.add(after)


def with_access[T](
    request: Request, operation: Callable[[OidcSession], T], *, force: bool = False, logout: bool = False,
) -> T:
    if not request.cookies.get(COOKIE):
        raise HTTPException(401, "Войдите через Syndex ID")
    key = digest(request.cookies[COOKIE])
    try:
        row = session(key)
        rotated = force or row.access_expires <= time.time()
        if rotated:
            row = session(key, replace=row.access_token)
        while True:
            try:
                return operation(row)
            except SyndexIdError as exc:
                if rotated or exc.status_code != 401 or isinstance(exc, TokenRejected):
                    raise
                row = session(key, replace=row.access_token)
                rotated = True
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


def organization_members(request: Request, clinic_id: str) -> list[dict]:
    return with_access(request, lambda row: read_roster(row.access_token, clinic_id))


def profile(request: Request, *, force=False, org_id=None, logout=False, check_identity=False):
    if get_settings().BFF_SCOPES == "openid" and not (logout or check_identity):
        raise HTTPException(401, "Требуется доступ к почте и организациям")

    def load(row):
        if logout:
            return client().logout(access_token=row.access_token)
        info = identity(row)
        if check_identity:
            return
        if org_id:
            selection = client().switch_organization(access_token=row.access_token, org_id=provider_clinic_id(org_id))
        else:
            selection = client().list_organizations(access_token=row.access_token)
        memberships = {}
        for m in selection.memberships:
            if m.org_role in {"owner", "admin", "member", "viewer"}:
                provider_id = str(UUID(m.org_id))
                memberships[provider_id] = dict(
                    org_id=vetapp_id(provider_id, organization=True), name=m.name, org_role=m.org_role, status="active"
                )
        selected = selection.selected_organization_id
        org = memberships.get(selected)
        if org_id and (not org or org["org_id"] != org_id):
            raise HTTPException(403, "Клиника недоступна")
        legacy_id = legacy_staff_id(row.subject, info.email, selected) if org else None
        binding = get_settings().BFF_LOCAL_CLINIC
        role = "super_admin" if legacy_id and binding.super_admin and org["org_role"] == "owner" else "user"
        return dict(
            user_id=legacy_id or vetapp_id(row.subject),
            display_name=info.name,
            email=info.email,
            email_verified=True,
            account_status="active",
            role=role,
            organization=org,
            memberships=list(memberships.values()),
            oidc=True,
        )

    return with_access(request, load, force=force, logout=logout)
