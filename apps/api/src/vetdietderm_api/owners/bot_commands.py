import asyncio
import re
from collections import Counter
from datetime import timedelta
from itertools import groupby
from uuid import UUID, uuid4

from fastapi import HTTPException, UploadFile
from loguru import logger
from sqlalchemy import ColumnElement, exists, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session, aliased, joinedload

from vetdietderm_api.attachments import storage
from vetdietderm_api.clock import utc_now
from vetdietderm_api.db import get_session_factory
from vetdietderm_api.messaging.content import read_command_file
from vetdietderm_api.messaging.models import ConversationMessage
from vetdietderm_api.owners import telegram
from vetdietderm_api.owners.bot_crypto import decrypt_credential, scrub_secrets
from vetdietderm_api.owners.command_replies import plain_document, render_reply, validate_https_link
from vetdietderm_api.owners.models import (
    ClinicBot, ClinicBotCommand, ClinicBotCommandFile, ClinicBotUnknownReply, ClinicBotUnknownReplyFile,
)
from vetdietderm_api.owners.schemas import (
    BotCommand,
    BotCommandsRead,
    BotCommandWrite,
    CommandButton,
    CommandNavigationButton,
    CommandReplyFile,
    CommandUrlButton,
    ReplyDocument,
    UnknownCommandReply,
    UnknownCommandReplyWrite,
)
from vetdietderm_api.settings import get_settings

DEFAULTS = tuple(
    BotCommand(name=name, menu_label=label, reply_text=reply, reply_document=plain_document(reply))
    for name, label, reply in (
        ("start", "Начать разговор", "Здравствуйте. Напишите, что случилось с питомцем, и клиника ответит в этом чате."),
        ("help", "Как написать в клинику", "Напишите сообщение в этот чат. Клиника увидит его и ответит здесь."),
    )
)
BUILTINS = tuple(command.name for command in DEFAULTS)
BOT_AUTHOR = "Бот клиники"
NAME = r"[a-zA-Z0-9_]{1,32}"
EXACT_COMMAND = re.compile(rf"/({NAME})(?:@([a-zA-Z0-9_]+))?")
COMMAND_CALLBACK = re.compile(r"cmd:(unknown:)?([0-9a-f]{32})")
CONTACT_ACKNOWLEDGEMENT = "Запрос передан клинике. Сотрудник ответит в этом чате."
MAX_COMMANDS = 100
COMMAND_LIMIT_ERROR = "Можно сохранить не более 100 команд"
BUILTIN_ERROR = "Команды /start и /help всегда включены и их нельзя удалить"
DRAFT_FILE_SWEEP_SECONDS = 60 * 60
# A file row is attached once it carries this column; until then it belongs to an editor draft.
FILE_LINKS = ((ClinicBotCommandFile, "command_uuid"), (ClinicBotUnknownReplyFile, "position"))


def active_commands(db: Session, clinic: UUID) -> list[BotCommand]:
    rows = db.scalars(select(ClinicBotCommand).where(ClinicBotCommand.clinic_id == clinic)
                      .options(joinedload(ClinicBotCommand.files)).order_by(ClinicBotCommand.sort_order)).unique()
    return [BotCommand.model_validate(row, from_attributes=True) for row in rows] or list(DEFAULTS)


def read_commands(db: Session, clinic: UUID) -> BotCommandsRead:
    bot = db.get(ClinicBot, clinic)
    return BotCommandsRead(commands=active_commands(db, clinic),
                           command_menu_status=bot.command_menu_status if bot else "unsent",
                           command_menu_error=bot.command_menu_error if bot else None,
                           flow_running=bool(bot and bot.flow_running))


def command_callback_data(button_id: UUID, *, unknown_reply: bool = False) -> str:
    return f"cmd:{'unknown:' if unknown_reply else ''}{button_id.hex}"


