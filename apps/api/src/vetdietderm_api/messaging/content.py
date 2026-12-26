"""Validate staff compositions and load supported Telegram message files."""

from dataclasses import dataclass
from pathlib import PurePath

from fastapi import HTTPException, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from vetdietderm_api.attachments import storage
from vetdietderm_api.messaging.attachment_kind import AttachmentKind
from vetdietderm_api.messaging.models import ConversationMessage
from vetdietderm_api.owners.bot_crypto import decrypt_credential
from vetdietderm_api.owners.models import ClinicBot
from vetdietderm_api.owners.telegram import BotFileTooLargeError, download_bot_file
from vetdietderm_api.settings import get_settings
from vetdietderm_api.telegram.models import TelegramUpdate

CONVERSATION_MAX_BYTES = 20 * 1024 * 1024
TELEGRAM_TEXT_LIMIT = 4096
_TELEGRAM_CAPTION_LIMIT = 1024
_TYPE_ERROR = "Допустимы изображения, PDF, OGG, OPUS, MP3, M4A, документы Word и Excel, TXT, CSV, MP4 и WebM"
_COMMAND_TYPE_ERROR = "Допустимы изображения JPEG, PNG, WebP и GIF, PDF, документы Word и Excel, TXT, CSV, MP4 и WebM"
_TELEGRAM_FILE_SIZE_ERROR = "Файл больше 20 МБ. Ответ не отправлен."
_TELEGRAM_FILE_FORMAT_ERROR = "Формат или содержимое вложения не поддерживается. Ответ не отправлен."
_TELEGRAM_FILE_DOWNLOAD_ERROR = "Не удалось загрузить вложение из Telegram. Попробуйте отправить его ещё раз."

