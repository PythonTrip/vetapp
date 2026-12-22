from __future__ import annotations

import base64
import hashlib
import math
import re
import secrets
import threading
import time
from dataclasses import dataclass
from typing import Literal
from urllib.parse import parse_qs, quote, unquote, urlencode, urlsplit

from syndex_id.config import ConfidentialClientConfig, load_config
from syndex_id.errors import SyndexIdError
from syndex_id.http import ProviderHttp, json_object, provider_error
from syndex_id.models import (
    AccessTokenClaims,
    IdTokenClaims,
    Introspection,
    OrganizationMembersPage,
    OrganizationSelection,
    ProviderMetadata,
    TokenSet,
    UserInfo,
    parse_model,
)
from syndex_id.tokens import TokenVerifier, reject_legacy_jwt
from syndex_id.tracing import ServerTracing

_CONTROL = ("\r", "\n", "\x00")
_FLIGHTS: dict[tuple[str, bytes], _Flight] = {}
_FLIGHTS_LOCK = threading.Lock()


@dataclass(frozen=True, repr=False)
class AuthorizationStart:
    url: str
    state: str
    nonce: str
    code_verifier: str


@dataclass(frozen=True)
class _Endpoints:
    token: str
    revoke: str
    introspect: str
    userinfo: str
    jwks: str
    organizations: str
    switch: str
    logout: str
    logout_all_devices: str


class _Flight:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._event = threading.Event()
        self._result: TokenSet | None = None
        self._error: str | None = None
        self._status = 503

    def succeed(self, result: TokenSet) -> None:
        with self._lock:
            if self._event.is_set():
                return
            self._result = result
            self._event.set()

    def fail(self, error: str, status: int) -> None:
        with self._lock:
            if self._event.is_set():
                return
            self._error = error
            self._status = status
            self._event.set()

    def done(self) -> bool:
        return self._event.is_set()

    def wait(self, timeout: float) -> TokenSet:
        if not self._event.wait(timeout):
            raise SyndexIdError("temporarily_unavailable", status_code=503)
        with self._lock:
            error = self._error
            status = self._status
            result = self._result
        if error is not None:
            raise SyndexIdError(error, status_code=status)
        if result is None:
            raise SyndexIdError("temporarily_unavailable", status_code=503)
        return result


