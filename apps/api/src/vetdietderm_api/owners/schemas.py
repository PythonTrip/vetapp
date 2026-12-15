from datetime import date, datetime
from enum import StrEnum
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator
from vetdietderm_api.messaging.attachment_kind import AttachmentKind
from vetdietderm_api.patients.schemas import Sex, Species


class OwnerProfileWrite(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=255)
    email: str = Field(min_length=3, max_length=255)
    phone: str = Field(min_length=1, max_length=64)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        value = value.strip().lower()
        if value.count("@") != 1 or any(c.isspace() for c in value) or not all(value.split("@")):
            raise ValueError("Укажите корректную электронную почту")
        return value


class OwnerProfileUpdate(OwnerProfileWrite):
    email: str = Field(max_length=255)
    phone: str = Field(max_length=64)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        return OwnerProfileWrite.normalize_email(value) if value.strip() else ""


class OwnerRegister(OwnerProfileWrite):
    code: str = Field(min_length=1, max_length=64)
    # Do not strip passwords, including leading/trailing spaces.
    password: str = Field(min_length=8, max_length=128)

    @field_validator("password", mode="wrap")
    @classmethod
    def preserve_password(cls, value, handler):
        if not isinstance(value, str) or not 8 <= len(value) <= 128:
            raise ValueError("Пароль должен содержать от 8 до 128 символов")
        return value


class OwnerLogin(BaseModel):
    code: str = Field(min_length=1, max_length=64)
    email: str = Field(max_length=255)
    password: str = Field(min_length=1, max_length=128)


class TelegramLogin(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: str = Field(min_length=1, max_length=64)
    init_data: str = Field(min_length=1, max_length=16384)


class TelegramLink(TelegramLogin, OwnerLogin):
    pass


class DoctorPreview(BaseModel):
    doctor_name: str
    organization_name: str | None


class CurrentJoinCode(DoctorPreview):
    code: str
    link: str | None = None


class OwnerRead(DoctorPreview):
    clinic_code: str | None
    uuid: UUID
    name: str
    email: str
    phone: str
    linked: bool
    telegram_linked: bool = False
    has_password: bool = True


class AnimalCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="ignore")
    name: str = Field(min_length=1, max_length=255)
    species: Species
    breed: str = Field(default="", max_length=255)
    sex: Sex = Sex.unspecified
    birth_date: date | None = None


class AnimalUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="ignore")
    name: str | None = Field(default=None, min_length=1, max_length=255)
    species: Species | None = None
    breed: str | None = Field(default=None, max_length=255)
    sex: Sex | None = None
    birth_date: date | None = None

    @field_validator("name", "species", "breed", "sex", mode="before")
    @classmethod
    def reject_null(cls, value):
        if value is None:
            raise ValueError("Поле не может быть пустым")
        return value


class AnimalRead(AnimalCreate):
    model_config = ConfigDict(from_attributes=True)
    uuid: UUID
    photo_url: str | None = None


class OwnerUploadRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    uuid: UUID
    filename: str
    content_type: str
    byte_size: int
    created_at: datetime


class AnimalMatch(BaseModel):
    owner_animal_id: UUID
    patient_uuid: UUID | None = None


class RegistrationAccept(BaseModel):
    mode: Literal["create", "link"]
    client_uuid: UUID | None = None
    matches: list[AnimalMatch] = Field(default_factory=list)


class RegistrationRead(BaseModel):
    uuid: UUID
    name: str
    email: str
    phone: str
    doctor_name: str
    organization_name: str | None
    can_accept: bool
    animals: list[AnimalRead]


class RegistrationAccepted(BaseModel):
    uuid: UUID
    client_uuid: UUID
    status: Literal["accepted"]


class OwnerCredentials(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=8, max_length=128)

    _email = field_validator("email")(OwnerProfileWrite.normalize_email.__func__)


class ReplyStyleMark(BaseModel):
    start: int = Field(strict=True, description="Inclusive Unicode code point offset")
    end: int = Field(strict=True, description="Exclusive Unicode code point offset")
    type: Literal["bold", "italic", "underline"]


class ReplyLinkMark(BaseModel):
    start: int = Field(strict=True, description="Inclusive Unicode code point offset")
    end: int = Field(strict=True, description="Exclusive Unicode code point offset")
    type: Literal["link"]
    href: str