_OUTBOUND_FORMATS: dict[str, tuple[AttachmentKind, str]] = {
    ".jpg": ("image", "image/jpeg"),
    ".jpeg": ("image", "image/jpeg"),
    ".png": ("image", "image/png"),
    ".webp": ("image", "image/webp"),
    ".gif": ("image", "image/gif"),
    ".pdf": ("pdf", "application/pdf"),
    ".ogg": ("voice", "audio/ogg"),
    ".opus": ("voice", "audio/ogg"),
    ".mp3": ("audio", "audio/mpeg"),
    ".m4a": ("audio", "audio/mp4"),
    ".doc": ("document", "application/msword"),
    ".docx": ("document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    ".xls": ("document", "application/vnd.ms-excel"),
    ".xlsx": ("document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    ".txt": ("document", "text/plain"),
    ".csv": ("document", "text/csv"),
    ".mp4": ("video", "video/mp4"),
    ".webm": ("video", "video/webm"),
}
_TELEGRAM_MEDIA_FIELDS = ("photo", "voice", "audio", "video", "video_note", "sticker", "document")
_UNSUPPORTED_TELEGRAM_FIELDS = (
    "animation", "live_photo", "paid_media", "story", "location", "venue", "contact", "poll",
    "dice", "game", "invoice", "passport_data", "checklist",
)


@dataclass(frozen=True)
class MessageFile:
    kind: AttachmentKind
    content_type: str
    extension: str
    file_name: str | None
    payload: bytes


class TelegramAttachmentError(Exception):
    """A safe message suitable for staff feedback."""


def store_message_file(message: ConversationMessage, attachment: MessageFile) -> str:
    key = storage.write_bytes(attachment.content_type, attachment.payload, extension=attachment.extension)
    message.attachment_storage_key = key
    message.attachment_content_type = attachment.content_type
    message.attachment_byte_size = len(attachment.payload)
    message.attachment_kind = attachment.kind
    message.attachment_file_name = attachment.file_name
    return key


def _file_name(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    name = value.replace("\\", "/").rsplit("/", 1)[-1]
    return "".join(char for char in name if ord(char) >= 32 and char != "\x7f").strip() or None


def _matches_signature(extension: str, content_type: str, payload: bytes) -> bool:
    if content_type in storage.ALLOWED_CONTENT_TYPES:
        return storage.matches_signature(content_type, payload)
    match extension:
        case ".ogg" | ".opus":
            return payload.startswith(b"OggS")
        case ".mp3":
            return payload.startswith(b"ID3") or (len(payload) >= 2 and payload[0] == 0xFF and payload[1] & 0xE0 == 0xE0)
        case ".mp4" | ".m4a":
            return payload[4:8] == b"ftyp"
        case ".webm":
            return payload.startswith(b"\x1a\x45\xdf\xa3")
        case ".doc" | ".xls":
            return payload.startswith(b"\xd0\xcf\x11\xe0")
        case ".docx" | ".xlsx":
            return payload.startswith(b"PK\x03\x04")
        case ".tgs":
            return payload.startswith(b"\x1f\x8b")
        case ".txt" | ".csv":
            return True
    return False


def compose_staff_message(text: str | None, attachment: MessageFile | None) -> tuple[str | None, MessageFile | None]:
    """Apply Telegram text limits. The attachment is stored as given, without clinical metadata."""
    return validate_staff_text(text, has_attachment=attachment is not None), attachment


def validate_staff_text(text: str | None, *, has_attachment: bool) -> str | None:
    text = text if text and text.strip() else None
    if text is not None and "\0" in text:
        raise HTTPException(422, "Введите текст без недопустимых символов")
    if not has_attachment:
        if text is None:
            raise HTTPException(422, "Добавьте текст или файл")
        if len(text) > TELEGRAM_TEXT_LIMIT:
            raise HTTPException(422, f"Текст сообщения в Telegram — максимум {TELEGRAM_TEXT_LIMIT} символов")
        return text
    if text is not None and len(text) > _TELEGRAM_CAPTION_LIMIT:
        raise HTTPException(422, f"Подпись к файлу в Telegram — максимум {_TELEGRAM_CAPTION_LIMIT} символа")
    return text


def message_file_from_storage(storage_key: str, *, file_name: str | None = None) -> MessageFile:
    """Load stored bytes for an outbound file without copying clinical metadata."""
    extension = PurePath(storage_key).suffix.lower()
    file_format = _OUTBOUND_FORMATS.get(extension)
    if file_format is None:
        raise HTTPException(422, _TYPE_ERROR)
    kind, content_type = file_format
    try:
        payload = storage.resolve_file(storage_key).read_bytes()
    except FileNotFoundError:
        raise HTTPException(404, "Файл не найден") from None
    if len(payload) > CONVERSATION_MAX_BYTES:
        raise HTTPException(413, "Файл больше 20 МБ")
    if not _matches_signature(extension, content_type, payload):
        raise HTTPException(422, "Содержимое файла не соответствует его формату")
    return MessageFile(kind, content_type, extension, file_name, payload)


def validate_staff_composition(text: str | None, file: UploadFile | None) -> tuple[str | None, MessageFile | None]:
    """Validate and classify a message without writing or sending."""
    return compose_staff_message(text, _read_outbound_file(file) if file is not None else None)


def read_command_file(file: UploadFile) -> MessageFile:
    return _read_outbound_file(file, command_reply=True)


def _read_outbound_file(file: UploadFile, *, command_reply: bool = False) -> MessageFile:
    file_name = _file_name(file.filename)
    extension = PurePath(file_name or "").suffix.lower()
    file_format = _OUTBOUND_FORMATS.get(extension)
    if file_format is None or (command_reply and file_format[0] in {"voice", "audio"}):
        raise HTTPException(422, _COMMAND_TYPE_ERROR if command_reply else _TYPE_ERROR)
    kind, content_type = file_format
    payload = file.file.read(CONVERSATION_MAX_BYTES + 1)
    if len(payload) > CONVERSATION_MAX_BYTES:
        raise HTTPException(413, "Файл больше 20 МБ")
    if not _matches_signature(extension, content_type, payload):
        raise HTTPException(422, "Содержимое файла не соответствует его формату")
    return MessageFile(kind, content_type, extension, file_name, payload)


def has_telegram_file(message: dict) -> bool:
    return any(message.get(field) is not None for field in (*_TELEGRAM_MEDIA_FIELDS, *_UNSUPPORTED_TELEGRAM_FIELDS))


def _telegram_formats(
    field: str, file: dict, file_name: str | None,
) -> list[tuple[str, AttachmentKind, str]]:
    if field == "sticker":
        if file.get("is_animated") is True:
            return [(".tgs", "animated_sticker", "application/gzip")]
        if file.get("is_video") is True:
            return [(".webm", "sticker", "video/webm")]
        return [(".webp", "sticker", "image/webp")]
    if field == "video_note":
        return [(".mp4", "video_note", "video/mp4")]

    kinds = {
        "photo": ("image",), "voice": ("voice",), "audio": ("audio",), "video": ("video",),
        "document": ("document", "pdf", "image"),
    }[field]
    formats = [(ext, kind, mime) for ext, (kind, mime) in _OUTBOUND_FORMATS.items() if kind in kinds]
    if field != "document":
        return formats
    extension = PurePath(file_name or "").suffix.lower()
    mime_type = file.get("mime_type")
    declared_type = mime_type.split(";", 1)[0].strip().lower() if isinstance(mime_type, str) else None
    by_extension = [item for item in formats if item[0] == extension]
    return by_extension or [item for item in formats if item[2] == declared_type]


def load_telegram_file(session: Session, update: TelegramUpdate, message: dict) -> MessageFile | None:
    try:
        return read_telegram_file(session, update, message)
    except TelegramAttachmentError:
        return None


def read_telegram_file(session: Session, update: TelegramUpdate, message: dict) -> MessageFile:
    # Telegram may include both animation and document for the same GIF.
    if any(message.get(field) is not None for field in _UNSUPPORTED_TELEGRAM_FIELDS):
        raise TelegramAttachmentError(_TELEGRAM_FILE_FORMAT_ERROR)
    field = next((field for field in _TELEGRAM_MEDIA_FIELDS if message.get(field) is not None), None)
    if field is None:
        raise TelegramAttachmentError(_TELEGRAM_FILE_FORMAT_ERROR)
    file = message[field]
    if field == "photo" and isinstance(file, list):
        sizes = [
            size for size in file if isinstance(size, dict)
            and type(size.get("file_size")) is int and size["file_size"] > 0
            and isinstance(size.get("file_id"), str) and size["file_id"]
        ]
        file = max(
            (size for size in sizes if size["file_size"] <= CONVERSATION_MAX_BYTES),
            key=lambda size: size["file_size"], default=None,
        )
        if file is None and sizes:
            raise TelegramAttachmentError(_TELEGRAM_FILE_SIZE_ERROR)
    if not isinstance(file, dict):
        raise TelegramAttachmentError(_TELEGRAM_FILE_FORMAT_ERROR)
    size = file.get("file_size")
    if type(size) is int and size > CONVERSATION_MAX_BYTES:
        raise TelegramAttachmentError(_TELEGRAM_FILE_SIZE_ERROR)
    file_id = file.get("file_id")
    if not isinstance(file_id, str) or not file_id:
        raise TelegramAttachmentError(_TELEGRAM_FILE_FORMAT_ERROR)
    file_name = _file_name(file.get("file_name"))
    formats = _telegram_formats(field, file, file_name)
    if not formats:
        raise TelegramAttachmentError(_TELEGRAM_FILE_FORMAT_ERROR)
    ciphertext = session.scalar(
        select(ClinicBot.token).where(ClinicBot.clinic_id == update.clinic_id, ClinicBot.bot_id == update.bot_id)
    )
    token = decrypt_credential(ciphertext, get_settings().CLINIC_BOT_ENCRYPTION_KEY)
    if token is None:
        raise TelegramAttachmentError(_TELEGRAM_FILE_DOWNLOAD_ERROR)
    try:
        payload = download_bot_file(token, file_id, max_bytes=CONVERSATION_MAX_BYTES)
    except BotFileTooLargeError:
        raise TelegramAttachmentError(_TELEGRAM_FILE_SIZE_ERROR) from None
    if payload is None:
        raise TelegramAttachmentError(_TELEGRAM_FILE_DOWNLOAD_ERROR)
    for extension, kind, content_type in formats:
        if _matches_signature(extension, content_type, payload):
            return MessageFile(kind, content_type, extension, file_name, payload)
    raise TelegramAttachmentError(_TELEGRAM_FILE_FORMAT_ERROR)
