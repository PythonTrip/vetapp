"""Shared, side-effect-free rules for a draft preview and a pinned Telegram run."""
from typing import Annotated, Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, Field

from vetdietderm_api.owners.schemas import ReplyDocument

Key = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]{0,31}$")]
Label = Annotated[str, Field(max_length=80)]
Text = Annotated[str, Field(max_length=4096)]


class Option(BaseModel):
    text: Label
    target: str = ""


class FormQuestion(BaseModel):
    text: Text
    options: list[Label] = Field(default_factory=list, max_length=12)


class SharedForm(BaseModel):
    title: Label
    questions: list[FormQuestion] = Field(max_length=399)


class IntakeStep(BaseModel):
    name: Label
    action: Literal["message", "choice", "question", "handoff", "transition", "end"]
    text: Text
    label: Label = ""
    target: str = ""
    owner: str = ""
    document: ReplyDocument | None = None
    file_ids: list[UUID] = Field(default_factory=list, max_length=5)
    options: list[Option] = Field(default_factory=list, max_length=12)
    form_id: str = ""
    success_text: Text = ""


class IntakeFlow(BaseModel):
    entry: str = ""
    first: str
    steps: dict[Key, IntakeStep] = Field(max_length=400)
    routes: dict[str, str] = Field(default_factory=dict, max_length=200)
    introductions: list[str] = Field(default_factory=list)
    forms: dict[Key, SharedForm] = Field(default_factory=dict)

    def starts(self) -> dict[str, str]:
        return self.routes or ({self.entry: self.first} if self.entry else {})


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


def validate_forms(flow: IntakeFlow) -> FieldIssue | None:
    for form in flow.forms.values():
        if not form.title.strip() or not form.questions:
            return FieldIssue(field="forms", message="Укажите название и добавьте вопросы анкеты.")
        for question in form.questions:
            options = {option.strip() for option in question.options}
            if not question.text.strip() or (question.options and (
                "" in options or len(options) < 2 or len(options) != len(question.options)
            )):
                return FieldIssue(field="forms", message="Введите вопрос и от двух до двенадцати уникальных вариантов, если они нужны.")
    return None


def validate_form_steps(flow: IntakeFlow, edges: dict[str, list[str]]) -> FieldIssue | None:
    linked = {key: step for key, step in flow.steps.items() if step.form_id}
    incoming: dict[str, list[str]] = {key: [] for key in linked}
    for key, targets in edges.items():
        for target in set(targets) & linked.keys():
            incoming[target].append(key)
    visited: set[str] = set()
    for root, step in linked.items():
        if any(flow.steps[key].form_id == step.form_id for key in incoming[root]):
            continue
        form = flow.forms.get(step.form_id)
        issue = FieldIssue(step=root, field="form_id", message="Проверьте последовательность вопросов анкеты.")
        if form is None:
            return issue
        cursor = root
        previous = None
        for question in form.questions:
            current = linked.get(cursor)
            expected_action = "choice" if question.options else "question"
            if (current is None or current.form_id != step.form_id or cursor in visited
                    or current.action != expected_action or current.text != question.text
                    or [option.text for option in current.options] != question.options
                    or (expected_action == "choice" and len({option.target for option in current.options}) != 1)
                    or (previous is not None and (incoming[cursor] != [previous] or cursor in flow.starts().values()))):
                return issue
            visited.add(cursor)
            previous, cursor = cursor, current.options[0].target if question.options else current.target
        if cursor in linked and linked[cursor].form_id == step.form_id:
            return issue
    for key in linked.keys() - visited:
        return FieldIssue(step=key, field="form_id", message="Уберите цикл из вопросов анкеты.")
    return None


