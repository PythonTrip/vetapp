from __future__ import annotations

import re
import threading
import time
from collections.abc import Callable

import jwt
from jwt import PyJWK
from pydantic import ValidationError

from syndex_id.errors import SyndexIdError, TokenRejected
from syndex_id.models import AccessTokenClaims, IdTokenClaims

# Match the provider caps and its default clock skew.
ACCESS_TOKEN_MAX_SECONDS = 900
ID_TOKEN_MAX_SECONDS = 300
CLOCK_SKEW_SECONDS = 60
_SCOPE = re.compile(r"[\x21\x23-\x5b\x5d-\x7e]+(?: [\x21\x23-\x5b\x5d-\x7e]+)*")
_FetchJwks = Callable[[bool], tuple[list[dict[str, object]], int]]


class TokenVerifier:
    """Validate provider RS256 tokens with the JWKS discovery advertises.

    PyJWT is used because the standard library cannot check an RS256
    signature against a JWK. HS256 tokens are rejected before a key is used.
    """

    def __init__(self, *, issuer: str, audience: str, fetch_jwks: _FetchJwks) -> None:
        self._issuer = issuer
        self._audience = audience
        self._fetch_jwks = fetch_jwks
        self._lock = threading.Lock()
        self._keys: list[dict[str, object]] | None = None
        self._until = 0.0

    def validate_id_token(self, token: str, *, nonce: str | None = None) -> IdTokenClaims:
        claims = self._validate(token, kind="id", schema=IdTokenClaims)
        if not isinstance(claims, IdTokenClaims):
            raise TokenRejected("malformed")
        if nonce is not None and (not isinstance(nonce, str) or not nonce or len(nonce) > 1024):
            raise TokenRejected("malformed")
        if nonce is not None and claims.nonce != nonce:
            raise TokenRejected("nonce")
        if claims.auth_time is not None and claims.auth_time > claims.iat:
            raise TokenRejected("malformed")
        return claims

    def validate_access_token(self, token: str) -> AccessTokenClaims:
        claims = self._validate(token, kind="access", schema=AccessTokenClaims)
        if not isinstance(claims, AccessTokenClaims):
            raise TokenRejected("malformed")
        if claims.client_id != self._audience or claims.aud != self._audience:
            raise TokenRejected("audience")
        if claims.iss != self._issuer:
            raise TokenRejected("issuer")
        if claims.scope != "" and _SCOPE.fullmatch(claims.scope) is None:
            raise TokenRejected("malformed")
        if claims.org_id is not None and "organizations" not in claims.scopes:
            raise TokenRejected("malformed")
        if claims.system_role is not None and not {"openid", "system_role"} <= claims.scopes:
            raise TokenRejected("malformed")
        return claims

    def _validate[ModelT: (IdTokenClaims, AccessTokenClaims)](
        self,
        token: str,
        *,
        kind: str,
        schema: type[ModelT],
    ) -> ModelT:
        header = _header(token)
        if header.get("alg") != "RS256" or "crit" in header:
            raise TokenRejected("algorithm")
        expected_typ = "JWT" if kind == "id" else "at+jwt"
        if header.get("typ") != expected_typ:
            raise TokenRejected("malformed")
        kid = header.get("kid")
        if not isinstance(kid, str) or not kid or len(kid) > 256:
            raise TokenRejected("malformed")
        key = self._public_key(kid, force=False)
        if key is None:
            key = self._public_key(kid, force=True)
        if key is None:
            raise TokenRejected("signature")
        maximum = ID_TOKEN_MAX_SECONDS if kind == "id" else ACCESS_TOKEN_MAX_SECONDS
        payload = _decode(token, key, issuer=self._issuer, audience=self._audience)
        issued_at = _unix(payload.get("iat"))
        expires_at = _unix(payload.get("exp"))
        lifetime = expires_at - issued_at
        if not 0 < lifetime <= maximum:
            raise TokenRejected("lifetime")
        not_before = payload.get("nbf")
        if not_before is not None and _unix(not_before) >= expires_at:
            raise TokenRejected("malformed")
        try:
            return schema.model_validate(payload)
        except ValidationError:
            raise TokenRejected("malformed") from None

    def _public_key(self, kid: str, *, force: bool) -> object | None:
        matches: list[dict[str, object]] = []
        for item in self._keys_for(force=force):
            if item.get("kid") != kid or item.get("kty") != "RSA" or "d" in item:
                continue
            if item.get("alg") not in (None, "RS256"):
                continue
            if item.get("use") not in (None, "sig"):
                continue
            matches.append(item)
        if not matches:
            return None
        if len(matches) != 1:
            raise TokenRejected("signature")
        modulus = matches[0].get("n")
        exponent = matches[0].get("e")
        if not isinstance(modulus, str) or not isinstance(exponent, str):
            raise TokenRejected("signature")
        try:
            return PyJWK.from_dict({"kty": "RSA", "n": modulus, "e": exponent}).key
        except (jwt.PyJWTError, TypeError, ValueError):
            raise TokenRejected("signature") from None

    def _keys_for(self, *, force: bool) -> list[dict[str, object]]:
        now = time.monotonic()
        with self._lock:
            if not force and self._keys is not None and now < self._until:
                return self._keys
        try:
            keys, max_age = self._fetch_jwks(force)
        except SyndexIdError:
            raise
        except Exception:
            raise SyndexIdError("temporarily_unavailable", status_code=503) from None
        if len(keys) > 16:
            raise SyndexIdError("invalid_response", status_code=200)
        with self._lock:
            self._keys = keys
            self._until = time.monotonic() + max(0, min(max_age, 3600))
            return keys