def command_reply_markup(buttons: list[CommandButton], *, unknown_reply: bool = False) -> dict | None:
    if not buttons:
        return None
    keyboard = []
    ordered = sorted(buttons, key=lambda button: (button.row, button.order))
    for _, row in groupby(ordered, key=lambda button: button.row):
        keys = []
        for button in row:
            if isinstance(button, CommandUrlButton):
                keys.append({"text": button.label, "url": button.url})
            else:
                assert button.id is not None
                keys.append({"text": button.label, "callback_data": command_callback_data(button.id, unknown_reply=unknown_reply)})
        keyboard.append(keys)
    return {"inline_keyboard": keyboard}


def _validated_buttons(
    buttons: list[CommandButton], command_names: set[str] | None, used_ids: set[UUID],
) -> list[CommandButton]:
    if len(buttons) > 15 or any(count > 3 for count in Counter(button.row for button in buttons).values()):
        raise HTTPException(422, "В ответе не больше 15 кнопок, не больше 3 в одном ряду")
    validated = []
    for button in buttons:
        if not 1 <= len(button.label) <= 64 or "\x00" in button.label:
            raise HTTPException(422, "Текст кнопки должен содержать от 1 до 64 символов")
        button_id = button.id or uuid4()
        if len(command_callback_data(button_id, unknown_reply=True).encode("utf-8")) > 64:
            raise HTTPException(422, "Идентификатор кнопки не помещается в Telegram")
        if button_id in used_ids:
            raise HTTPException(422, "Идентификатор кнопки указан дважды")
        used_ids.add(button_id)
        updates = {"id": button_id}
        if isinstance(button, CommandNavigationButton):
            name = button.command_name.removeprefix("/").lower()
            if command_names is not None and name not in command_names:
                raise HTTPException(422, "Кнопка ссылается на команду, которой нет")
            updates["command_name"] = name
        elif isinstance(button, CommandUrlButton):
            validate_https_link(button.url)
        validated.append(button.model_copy(update=updates))
    return validated


def _validated_reply_text(document: ReplyDocument, file_ids: list[UUID], *, required: bool = True) -> str:
    if len(file_ids) > 5:
        raise HTTPException(422, "К ответу можно прикрепить не более 5 файлов")
    if len(set(file_ids)) != len(file_ids):
        raise HTTPException(422, "Файл указан дважды")
    reply = render_reply(document, allow_empty=True)
    if required and not reply.reply_text and not file_ids:
        raise HTTPException(422, "Добавьте текст или файл")
    return reply.reply_text


def validated_commands(
    commands: list[BotCommandWrite], *, stored_names: list[str] | None = None, dialogue_only: set[str] | None = None,
) -> list[BotCommand]:
    if len(commands) > MAX_COMMANDS:
        raise HTTPException(422, COMMAND_LIMIT_ERROR)
    by_name: dict[str, BotCommand] = {}
    used_files: set[UUID] = set()
    for command in commands:
        if not re.fullmatch(NAME, command.name):
            raise HTTPException(422, "Имя команды должно содержать от 1 до 32 латинских букв, цифр или знаков подчёркивания")
        name = command.name.lower()
        if name in by_name:
            raise HTTPException(422, f"Команда /{name} указана дважды")
        if name in BUILTINS and not command.enabled:
            raise HTTPException(422, BUILTIN_ERROR)
        if len(command.menu_label) > 256 or (command.show_in_menu and not command.menu_label.strip()):
            raise HTTPException(422, "Название в меню должно содержать от 1 до 256 символов")
        if "\x00" in command.menu_label:
            raise HTTPException(422, "Текст содержит недопустимый нулевой символ")
        if not used_files.isdisjoint(command.file_ids):
            raise HTTPException(422, "Файл указан дважды")
        reply_text = _validated_reply_text(command.reply_document, command.file_ids, required=name not in (dialogue_only or set()))
        used_files.update(command.file_ids)
        by_name[name] = BotCommand(name=name, menu_label=command.menu_label,
                                   reply_document=command.reply_document, reply_text=reply_text,
                                   buttons=command.buttons, enabled=command.enabled, show_in_menu=command.show_in_menu,
                                   file_ids=command.file_ids, plugin=command.plugin)
    if not all(name in by_name for name in BUILTINS):
        raise HTTPException(422, BUILTIN_ERROR)
    command_names = set(by_name)
    removed_names = set(stored_names or ()) - command_names
    if removed_names:
        assert stored_names is not None
        referrers: dict[str, list[str]] = {}
        for name in dict.fromkeys([*stored_names, *by_name]):
            if name not in by_name:
                continue
            targets = {button.command_name.removeprefix("/").lower() for button in by_name[name].buttons
                       if isinstance(button, CommandNavigationButton)}
            for target in targets & removed_names:
                referrers.setdefault(target, []).append(f"/{name}")
        for name in stored_names:
            if name in referrers:
                raise HTTPException(422, "Команду нельзя удалить: на неё ссылаются " + ", ".join(referrers[name]))
    used_ids: set[UUID] = set()
    for command in by_name.values():
        command.buttons = _validated_buttons(command.buttons, command_names, used_ids)
    return list(by_name.values())


