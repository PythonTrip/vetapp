from html import escape
from typing import Literal
from urllib.parse import urlsplit

from fastapi import HTTPException

from vetdietderm_api.messaging.content import TELEGRAM_TEXT_LIMIT
from vetdietderm_api.owners.schemas import CommandReplyPreview, ReplyDocument, ReplyLinkMark, ReplyParagraph

UNRENDERABLE_REPLY = "Ответ не удаётся показать в Telegram"
INVALID_LINK = "Ссылка должна быть https и без логина в адресе"
STYLE_TAGS = {"bold": "b", "italic": "i", "underline": "u"}


def plain_document(text: str) -> ReplyDocument:
    return ReplyDocument(version=1, blocks=[ReplyParagraph(text=text, quote=False, marks=[])])


def reply_parse_mode(document: ReplyDocument) -> Literal["HTML"] | None:
    return "HTML" if any(block.quote or block.marks for block in document.blocks) else None


def validate_https_link(href: str) -> None:
    try:
        url = urlsplit(href)
        # Reject ambiguous authorities and characters that clients may strip or reinterpret.
        valid = (
            url.scheme == "https" and url.hostname and url.username is None and url.password is None
            and "\\" not in href and not any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in href)
        )
        _ = url.port  # Verify the port if present.
        href.encode("utf-8")
    except ValueError:
        valid = False
    if not valid:
        raise HTTPException(422, INVALID_LINK)


def _link_attribute(href: str) -> str:
    validate_https_link(href)
    return escape(href, quote=False).replace('"', "&quot;")


def _render_paragraph(block: ReplyParagraph) -> str:
    parts = []
    cursor = 0
    for mark in sorted(block.marks, key=lambda item: item.start):
        if not cursor <= mark.start < mark.end <= len(block.text):
            raise HTTPException(422, UNRENDERABLE_REPLY)
        parts.append(escape(block.text[cursor:mark.start], quote=False))
        marked = escape(block.text[mark.start:mark.end], quote=False)
        if isinstance(mark, ReplyLinkMark):
            parts.append(f'<a href="{_link_attribute(mark.href)}">{marked}</a>')
        else:
            tag = STYLE_TAGS[mark.type]
            parts.append(f"<{tag}>{marked}</{tag}>")
        cursor = mark.end
    parts.append(escape(block.text[cursor:], quote=False))
    rendered = "".join(parts)
    return f"<blockquote>{rendered}</blockquote>" if block.quote else rendered


def render_reply(document: ReplyDocument, *, allow_empty: bool = False) -> CommandReplyPreview:
    plain = "\n".join(block.text for block in document.blocks)
    if not plain.strip() and not allow_empty:
        raise HTTPException(422, "Ответ не может быть пустым")
    try:
        plain.encode("utf-8")
    except UnicodeError:
        raise HTTPException(422, UNRENDERABLE_REPLY) from None
    if "\x00" in plain:
        raise HTTPException(422, UNRENDERABLE_REPLY)
    mode = reply_parse_mode(document)
    payload = "\n".join(map(_render_paragraph, document.blocks)) if mode else plain
    if not plain.strip():
        return CommandReplyPreview(reply_text="", parse_mode=None)
    if len(payload) > TELEGRAM_TEXT_LIMIT:
        raise HTTPException(422, "Ответ не помещается в одно сообщение Telegram")
    return CommandReplyPreview(reply_text=payload, parse_mode=mode)
