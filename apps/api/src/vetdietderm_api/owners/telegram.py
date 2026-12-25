"""Telegram Bot API helpers for clinic bot credentials and webhooks."""

import json
import logging
from dataclasses import dataclass
from typing import Literal
from urllib.parse import quote, urlsplit

import httpx

from vetdietderm_api.attachments.storage import ALLOWED_CONTENT_TYPES
from vetdietderm_api.messaging.attachment_kind import AttachmentKind, INBOUND_ONLY_ERROR, INBOUND_ONLY_KINDS
from vetdietderm_api.owners.bot_crypto import scrub_secrets

_TELEGRAM_HOST = "api.telegram.org"
_UNCONFIRMED = "Telegram не подтвердил токен"
_PHOTO_MAX_BYTES = 10 * 1024 * 1024
_ATTACHMENT_METHODS = {
    "image": ("sendPhoto", "photo"),
    "pdf": ("sendDocument", "document"),
    "document": ("sendDocument", "document"),
    "voice": ("sendVoice", "voice"),
    "audio": ("sendAudio", "audio"),
    "video": ("sendVideo", "video"),
}


class _HideBotRequestURLs(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if not isinstance(record.args, tuple):
            return True
        return not any(isinstance(arg, httpx.URL) and arg.host == _TELEGRAM_HOST
                       and arg.path.startswith(("/bot", "/file/bot")) for arg in record.args)


# HTTPX includes the request URL in its INFO-level request log.
logging.getLogger("httpx").addFilter(_HideBotRequestURLs())


def fetch_bot_identity(token: str) -> tuple[int, str] | str:
    """Call getMe. Return identity or Telegram's description for the caller to scrub.

    The token stays in the request path. This function never logs that URL and
    refuses a token that would change the host or the method.
    """
    payload = _call_bot_api(token, "getMe")
    identity = _accepted_bot(payload)
    return identity if identity is not None else _description(payload)


def get_webhook_info(token: str) -> str | None:
    """Return Telegram's webhook URL, or None if Telegram did not confirm it."""
    payload = _call_bot_api(token, "getWebhookInfo")
    if isinstance(payload, dict) and payload.get("ok") is True:
        result = payload.get("result")
        if isinstance(result, dict) and isinstance(result.get("url"), str):
            return result["url"]
    return None


def set_webhook(token: str, url: str, secret: str) -> bool:
    return _webhook_changed(_call_bot_api(token, "setWebhook", {
        "url": url,
        "secret_token": secret,
        "allowed_updates": ["message", "edited_message", "callback_query"],
    }))


def set_chat_menu_button(token: str) -> bool:
    """Open the command list from the menu button instead of a leftover web app."""
    return _webhook_changed(_call_bot_api(
        token, "setChatMenuButton", {"menu_button": {"type": "commands"}},
    ))


def set_my_commands(token: str, commands: list[dict[str, str]]) -> bool:
    published = _webhook_changed(_call_bot_api(token, "setMyCommands", {"commands": commands}))
    set_chat_menu_button(token)
    return published


def delete_webhook(token: str) -> bool:
    return _webhook_changed(_call_bot_api(token, "deleteWebhook", {}))


@dataclass(frozen=True)
class BotSendResult:
    status: Literal["sent", "failed", "retry", "unconfirmed"]
    message_id: int | None = None
    retry_after: int = 0
    error: str | None = None


def send_bot_message(
    token: str,
    webhook_secret: str | None,
    chat_id: int,
    body: str | None,
    attachment: tuple[str, bytes] | None,
    attachment_kind: AttachmentKind | None = None,
    attachment_file_name: str | None = None,
    *, reply_markup: dict | None = None, body_parse_mode: Literal["HTML"] | None = None,
    command_file: bool = False, reply_to_message_id: int | None = None,
) -> BotSendResult:
    if attachment_kind in INBOUND_ONLY_KINDS:
        return BotSendResult("failed", error=INBOUND_ONLY_ERROR)
    data = {"chat_id": str(chat_id)}
    if attachment is None:
        method = "sendMessage"
        request_body = {"json": {"chat_id": chat_id, "text": body}}
        if body_parse_mode == "HTML":
            request_body["json"]["parse_mode"] = "HTML"
        if reply_markup is not None:
            request_body["json"]["reply_markup"] = reply_markup
    else:
        content_type, payload = attachment
        kind = attachment_kind or ("pdf" if content_type == "application/pdf" else "image")
        method, field = _ATTACHMENT_METHODS[kind]
        if command_file:
            if content_type == "image/gif":
                method, field = "sendAnimation", "animation"
            elif content_type in {"image/webp", "video/webm"} or (
                kind == "image" and len(payload) > _PHOTO_MAX_BYTES
            ):
                method, field = "sendDocument", "document"
        file_name = attachment_file_name or f"attachment{ALLOWED_CONTENT_TYPES.get(content_type, '')}"
        if body is not None:
            data["caption"] = body
        if reply_markup is not None:
            data["reply_markup"] = json.dumps(reply_markup, ensure_ascii=False)
        request_body = {
            "data": data,
            "files": {field: (file_name, payload, content_type)},
        }
    if reply_to_message_id is not None:
        reply_parameters = {"message_id": reply_to_message_id, "allow_sending_without_reply": False}
        if attachment is None:
            request_body["json"]["reply_parameters"] = reply_parameters
        else:
            data["reply_parameters"] = json.dumps(reply_parameters)
    url = _bot_api_url(token, method)
    if url is None:
        return BotSendResult("failed", error="Недоступен токен бота")
    try:
        response = httpx.post(url, timeout=10.0, follow_redirects=False, **request_body)
        if response.status_code >= 500:
            return BotSendResult("unconfirmed")
        payload = response.json()
    except httpx.ConnectError:
        return BotSendResult("retry")
    except (httpx.HTTPError, ValueError):
        return BotSendResult("unconfirmed")

    if isinstance(payload, dict):
        result = payload.get("result")
        if payload.get("ok") is True and isinstance(result, dict):
            message_id = result.get("message_id")
            if type(message_id) is int and -(2**63) <= message_id < 2**63:
                return BotSendResult("sent", message_id=message_id)
        if payload.get("ok") is False:
            description = payload.get("description")
            error = scrub_secrets(description, (token, webhook_secret)) if isinstance(description, str) else None
            parameters = payload.get("parameters")
            retry_after = parameters.get("retry_after") if isinstance(parameters, dict) else None
            if type(retry_after) is int and retry_after > 0:
                return BotSendResult("retry", retry_after=retry_after, error=error)
            return BotSendResult("failed", error=error)
    return BotSendResult("unconfirmed")


def update_bot_message(token: str, method: str, body: dict) -> Literal["confirmed", "not_modified", "rejected", "unconfirmed"]:
    payload = _call_bot_api(token, method, body)
    if not isinstance(payload, dict):
        return "unconfirmed"
    if payload.get("ok") is True:
        return "confirmed"
    if payload.get("ok") is False and payload.get("error_code") in {400, 401, 403, 429}:
        description = payload.get("description")
        if method in {"editMessageText", "editMessageCaption"} and isinstance(description, str):
            if "message is not modified" in description:
                return "not_modified"
        return "rejected"
    return "unconfirmed"


class BotFileTooLargeError(Exception):
    """The file is larger than the allowed download size."""


def download_bot_file(token: str, file_id: str, max_bytes: int) -> bytes | None:
    metadata_url = _bot_api_url(token, "getFile")
    if metadata_url is None:
        return None
    try:
        with httpx.Client(timeout=10.0, follow_redirects=False) as client:
            response = client.get(metadata_url, params={"file_id": file_id})
            if response.status_code == httpx.codes.BAD_REQUEST:
                rejection = response.json()
                if isinstance(rejection, dict) and rejection.get("description") == "Bad Request: file is too big":
                    raise BotFileTooLargeError
            response.raise_for_status()
            payload = response.json()
            result = payload.get("result") if isinstance(payload, dict) and payload.get("ok") is True else None
            if not isinstance(result, dict):
                return None
            file_size = result.get("file_size")
            if type(file_size) is int and file_size > max_bytes:
                raise BotFileTooLargeError
            file_url = _bot_file_url(token, result.get("file_path"))
            if file_url is None:
                return None
            with client.stream("GET", file_url) as response:
                response.raise_for_status()
                data = bytearray()
                for chunk in response.iter_bytes(chunk_size=64 * 1024):
                    if len(data) + len(chunk) > max_bytes:
                        raise BotFileTooLargeError
                    data.extend(chunk)
                return bytes(data)
    except (httpx.HTTPError, ValueError):
        return None


def _bot_file_url(token: str, file_path: object) -> str | None:
    if not isinstance(file_path, str) or "\\" in file_path:
        return None
    segments = file_path.split("/")
    if any(part in {"", ".", ".."} for part in segments):
        return None
    path = "/".join(quote(part, safe="") for part in segments)
    return _bot_url(token, path, prefix="/file/bot")


def _webhook_changed(payload: object) -> bool:
    return isinstance(payload, dict) and payload.get("ok") is True and payload.get("result") is True


def _call_bot_api(token: str, method: str, body: dict | None = None) -> object:
    url = _bot_api_url(token, method)
    if url is None:
        return None
    try:
        if body is None:
            response = httpx.get(url, timeout=10.0, follow_redirects=False)
        else:
            response = httpx.post(url, json=body, timeout=10.0, follow_redirects=False)
        return response.json()
    except (httpx.HTTPError, ValueError):
        return None


def _bot_api_url(token: str, method: str) -> str | None:
    return _bot_url(token, method, prefix="/bot")


def _bot_url(token: str, resource: str, *, prefix: str) -> str | None:
    if not token or any(ord(char) < 32 or char in "/\\?#@% " for char in token):
        return None
    path = f"{prefix}{token}/{resource}"
    url = f"https://{_TELEGRAM_HOST}{path}"
    parts = urlsplit(url)
    if (parts.scheme != "https" or parts.hostname != _TELEGRAM_HOST or parts.username
            or parts.password or parts.port is not None or parts.query or parts.fragment
            or parts.path != path):
        return None
    return url


def _accepted_bot(payload: object) -> tuple[int, str] | None:
    if not isinstance(payload, dict) or payload.get("ok") is not True:
        return None
    result = payload.get("result")
    if not isinstance(result, dict):
        return None
    bot_id = result.get("id")
    username = result.get("username")
    if type(bot_id) is not int or not 0 < bot_id < 2**63:
        return None
    if not isinstance(username, str) or not username or len(username) > 64:
        return None
    return bot_id, username


def _description(payload: object) -> str:
    if isinstance(payload, dict):
        description = payload.get("description")
        if isinstance(description, str) and description.strip():
            # The caller also removes the current webhook secret before truncating.
            return description
    return _UNCONFIRMED