def _refresh_callback_subscription(bot: ClinicBot, token: str) -> None:
    """Ask Telegram to deliver inline-button presses to the current webhook."""
    from vetdietderm_api.owners.clinic_bots import WEBHOOK_PATH

    settings = get_settings()
    base_url = settings.TELEGRAM_PUBLIC_BASE_URL
    key = settings.CLINIC_BOT_ENCRYPTION_KEY
    if not base_url or not key:
        return
    secret = decrypt_credential(bot.webhook_secret_ciphertext, key)
    if secret:
        telegram.set_webhook(token, f"{base_url}{WEBHOOK_PATH}{bot.integration_id}", secret)


def publish_menu(db: Session, bot: ClinicBot, token: str | None, commands: list[BotCommand]) -> None:
    menu = [{"command": cmd.name, "description": cmd.menu_label}
            for cmd in commands if cmd.enabled and cmd.show_in_menu]
    synced = False
    if token:
        synced = telegram.set_my_commands(token, menu)
        _refresh_callback_subscription(bot, token)
    bot.command_menu_status = "synced" if synced else "failed"
    bot.command_menu_error = None if synced else scrub_secrets("Меню Telegram не обновлено", (token,))
    db.commit()


def _delete_file(key: str) -> None:
    try:
        storage.delete_file(key)
    except OSError as exc:
        logger.warning("Command attachment cleanup failed for {} ({})", key, type(exc).__name__)


def _saved_file_scope(
    file_model: type[ClinicBotCommandFile] | type[ClinicBotUnknownReplyFile], link: str,
    selected_ids: set[UUID], draft_id: UUID | None,
) -> ColumnElement[bool]:
    # Unselected rows in this scope are deleted by the save. Other drafts' uploads stay out of it.
    scope = [getattr(file_model, link).is_not(None), file_model.uuid.in_(selected_ids)]
    if draft_id is not None:
        scope.append(file_model.draft_id == draft_id)
    return or_(*scope)


def read_unknown_reply(db: Session, clinic: UUID) -> UnknownCommandReply:
    row = db.scalars(select(ClinicBotUnknownReply).where(ClinicBotUnknownReply.clinic_id == clinic)
                     .options(joinedload(ClinicBotUnknownReply.files))).unique().one_or_none()
    if row is None:
        return UnknownCommandReply(reply_document=plain_document(""), reply_text="")
    return UnknownCommandReply.model_validate(row, from_attributes=True)


def _ensure_unknown_reply(db: Session, clinic: UUID) -> None:
    db.execute(insert(ClinicBotUnknownReply).values(
        clinic_id=clinic, reply_document=plain_document("").model_dump(mode="json"), reply_text="",
    ).on_conflict_do_nothing(index_elements=[ClinicBotUnknownReply.clinic_id]))