def reject_legacy_jwt(token: str) -> None:
    """Refuse to transmit a compact JWT that is not RS256.

    Provider routes must not receive a legacy symmetric token. Opaque values
    are left unchanged for the provider to accept or reject.
    """
    if token.count(".") != 2:
        return
    try:
        header = jwt.get_unverified_header(token)
    except jwt.PyJWTError:
        raise TokenRejected("malformed") from None
    if not isinstance(header, dict) or header.get("alg") != "RS256":
        raise TokenRejected("algorithm")


def _header(token: str) -> dict[str, object]:
    if not isinstance(token, str) or not token or len(token) > 8192:
        raise TokenRejected("malformed")
    if any(char in token for char in "\r\n\x00"):
        raise TokenRejected("malformed")
    try:
        header = jwt.get_unverified_header(token)
    except jwt.PyJWTError:
        raise TokenRejected("malformed") from None
    if not isinstance(header, dict):
        raise TokenRejected("malformed")
    return header


def _decode(token: str, key: object, *, issuer: str, audience: str) -> dict[str, object]:
    try:
        payload = jwt.decode(
            token,
            key,  # type: ignore[arg-type]
            algorithms=["RS256"],
            issuer=issuer,
            audience=audience,
            leeway=CLOCK_SKEW_SECONDS,
            options={
                "strict_aud": True,
                "require": ["iss", "sub", "aud", "iat", "exp"],
            },
        )
    except jwt.ExpiredSignatureError:
        raise TokenRejected("expired") from None
    except jwt.InvalidIssuerError:
        raise TokenRejected("issuer") from None
    except jwt.InvalidAudienceError:
        raise TokenRejected("audience") from None
    except jwt.InvalidAlgorithmError:
        raise TokenRejected("algorithm") from None
    except jwt.InvalidSignatureError:
        raise TokenRejected("signature") from None
    except jwt.PyJWTError:
        raise TokenRejected("malformed") from None
    if not isinstance(payload, dict):
        raise TokenRejected("malformed")
    return payload


def _unix(value: object) -> int:
    if type(value) is not int:
        raise TokenRejected("malformed")
    return value
