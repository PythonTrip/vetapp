"""Optional server request scopes and bounded OTLP/HTTP JSON delivery."""

import json
import re
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from http.client import HTTPConnection, HTTPSConnection
from queue import Full, Queue
from threading import Thread
from time import time_ns
from uuid import uuid4

from syndex_id.config import _validated_url
from syndex_id.errors import SyndexIdError

_PARENT = re.compile(r"00-(?!0{32})([a-f0-9]{32})-(?!0{16})([a-f0-9]{16})-[a-f0-9]{2}")


@dataclass(slots=True)
class Span:
    trace_id: str
    parent_id: str | None
    span_id: str = field(default_factory=lambda: uuid4().hex[:16])
    started: int = field(default_factory=time_ns)
    status: int = 0

    def traceparent(self) -> str:
        return f"00-{self.trace_id}-{self.span_id}-01"


def _attribute(key: str, value: str | int) -> dict[str, object]:
    kind = "intValue" if isinstance(value, int) else "stringValue"
    return {"key": key, "value": {kind: str(value)}}


class ServerTracing:
    """Create once per process. Invalid or absent endpoints disable tracing."""

    def __init__(self, endpoint: str | None) -> None:
        self._current: ContextVar[Span | None] = ContextVar(
            "request_span", default=None
        )
        self._queue: Queue[bytes] = Queue(maxsize=256)
        self.enabled = False
        if not endpoint or "?" in endpoint or "#" in endpoint:
            return
        try:
            self._url = _validated_url(endpoint)
            Thread(target=self._export, daemon=True, name="bff-traces").start()
        except (SyndexIdError, RuntimeError):
            return
        self.enabled = True

    @contextmanager
    def request(
        self, parents: list[str], request_id: str, *, callback: bool
    ) -> Iterator[Span]:
        parent = _PARENT.fullmatch(parents[0]) if len(parents) == 1 else None
        span = Span(parent[1], parent[2]) if parent else Span(uuid4().hex, None)
        token = self._current.set(span)
        try:
            yield span
        finally:
            self._current.reset(token)
            if self.enabled:
                self._submit(
                    span, "BFF callback" if callback else "BFF request", 2, request_id
                )

    def client_span(self) -> Span | None:
        if not self.enabled:
            return None
        parent = self._current.get()
        return (
            Span(parent.trace_id, parent.span_id) if parent else Span(uuid4().hex, None)
        )

    def finish_client(self, span: Span, request_id: str) -> None:
        self._submit(span, "Module Auth", 3, request_id)

    def _submit(self, span: Span, name: str, kind: int, request_id: str) -> None:
        attributes = []
        if re.fullmatch(r"[A-Za-z0-9._:/-]{1,128}", request_id):
            attributes.append(_attribute("request_id", request_id))
        if span.status:
            attributes.append(_attribute("http.response.status_code", span.status))
        data: dict[str, object] = {
            "traceId": span.trace_id,
            "spanId": span.span_id,
            "name": name,
            "kind": kind,
            "startTimeUnixNano": str(span.started),
            "endTimeUnixNano": str(time_ns()),
            "attributes": attributes,
        }
        if span.parent_id:
            data["parentSpanId"] = span.parent_id
        if not span.status or span.status >= (300 if kind == 3 else 400):
            data["status"] = {"code": 2}
        group = {
            "resource": {
                "attributes": [_attribute("service.name", "syndex-python-bff")]
            },
            "scopeSpans": [{"spans": [data]}],
        }
        try:
            self._queue.put_nowait(json.dumps({"resourceSpans": [group]}).encode())
        except Full:
            pass

    def _export(self) -> None:
        url = self._url
        connection = HTTPSConnection if url.scheme == "https" else HTTPConnection
        assert url.hostname
        while True:
            payload = self._queue.get()
            try:
                client = connection(url.hostname, url.port, timeout=1)
                try:
                    client.request(
                        "POST",
                        url.path or "/",
                        payload,
                        {"Content-Type": "application/json"},
                    )
                    client.getresponse().close()
                finally:
                    client.close()
            except Exception:
                # Drop failures without logging potentially sensitive transport details.
                pass
            finally:
                self._queue.task_done()
