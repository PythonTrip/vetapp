from typing import Literal

AttachmentKind = Literal[
    "image", "pdf", "voice", "audio", "document", "video", "video_note", "sticker", "animated_sticker",
]

INBOUND_ONLY_KINDS = frozenset({"video_note", "sticker", "animated_sticker"})
INBOUND_ONLY_ERROR = "Кружки и стикеры принимаются только от владельца"
