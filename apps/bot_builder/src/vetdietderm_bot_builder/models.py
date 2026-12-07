from uuid import UUID

from sqlalchemy import BigInteger, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from vetdietderm_api.db import Base


class BotDialog(Base):
    __tablename__ = "clinic_bot_dialogs"

    conversation_uuid: Mapped[UUID] = mapped_column(ForeignKey("clinic_conversations.uuid", ondelete="CASCADE"), primary_key=True)
    bot_id: Mapped[int] = mapped_column(BigInteger)
    revision: Mapped[int]
    state: Mapped[str] = mapped_column(String(32))
    cursor: Mapped[str] = mapped_column(String(32))
