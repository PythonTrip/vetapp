import { describe, expect, it } from "vitest";
import { addPlugin, pluginType, removeCommand } from "./bot-plugins";
import { callback, normalize, problems } from "./dialogue";

function workspace() {
  const reply_document = { version: 1 as const, blocks: [{ text: "Здравствуйте!", marks: [], quote: false }] };
  return normalize({
    commands: [{ name: "start", menu_label: "Начать", reply_document }],
    fallback: { reply_document },
    flow: { entry: "", first: "", steps: {} },
  });
}

describe("bot plugins", () => {
  it("opens the welcome command without modifying the existing draft", () => {
    const draft = workspace();
    expect(pluginType(draft, "start")).toBe("welcome");
    expect(addPlugin(draft, "welcome", []).draft).toBe(draft);
    expect(() => removeCommand(draft, "start")).toThrow("нельзя удалить");
  });

  it("keeps existing plain replies editable and recognizes a visit hidden from the menu", () => {
    const draft = workspace();
    const reply = draft.commands[0];
    for (const name of ["help", "price", "visit"]) draft.commands.push({ ...reply, name });
    for (const name of ["help", "price", "visit", "?"]) expect(pluginType(draft, name)).toBe("message");
    expect(() => addPlugin(draft, "visit", [])).toThrow("уже используется");
    const result = addPlugin(workspace(), "visit", []);
    result.draft.commands.at(-1)!.show_in_menu = false;
    expect(pluginType(result.draft, "visit")).toBe("visit");
  });
  it("installs a single valid visit flow without replacing an existing entry", () => {
    const draft = workspace();
    draft.flow.entry = "start";
    draft.flow.first = "hello";
    draft.flow.routes.start = "hello";
    draft.flow.steps.hello = { owner: "start", name: "Начало", action: "end", text: "Здравствуйте!" };
    const result = addPlugin(draft, "visit", []);
    expect(result.draft.flow.entry).toBe("start");
    expect(result.draft.flow.routes).toEqual({ start: "hello", visit: "visit_reason" });
    expect(pluginType(result.draft, result.name)).toBe("visit");
    expect(problems(result.draft, [])).toEqual([]);
    expect(addPlugin(result.draft, "visit", []).draft).toBe(result.draft);
    expect(removeCommand(result.draft, "visit")).toEqual(draft);
  });

  it("preserves custom and occupied routes", () => {
    const draft = workspace();
    draft.flow.routes.start = "hello";
    draft.flow.routes.visit = "existing";
    expect(pluginType(draft, "start")).toBe("legacy");
    expect(() => addPlugin(draft, "welcome", [])).toThrow("уже используется");
    expect(() => addPlugin(draft, "visit", [])).toThrow("уже используется");
    expect(() => addPlugin(workspace(), "visit", ["visit"])).toThrow("уже используется");
  });

  it("supports multiple price, message and contact plugins with distinct names", () => {
    for (const type of ["price", "message", "contact"] as const) {
      const first = addPlugin(workspace(), type, [type]);
      const second = addPlugin(first.draft, type, [type]);
      expect(first.name).toBe(type + "_2");
      expect(second.name).toBe(type + "_3");
      expect(second.draft.commands.at(-1)?.plugin).toEqual({ type, version: 1, settings: {} });
      expect(problems(second.draft, [])).toHaveLength(type === "contact" ? 0 : 2);
      if (type === "contact") {
        expect(second.draft.commands.at(-1)?.buttons?.[0]?.action).toBe("contact_clinic");
      }
    }
  });

  it("protects fallback links and routes that reference a command being removed", () => {
    const { draft } = addPlugin(workspace(), "visit", []);
    const button = {
      id: "ab7c7d4c-d354-44b5-9681-c10bf60b108f", label: "Записаться", order: 0, row: 0,
      action: "command", command_name: "visit",
    } as const;
    draft.fallback.buttons = [button];
    expect(() => removeCommand(draft, "visit")).toThrow("ссылается");
    draft.fallback.buttons = [{ id: button.id, label: button.label, row: 0, order: 0, action: "contact_clinic" }];
    draft.flow.routes[callback(button, "?")] = "visit_reason";
    expect(() => removeCommand(draft, "visit")).toThrow("ссылается");
  });
});
