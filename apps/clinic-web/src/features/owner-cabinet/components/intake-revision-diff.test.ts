import { expect, it } from "vitest";
import type { components } from "@vetdietderm/api-contract";
import { diffIntakeRevision, listIntakeDifferences } from "./intake-revision-diff";

type Flow = components["schemas"]["IntakeFlow"];

const base: Flow = {
  entry: "start",
  first: "mid",
  steps: {
    ask: {
      name: "Вопрос", action: "choice", text: "Куда идти", label: "Ответ",
      options: [{ text: "Дальше", target: "mid" }, { text: "Конец", target: "end" }],
    },
    mid: { name: "Середина", action: "message", text: "Ждём", target: "end" },
    end: { name: "Передача", action: "handoff", text: "К сотруднику" },
    spare: { name: "Запас", action: "message", text: "Не используется", target: "" },
  },
};

function flow(patch: (draft: Flow) => void): Flow {
  const draft = structuredClone(base);
  patch(draft);
  return draft;
}

it("keeps edits on different steps and different fields of one step", () => {
  const local = flow(draft => {
    draft.steps.mid = { ...draft.steps.mid, text: "Локально" };
    draft.steps.ask = { ...draft.steps.ask, name: "Своё имя" };
  });
  const server = flow(draft => {
    draft.steps.end = { ...draft.steps.end, text: "Сервер" };
    draft.steps.ask = { ...draft.steps.ask, label: "Серверная подпись" };
  });
  const plan = diffIntakeRevision(base, local, server);
  expect(plan.conflicts).toEqual([]);
  const merged = plan.merged({});
  expect(merged?.steps.mid?.text).toBe("Локально");
  expect(merged?.steps.end?.text).toBe("Сервер");
  expect(merged?.steps.ask?.name).toBe("Своё имя");
  expect(merged?.steps.ask?.label).toBe("Серверная подпись");
  expect(merged?.steps.ask?.text).toBe("Куда идти");
});

it("requires a choice only when both sides change the same field", () => {
  const local = flow(draft => {
    draft.steps.mid = { ...draft.steps.mid, text: "Локально", target: "ask" };
  });
  const server = flow(draft => {
    draft.steps.mid = { ...draft.steps.mid, text: "Сервер" };
  });
  const plan = diffIntakeRevision(base, local, server);
  expect(plan.conflicts.map(conflict => conflict.id)).toEqual(["step:mid:text"]);
  expect(plan.merged({})).toBeNull();
  expect(plan.merged({ "step:mid:text": "server" })?.steps.mid).toMatchObject({ text: "Сервер", target: "ask" });
  expect(plan.merged({ "step:mid:text": "local" })?.steps.mid?.text).toBe("Локально");
});

it("merges an added step and identical edits without a choice", () => {
  const local = flow(draft => {
    draft.steps.mid = { ...draft.steps.mid, text: "Одинаково" };
    draft.steps.fresh = { name: "Новый", action: "message", text: "Только здесь", target: "" };
  });
  const server = flow(draft => {
    draft.steps.mid = { ...draft.steps.mid, text: "Одинаково" };
  });
  const merged = diffIntakeRevision(base, local, server).merged({});
  expect(merged?.steps.mid?.text).toBe("Одинаково");
  expect(merged?.steps.fresh?.text).toBe("Только здесь");
});

it("requires a choice when one side deletes a step the other still edits or targets", () => {
  const edited = flow(draft => {
    draft.steps.end = { ...draft.steps.end, text: "Новая передача" };
  });
  const removed = flow(draft => {
    delete draft.steps.end;
  });
  const editedPlan = diffIntakeRevision(base, edited, removed);
  expect(editedPlan.conflicts.map(conflict => conflict.id)).toEqual(["step:end:presence"]);
  expect(editedPlan.conflicts[0]).toMatchObject({ kind: "step", local: expect.objectContaining({ text: "Новая передача" }), server: null });
  expect(editedPlan.merged({})).toBeNull();
  expect(editedPlan.merged({ "step:end:presence": "local" })?.steps.end?.text).toBe("Новая передача");
  expect(editedPlan.merged({ "step:end:presence": "server" })?.steps.end).toBeUndefined();

  const retargeted = flow(draft => {
    draft.steps.mid = { ...draft.steps.mid, target: "ask" };
  });
  const stillTargeted = diffIntakeRevision(base, retargeted, removed);
  expect(stillTargeted.conflicts.map(conflict => conflict.id)).toContain("step:end:presence");

  const untouched = flow(() => undefined);
  const dropped = flow(draft => {
    delete draft.steps.spare;
  });
  const quiet = diffIntakeRevision(base, dropped, untouched);
  expect(quiet.conflicts).toEqual([]);
  expect(quiet.merged({})?.steps.spare).toBeUndefined();
  expect(quiet.merged({})?.steps.mid?.text).toBe("Ждём");
});