def validate_flow(flow: IntakeFlow, entries: list[str] | None) -> FieldIssue | None:
    issue = validate_forms(flow)
    if issue:
        return issue
    if entries is not None and (not flow.starts() or any(k not in entries for k in flow.starts())):
        return FieldIssue(field="entry", message="Выберите доступную команду или кнопку запуска.")
    if flow.first not in flow.steps or any(k not in flow.steps for k in flow.routes.values()):
        return FieldIssue(field="first", message="Выберите первый шаг.")
    edges: dict[str, list[str]] = {}
    for key, step in flow.steps.items():
        def error(field: str, message: str) -> FieldIssue:
            return FieldIssue(step=key, field=field, message=message)
        if not step.name.strip():
            return error("name", "Укажите название шага.")
        if step.action != "transition" and not step.text.strip() and not (
            step.action in ("message", "end") and step.file_ids
        ):
            return error("text", "Введите текст шага.")
        if step.action in ("choice", "question") and not step.label.strip():
            return error("label", "Укажите подпись ответа.")
        targets = []
        if step.action == "choice" or (step.action == "message" and step.options):
            if not step.options:
                return error("options", "Добавьте вариант ответа.")
            labels = set()
            for i, option in enumerate(step.options):
                if not option.text.strip() or option.text.strip() in labels:
                    return error(f"option-{i}", "Введите уникальное название варианта.")
                labels.add(option.text.strip())
                if step.action == "message" and option.target.startswith("https://"):
                    continue
                if option.target.startswith("/") and (entries is None or option.target[1:] in entries):
                    continue
                if option.target not in flow.steps:
                    return error(f"target-{i}", "Выберите следующий шаг для варианта.")
                targets.append(option.target)
        elif step.action not in ("handoff", "end"):
            if step.target.startswith("/") and (entries is None or step.target[1:] in entries):
                edges[key] = []
                continue
            if step.target not in flow.steps:
                return error("target", "Выберите следующий шаг.")
            targets.append(step.target)
        edges[key] = targets
    issue = validate_form_steps(flow, edges)
    if issue:
        return issue
    reachable = set()
    pending = list(flow.routes.values()) if flow.routes else [flow.first]
    while pending:
        key = pending.pop()
        if key not in reachable:
            reachable.add(key)
            pending.extend(edges[key])
    for key in flow.steps:
        if key not in reachable and flow.routes:
            return FieldIssue(step=key, field="target", message="Соедините шаг с началом диалога.")
        seen = set()
        cursor = key
        while cursor in flow.steps and flow.steps[cursor].action == "transition":
            if cursor in seen:
                return FieldIssue(step=key, field="target", message="Уберите бесконечный переход.")
            seen.add(cursor)
            cursor = flow.steps[cursor].target
            if cursor.startswith("/"):
                cursor = flow.starts().get(cursor[1:], "")
    # Client-driven navigation can cycle. Every interactive prompt offers Cancel.
    # Retain the original mandatory handoff check on the single-intake API.
    if flow.routes:
        return None
    finished = {key for key in reachable if flow.steps[key].action in ("handoff", "end")
                or flow.steps[key].target.startswith("/")
                or any(o.target.startswith("/") for o in flow.steps[key].options)}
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
    destination: str = ""
    status: Literal["active", "review", "confirmed", "cancelled", "ended"] = "active"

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


def confirmed_intake(flow: IntakeFlow, state: IntakeState, *, questionnaire: bool = False) -> ConfirmedIntake | None:
    if state.status != "confirmed":
        return None
    reason = None
    if not questionnaire:
        reason = next((v.answer.value for v in state.current_branch()
                       if v.answer and flow.steps[v.step].action == "choice"
                       and not flow.steps[v.step].form_id), None)
    return ConfirmedIntake(run_id=state.run_id, reason=reason, answers=state.answers())


def enter(flow: IntakeFlow, state: IntakeState, target: str) -> None:
    # Automatic transitions never become correction stops.
    while not target.startswith("/") and flow.steps[target].action == "transition":
        target = flow.steps[target].target
    if target.startswith("/"):
        state.destination = target[1:]
        state.status = "ended"
        return
    state.path.append(Visit(step=target))
    if flow.steps[target].action == "end":
        state.status = "ended"


class Button(BaseModel):
    url: str | None = None
    text: str
    value: str


class Prompt(BaseModel):
    text: str
    buttons: list[Button]


def present(flow: IntakeFlow, state: IntakeState) -> Prompt:
    if state.destination:
        return Prompt(text="", buttons=[])
    step = flow.steps[state.path[-1].step]
    buttons = []
    text = step.text
    reviewing = state.status == "review" or step.action == "handoff"
    if state.status == "ended":
        return Prompt(text=text, buttons=[])
    if state.status == "cancelled":
        return Prompt(text="Опрос отменён.", buttons=[])
    if state.status == "confirmed":
        return Prompt(text=handoff_success_text(flow, state) or "Обращение подтверждено.", buttons=[])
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
        for i, option in enumerate(step.options):
            url = option.target if option.target.startswith("https://") else None
            buttons.append(Button(value=f"option-{i}", text=option.text, url=url))
        if not step.options:
            buttons.append(Button(value="next", text="Далее"))
    if len(state.path) > 1 or state.status == "review":
        buttons.append(Button(value="back", text="Исправить" if reviewing else "Назад"))
    if flow.routes and not any(b.text.casefold() == "главное меню" for b in buttons):
        buttons.append(Button(value="menu", text="Главное меню"))
    buttons.append(Button(value="cancel", text="Отменить"))
    return Prompt(text=text, buttons=buttons)


def handoff_success_text(flow: IntakeFlow, state: IntakeState) -> str:
    step = flow.steps[state.path[-1].step]
    return step.success_text.strip() if step.action == "handoff" else ""


def advance(flow: IntakeFlow, state: IntakeState, event: IntakeEvent) -> bool:
    """Mutate this run only. False suppresses a duplicate hint or an inapplicable event."""
    if state.status in ("cancelled", "confirmed", "ended"):
        return False
    visit = state.path[-1]
    step = flow.steps[visit.step]
    target = step.target
    if event.kind == "button":
        if event.value not in {b.value for b in present(flow, state).buttons if not b.url}:
            return False
        state.showing_hint = False
        if event.value == "menu":
            enter(flow, state, "/start")
            return True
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
        if event.value.startswith("option-"):
            option = step.options[int(event.value.removeprefix("option-"))]
            if step.action == "choice":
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
    enter(flow, state, target)
    return True