def save_unknown_reply(db: Session, clinic: UUID, draft: UnknownCommandReplyWrite) -> UnknownCommandReply:
    result, removed_keys = stage_unknown_reply(db, clinic, draft)
    db.commit()
    _delete_unreferenced_files(db, removed_keys)
    return result


def stage_unknown_reply(db: Session, clinic: UUID, draft: UnknownCommandReplyWrite):
    reply_text = _validated_reply_text(draft.reply_document, draft.file_ids, required=draft.enabled)
    # Use the command writer and intake's bot lock order.
    db.get(ClinicBot, clinic, with_for_update=True)
    _ensure_unknown_reply(db, clinic)
    row = db.get_one(ClinicBotUnknownReply, clinic, with_for_update=True)
    names = {command.name for command in active_commands(db, clinic)} if draft.enabled else None
    buttons = _validated_buttons(draft.buttons, names, set())
    selected_ids = set(draft.file_ids)
    files = {file.uuid: file for file in db.scalars(select(ClinicBotUnknownReplyFile).where(
        ClinicBotUnknownReplyFile.clinic_id == clinic,
        _saved_file_scope(ClinicBotUnknownReplyFile, "position", selected_ids, draft.draft_id),
    ).with_for_update())}
    if not selected_ids.issubset(files):
        raise HTTPException(422, "Файл не найден")

    row.enabled = draft.enabled
    row.reply_document = draft.reply_document.model_dump(mode="json")
    row.reply_text = reply_text
    row.buttons = [button.model_dump(mode="json") for button in buttons]
    for position, file_id in enumerate(draft.file_ids):
        files[file_id].position = position
    removed_keys = set()
    for file_id in files.keys() - selected_ids:
        removed_keys.add(files[file_id].storage_key)
        db.delete(files[file_id])
    result = UnknownCommandReply(
        enabled=draft.enabled, reply_document=draft.reply_document, reply_text=reply_text,
        buttons=buttons, file_ids=draft.file_ids,
        files=[CommandReplyFile.model_validate(files[file_id]) for file_id in draft.file_ids],
    )
    return result, removed_keys


def upload_command_file(
    db: Session, clinic: UUID, file: UploadFile, *, unknown_reply: bool = False, draft_id: UUID | None = None,
) -> CommandReplyFile:
    attachment = read_command_file(file)
    file_model = ClinicBotCommandFile
    if unknown_reply:
        _ensure_unknown_reply(db, clinic)
        file_model = ClinicBotUnknownReplyFile
    key = storage.write_bytes(attachment.content_type, attachment.payload, extension=attachment.extension)
    row = file_model(
        clinic_id=clinic, storage_key=key, content_type=attachment.content_type,
        byte_size=len(attachment.payload), attachment_kind=attachment.kind, file_name=attachment.file_name,
        draft_id=draft_id,
    )
    try:
        db.add(row)
        db.flush()
        result = CommandReplyFile.model_validate(row)
    except Exception:
        _delete_file(key)
        raise
    try:
        db.commit()
    except DBAPIError as exc:
        if not exc.connection_invalidated:
            _delete_file(key)
        raise
    return result


def _delete_unreferenced_files(db: Session, keys: set[str]) -> None:
    # Runs after the commit that removed the file rows. Intake reads file rows under the bot
    # share lock, so every message that reuses one of these keys is already committed.
    if keys:
        referenced_keys = set(db.scalars(
            select(ConversationMessage.attachment_storage_key)
            .where(ConversationMessage.attachment_storage_key.in_(keys))
            .union(
                select(ClinicBotCommandFile.storage_key).where(ClinicBotCommandFile.storage_key.in_(keys)),
                select(ClinicBotUnknownReplyFile.storage_key).where(ClinicBotUnknownReplyFile.storage_key.in_(keys)),
            )
        ))
        for key in keys - referenced_keys:
            _delete_file(key)


