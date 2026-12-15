import { expect, it } from "vitest";
import { callback, normalize, problems, rename, type Snapshot } from "./dialogue";

const documentFor = (text: string) => ({ version: 1 as const, blocks: [{ text, quote: false, marks: [] }] });
function fixture(): Snapshot {
  return {
    revision: 1,
    published: 1,
    base: "v1",
    files: [],
    occupied: [],
    menu_error: null,
    draft: {
      commands: ["start", "help"].map((name) => ({
        name,
        menu_label: name,
        reply_document: documentFor("Hello " + name),
        enabled: true,
      })),
      fallback: { enabled: false, reply_document: documentFor("") },
      flow: { first: "", steps: {} },
    },
  };
}

it("retains legacy button entries and rewrites command references while detecting automatic loops", () => {
  const input = fixture().draft;
  const key = {
    id: crypto.randomUUID(),
    row: 0,
    order: 0,
    label: "Ask",
    action: "command" as const,
    command_name: "help",
  };
  input.commands[0].buttons = [key];
  input.flow = {
    entry: callback(key, "start"),
    first: "go",
    steps: { go: { action: "transition", text: "", name: "Open", target: "/help" } },
  };
  const draft = normalize(input);
  expect(draft.flow.steps.go.owner).toBe("start");
  rename(draft, "help", "info");
  expect(draft.commands[0].buttons?.[0]).toMatchObject({ command_name: "info" });
  expect(draft.flow.steps.go.target).toBe("/info");
  expect(problems(draft, [])).toEqual([]);
  draft.flow.steps.go.target = "go";
  expect(problems(draft, [])).toContainEqual(
    expect.objectContaining({ id: "go", text: "Уберите бесконечный переход" }),
  );
});

it("leaves intentional client-driven cycles available but marks disconnected steps", () => {
  const draft = normalize(fixture().draft);
  draft.flow.routes.start = "ask";
  draft.flow.steps = {
    ask: {
      name: "Menu",
      owner: "start",
      text: "Choose",
      action: "choice",
      label: "Pick",
      options: [{ text: "Again", target: "ask" }],
    },
    lost: { name: "Bye", owner: "start", text: "Done", action: "end" },
  };
  expect(problems(draft, [])).toEqual([{ name: "start", id: "lost", text: "Нет пути от входа" }]);
});
