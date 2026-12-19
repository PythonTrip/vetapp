import { describe, expect, it } from "vitest";
import { message } from "./bot-plugins";
import { normalize, problems } from "./dialogue";
import { readScenario, saveForm, writeScenario } from "./scenario-model";

function fixture() {
  return normalize({
    commands: ["start", "help", "visit"].map(name => ({
      name, menu_label: name, reply_document: { version: 1, blocks: [{ text: name, marks: [], quote: false }] },
    })),
    fallback: { enabled: false, reply_document: { version: 1, blocks: [] } },
    flow: { first: "", steps: {} },
  });
}

describe("scenario projection", () => {
  it("updates both commands that refer to a shared questionnaire", () => {
    let draft = saveForm(fixture(), "patient", { title: "Питомец", questions: [{ text: "Имя?", options: [] }] });
    for (const name of ["visit", "help"]) {
      draft = writeScenario(draft, name, [{ type: "form", formId: "patient" },
        { type: "handoff", text: "Отправить?" }, message("Спасибо!")]);
    }
    const updated = saveForm(draft, "patient", { title: "Питомец", questions: [
      { text: "Вид?", options: ["Собака", "Кошка"] }, { text: "Кличка?", options: [] },
    ] });
    for (const name of ["visit", "help"]) {
      const first = updated.flow.steps[updated.flow.routes[name]];
      expect(first).toMatchObject({ action: "choice", form_id: "patient", text: "Вид?" });
      const second = updated.flow.steps[first.options![0].target!];
      expect(second).toMatchObject({ action: "question", form_id: "patient", text: "Кличка?" });
      expect(updated.flow.steps[second.target!].success_text).toBe("Спасибо!");
      expect(readScenario(updated, name)?.[0]).toEqual({ type: "form", formId: "patient" });
    }
    expect(problems(updated, [])).toEqual([]);
    expect(draft.flow.forms?.patient.questions).toHaveLength(1);
  });

  it("preserves a branching scenario when another command is edited", () => {
    const draft = fixture();
    draft.flow.routes.visit = "choice";
    draft.flow.steps = {
      choice: { owner: "visit", action: "choice", text: "Выберите", name: "Выберите", label: "Выбор",
        options: [{ text: "Первый", target: "first" }, { text: "Второй", target: "second" }] },
      first: { owner: "visit", action: "end", name: "Первый", text: "Первый" },
      second: { owner: "visit", action: "end", name: "Второй", text: "Второй" },
    };
    expect(readScenario(draft, "visit")).toBeNull();
    expect(writeScenario(draft, "start", [message("Новый текст")]).flow.steps).toEqual(draft.flow.steps);
  });

  it("round-trips a button leading to the next step", () => {
    const steps = [
      message("Готовы?", [{ action: "command", label: "Далее", command_name: "@next", row: 0, order: 0 }]),
      { type: "handoff" as const, text: "Отправить?" },
    ];
    const draft = writeScenario(fixture(), "visit", steps);
    expect(problems(draft, [])).toEqual([]);
    expect(readScenario(draft, "visit")).toEqual(steps);
  });
});

