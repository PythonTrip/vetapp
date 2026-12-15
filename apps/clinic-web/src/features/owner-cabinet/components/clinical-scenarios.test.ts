import { expect, it } from "vitest";
import { addPlugin, pluginType } from "./bot-plugins";
import { visitSettings } from "./clinical-scenarios";
import { normalize, problems, type Snapshot } from "./dialogue";

function fixture(): Snapshot {
  const reply_document = { version: 1 as const, blocks: [{ text: "Помощь", quote: false, marks: [] }] };
  return {
    revision: 4, published: 3, base: "live", occupied: [], files: [], menu_error: null,
    draft: {
      commands: ["start", "help"].map(name => ({ name, enabled: true, menu_label: name, reply_document })),
      fallback: { enabled: false, reply_document },
      flow: { entry: "help", first: "old", steps: { old: { name: "Прежний", action: "handoff", text: "Проверить" } } },
    },
  };
}

it("adds the visit plugin to an unpublished draft with a legacy single-entry flow", () => {
  const snapshot = fixture();
  const original = normalize(snapshot.draft);
  const { draft, name } = addPlugin(original, "visit", snapshot.occupied);
  expect(name).toBe("visit");
  expect(draft.flow.routes).toEqual({ help: "old", visit: "visit_reason" });
  expect(draft.flow.steps.old).toEqual(original.flow.steps.old);
  expect(draft.commands.slice(0, 2)).toEqual(original.commands);
  expect(original.commands).toHaveLength(2);
  expect(problems(draft, [])).toEqual([]);
});

it("rejects occupied commands, colliding step IDs and routes into the visit flow", () => {
  const { draft: source } = fixture();
  const original = normalize(source);
  expect(() => addPlugin(original, "visit", ["visit"])).toThrow("уже используется");
  const customVisit = normalize(source);
  customVisit.commands.push({ ...original.commands[0], name: "visit" });
  expect(() => addPlugin(customVisit, "visit", [])).toThrow("уже используется");
  const overlapping = normalize(source);
  overlapping.flow.steps.visit_pet = overlapping.flow.steps.old;
  expect(() => addPlugin(overlapping, "visit", [])).toThrow("уже используется");

  const { draft } = addPlugin(original, "visit", []);
  draft.flow.routes.help = "visit_pet";
  expect(pluginType(draft, "visit")).toBe("legacy");
  expect(() => addPlugin(draft, "visit", [])).toThrow("уже используется");
});

it("reopens the published visit and reads back edited settings with or without plugin metadata", () => {
  const snapshot = fixture();
  const { draft } = addPlugin(normalize(snapshot.draft), "visit", snapshot.occupied);
  const command = draft.commands.find(item => item.name === "visit")!;
  command.menu_label = "Запись в клинику";
  command.enabled = false;
  command.show_in_menu = false;
  draft.flow.steps.visit_pet.text = "Кличка и возраст питомца?";
  const published = JSON.parse(JSON.stringify(draft)) as Snapshot["draft"];
  for (const keepMetadata of [true, false]) {
    const restored = normalize(published);
    if (!keepMetadata) delete restored.commands.find(item => item.name === "visit")!.plugin;
    expect(visitSettings(restored)).toEqual({
      ...visitSettings(snapshot.draft), menu: "Запись в клинику", visit_pet: "Кличка и возраст питомца?",
    });
    expect(addPlugin(restored, "visit", []).draft).toBe(restored);
  }
});