def sweep_draft_files(db: Session) -> None:
    """Delete uploads of drafts that have had no new upload for the configured TTL."""
    cutoff = utc_now() - timedelta(seconds=get_settings().BOT_COMMAND_DRAFT_FILE_TTL_SECONDS)
    from vetdietderm_bot_builder.models import IntakeDraft, IntakeVersion
    removed_keys = set()
    for file_model, link in FILE_LINKS:
        newer = aliased(file_model)
        active_draft = exists().where(
            newer.clinic_id == file_model.clinic_id, newer.draft_id == file_model.draft_id,
            getattr(newer, link).is_(None), newer.created_at >= cutoff,
        )
        # A save attaching one of these rows holds its lock; skip it rather than wait.
        for file in db.scalars(select(file_model).where(
            getattr(file_model, link).is_(None), file_model.created_at < cutoff, ~active_draft,
        ).with_for_update(skip_locked=True)):
            # Saved workspace uploads and immutable message attachments survive the draft TTL.
            if any(db.scalar(select(model.clinic_id).where(
                model.clinic_id == file.clinic_id,
                model.definition.contains({"retained_files": [str(file.uuid)]}),
            ).limit(1)) for model in (IntakeDraft, IntakeVersion)):
                continue
            removed_keys.add(file.storage_key)
            db.delete(file)
    db.commit()
    if removed_keys:
        logger.info("Removed {} abandoned command draft files", len(removed_keys))
    _delete_unreferenced_files(db, removed_keys)


def _sweep_draft_files_once() -> None:
    try:
        with get_session_factory()() as db:
            sweep_draft_files(db)
    except Exception as exc:
        logger.warning("Command draft file sweep failed ({})", type(exc).__name__)


@logger.catch
async def run_draft_file_sweeper() -> None:
    loop = asyncio.get_running_loop()
    while True:
        future = loop.run_in_executor(None, _sweep_draft_files_once)
        try:
            await asyncio.shield(future)
        except asyncio.CancelledError:
            await asyncio.gather(future, return_exceptions=True)
            raise
        await asyncio.sleep(min(DRAFT_FILE_SWEEP_SECONDS, get_settings().BOT_COMMAND_DRAFT_FILE_TTL_SECONDS))


def _duplicate_command(source: BotCommand, reserved_names: set[str]) -> BotCommand:
    for index in range(2, len(reserved_names) + 3):
        suffix = f"_{index}"
        name = source.name[:32 - len(suffix)] + suffix
        if name not in reserved_names:
            return source.model_copy(update={
                "name": name, "enabled": False, "show_in_menu": False,
                "buttons": [button.model_copy(update={"id": uuid4()}) for button in source.buttons],
                "file_ids": [],
            })
    raise HTTPException(422, "Не удалось подобрать уникальное имя копии")