it("reconciles the start, step and option links with the side that deletes their target", () => {
  const local = flow(draft => {
    draft.first = "spare";
    draft.steps.mid = { ...draft.steps.mid, target: "spare", text: "Локально" };
    draft.steps.ask = { ...draft.steps.ask, options: [{ text: "Своя подпись", target: "spare" }, { text: "Конец", target: "end" }] };
  });
  const server = flow(draft => { delete draft.steps.spare; });
  const plan = diffIntakeRevision(base, local, server);
  const merged = plan.merged({ "step:spare:presence": "server" });
  expect(merged?.steps.spare).toBeUndefined();
  expect(merged?.first).toBe("mid");
  expect(merged?.steps.mid).toMatchObject({ target: "end", text: "Локально" });
  expect(merged?.steps.ask?.options?.[0]).toEqual({ text: "Своя подпись", target: "mid" });
  expect(plan.merged({ "step:spare:presence": "local" })?.first).toBe("spare");
});

it("requires earlier options before copying an option to a later index", () => {
  const local = flow(draft => { draft.steps.ask = { ...draft.steps.ask, options: [] }; });
  const copies = listIntakeDifferences(local, base);
  const first = copies.find(copy => copy.id === "step:ask:option:0")!;
  const second = copies.find(copy => copy.id === "step:ask:option:1")!;
  expect(second.blocked).toBe(true);
  expect(second.applyServer(local)).toEqual(local);
  const withFirst = first.applyServer(local);
  const next = listIntakeDifferences(withFirst, base).find(copy => copy.id === second.id)!;
  expect(next.blocked).toBe(false);
  expect(next.applyServer(withFirst).steps.ask?.options).toEqual(base.steps.ask?.options);
});

it("merges option fields by index and conflicts when the same option field changes", () => {
  const local = flow(draft => {
    draft.steps.ask = {
      ...draft.steps.ask,
      options: [{ text: "Своё", target: "mid" }, { text: "Конец", target: "end" }],
    };
  });
  const server = flow(draft => {
    draft.steps.ask = {
      ...draft.steps.ask,
      options: [{ text: "Их", target: "end" }, { text: "Конец", target: "ask" }],
    };
  });
  const plan = diffIntakeRevision(base, local, server);
  expect(plan.conflicts.map(conflict => conflict.id)).toEqual(["step:ask:option:0:text"]);
  const merged = plan.merged({ "step:ask:option:0:text": "local" });
  expect(merged?.steps.ask?.options).toEqual([
    { text: "Своё", target: "end" },
    { text: "Конец", target: "ask" },
  ]);
});

it("lists manual copies and leaves every other field untouched until that copy is applied", () => {
  const local = flow(draft => {
    draft.steps.mid = { ...draft.steps.mid, text: "Локально", target: "ask" };
  });
  const server = flow(draft => {
    draft.steps.mid = { ...draft.steps.mid, text: "Сервер" };
    draft.steps.ask = { ...draft.steps.ask, name: "Серверное имя" };
  });
  const copies = listIntakeDifferences(local, server);
  expect(copies.map(copy => copy.id).sort()).toEqual(["step:ask:name", "step:mid:target", "step:mid:text"]);
  const copied = copies.find(copy => copy.id === "step:ask:name")!.applyServer(local);
  expect(copied.steps.ask?.name).toBe("Серверное имя");
  expect(copied.steps.mid?.text).toBe("Локально");
  expect(copied.steps.mid?.target).toBe("ask");
  expect(local.steps.ask?.name).toBe("Вопрос");
});
