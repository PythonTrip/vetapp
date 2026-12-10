"""Shared, side-effect-free rules for a draft preview and a pinned Telegram run."""
from typing import Annotated, Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, Field

Key = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]{0,31}$")]
Label = Annotated[str, Field(max_length=80)]
Text = Annotated[str, Field(max_length=4096)]


class Option(BaseModel):
    text: Label
    target: str = ""


class IntakeStep(BaseModel):
    name: Label
    action: Literal["message", "choice", "question", "handoff"]
    text: Text
    label: Label = ""
    target: str = ""
    options: list[Option] = Field(default_factory=list, max_length=12)


class IntakeFlow(BaseModel):
    entry: str = ""
    first: str
    steps: dict[Key, IntakeStep] = Field(max_length=40)


def template() -> IntakeFlow:
    return IntakeFlow(first="reason", steps={
        "reason": IntakeStep(name="Причина", action="choice", text="По какому вопросу вы пишете?",
                             label="Причина", options=[Option(text="Хочу на приём", target="visit"),
                             Option(text="Вопрос после приёма", target="followup")]),
        "visit": IntakeStep(name="До приёма", action="question", text="С чем хотите обратиться?",
                            label="Причина визита", target="review"),
        "followup": IntakeStep(name="После приёма", action="question",
                               text="Что вы хотели бы уточнить у врача?", label="Вопрос владельца", target="review"),
        "review": IntakeStep(name="Проверка", action="handoff", text="Проверьте обращение перед отправкой."),
    })


class FieldIssue(BaseModel):
    step: str = ""
    field: str
    message: str


def validate_flow(flow: IntakeFlow, entries: list[str] | None) -> FieldIssue | None:
    if entries is not None and flow.entry not in entries:
        return FieldIssue(field="entry", message="Выберите доступную команду или кнопку запуска.")
    if flow.first not in flow.steps:
        return FieldIssue(field="first", message="Выберите первый шаг.")
    edges: dict[str, list[str]] = {}
    for key, step in flow.steps.items():
        def error(field: str, message: str) -> FieldIssue:
            return FieldIssue(step=key, field=field, message=message)
        if not step.name.strip():
            return error("name", "Укажите название шага.")
        if not step.text.strip():
            return error("text", "Введите текст шага.")
        if step.action in ("choice", "question") and not step.label.strip():
            return error("label", "Укажите подпись ответа.")
        targets = []
        if step.action == "choice":
            if not step.options:
                return error("options", "Добавьте вариант ответа.")
            labels = set()
            for i, option in enumerate(step.options):
                if not option.text.strip() or option.text.strip() in labels:
                    return error(f"option-{i}", "Введите уникальное название варианта.")
                labels.add(option.text.strip())
                if option.target not in flow.steps:
                    return error(f"target-{i}", "Выберите следующий шаг для варианта.")
                targets.append(option.target)
        elif step.action != "handoff":
            if step.target not in flow.steps:
                return error("target", "Выберите следующий шаг.")
            targets.append(step.target)
        edges[key] = targets
    reachable = set()
    pending = [flow.first]
    while pending:
        key = pending.pop()
        if key not in reachable:
            reachable.add(key)
            pending.extend(edges[key])
    finished = {key for key in reachable if flow.steps[key].action == "handoff"}
    while True:
        previous = len(finished)
        finished.update(key for key in reachable if any(t in finished for t in edges[key]))
        if len(finished) == previous:
            break
    for key in flow.steps:
        if key in reachable - finished:
            field = "target-0" if flow.steps[key].action == "choice" else "target"
            return FieldIssue(step=key, field=field, message="Из этой ветки нельзя дойти до передачи сотруднику.")
    return None


class Answer(BaseModel):
    label: str
    value: str


class Visit(BaseModel):
    step: str
    answer: Answer | None = None


