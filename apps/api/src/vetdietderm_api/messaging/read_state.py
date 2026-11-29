from uuid import UUID

from sqlalchemy import and_, distinct, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from vetdietderm_api.clock import utc_now
from vetdietderm_api.owners.bot_commands import BOT_AUTHOR
from vetdietderm_api.messaging.models import ConversationMessage, ConversationReadState


def _after_cursor(occurred_at, message_uuid):
    cursor = ConversationReadState
    return or_(
        cursor.read_through_occurred_at.is_(None),
        occurred_at > cursor.read_through_occurred_at,
        and_(
            occurred_at == cursor.read_through_occurred_at,
            # Deleting the cursor message keeps its timestamp but loses the UUID tie-breaker.
            or_(cursor.read_through_message_uuid.is_(None), message_uuid > cursor.read_through_message_uuid),
        ),
    )


def _unread_conversations(clinic_id: UUID, user_id: UUID):
    message = ConversationMessage
    cursor = ConversationReadState
    return (
        select(message.conversation_uuid)
        .outerjoin(cursor, and_(
            cursor.clinic_id == message.clinic_id,
            cursor.conversation_uuid == message.conversation_uuid,
            cursor.user_id == user_id,
        ))
        .where(
            message.clinic_id == clinic_id,
            or_(message.direction != "outbound", message.author_user_id.is_not(None),
                message.author_label.is_distinct_from(BOT_AUTHOR)),
            _after_cursor(message.occurred_at, message.uuid),
        )
    )


def unread_message_exists(session: Session, clinic_id: UUID, user_id: UUID, conversation_uuid: UUID) -> bool:
    unread = _unread_conversations(clinic_id, user_id).where(ConversationMessage.conversation_uuid == conversation_uuid)
    return bool(session.scalar(select(unread.exists())))


def unread_conversation_count(session: Session, clinic_id: UUID, user_id: UUID) -> int:
    unread = _unread_conversations(clinic_id, user_id).subquery()
    return session.execute(select(func.count(distinct(unread.c.conversation_uuid)))).scalar_one()


def advance_read_cursor(
    session: Session, clinic_id: UUID, user_id: UUID, conversation_uuid: UUID, message: ConversationMessage | None,
) -> None:
    statement = insert(ConversationReadState).values(
        clinic_id=clinic_id,
        conversation_uuid=conversation_uuid,
        user_id=user_id,
        read_through_occurred_at=message.occurred_at if message is not None else None,
        read_through_message_uuid=message.uuid if message is not None else None,
        updated_at=utc_now(),
    )
    new = statement.excluded
    # A late mark or idempotent send replay must not rewind a newer cursor.
    session.execute(statement.on_conflict_do_update(
        index_elements=[
            ConversationReadState.clinic_id, ConversationReadState.conversation_uuid, ConversationReadState.user_id,
        ],
        set_={
            "read_through_occurred_at": new.read_through_occurred_at,
            "read_through_message_uuid": new.read_through_message_uuid,
            "updated_at": new.updated_at,
        },
        where=(
            _after_cursor(new.read_through_occurred_at, new.read_through_message_uuid) if message is not None
            else ConversationReadState.read_through_occurred_at.is_not(None)
        ),
    ))
