from __future__ import annotations

import json
import re
import ssl
from base64 import b64encode
from dataclasses import dataclass
from http.client import HTTPConnection, HTTPException, HTTPSConnection
from urllib.parse import quote_plus, urlencode, urlsplit

from syndex_id.errors import SyndexIdError
from syndex_id.tracing import ServerTracing

_BODY_LIMIT = 1_048_576
_ERROR_CODE = re.compile(r"[a-z][a-z0-9_]{0,63}")


@dataclass(frozen=True)
class HttpResponse:
    status: int
    headers: dict[str, str]
    body: bytes


class ProviderHttp:
    """Small HTTPS/HTTP client. It does not follow redirects or use env proxies."""

    def __init__(
        self,
        *,
        client_id: str,
        client_secret: str | None,
        timeout: float,
        issuer: str,
        tracing: ServerTracing | None,
    ) -> None:
        self._issuer = urlsplit(issuer)
        self._tracing = tracing
        self._client_id = client_id
        self._client_secret = client_secret
        self._timeout = timeout

    def __repr__(self) -> str:
        return "ProviderHttp()"

    def send(
        self,
        method: str,
        url: str,
        *,
        fields: dict[str, str] | None,
        bearer: str | None,
        basic: bool,
    ) -> HttpResponse:
        parts = urlsplit(url)
        if (parts.scheme, parts.hostname, parts.port) != (
            self._issuer.scheme, self._issuer.hostname, self._issuer.port
        ):
            raise SyndexIdError("invalid_response", status_code=0)
        if parts.scheme not in {"https", "http"} or not parts.hostname or parts.port == 0:
            raise SyndexIdError("invalid_response", status_code=0)
        if (
            parts.username or parts.password or parts.fragment
            or (parts.query and (method != "GET" or bearer is None or basic))
        ):
            raise SyndexIdError("invalid_response", status_code=0)
        target = parts.path or "/"
        if parts.query:
            target += "?" + parts.query
        try:
            target.encode("ascii")
        except UnicodeEncodeError:
            raise SyndexIdError("invalid_response", status_code=0) from None
        body = None if fields is None else urlencode(fields).encode("ascii")
        if method == "POST" and body is None:
            body = b""
        headers = {
            "Accept": "application/json",
            "Cache-Control": "no-store",
            "User-Agent": "syndex-id",
        }
        if body is not None and fields is not None:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        if basic:
            headers["Authorization"] = "Basic " + self._basic()
        elif bearer is not None:
            headers["Authorization"] = "Bearer " + bearer
        connection = self._connect(parts.scheme, parts.hostname, parts.port)
        span = self._tracing.client_span() if self._tracing else None
        if span:
            headers["traceparent"] = span.traceparent()
        response_headers: dict[str, str] = {}
        try:
            connection.request(method, target, body=body, headers=headers)
            response = connection.getresponse()
            payload = response.read(_BODY_LIMIT + 1)
            status = response.status
            for name, value in response.getheaders():
                key = name.lower()
                if key in response_headers:
                    response_headers[key] = response_headers[key] + ", " + value
                else:
                    response_headers[key] = value
            if span:
                span.status = status
        except (HTTPException, TimeoutError, OSError, ssl.SSLError):
            raise SyndexIdError("temporarily_unavailable", status_code=503) from None
        finally:
            connection.close()
            if span and self._tracing:
                self._tracing.finish_client(span, response_headers.get("x-request-id", ""))
        if len(payload) > _BODY_LIMIT:
            raise SyndexIdError("invalid_response", status_code=status)
        return HttpResponse(status=status, headers=response_headers, body=payload)

    def _connect(self, scheme: str, host: str, port: int | None) -> HTTPConnection:
        if scheme == "https":
            return HTTPSConnection(
                host,
                port,
                timeout=self._timeout,
                context=ssl.create_default_context(),
            )
        return HTTPConnection(host, port, timeout=self._timeout)

    def _basic(self) -> str:
        if self._client_secret is None:
            raise SyndexIdError("invalid_configuration", status_code=0)
        encoded = quote_plus(self._client_id) + ":" + quote_plus(self._client_secret)
        return b64encode(encoded.encode("ascii")).decode("ascii")


def json_object(body: bytes, *, status_code: int) -> dict[str, object]:
    try:
        document = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise SyndexIdError("invalid_response", status_code=status_code) from None
    if not isinstance(document, dict):
        raise SyndexIdError("invalid_response", status_code=status_code)
    parsed: dict[str, object] = {}
    for key, value in document.items():
        if not isinstance(key, str):
            raise SyndexIdError("invalid_response", status_code=status_code)
        parsed[key] = value
    return parsed


def provider_error(body: bytes, *, status_code: int) -> SyndexIdError:
    code = "invalid_response"
    try:
        document = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        document = None
    if isinstance(document, dict):
        error = document.get("error")
        if isinstance(error, str) and _ERROR_CODE.fullmatch(error):
            code = error
    return SyndexIdError(code, status_code=status_code)
