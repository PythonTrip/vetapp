"""Keep existing public URLs while the builder owns authentication and execution."""
import httpx
from fastapi import Request
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.responses import JSONResponse, Response

from vetdietderm_api.api_errors import error_response
from vetdietderm_api.messaging.content import CONVERSATION_MAX_BYTES

_REQUEST_LIMIT = 1024 * 1024
_COMMAND_LIST_LIMIT = 8 * _REQUEST_LIMIT


class BuilderGateway(BaseHTTPMiddleware):
    def __init__(self, app, base_url: str, transport: httpx.AsyncBaseTransport | None = None) -> None:
        super().__init__(app)
        self.base_url = base_url.rstrip("/")
        self.transport = transport

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        path = request.url.path
        local = path.removeprefix("/v1/staff")
        webhook = path.startswith("/telegram/webhooks/")
        if not webhook and local != "/clinic-bot" and not local.startswith("/clinic-bot/"):
            return await call_next(request)

        def failure(code: int, message: str) -> Response:
            if path.startswith("/v1/"):
                return error_response(code, message)
            return JSONResponse({"detail": message}, status_code=code, headers={"Cache-Control": "no-store"})

        # Only forward recognized path segments. Never resolve arbitrary user input as a URL.
        if any(segment in (".", "..") for segment in path.split("/")) or any(c in path for c in r"\?#%"):
            return failure(404, "Route not found")
        command_path = local.rstrip("/")
        command_upload = request.method == "POST" and command_path in {
            "/clinic-bot/commands/files", "/clinic-bot/unknown-command/files",
        }
        max_body = _REQUEST_LIMIT
        if command_upload:
            max_body = CONVERSATION_MAX_BYTES + _REQUEST_LIMIT
        elif command_path in {"/clinic-bot/commands", "/clinic-bot/builder", "/clinic-bot/intake/preview"} and request.method in {"PUT", "POST"}:
            max_body = _COMMAND_LIST_LIMIT
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > max_body:
                return failure(413, "Файл больше 20 МБ" if command_upload else "Request too large")
            body.extend(chunk)
        names = ("content-type", "x-telegram-bot-api-secret-token") if webhook else (
            "content-type", "cookie", "origin", "x-vetapp-csrf", "x-vetapp-workspace", "if-match",
        )
        headers = {k: request.headers[k] for k in names if k in request.headers}
        try:
            # A per-request client prevents one staff session from inheriting another's cookies.
            async with httpx.AsyncClient(transport=self.transport, trust_env=False, timeout=httpx.Timeout(95, connect=3)) as client:
                url = httpx.URL(self.base_url + path).copy_with(query=request.scope["query_string"] or None)
                upstream = await client.request(request.method, url, headers=headers, content=bytes(body))
        except httpx.RequestError:
            return failure(503, "Bot Builder unavailable")
        response = Response(upstream.content, status_code=upstream.status_code, headers={"Cache-Control": "no-store"})
        if upstream.has_redirect_location:
            target = url.join(upstream.headers["location"])
            # Builder routes redirect to their canonical path on the same origin.
            if (target.scheme, target.netloc) == (url.scheme, url.netloc) and not target.raw_path.startswith(b"//"):
                response.headers["location"] = target.raw_path.decode("ascii")
        for name in ("content-type", "etag", "retry-after", "allow", "www-authenticate", "set-cookie"):
            for value in upstream.headers.get_list(name):
                response.headers.append(name, value)
        return response
