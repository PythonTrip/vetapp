from uuid import UUID

from sqlalchemy import BigInteger, ForeignKey, ForeignKeyConstraint, Index, String, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from vetdietderm_api.db import Base


class BotDialog(Base):
    __tablename__ = "clinic_bot_dialogs"

    conversation_uuid: Mapped[UUID] = mapped_column(ForeignKey("clinic_conversations.uuid", ondelete="CASCADE"), primary_key=True)
    bot_id: Mapped[int] = mapped_column(BigInteger)
    revision: Mapped[int]
    state: Mapped[str] = mapped_column(String(32))
    cursor: Mapped[str] = mapped_column(String(32))


class IntakeDraft(Base):
    __tablename__ = "clinic_intake_drafts"
    clinic_id: Mapped[UUID] = mapped_column(primary_key=True)
    revision: Mapped[int]
    published: Mapped[int | None]
    definition: Mapped[dict] = mapped_column(JSONB)


class IntakeVersion(Base):
    __tablename__ = "clinic_intake_versions"
    clinic_id: Mapped[UUID] = mapped_column(ForeignKey("clinic_intake_drafts.clinic_id"), primary_key=True)
    revision: Mapped[int] = mapped_column(primary_key=True)
    definition: Mapped[dict] = mapped_column(JSONB)


class IntakeRun(Base):
    __tablename__ = "clinic_intake_runs"
    __table_args__ = (
        ForeignKeyConstraint(["clinic_id", "revision"], ["clinic_intake_versions.clinic_id",
                                                       "clinic_intake_versions.revision"]),
        Index("uq_intake_active_conversation", "conversation_uuid", "bot_id", unique=True,
              postgresql_where=text("active")),
    )
    uuid: Mapped[UUID] = mapped_column(primary_key=True)
    clinic_id: Mapped[UUID]
    revision: Mapped[int]
    conversation_uuid: Mapped[UUID] = mapped_column(ForeignKey("clinic_conversations.uuid", ondelete="CASCADE"))
    bot_id: Mapped[int] = mapped_column(BigInteger)
    active: Mapped[bool]
    cursor: Mapped[str] = mapped_column(String(32))
    state: Mapped[dict] = mapped_column(JSONB)
    result: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
