import { expect, it } from "vitest";
import { savedLayout } from "./bot-map-workspace";
import { buildNodes, layout, linkedButton, type Editors } from "./bot-map-model";

const id = "12345678-1234-1234-1234-123456789abc";
const button = { ...linkedButton([], "start"), id };
const reply = { enabled: true, buttons: [button], reply_document: { version: 1 as const, blocks: [] }, reply_text: "" };
const editor = { dirty: false, writable: true, error: false };
const data: Editors = {
  commands: { ...editor, saved: ["start"], items: [{ ...reply, name: "start", menu_label: "Старт", editorKey: "start" }] },
  fallback: { ...editor, reply },
  scenario: { ...editor, editable: true, selected: "a", entry: "Начать", flow: {
    entry: "cmd:unknown:" + id.replaceAll("-", ""), first: "a", steps: {
      a: { name: "А", action: "message", text: "Вопрос", target: "b" },
      b: { name: "Б", action: "message", text: "Ответ", target: "a" },
      c: { name: "В", action: "handoff", text: "Передача" },
    },
  } },
};

it("distinguishes callbacks from fallback and ordinary commands with the same button ID", () => {
  const nodes = buildNodes(data);
  expect(nodes.find(n => n.id === "fallback")?.routes[0].target).toBe("step:a");
  expect(nodes.find(n => n.id === "cmd:start")?.routes[0].target).toBe("cmd:start");
  const positions = layout(nodes, "a");
  expect(Object.keys(positions)).toHaveLength(nodes.length);
  expect(positions["step:b"].x).toBeGreaterThan(positions["step:a"].x);
  expect(positions["step:c"].y).toBeGreaterThan(positions["step:a"].y);
});

it("marks broken transitions and an unavailable scenario entry", () => {
  const nodes = buildNodes({ ...data, commands: undefined, fallback: { ...editor, reply: { ...reply, enabled: false } } });
  expect(nodes.find(n => n.id === "step:a")?.warning).toBeTruthy();
  const cmd = buildNodes({ fallback: data.fallback })[0];
  expect(cmd.routes[0].warning).toBe(true);
});

it("fills a new keyboard row after three buttons", () => {
  const row = [0, 1, 2].map(order => ({ ...button, order }));
  expect(linkedButton(row, "help")).toMatchObject({ row: 1, order: 0, command_name: "help" });
});

it("routes typed commands to the scenario and navigation callbacks to the original reply", () => {
  const scenario = { ...data.scenario, flow: { ...data.scenario.flow!, entry: "start" } };
  const nodes = buildNodes({ ...data, scenario });
  expect(nodes.find(n => n.id === "typed:start")?.routes[0].target).toBe("step:a");
  expect(nodes.find(n => n.id === "fallback")?.routes[0].target).toBe("cmd:start");
  expect(nodes.find(n => n.id === "cmd:start")?.routes[0].target).toBe("cmd:start");
});

it("only launches a callback entry from an enabled source", () => {
  const scenario = { ...data.scenario, flow: { ...data.scenario.flow!, entry: "cmd:" + id.replaceAll("-", "") } };
  expect(buildNodes({ ...data, scenario })[0].routes[0].target).toBe("step:a");
  const commands = { ...data.commands, items: [{ ...data.commands.items[0], enabled: false }] };
  expect(buildNodes({ ...data, scenario, commands })[0].routes[0].target).toBe("cmd:start");
});

it("moves draft and renamed positions together without collisions or stale keys", () => {
  const a = { x: 1, y: 2 }, b = { x: 3, y: 4 };
  const cmd = data.commands.items[0];
  expect(savedLayout({ "cmd:new:1": a, "cmd:old": b, "cmd:deleted": a, "step:a": b }, [
    { ...cmd, editorKey: "new:1", name: "Old" }, { ...cmd, editorKey: "old", name: "renamed" },
  ])).toEqual({ "cmd:old": a, "cmd:renamed": b, "step:a": b });
});