class SyndexIdClient:
    """Server client for the Syndex ID provider.

    Pass client_secret=None only for a registered public PKCE client.

    HTTP uses the standard library: each call is one form or JSON request.
    The client does not start a browser flow and does not take a refresh
    token from browser storage. Refresh tokens it accepts are server-held.
    """

    def __init__(
        self,
        *,
        issuer: str,
        client_id: str,
        client_secret: str | None,
        redirect_uri: str,
        timeout: float = 10.0,
        tracing: ServerTracing | None = None,
    ) -> None:
        self._config = load_config(
            issuer=issuer,
            client_id=client_id,
            client_secret=client_secret,
            redirect_uri=redirect_uri,
        )
        self._timeout = _timeout(timeout)
        self._http = ProviderHttp(
            issuer=self._config.issuer,
            tracing=tracing,
            client_id=self._config.client_id,
            client_secret=client_secret,
            timeout=self._timeout,
        )
        self._tokens = TokenVerifier(
            issuer=self._config.issuer,
            audience=self._config.client_id,
            fetch_jwks=self._fetch_jwks,
        )
        self._cache_lock = threading.Lock()
        self._cached: _Endpoints | None = None
        self._cached_until = 0.0

    def __repr__(self) -> str:
        return (
            f"SyndexIdClient(issuer={self._config.issuer!r}, "
            f"client_id={self._config.client_id!r})"
        )

    def create_authorization_request(
        self,
        *,
        scope: str,
        provider: Literal["google", "yandex", "syndex"] | None = None,
        prompt: Literal["login"] | None = None,
    ) -> AuthorizationStart:
        """Prepare a PKCE redirect. Keep the verifier, nonce and state server-side."""
        if provider not in (None, "google", "yandex", "syndex") or prompt not in (None, "login"):
            raise SyndexIdError("invalid_request", status_code=400)
        scope = _bounded(scope, 1024, "invalid_scope")
        if not re.fullmatch(r"[\x21\x23-\x5B\x5D-\x7E]+(?: [\x21\x23-\x5B\x5D-\x7E]+)*", scope):
            raise SyndexIdError("invalid_scope", status_code=400)
        state = secrets.token_urlsafe(32)
        nonce = secrets.token_urlsafe(32)
        verifier = secrets.token_urlsafe(32)
        digest = hashlib.sha256(verifier.encode()).digest()
        fields = {
            "client_id": self._config.client_id,
            "redirect_uri": self._config.redirect_uri,
            "response_type": "code",
            "scope": scope,
            "state": state,
            "nonce": nonce,
            "code_challenge": base64.urlsafe_b64encode(digest).decode().rstrip("="),
            "code_challenge_method": "S256",
        }
        if provider is not None:
            fields["provider"] = provider
        if prompt is not None:
            fields["prompt"] = prompt
        url = self._config.issuer.rstrip("/") + "/oauth/authorize?" + urlencode(fields)
        return AuthorizationStart(url, state, nonce, verifier)

    @staticmethod
    def authorization_code(query: str, *, expected_state: str) -> str | None:
        """Validate the raw callback query. Only a bound cancellation returns None."""
        try:
            fields = parse_qs(query, keep_blank_values=True, max_num_fields=64)
        except ValueError:
            raise SyndexIdError("invalid_request", status_code=400) from None
        states = fields.get("state", [])
        if (
            len(states) != 1
            or not states[0].isascii()
            or not expected_state
            or not expected_state.isascii()
            or not secrets.compare_digest(expected_state, states[0])
        ):
            raise SyndexIdError("invalid_request", status_code=400)
        if fields.get("error") == ["access_denied"] and "code" not in fields:
            return None
        codes = fields.get("code", [])
        if "error" in fields or len(codes) != 1 or not re.fullmatch(r"[a-zA-Z0-9_-]{43}", codes[0]):
            raise SyndexIdError("invalid_request", status_code=400)
        return codes[0]

    def exchange_code(self, *, code: str, code_verifier: str) -> TokenSet:
        """Exchange an authorization code and PKCE S256 verifier for tokens."""
        fields = {
            "grant_type": "authorization_code",
            "code": _sent_token(code, 2048, "invalid_grant"),
            "redirect_uri": self._config.redirect_uri,
            "code_verifier": _bounded(code_verifier, 128, "invalid_grant"),
        }
        return self._token_request(fields)

    def refresh(self, *, refresh_token: str, scope: str | None = None) -> TokenSet:
        """Refresh one server-held token.

        Overlapping refreshes of the same token in this process share one
        token request. Every waiter receives that request's success or the
        provider error. The caller that starts the request supplies `scope`.
        """
        token = _sent_token(refresh_token, 2048, "invalid_grant")
        requested = None if scope is None else _bounded(scope, 1024, "invalid_scope")
        key = (self._config.client_id, hashlib.sha256(token.encode()).digest())
        with _FLIGHTS_LOCK:
            flight = _FLIGHTS.get(key)
            if flight is None:
                flight = _Flight()
                _FLIGHTS[key] = flight
                owner = True
            else:
                owner = False
        if not owner:
            return flight.wait(self._timeout * 3)
        try:
            try:
                result = self._token_request(_refresh_fields(token, requested))
            except SyndexIdError as exc:
                flight.fail(exc.error, exc.status_code)
                raise
            except Exception:
                flight.fail("temporarily_unavailable", 503)
                raise SyndexIdError(
                    "temporarily_unavailable", status_code=503
                ) from None
            else:
                flight.succeed(result)
                return result
        finally:
            if not flight.done():
                flight.fail("temporarily_unavailable", 503)
            with _FLIGHTS_LOCK:
                if _FLIGHTS.get(key) is flight:
                    del _FLIGHTS[key]

    def validate_id_token(self, token: str, *, nonce: str | None = None) -> IdTokenClaims:
        return self._tokens.validate_id_token(token, nonce=nonce)

    def validate_access_token(self, token: str) -> AccessTokenClaims:
        return self._tokens.validate_access_token(token)

    def userinfo(self, *, access_token: str) -> UserInfo:
        document = self._bearer_json("GET", self._endpoints().userinfo, access_token)
        return parse_model(UserInfo, document, status_code=200)

    def list_organizations(self, *, access_token: str) -> OrganizationSelection:
        document = self._bearer_json(
            "GET", self._endpoints().organizations, access_token
        )
        return parse_model(OrganizationSelection, document, status_code=200)

    def list_organization_members(
        self, *, access_token: str, org_id: str, limit: int = 100,
        after: str | None = None,
    ) -> OrganizationMembersPage:
        org_id = _bounded(org_id, 128, "invalid_request")
        if org_id in {".", ".."} or "/" in org_id or "\\" in org_id:
            raise SyndexIdError("invalid_request", status_code=400)
        if type(limit) is not int or not 1 <= limit <= 200:
            raise SyndexIdError("invalid_request", status_code=400)
        params = {"limit": str(limit)}
        if after is not None:
            params["after"] = _bounded(after, 128, "invalid_request")
        endpoint = f"{self._endpoints().organizations}/{quote(org_id, safe='')}/members"
        document = self._bearer_json("GET", f"{endpoint}?{urlencode(params)}", access_token)
        return parse_model(OrganizationMembersPage, document, status_code=200)

    def switch_organization(
        self, *, access_token: str, org_id: str
    ) -> OrganizationSelection:
        document = self._bearer_json(
            "POST",
            self._endpoints().switch,
            access_token,
            fields={"org_id": _bounded(org_id, 128, "invalid_request")},
        )
        return parse_model(OrganizationSelection, document, status_code=200)

    def revoke(self, *, token: str) -> None:
        self._client_post(
            self._endpoints().revoke,
            {"token": _sent_token(token, 8192, "invalid_request")},
        )

    def introspect(self, *, token: str) -> Introspection:
        document = self._client_post(
            self._endpoints().introspect,
            {"token": _sent_token(token, 8192, "invalid_request")},
            expect_json=True,
        )
        if document is None:
            raise SyndexIdError("invalid_response", status_code=200)
        return parse_model(Introspection, document, status_code=200)

    def logout(self, *, access_token: str) -> None:
        self._bearer_empty(self._endpoints().logout, access_token)

    def logout_all_devices(self, *, access_token: str) -> None:
        self._bearer_empty(self._endpoints().logout_all_devices, access_token)

    def _token_request(self, fields: dict[str, str]) -> TokenSet:
        document = self._client_post(self._endpoints().token, fields, expect_json=True)
        if document is None:
            raise SyndexIdError("invalid_response", status_code=200)
        return parse_model(TokenSet, document, status_code=200)

    def _client_post(
        self,
        url: str,
        fields: dict[str, str],
        *,
        expect_json: bool = False,
    ) -> dict[str, object] | None:
        basic = self._config.client_secret is not None
        if not basic:
            fields = {**fields, "client_id": self._config.client_id}
        response = self._http.send(
            "POST", url, fields=fields, bearer=None, basic=basic
        )
        if response.status != 200:
            raise provider_error(response.body, status_code=response.status)
        if not expect_json:
            return None
        return json_object(response.body, status_code=response.status)

    def _bearer_json(
        self,
        method: str,
        url: str,
        access_token: str,
        *,
        fields: dict[str, str] | None = None,
    ) -> dict[str, object]:
        response = self._http.send(
            method,
            url,
            fields=fields,
            bearer=_sent_token(access_token, 8192, "invalid_token"),
            basic=False,
        )
        if response.status != 200:
            raise provider_error(response.body, status_code=response.status)
        return json_object(response.body, status_code=response.status)

    def _bearer_empty(self, url: str, access_token: str) -> None:
        response = self._http.send(
            "POST",
            url,
            fields=None,
            bearer=_sent_token(access_token, 8192, "invalid_token"),
            basic=False,
        )
        if response.status != 204:
            raise provider_error(response.body, status_code=response.status)

    def _endpoints(self) -> _Endpoints:
        now = time.monotonic()
        with self._cache_lock:
            if self._cached is not None and now < self._cached_until:
                return self._cached
        response = self._http.send(
            "GET",
            self._config.issuer.rstrip("/") + "/.well-known/openid-configuration",
            fields=None,
            bearer=None,
            basic=False,
        )
        if response.status != 200:
            raise provider_error(response.body, status_code=response.status)
        metadata = parse_model(
            ProviderMetadata,
            json_object(response.body, status_code=response.status),
            status_code=response.status,
        )
        endpoints = _resolve(self._config, metadata)
        with self._cache_lock:
            self._cached = endpoints
            self._cached_until = time.monotonic() + 300
            return endpoints

    def _fetch_jwks(self, _force: bool) -> tuple[list[dict[str, object]], int]:
        response = self._http.send(
            "GET", self._endpoints().jwks, fields=None, bearer=None, basic=False
        )
        if response.status != 200:
            raise provider_error(response.body, status_code=response.status)
        document = json_object(response.body, status_code=response.status)
        keys = document.get("keys")
        if not isinstance(keys, list):
            raise SyndexIdError("invalid_response", status_code=response.status)
        parsed: list[dict[str, object]] = []
        for item in keys:
            if not isinstance(item, dict):
                continue
            normalized: dict[str, object] = {}
            for key, value in item.items():
                if isinstance(key, str):
                    normalized[key] = value
            parsed.append(normalized)
        return parsed, _max_age(response.headers.get("cache-control"))


