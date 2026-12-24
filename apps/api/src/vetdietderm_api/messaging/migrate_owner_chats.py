"""Owner Cabinet history copy, run by migration 0051.

The tables below are frozen to the schema of 0050/0051. Do not replace them with ORM models or
repository helpers: those follow the newest schema, which does not exist while 0051 is running.
"""

import re
from collections import defaultdict
from itertools import chain
from uuid import UUID

from sqlalchemy import and_, case, column, func, or_, select, table, true, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from vetdietderm_api.attachments.storage import ALLOWED_CONTENT_TYPES, MAX_ATTACHMENT_BYTES
from vetdietderm_api.clock import utc_now
from vetdietderm_api.ids import uuid6


def _table(name: str, columns: str):
    return table(name, *(column(item) for item in columns.split()))


_identities = _table("owner_telegram_identities", "tenant_id telegram_user_id owner_account_uuid")
_registrations = _table("owner_registrations", "uuid owner_account_uuid client_uuid status")
_animals = _table("owner_animals", "uuid registration_uuid patient_uuid")
_uploads = _table("owner_uploads", "uuid message_uuid kind storage_key content_type byte_size created_at")
_threads = _table("chat_threads", "uuid owner_animal_uuid patient_uuid")
_chat_messages = _table("chat_messages", "uuid thread_uuid author_kind author_id author_label body created_at")
_clients = _table("clients", "uuid tenant_id")
_patients = _table("patients", "uuid tenant_id client_uuid")
_contacts = _table(
    "clinic_contacts",
    "uuid clinic_id telegram_user_id telegram_chat_id local_name client_uuid created_at updated_at",
)
_conversations = _table("clinic_conversations", "uuid clinic_id contact_uuid created_at")
_messages = _table(
    "conversation_messages",
    "uuid clinic_id conversation_uuid source_chat_message_uuid origin channel occurred_at direction "
    "author_user_id author_label patient_uuid body attachment_storage_key attachment_content_type "
    "attachment_byte_size unsupported_attachment created_at",
)


def _owner_threads(clinic_id: UUID, owner_ids: list[UUID]):
    # Patient-only threads can be attributed only when the Patient has one owner registration.
    patient_owners = (
        select(_animals.c.patient_uuid)
        .where(_animals.c.patient_uuid.is_not(None))
        .group_by(_animals.c.patient_uuid)
        .having(func.count(_animals.c.registration_uuid.distinct()) == 1)
    )
    return (
        select(
            _threads.c.uuid,
            _threads.c.patient_uuid,
            case((_patients.c.tenant_id == clinic_id, _patients.c.client_uuid)).label("clinic_client"),
        )
        .select_from(_threads)
        .outerjoin(_patients, _patients.c.uuid == _threads.c.patient_uuid)
        .join(
            _animals,
            or_(
                _animals.c.uuid == _threads.c.owner_animal_uuid,
                and_(
                    _threads.c.owner_animal_uuid.is_(None),
                    _animals.c.patient_uuid == _threads.c.patient_uuid,
                    _threads.c.patient_uuid.in_(patient_owners),
                    _patients.c.tenant_id == clinic_id,
                ),
            ),
        )
        .join(_registrations, _registrations.c.uuid == _animals.c.registration_uuid)
        .where(_registrations.c.owner_account_uuid.in_(owner_ids))
        .distinct()
    )


def _uncopied_messages(thread_ids: list[UUID]):
    first_upload = (
        select(
            _uploads.c.storage_key,
            _uploads.c.content_type,
            _uploads.c.byte_size,
            (func.count().over() > 1).label("extra_uploads"),
        )
        .where(_uploads.c.message_uuid == _chat_messages.c.uuid, _uploads.c.kind == "chat")
        .order_by(_uploads.c.created_at, _uploads.c.uuid)
        .limit(1)
        .lateral()
    )
    already_copied = select(_messages.c.uuid).where(
        _messages.c.source_chat_message_uuid == _chat_messages.c.uuid,
    )
    return (
        select(_chat_messages, first_upload)
        .outerjoin(first_upload, true())
        .where(_chat_messages.c.thread_uuid.in_(thread_ids), ~already_copied.exists())
        .execution_options(yield_per=500)
    )


