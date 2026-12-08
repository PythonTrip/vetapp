"""The v1 error contract. Legacy clients retain FastAPI's original errors."""

from typing import Any

from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler, request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, PlainTextResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException

from vetdietderm_api.owners.bot_crypto import scrub_secrets
from vetdietderm_api.owners.command_replies import UNRENDERABLE_REPLY


class ApiError(BaseModel):
    code: str
    message: str
    details: Any = None


class ErrorResponse(BaseModel):
    error: ApiError


ERROR_CODES = {
    400: "bad_request", 401: "unauthenticated", 403: "forbidden", 404: "not_found",
    405: "method_not_allowed", 409: "conflict", 413: "payload_too_large",
    422: "validation_error", 429: "rate_limited", 500: "internal_error",
    502: "bad_gateway", 503: "service_unavailable", 504: "gateway_timeout",
}
ERROR_RESPONSES = {
    status: {"model": ErrorResponse, "description": code.replace("_", " ")}
    for status, code in ERROR_CODES.items()
}


def is_v1(request: Request) -> bool:
    return request.url.path == "/v1" or request.url.path.startswith("/v1/")


def hides_credentials(path: str) -> bool:
    # Clinic bot tokens must not be echoed or cached.
    path = path.removeprefix("/v1/staff")
    return path == "/clinic-bot" or path.startswith(("/clinic-bot/", "/telegram/webhooks/"))


def error_response(status: int, message: str, details: Any = None, headers=None):
    return JSONResponse(
        status_code=status,
        content=ErrorResponse(error=ApiError(
            code={412: "precondition_failed", 428: "precondition_required"}.get(status) or ERROR_CODES.get(status, "http_error"), message=message, details=details,
        )).model_dump(mode="json"),
        headers={**(headers or {}), "Cache-Control": "no-store"},
    )


def install_error_handlers(app: FastAPI, allowed_origins: list[str]) -> None:
    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        secret_path = hides_credentials(request.url.path)
        if secret_path:
            detail = scrub_secrets(exc.detail, ()) if isinstance(exc.detail, str) else "Request failed"
            exc = HTTPException(exc.status_code, detail, headers=exc.headers)
        if not is_v1(request):
            response = await http_exception_handler(request, exc)
            if secret_path:
                response.headers["Cache-Control"] = "no-store"
            return response
        return error_response(exc.status_code,
                              exc.detail if isinstance(exc.detail, str) else "Request failed",
                              None if isinstance(exc.detail, str) else exc.detail, exc.headers)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        path = request.url.path.removeprefix("/v1/staff")
        if path == "/reply-templates" or path.startswith("/reply-templates/"):
            messages = {
                ("body", "title"): "Введите название шаблона от 1 до 120 символов.",
                ("body", "body"): "Введите текст шаблона от 1 до 4096 символов.",
                ("path", "template_id"): "Некорректный идентификатор шаблона.",
            }
            message = messages.get(tuple(exc.errors()[0]["loc"]), "Укажите корректное название и текст шаблона.")
            if is_v1(request):
                return error_response(422, message)
            return JSONResponse(status_code=422, content={"detail": message})
        if path in {"/clinic-bot/commands", "/clinic-bot/commands/preview", "/clinic-bot/unknown-command"}:
            document_error = path.endswith("/preview") or any(
                error["loc"][:1] == ("body",) and "reply_document" in error["loc"] for error in exc.errors()
            )
            if document_error:
                message = UNRENDERABLE_REPLY
            elif path == "/clinic-bot/unknown-command":
                message = "Укажите корректные настройки ответа на неизвестную команду"
            else:
                message = "Укажите список команд. Для каждой команды нужны имя, название в меню и документ ответа."
            if is_v1(request):
                return error_response(422, message)
            return JSONResponse(status_code=422, content={"detail": message}, headers={"Cache-Control": "no-store"})
        if hides_credentials(request.url.path):
            # Extra field names can be arbitrary strings supplied by the caller.
            details = [{"loc": [part for part in err["loc"] if part in {"body", "path", "header", "token"}],
                        "msg": err["msg"], "type": err["type"]} for err in exc.errors()]
            if is_v1(request):
                return error_response(422, "Request validation failed", details)
            return JSONResponse(status_code=422, content={"detail": details}, headers={"Cache-Control": "no-store"})
        if not is_v1(request):
            return await request_validation_exception_handler(request, exc)
        # Never echo submitted credentials or Pydantic input/context into errors.
        details = [{key: err[key] for key in ("loc", "msg", "type")} for err in exc.errors()]
        return error_response(422, "Request validation failed", details)

    @app.exception_handler(Exception)
    async def unexpected_error(request: Request, _exc: Exception):
        if is_v1(request):
            response = error_response(500, "Internal server error")
            # ServerErrorMiddleware sits outside CORSMiddleware. Its 500 response
            # must still be readable by the same explicitly allowed clients.
            origin = request.headers.get("origin")
            if origin in allowed_origins:
                response.headers["Access-Control-Allow-Origin"] = origin
                response.headers["Access-Control-Allow-Credentials"] = "true"
                response.headers["Vary"] = "Origin"
            return response
        headers = {"Cache-Control": "no-store"} if hides_credentials(request.url.path) else None
        return PlainTextResponse("Internal Server Error", status_code=500, headers=headers)