def _resolve(config: ConfidentialClientConfig, metadata: ProviderMetadata) -> _Endpoints:
    issuer = config.issuer
    if metadata.issuer != issuer:
        raise SyndexIdError("invalid_response", status_code=200)
    if "RS256" not in metadata.id_token_signing_alg_values_supported:
        raise SyndexIdError("invalid_response", status_code=200)
    if "S256" not in metadata.code_challenge_methods_supported:
        raise SyndexIdError("invalid_response", status_code=200)
    if not {"authorization_code", "refresh_token"} <= set(metadata.grant_types_supported):
        raise SyndexIdError("invalid_response", status_code=200)
    token = _endpoint(metadata.token_endpoint, issuer=issuer, suffix="/oauth/token")
    base = token[: -len("/oauth/token")]
    return _Endpoints(
        token=token,
        revoke=_endpoint(metadata.revocation_endpoint, issuer=issuer, suffix="/oauth/revoke"),
        introspect=_endpoint(
            metadata.introspection_endpoint,
            issuer=issuer,
            suffix="/oauth/introspect",
        ),
        userinfo=_endpoint(metadata.userinfo_endpoint, issuer=issuer, suffix="/userinfo"),
        jwks=_same_origin(metadata.jwks_uri, issuer=issuer),
        organizations=_endpoint(
            base + "/oauth/organizations",
            issuer=issuer,
            suffix="/oauth/organizations",
        ),
        switch=_endpoint(
            base + "/oauth/organizations/switch",
            issuer=issuer,
            suffix="/oauth/organizations/switch",
        ),
        logout=_endpoint(base + "/oauth/logout", issuer=issuer, suffix="/oauth/logout"),
        logout_all_devices=_endpoint(
            base + "/oauth/logout/all-devices",
            issuer=issuer,
            suffix="/oauth/logout/all-devices",
        ),
    )


