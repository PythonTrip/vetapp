"""Opaque staff session storage and serialized token rotation."""

import base64
import hashlib
import json
import secrets
import time
from collections.abc import Callable
from contextlib import contextmanager
from typing import Protocol

import httpx
from fastapi import HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from vetdietderm_api.auth_client import checked
from vetdietderm_api.auth_models import BrowserSession

COOKIE = "vetapp_session"


class AuthTransport(Protocol):
    def __call__(self, method: str, path: str, body=None, token: str | None = None) -> httpx.Response: ...


def store_pair(row: BrowserSession, pair: dict) -> None:
    row.access_token = pair["access_token"]
    row.refresh_token = pair["refresh_token"]
    row.access_expires = time.time() + pair["expires_in"]
    row.expires = time.time() + pair["refresh_token_expires_in"]


def session_hash(request: Request) -> str:
    key = request.cookies.get(COOKIE)
    if not key:
        raise HTTPException(401, "Войдите в аккаунт")
    return hashlib.sha256(key.encode()).hexdigest()


def _session_row(db: Session, request: Request) -> BrowserSession:
    row = db.scalar(select(BrowserSession).where(
        BrowserSession.key_hash == session_hash(request)).with_for_update())
    if row is None or row.expires <= time.time():
        raise HTTPException(401, "Сессия истекла. Войдите снова")
    return row


def _tenant_claim(token: str) -> str | None:
    """The clinic named by the current access token.

    Unverified on purpose: it is only sent back as a request, and module-auth
    checks the membership before it selects that clinic.
    """
    try:
        payload = token.split(".")[1]
        tenant = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4))).get("tenant_id")
    except (AttributeError, IndexError, ValueError):
        return None
    return tenant if isinstance(tenant, str) and tenant else None


def _refresh(db: Session, row: BrowserSession, upstream: AuthTransport,
             organization_id: str | None = None) -> None:
    # module-auth does not remember the selected clinic: with several memberships a
    # plain refresh is tenant-neutral, so every rotation names the clinic again.
    clinic = organization_id or _tenant_claim(row.access_token)
    body = {"refresh_token": row.refresh_token}
    try:
        result = upstream("POST", "/auth/refresh", {**body, "organization_id": clinic} if clinic else body)
        if clinic and result.status_code in {404, 422}:
            # Membership gone (404), or an older provider without the field (422).
            # Both are refused before the refresh token is consumed.
            result = upstream("POST", "/auth/refresh", body)
    except HTTPException:
        # Timeout may have consumed the one-time token: never reuse it.
        db.delete(row)
        db.commit()
        raise
    if result.status_code == 401 or result.status_code >= 500:
        db.delete(row)
        db.commit()
        checked(result)
    store_pair(row, checked(result))


def _drop_session(open_session: Callable[[], Session], request: Request) -> None:
    with open_session() as db:
        row = db.scalar(select(BrowserSession).where(
            BrowserSession.key_hash == session_hash(request)).with_for_update())
        if row is not None:
            db.delete(row)
            db.commit()


@contextmanager
def _not_yet_applied():
    """Mark a failure that left the protected request unsent, or answered only with 401."""
    try:
        yield
    except Exception as exc:
        exc.request_not_applied = True
        raise


def authenticated_call(
    request: Request,
    method: str,
    path: str,
    body,
    force_refresh: bool,
    *,
    open_session: Callable[[], Session],
    upstream: AuthTransport,
    organization_id: str | None = None,
):
    # The row lock only covers token rotation. A fresh access token is copied
    # out and the connection is returned before the protected call, so parallel
    # product reads do not hold pool connections for the duration of /me.
    with _not_yet_applied(), open_session() as db:
        row = _session_row(db, request)
        refreshed = bool(organization_id) or force_refresh or row.access_expires <= time.time() + 30
        if refreshed:
            _refresh(db, row, upstream, organization_id)
        token = row.access_token
        db.commit()
    result = upstream(method, path, body, token)
    if result.status_code == 401 and not refreshed:
        with _not_yet_applied(), open_session() as db:
            row = _session_row(db, request)
            _refresh(db, row, upstream)
            token = row.access_token
            db.commit()
        result = upstream(method, path, body, token)
    if result.status_code == 401:
        _drop_session(open_session, request)
    return checked(result)


def start(request: Request, pair: dict, open_session: Callable[[], Session]) -> str:
    key = secrets.token_urlsafe(32)
    with open_session() as db:
        old = request.cookies.get(COOKIE)
        if old:
            previous = db.scalar(select(BrowserSession).where(
                BrowserSession.key_hash == hashlib.sha256(old.encode()).hexdigest()).with_for_update())
            if previous:
                db.delete(previous)
        row = BrowserSession(key_hash=hashlib.sha256(key.encode()).hexdigest())
        store_pair(row, pair)
        db.add(row)
        db.commit()
    return key


def end(request: Request, open_session: Callable[[], Session], upstream: AuthTransport) -> None:
    with open_session() as db:
        row = db.scalar(select(BrowserSession).where(
            BrowserSession.key_hash == session_hash(request)).with_for_update())
        if row:
            try:
                upstream("POST", "/auth/logout", {"refresh_token": row.refresh_token})
            except HTTPException:
                pass
            db.delete(row)
            db.commit()