def _open_contact(session: Session, clinic_id: UUID, user_id: int):
    """Reuse or create the contact and its conversation; an existing profile is left unchanged."""
    now = utc_now()
    session.execute(
        insert(_contacts)
        .values(
            uuid=uuid6(), clinic_id=clinic_id, telegram_user_id=user_id, telegram_chat_id=user_id,
            local_name=str(user_id), created_at=now, updated_at=now,
        )
        .on_conflict_do_nothing(index_elements=["clinic_id", "telegram_user_id"])
    )
    contact = session.execute(
        select(_contacts.c.uuid, _contacts.c.client_uuid)
        .where(_contacts.c.clinic_id == clinic_id, _contacts.c.telegram_user_id == user_id)
        .with_for_update()
    ).one()
    conversation_id = session.scalar(
        select(_conversations.c.uuid).where(
            _conversations.c.clinic_id == clinic_id, _conversations.c.contact_uuid == contact.uuid,
        )
    )
    if conversation_id is None:
        conversation_id = uuid6()
        session.execute(insert(_conversations).values(
            uuid=conversation_id, clinic_id=clinic_id, contact_uuid=contact.uuid, created_at=now,
        ))
    return contact, conversation_id


def migrate_owner_cabinet_chats(session: Session) -> None:
    """Copy Owner Cabinet history in the caller's transaction."""
    account_groups: dict[tuple[UUID, int], list[UUID]] = defaultdict(list)
    for clinic_id, raw_id, owner_id in session.execute(
        select(_identities.c.tenant_id, _identities.c.telegram_user_id, _identities.c.owner_account_uuid)
        .where(_identities.c.tenant_id.is_not(None))
    ):
        raw_id = raw_id.strip()
        if re.fullmatch(r"\+?[0-9]+", raw_id) and 0 < (user_id := int(raw_id)) < 2**63:
            account_groups[clinic_id, user_id].append(owner_id)

    write_messages = insert(_messages).on_conflict_do_nothing(
        index_elements=[_messages.c.source_chat_message_uuid],
        index_where=_messages.c.source_chat_message_uuid.is_not(None),
    )
    for (clinic_id, user_id), owner_ids in sorted(account_groups.items()):
        threads = session.execute(_owner_threads(clinic_id, owner_ids)).all()
        thread_patients = {
            thread_id: patient_id if clinic_client is not None else None
            for thread_id, patient_id, clinic_client in threads
        }
        if not thread_patients:
            continue

        with session.execute(_uncopied_messages(list(thread_patients))) as messages:
            batches = messages.partitions()
            first_batch = next(batches, None)
            if first_batch is None:
                continue
            contact, conversation_id = _open_contact(session, clinic_id, user_id)
            for batch in chain((first_batch,), batches):
                _copy_messages(session, write_messages, batch, clinic_id, conversation_id, thread_patients)

        if contact.client_uuid is None:
            client_ids = set(session.scalars(
                select(_registrations.c.client_uuid)
                .join(_clients, _clients.c.uuid == _registrations.c.client_uuid)
                .where(
                    _registrations.c.owner_account_uuid.in_(owner_ids),
                    _registrations.c.status == "accepted",
                    _clients.c.tenant_id == clinic_id,
                )
            ))
            if len(client_ids) == 1:
                client_id = client_ids.pop()
                if all(patient_id is None or patient_client == client_id for _, patient_id, patient_client in threads):
                    session.execute(
                        update(_contacts)
                        .where(_contacts.c.uuid == contact.uuid)
                        .values(client_uuid=client_id, updated_at=utc_now())
                    )


def _copy_messages(session, statement, messages, clinic_id, conversation_id, thread_patients) -> None:
    rows = []
    for message in messages:
        content_type, byte_size = message.content_type, message.byte_size
        supported = content_type in ALLOWED_CONTENT_TYPES and 0 <= byte_size <= MAX_ATTACHMENT_BYTES
        rows.append({
            "uuid": uuid6(),
            "clinic_id": clinic_id,
            "conversation_uuid": conversation_id,
            "source_chat_message_uuid": message.uuid,
            "origin": "owner_cabinet",
            "channel": "telegram",
            "occurred_at": message.created_at,
            "direction": "inbound" if message.author_kind == "owner" else "outbound",
            "author_user_id": message.author_id,
            "author_label": message.author_label,
            "patient_uuid": thread_patients[message.thread_uuid],
            "body": message.body,
            "attachment_storage_key": message.storage_key if supported else None,
            "attachment_content_type": content_type if supported else None,
            "attachment_byte_size": byte_size if supported else None,
            "unsupported_attachment": bool(message.extra_uploads or (message.storage_key is not None and not supported)),
            "created_at": utc_now(),
        })
    session.execute(statement, rows)