class IntakeState(BaseModel):
    run_id: UUID = Field(default_factory=uuid4)
    path: list[Visit]
    hinted: set[str] = Field(default_factory=set)
    showing_hint: bool = False
    status: Literal["active", "review", "confirmed", "cancelled"] = "active"

    def current_branch(self) -> list[Visit]:
        # Keep the full walk for Back. Re-entering a step replaces its old branch in the summary.
        branch: dict[str, Visit] = {}
        for visit in self.path:
            if visit.step in branch:
                while branch.popitem()[0] != visit.step:
                    pass
            branch[visit.step] = visit
        return list(branch.values())

    def answers(self) -> list[Answer]:
        return [v.answer for v in self.current_branch() if v.answer is not None]


class IntakeEvent(BaseModel):
    kind: Literal["text", "button"]
    value: Text


class ConfirmedIntake(BaseModel):
    run_id: UUID
    reason: str | None
    answers: list[Answer]


def confirmed_intake(flow: IntakeFlow, state: IntakeState) -> ConfirmedIntake | None:
    if state.status != "confirmed":
        return None
    reason = next((v.answer.value for v in state.current_branch() if v.answer and flow.steps[v.step].action == "choice"), None)
    return ConfirmedIntake(run_id=state.run_id, reason=reason, answers=state.answers())


class Button(BaseModel):
    text: str
    value: str


class Prompt(BaseModel):
    text: str
    buttons: list[Button]


def present(flow: IntakeFlow, state: IntakeState) -> Prompt:
    step = flow.steps[state.path[-1].step]
    buttons = []
    text = step.text
    reviewing = state.status == "review" or step.action == "handoff"
    if state.status == "cancelled":
        return Prompt(text="Опрос отменён.", buttons=[])
    if state.status == "confirmed":
        return Prompt(text="Обращение подтверждено.", buttons=[])
    if reviewing:
        text = step.text if step.action == "handoff" else "Проверьте обращение перед отправкой."
        text += "".join(f"\n{a.label}: {a.value}" for a in state.answers())
        buttons.append(Button(value="confirm", text="Отправить в клинику"))
    elif step.action == "choice":
        buttons.extend(Button(value=f"option-{i}", text=o.text) for i, o in enumerate(step.options))
        if state.path[-1].step in state.hinted:
            if state.showing_hint:
                text = "Выберите вариант ответа.\n" + text
            buttons.append(Button(value="handoff", text="Передать сотруднику"))
    elif step.action == "message":
        buttons.append(Button(value="next", text="Далее"))
    if len(state.path) > 1 or state.status == "review":
        buttons.append(Button(value="back", text="Исправить" if reviewing else "Назад"))
    buttons.append(Button(value="cancel", text="Отменить"))
    return Prompt(text=text, buttons=buttons)


def advance(flow: IntakeFlow, state: IntakeState, event: IntakeEvent) -> bool:
    """Mutate this run only. False suppresses a duplicate hint or an inapplicable event."""
    if state.status in ("cancelled", "confirmed"):
        return False
    visit = state.path[-1]
    step = flow.steps[visit.step]
    target = step.target
    if event.kind == "button":
        if event.value not in {b.value for b in present(flow, state).buttons}:
            return False
        state.showing_hint = False
        if event.value == "cancel":
            state.status = "cancelled"
            return True
        if event.value == "confirm":
            state.status = "confirmed"
            return True
        if event.value == "handoff":
            state.status = "review"
            return True
        if event.value == "back":
            if state.status == "review":
                state.status = "active"
            else:
                state.path.pop()
            state.path[-1].answer = None
            return True
        if step.action == "choice":
            option = step.options[int(event.value.removeprefix("option-"))]
            visit.answer = Answer(label=step.label, value=option.text)
            target = option.target
    elif state.status == "review":
        return False
    elif step.action == "question" and event.value.strip():
        visit.answer = Answer(label=step.label, value=event.value)
    elif step.action == "choice":
        if visit.step in state.hinted:
            return False
        state.hinted.add(visit.step)
        state.showing_hint = True
        return True
    else:
        return False
    state.path.append(Visit(step=target))
    return True

