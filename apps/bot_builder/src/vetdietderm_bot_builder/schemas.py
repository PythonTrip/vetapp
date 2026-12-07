from typing import Annotated, Self

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, StringConstraints, model_validator


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


Key = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,31}$")]
Command = Annotated[str, StringConstraints(pattern=r"^[a-z0-9_]{1,32}$")]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)]
Text = Annotated[str, StringConstraints(min_length=1, max_length=4096)]
Trigger = Annotated[str, StringConstraints(min_length=1, max_length=128)]


class StateButton(Model):
    text: Label
    target: Key


class UrlButton(Model):
    text: Label
    url: HttpUrl

    @model_validator(mode="after")
    def secure_url(self) -> Self:
        if self.url.scheme != "https" or self.url.username or self.url.password:
            raise ValueError("Expected an HTTPS URL without credentials")
        return self


Row = Annotated[list[StateButton | UrlButton], Field(min_length=1, max_length=8)]


class FlowState(Model):
    text: Text
    transitions: dict[Trigger, Key] = Field(default_factory=dict, max_length=32)
    keyboard: list[Row] = Field(default_factory=list, max_length=8)


class BotFlow(Model):
    entries: dict[Command, Key] = Field(min_length=1, max_length=12)
    states: dict[Key, FlowState] = Field(min_length=1, max_length=64)

    @model_validator(mode="after")
    def valid_graph(self) -> Self:
        targets = set(self.entries.values())
        for state in self.states.values():
            if not state.text.strip() or chr(0) in state.text:
                raise ValueError("State reply must be nonempty text")
            if any(text.startswith("/") for text in state.transitions):
                raise ValueError("Use entries for command transitions")
            targets.update(state.transitions.values())
            targets.update(button.target for row in state.keyboard for button in row if isinstance(button, StateButton))
        if not targets.issubset(self.states):
            raise ValueError("Unknown target state")
        return self


class FlowRead(Model):
    revision: int
    running: bool
    definition: BotFlow | None


class RuntimeWrite(Model):
    running: bool = Field(strict=True)