def _store_commands(
    db: Session, clinic: UUID, commands: list[BotCommand], *,
    duplicate_source: BotCommand | None, copied_keys: list[str], draft_id: UUID | None,
) -> set[str]:
    selected_ids = {file_id for command in commands for file_id in command.file_ids}
    files = {file.uuid: file for file in db.scalars(select(ClinicBotCommandFile).where(
        ClinicBotCommandFile.clinic_id == clinic,
        _saved_file_scope(ClinicBotCommandFile, "command_uuid", selected_ids, draft_id),
    ).with_for_update())}
    if not selected_ids.issubset(files):
        raise HTTPException(422, "Файл не найден")

    existing = {row.name: row for row in db.scalars(select(ClinicBotCommand).where(
        ClinicBotCommand.clinic_id == clinic,
    ))}
    saved = {}
    for index, command in enumerate(commands):
        row = existing.pop(command.name, None)
        if row is None:
            row = ClinicBotCommand(clinic_id=clinic, name=command.name)
            db.add(row)
        row.sort_order = index
        row.is_builtin = command.name in BUILTINS
        for field, value in command.model_dump(mode="json", exclude={"name", "files", "file_ids"}).items():
            setattr(row, field, value)
        saved[command.name] = row
    db.flush()

    for command in commands:
        for position, file_id in enumerate(command.file_ids):
            file = files[file_id]
            file.command_uuid = saved[command.name].uuid
            file.position = position
    if duplicate_source is not None:
        for position, file_id in enumerate(duplicate_source.file_ids):
            source = files[file_id]
            try:
                original = storage.resolve_file(source.storage_key)
                key = storage.write_bytes(source.content_type, original.read_bytes(), extension=original.suffix)
            except FileNotFoundError as exc:
                raise HTTPException(422, "Файл не найден") from exc
            copied_keys.append(key)
            db.add(ClinicBotCommandFile(
                clinic_id=clinic, command_uuid=saved[commands[-1].name].uuid, position=position,
                storage_key=key, content_type=source.content_type, byte_size=source.byte_size,
                attachment_kind=source.attachment_kind, file_name=source.file_name,
            ))
    removed_keys = set()
    for file_id in files.keys() - selected_ids:
        file = files[file_id]
        removed_keys.add(file.storage_key)
        db.delete(file)
    db.flush()
    for row in existing.values():
        db.delete(row)
    return removed_keys


def retain_omitted_plugins(drafts: list[BotCommandWrite], existing: list[BotCommandWrite]) -> list[BotCommandWrite]:
    plugins = {command.name.lower(): command.plugin for command in existing}
    return [
        command if "plugin" in command.model_fields_set
        else command.model_copy(update={"plugin": plugins.get(command.name.lower())})
        for command in drafts
    ]


def replace_commands(
    db: Session, clinic: UUID, drafts: list[BotCommandWrite], *, duplicate_command: str | None = None,
    draft_id: UUID | None = None, unknown: UnknownCommandReplyWrite | None = None,
    dialogue_only: set[str] | None = None,
) -> BotCommandsRead:
    bot = db.get(ClinicBot, clinic, with_for_update=True)
    existing_commands = active_commands(db, clinic)
    stored_names = [command.name for command in existing_commands]
    drafts = retain_omitted_plugins(drafts, existing_commands)
    commands = validated_commands(drafts, stored_names=stored_names, dialogue_only=dialogue_only)
    duplicate_source = None
    if duplicate_command is not None:
        if len(commands) == MAX_COMMANDS:
            raise HTTPException(422, COMMAND_LIMIT_ERROR)
        by_name = {command.name: command for command in commands}
        duplicate_source = by_name.get(duplicate_command.lower())
        if duplicate_source is None:
            raise HTTPException(422, "Команда для копирования не найдена")
        commands.append(_duplicate_command(duplicate_source, set(stored_names) | by_name.keys()))
    if bot and bot.flow and not set(bot.flow["entries"]).issubset(cmd.name for cmd in commands):
        raise HTTPException(409, "Remove the command from the bot flow first")
    copied_keys: list[str] = []
    try:
        removed_keys = _store_commands(db, clinic, commands, duplicate_source=duplicate_source,
                                       copied_keys=copied_keys, draft_id=draft_id)
        if unknown is not None:
            db.flush()
            _, removed = stage_unknown_reply(db, clinic, unknown)
            removed_keys.update(removed)
        if bot:
            bot.command_menu_status = "unsent"
            bot.command_menu_error = None
    except Exception:
        for key in copied_keys:
            _delete_file(key)
        raise
    try:
        db.commit()
    except DBAPIError as exc:
        if not exc.connection_invalidated:
            for key in copied_keys:
                _delete_file(key)
        raise
    _delete_unreferenced_files(db, removed_keys)
    if bot and bot.status == "connected":
        token = decrypt_credential(bot.token, get_settings().CLINIC_BOT_ENCRYPTION_KEY)
        publish_menu(db, bot, token, commands)
    return read_commands(db, clinic)
