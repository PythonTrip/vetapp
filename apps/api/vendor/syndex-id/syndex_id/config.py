from __future__ import annotations

import re
from urllib.parse import SplitResult, urlsplit

from pydantic import BaseModel, ConfigDict, Field, SecretStr

from syndex_id.errors import SyndexIdError

_CLIENT_ID = re.compile(r"sid_[A-Za-z0-9_-]{32}")
_LOOPBACK_AUTHORITY = re.compile(
    r"(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?", re.I | re.ASCII
)
_CONTROL = ("\r", "\n", "\x00")


class ConfidentialClientConfig(BaseModel):
    """Client settings. An explicit None selects a public PKCE client."""

    model_config = ConfigDict(extra="forbid", frozen=True, hide_input_in_errors=True)

    issuer: str
    client_id: str
    client_secret: SecretStr | None = Field(repr=False)
    redirect_uri: str

    def __repr__(self) -> str:
        return (
            "ConfidentialClientConfig("
            f"issuer={self.issuer!r}, client_id={self.client_id!r}, "
            f"redirect_uri={self.redirect_uri!r})"
        )


def _text(value: object, *, limit: int) -> str:
    if not isinstance(value, str) or not value or len(value) > limit:
        raise SyndexIdError("invalid_configuration", status_code=0)
    if any(char in value for char in _CONTROL):
        raise SyndexIdError("invalid_configuration", status_code=0)
    return value


def _validated_url(value: str) -> SplitResult:
    if any(char.isspace() or ord(char) < 32 for char in value):
        raise SyndexIdError("invalid_configuration", status_code=0)
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError:
        raise SyndexIdError("invalid_configuration", status_code=0) from None
    local_http = parts.scheme == "http" and _LOOPBACK_AUTHORITY.fullmatch(parts.netloc)
    if (
        (parts.scheme != "https" and not local_http)
        or not parts.hostname
        or parts.username is not None
        or port == 0
        or parts.fragment
    ):
        raise SyndexIdError("invalid_configuration", status_code=0)
    return parts


def load_config(
    *,
    issuer: str,
    client_id: str,
    client_secret: str | None,
    redirect_uri: str,
) -> ConfidentialClientConfig:
    issuer = _text(issuer, limit=2048)
    client_id = _text(client_id, limit=64)
    if client_secret is not None:
        client_secret = _text(client_secret, limit=256)
    redirect_uri = _text(redirect_uri, limit=2048)
    if _CLIENT_ID.fullmatch(client_id) is None:
        raise SyndexIdError("invalid_configuration", status_code=0)
    issuer_parts = _validated_url(issuer)
    _validated_url(redirect_uri)
    if issuer_parts.query or ".." in issuer_parts.path.split("/"):
        raise SyndexIdError("invalid_configuration", status_code=0)
    return ConfidentialClientConfig.model_construct(
        issuer=issuer,
        client_id=client_id,
        client_secret=SecretStr(client_secret) if client_secret is not None else None,
        redirect_uri=redirect_uri,
    )
