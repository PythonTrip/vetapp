import re
from collections import Counter
from itertools import groupby
from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from vetdietderm_api.owners import telegram
from vetdietderm_api.owners.bot_crypto import decrypt_credential, scrub_secrets
from vetdietderm_api.owners.command_replies import plain_document, render_reply, validate_https_link
from vetdietderm_api.owners.models import ClinicBot, ClinicBotCommand
from vetdietderm_api.owners.schemas import (
    BotCommand,
    BotCommandsRead,
    BotCommandWrite,
    CommandButton,
    CommandNavigationButton,
    CommandUrlButton,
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
COMMAND_CALLBACK = re.compile(r"cmd:([0-9a-f]{32})")
CONTACT_ACKNOWLEDGEMENT = "Запрос передан клинике. Сотрудник ответит в этом чате."


def active_commands(db: Session, clinic: UUID) -> list[BotCommand]:
    rows = db.scalars(select(ClinicBotCommand).where(ClinicBotCommand.clinic_id == clinic)
                      .order_by(ClinicBotCommand.sort_order))
    return [BotCommand.model_validate(row, from_attributes=True) for row in rows] or list(DEFAULTS)


def read_commands(db: Session, clinic: UUID) -> BotCommandsRead:
    bot = db.get(ClinicBot, clinic)
    return BotCommandsRead(commands=active_commands(db, clinic),
                           command_menu_status=bot.command_menu_status if bot else "unsent",
                           command_menu_error=bot.command_menu_error if bot else None)


def _callback_data(button_id: UUID) -> str:
    return f"cmd:{button_id.hex}"


def command_reply_markup(buttons: list[CommandButton]) -> dict | None:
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
                keys.append({"text": button.label, "callback_data": _callback_data(button.id)})
        keyboard.append(keys)
    return {"inline_keyboard": keyboard}


def _validated_buttons(
    buttons: list[CommandButton], command_names: set[str], used_ids: set[UUID],
) -> list[CommandButton]:
    if len(buttons) > 15 or any(count > 3 for count in Counter(button.row for button in buttons).values()):
        raise HTTPException(422, "В ответе не больше 15 кнопок, не больше 3 в одном ряду")
    validated = []
    for button in buttons:
        if not 1 <= len(button.label) <= 64 or "\x00" in button.label:
            raise HTTPException(422, "Текст кнопки должен содержать от 1 до 64 символов")
        button_id = button.id or uuid4()
        if len(_callback_data(button_id).encode("utf-8")) > 64:
            raise HTTPException(422, "Идентификатор кнопки не помещается в Telegram")
        if button_id in used_ids:
            raise HTTPException(422, "Идентификатор кнопки указан дважды")
        used_ids.add(button_id)
        updates = {"id": button_id}
        if isinstance(button, CommandNavigationButton):
            name = button.command_name.removeprefix("/").lower()
            if name not in command_names:
                raise HTTPException(422, "Кнопка ссылается на команду, которой нет")
            updates["command_name"] = name
        elif isinstance(button, CommandUrlButton):
            validate_https_link(button.url)
        validated.append(button.model_copy(update=updates))
    return validated


def validated_commands(commands: list[BotCommandWrite]) -> list[BotCommand]:
    by_name = {}
    for command in commands:
        if not re.fullmatch(NAME, command.name):
            raise HTTPException(422, "Имя команды должно содержать от 1 до 32 латинских букв, цифр или знаков подчёркивания")
        name = command.name.lower()
        if name in by_name:
            raise HTTPException(422, f"Команда /{name} указана дважды")
        if not command.menu_label.strip() or len(command.menu_label) > 256:
            raise HTTPException(422, "Название в меню должно содержать от 1 до 256 символов")
        if "\x00" in command.menu_label:
            raise HTTPException(422, "Текст содержит недопустимый нулевой символ")
        reply = render_reply(command.reply_document)
        by_name[name] = BotCommand(name=name, menu_label=command.menu_label,
                                   reply_document=command.reply_document, reply_text=reply.reply_text,
                                   buttons=command.buttons, enabled=name in BUILTINS or command.enabled)
    if not all(name in by_name for name in BUILTINS):
        raise HTTPException(422, "Команды /start и /help обязательны")
    if len(by_name) > len(BUILTINS) + 10:
        raise HTTPException(422, "Можно добавить не более 10 своих команд")
    command_names = set(by_name)
    used_ids: set[UUID] = set()
    for command in by_name.values():
        command.buttons = _validated_buttons(command.buttons, command_names, used_ids)
    return [by_name.pop(name) for name in BUILTINS] + list(by_name.values())


def publish_menu(db: Session, bot: ClinicBot, token: str | None, commands: list[BotCommand]) -> None:
    menu = [{"command": cmd.name, "description": cmd.menu_label} for cmd in commands if cmd.enabled]
    synced = token and telegram.set_my_commands(token, menu)
    bot.command_menu_status = "synced" if synced else "failed"
    bot.command_menu_error = None if synced else scrub_secrets("Меню Telegram не обновлено", (token,))
    db.commit()


def replace_commands(db: Session, clinic: UUID, drafts: list[BotCommandWrite]) -> BotCommandsRead:
    commands = validated_commands(drafts)
    bot = db.get(ClinicBot, clinic, with_for_update=True)
    if bot and bot.flow and not set(bot.flow["entries"]).issubset(cmd.name for cmd in commands):
        raise HTTPException(409, "Remove the command from the bot flow first")
    db.execute(delete(ClinicBotCommand).where(ClinicBotCommand.clinic_id == clinic))
    db.add_all(ClinicBotCommand(clinic_id=clinic, sort_order=index, is_builtin=cmd.name in BUILTINS,
                                **cmd.model_dump(mode="json")) for index, cmd in enumerate(commands))
    if bot:
        bot.command_menu_status = "unsent"
        bot.command_menu_error = None
    db.commit()
    if bot and bot.status == "connected":
        token = decrypt_credential(bot.token, get_settings().CLINIC_BOT_ENCRYPTION_KEY)
        publish_menu(db, bot, token, commands)
    return read_commands(db, clinic)