class ReplyParagraph(BaseModel):
    text: str
    quote: bool = Field(strict=True)
    marks: list[Annotated[ReplyStyleMark | ReplyLinkMark, Field(discriminator="type")]]


class ReplyDocument(BaseModel):
    version: Literal[1]
    blocks: list[ReplyParagraph]

    @field_validator("version", mode="before")
    @classmethod
    def require_integer_version(cls, value: object) -> object:
        if type(value) is not int:
            raise ValueError("Document version must be an integer")
        return value


class CommandReplyPreview(BaseModel):
    reply_text: str
    parse_mode: Literal["HTML"] | None


class CommandButtonFields(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID | None = None
    label: str
    row: int = Field(ge=0, strict=True)
    order: int = Field(ge=0, strict=True)


class CommandNavigationButton(CommandButtonFields):
    action: Literal["command"]
    command_name: str


class CommandUrlButton(CommandButtonFields):
    action: Literal["url"]
    url: str


class CommandContactButton(CommandButtonFields):
    action: Literal["contact_clinic"]


CommandButton = Annotated[
    CommandNavigationButton | CommandUrlButton | CommandContactButton, Field(discriminator="action")
]


class BotCommandPluginSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")


class BotCommandPlugin(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["welcome", "price", "visit", "message", "contact", "questionnaire"]
    version: Literal[1]
    settings: BotCommandPluginSettings

    @field_validator("version", mode="before")
    @classmethod
    def validate_version_type(cls, value: object) -> object:
        if type(value) is not int:
            raise ValueError("Укажите целочисленную версию типа команды")
        return value


class BotCommandWrite(BaseModel):
    name: str
    menu_label: str
    reply_document: ReplyDocument
    enabled: bool = True
    show_in_menu: bool = True
    buttons: list[CommandButton] = Field(default_factory=list)
    file_ids: list[UUID] = Field(default_factory=list)
    plugin: BotCommandPlugin | None = None


class CommandReplyFile(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID = Field(validation_alias="uuid")
    file_name: str
    content_type: str
    byte_size: int
    attachment_kind: AttachmentKind


class BotCommand(BotCommandWrite):
    reply_text: str
    files: list[CommandReplyFile] = Field(default_factory=list)


class UnknownCommandReplyFields(BaseModel):
    enabled: bool = False
    reply_document: ReplyDocument
    buttons: list[CommandButton] = Field(default_factory=list)
    file_ids: list[UUID] = Field(default_factory=list)


class UnknownCommandReplyWrite(UnknownCommandReplyFields):
    draft_id: UUID | None = Field(default=None, description="Editor draft whose unused uploads the save discards")


class UnknownCommandReply(UnknownCommandReplyFields):
    reply_text: str
    files: list[CommandReplyFile] = Field(default_factory=list)


class BotCommandsWrite(BaseModel):
    commands: list[BotCommandWrite]
    duplicate_command: str | None = None
    draft_id: UUID | None = Field(default=None, description="Editor draft whose unused uploads the save discards")


class BotCommandsRead(BaseModel):
    commands: list[BotCommand]
    command_menu_status: Literal["unsent", "synced", "failed"]
    command_menu_error: str | None
    flow_running: bool


class ClinicBotStatus(StrEnum):
    connected = "connected"
    error = "error"
    disconnected = "disconnected"


class ClinicBotWebhookStatus(StrEnum):
    not_configured = "not_configured"
    active = "active"
    error = "error"


class ClinicBotRead(BaseModel):
    status: ClinicBotStatus | None = None
    webhook_status: ClinicBotWebhookStatus | None = None
    bot_id: int | None = None
    username: str | None = None
    public_url: str | None = None
    last_error: str | None = None


class ClinicBotWrite(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    token: str = Field(min_length=1, max_length=256)


class TelegramWidgetLogin(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    code: str = Field(min_length=1, max_length=64)
    id: int = Field(gt=0, lt=2**52)
    first_name: str = Field(min_length=1, max_length=255)
    last_name: str | None = Field(default=None, max_length=255)
    username: str | None = Field(default=None, max_length=255)
    photo_url: str | None = Field(default=None, max_length=2048)
    auth_date: int = Field(gt=0)
    hash: str = Field(pattern="^[a-fA-F0-9]{64}$")