def _endpoint(url: str, *, issuer: str, suffix: str) -> str:
    checked = _same_origin(url, issuer=issuer)
    if not urlsplit(checked).path.endswith(suffix):
        raise SyndexIdError("invalid_response", status_code=200)
    return checked


def _same_origin(url: str, *, issuer: str) -> str:
    parts = urlsplit(url)
    origin = urlsplit(issuer)
    if (
        parts.scheme not in {"https", "http"}
        or parts.scheme != origin.scheme
        or parts.netloc.lower() != origin.netloc.lower()
        or parts.username
        or parts.password
        or parts.query
        or parts.fragment
        or not parts.path.startswith("/")
        or ".." in unquote(parts.path).split("/")
    ):
        raise SyndexIdError("invalid_response", status_code=200)
    return url


def _refresh_fields(refresh_token: str, scope: str | None) -> dict[str, str]:
    fields = {"grant_type": "refresh_token", "refresh_token": refresh_token}
    if scope is not None:
        fields["scope"] = scope
    return fields


def _sent_token(value: object, limit: int, error: str) -> str:
    token = _bounded(value, limit, error)
    reject_legacy_jwt(token)
    return token


def _bounded(value: object, limit: int, error: str) -> str:
    if not isinstance(value, str) or not value or len(value) > limit:
        raise SyndexIdError(error, status_code=400 if error != "invalid_token" else 401)
    if any(char in value for char in _CONTROL):
        raise SyndexIdError(error, status_code=400 if error != "invalid_token" else 401)
    return value


def _timeout(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise SyndexIdError("invalid_configuration", status_code=0)
    if not math.isfinite(value) or not 0 < value <= 120:
        raise SyndexIdError("invalid_configuration", status_code=0)
    return float(value)


def _max_age(header: str | None) -> int:
    if not header:
        return 300
    for part in header.split(","):
        name, separator, raw = part.strip().partition("=")
        if separator and name.lower() == "max-age" and raw.strip().isdigit():
            return min(int(raw.strip()), 3600)
    return 300
