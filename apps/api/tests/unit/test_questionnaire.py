import pytest
from fastapi import HTTPException

from vetdietderm_bot_builder.builder import validate_questionnaire
from vetdietderm_bot_builder.intake_flow import (
    IntakeEvent, IntakeFlow, IntakeState, SharedForm, advance, confirmed_intake, enter, present, validate_flow,
)


@pytest.fixture
def questionnaire_flow():
    return IntakeFlow.model_validate({
        "entry": "survey",
        "first": "survey_choice",
        "routes": {"survey": "survey_choice"},
        "steps": {
            "survey_choice": {
                "name": "Аппетит", "action": "choice", "text": "Как аппетит?", "label": "Аппетит",
                "options": [{"text": "Нормальный", "target": "survey_text"},
                            {"text": "Снижен", "target": "survey_text"}],
            },
            "survey_text": {
                "name": "Уточнение", "action": "question", "text": "Что заметили?",
                "label": "Наблюдения", "target": "survey_review",
            },
            "survey_review": {"name": "Проверка", "action": "handoff", "text": "Проверьте ответы."},
        },
    })


def test_questionnaire_collects_button_and_text_without_reason(questionnaire_flow):
    flow = questionnaire_flow
    validate_questionnaire(flow, "survey")
    state = IntakeState(path=[])
    enter(flow, state, flow.first)
    for kind, value in (("button", "option-1"), ("text", "Ест меньше"), ("button", "confirm")):
        assert advance(flow, state, IntakeEvent(kind=kind, value=value))
    result = confirmed_intake(flow, state, questionnaire=True)
    assert result.reason is None
    assert [(answer.label, answer.value) for answer in result.answers] == [
        ("Аппетит", "Снижен"), ("Наблюдения", "Ест меньше"),
    ]
    assert confirmed_intake(flow, state).reason == "Снижен"


@pytest.mark.parametrize("invalid", ["branch", "single_option", "cycle", "shared_step", "no_questions", "no_handoff"])
def test_questionnaire_requires_separate_sequential_questions_and_handoff(questionnaire_flow, invalid):
    flow = questionnaire_flow
    if invalid == "branch":
        flow.steps["survey_choice"].options[-1].target = "survey_review"
    if invalid == "single_option":
        flow.steps["survey_choice"].options.pop()
    if invalid == "cycle":
        flow.steps["survey_text"].target = flow.first
    if invalid == "shared_step":
        flow.routes["help"] = "survey_text"
    if invalid == "no_questions":
        flow.routes["survey"] = "survey_review"
    if invalid == "no_handoff":
        flow.steps["survey_review"].action = "end"
    with pytest.raises(HTTPException, match="/survey") as exc:
        validate_questionnaire(flow, "survey")
    assert exc.value.status_code == 422


def test_shared_form_uses_pinned_questions_and_custom_receipt(questionnaire_flow):
    flow = questionnaire_flow
    flow.forms["appetite"] = SharedForm.model_validate({
        "title": "Аппетит",
        "questions": [{"text": "Как аппетит?", "options": ["Нормальный", "Снижен"]},
                      {"text": "Что заметили?", "options": []}],
    })
    flow.steps["survey_choice"].form_id = "appetite"
    flow.steps["survey_text"].form_id = "appetite"
    flow.steps["survey_review"].success_text = "Врач получит ваши ответы."
    assert validate_flow(flow, ["survey"]) is None
    pinned = IntakeFlow.model_validate_json(flow.model_dump_json())

    flow.steps["survey_choice"].options[0].target = "survey_review"
    assert validate_flow(flow, ["survey"]).field == "form_id"

    state = IntakeState(path=[])
    enter(pinned, state, pinned.first)
    for kind, value in (("button", "option-1"), ("text", "Ест меньше"), ("button", "confirm")):
        assert advance(pinned, state, IntakeEvent(kind=kind, value=value))
    result = confirmed_intake(pinned, state)
    assert result.reason is None
    assert [answer.value for answer in result.answers] == ["Снижен", "Ест меньше"]
    assert present(pinned, state).text == "Врач получит ваши ответы."
