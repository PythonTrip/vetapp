import re
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from vetdietderm_api.messaging.content import TELEGRAM_TEXT_LIMIT
from vetdietderm_api.owners import telegram
from vetdietderm_api.owners.bot_crypto import decrypt_credential, scrub_secrets
from vetdietderm_api.owners.models import ClinicBot, ClinicBotCommand
from vetdietderm_api.owners.schemas import BotCommand, BotCommandsRead
from vetdietderm_api.settings import get_settings

DEFAULTS = (
    BotCommand(name="start", menu_label="Начать разговор",
               reply_text="Здравствуйте. Напишите, что случилось с питомцем, и клиника ответит в этом чате."),
    BotCommand(name="help", menu_label="Как написать в клинику",
               reply_text="Напишите сообщение в этот чат. Клиника увидит его и ответит здесь."),
)
BUILTINS = tuple(command.name for command in DEFAULTS)
BOT_AUTHOR = "Бот клиники"
NAME = r"[a-zA-Z0-9_]{1,32}"
EXACT_COMMAND = re.compile(rf"/({NAME})(?:@([a-zA-Z0-9_]+))?")


def active_commands(db: Session, clinic: UUID) -> list[BotCommand]:
    rows = db.scalars(select(ClinicBotCommand).where(ClinicBotCommand.clinic_id == clinic)
                      .order_by(ClinicBotCommand.sort_order))
    return [BotCommand.model_validate(row, from_attributes=True) for row in rows] or list(DEFAULTS)


def read_commands(db: Session, clinic: UUID) -> BotCommandsRead:
    bot = db.get(ClinicBot, clinic)
    return BotCommandsRead(commands=active_commands(db, clinic),
                           command_menu_status=bot.command_menu_status if bot else "unsent",
                           command_menu_error=bot.command_menu_error if bot else None)


def validated_commands(commands: list[BotCommand]) -> list[BotCommand]:
    by_name = {}
    for command in commands:
        if not re.fullmatch(NAME, command.name):
            raise HTTPException(422, "Имя команды должно содержать от 1 до 32 латинских букв, цифр или знаков подчёркивания")
        name = command.name.lower()
        if name in by_name:
            raise HTTPException(422, f"Команда /{name} указана дважды")
        if not command.menu_label.strip() or len(command.menu_label) > 256:
            raise HTTPException(422, "Название в меню должно содержать от 1 до 256 символов")
        if not command.reply_text.strip() or len(command.reply_text) > TELEGRAM_TEXT_LIMIT:
            raise HTTPException(422, f"Ответ должен содержать от 1 до {TELEGRAM_TEXT_LIMIT} символов")
        if "\x00" in command.menu_label or "\x00" in command.reply_text:
            raise HTTPException(422, "Текст содержит недопустимый нулевой символ")
        by_name[name] = command.model_copy(update={"name": name})
    if not all(name in by_name for name in BUILTINS):
        raise HTTPException(422, "Команды /start и /help обязательны")
    if len(by_name) > len(BUILTINS) + 10:
        raise HTTPException(422, "Можно добавить не более 10 своих команд")
    return [by_name.pop(name) for name in BUILTINS] + list(by_name.values())


def publish_menu(db: Session, bot: ClinicBot, token: str | None, commands: list[BotCommand]) -> None:
    menu = [{"command": cmd.name, "description": cmd.menu_label} for cmd in commands]
    synced = token and telegram.set_my_commands(token, menu)
    bot.command_menu_status = "synced" if synced else "failed"
    bot.command_menu_error = None if synced else scrub_secrets("Меню Telegram не обновлено", (token,))
    db.commit()


def replace_commands(db: Session, clinic: UUID, commands: list[BotCommand]) -> BotCommandsRead:
    commands = validated_commands(commands)
    bot = db.get(ClinicBot, clinic, with_for_update=True)
    if bot and bot.flow and not set(bot.flow["entries"]).issubset(cmd.name for cmd in commands):
        raise HTTPException(409, "Remove the command from the bot flow first")
    db.execute(delete(ClinicBotCommand).where(ClinicBotCommand.clinic_id == clinic))
    db.add_all(ClinicBotCommand(clinic_id=clinic, sort_order=index, is_builtin=cmd.name in BUILTINS,
                                **cmd.model_dump()) for index, cmd in enumerate(commands))
    if bot:
        bot.command_menu_status = "unsent"
        bot.command_menu_error = None
    db.commit()
    if bot and bot.status == "connected":
        token = decrypt_credential(bot.token, get_settings().CLINIC_BOT_ENCRYPTION_KEY)
        publish_menu(db, bot, token, commands)
    return read_commands(db, clinic)
