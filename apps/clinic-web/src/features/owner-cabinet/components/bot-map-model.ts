import type { components } from "@vetdietderm/api-contract";

type Schema = components["schemas"];
export type MapCommand = Schema["BotCommand"] & { editorKey: string };
type Reply = Schema["UnknownCommandReply"];
type Flow = Schema["IntakeFlow"];
type Step = Schema["IntakeStep"];
export const stepTypes = { message: "Сообщение", choice: "Выбор", question: "Вопрос", handoff: "Передача сотруднику" };
export function destinations(step: Step) {
  if (step.action === "handoff") return [];
  if (step.action === "choice") return step.options ?? [];
  return [{ text: "Далее", target: step.target ?? "" }];
}

type Route = { label: string; target?: string; note?: string; warning?: boolean; slot?: number };
export type Node = {
  id: string;
  key: string;
  section: "commands" | "fallback" | "scenario";
  title: string;
  subtitle: string;
  text: string;
  routes: Route[];
  disabled?: boolean;
  warning?: string;
  files?: number;
  canAdd?: boolean;
  saved?: boolean;
  typedEntry?: boolean;
};

export type Editors = {
  commands: { items: MapCommand[]; saved: string[]; selected?: string; dirty: boolean; writable: boolean; error: boolean };
  fallback: { reply?: Reply; dirty: boolean; writable: boolean; error: boolean };
  scenario: { flow?: Flow | null; selected: string; dirty: boolean; writable: boolean; error: boolean; entry?: string; entries?: Schema["IntakeRead"]["entry_details"]; published?: boolean; editable: boolean };
};
export function linkedButton(buttons: NonNullable<Reply["buttons"]>, name: string) {
  let row = 0;
  while (buttons.filter(b => b.row === row).length >= 3) row++;
  const order = Math.max(-1, ...buttons.filter(b => b.row === row).map(b => b.order)) + 1;
  return { label: "/" + name, row, order, action: "command" as const, command_name: name };
}

export function buildNodes({ commands, fallback, scenario }: Partial<Editors>): Node[] {
  const nodes: Node[] = [];
  const { flow } = scenario ?? {};
  const first = flow && flow.steps[flow.first] ? "step:" + flow.first : undefined;
  const byName = new Map(commands?.items.filter(c => c.name).map(c => [c.name.toLowerCase(), c]));
  const launch = (label: string): Route => ({ label, target: first, note: "Сценарий", warning: !first || !scenario?.entry });
  function buttons(source: MapCommand | Reply, unknown: boolean): Route[] {
    return (source.buttons ?? []).map((button, slot) => ({ button, slot }))
      .sort((a, b) => a.button.row - b.button.row || a.button.order - b.button.order)
      .map(({ button, slot }) => {
        const label = button.label || "Кнопка " + (slot + 1);
        if (button.action === "url") return { label, note: button.url || "Нет ссылки", warning: !button.url };
        const callback = (unknown ? "cmd:unknown:" : "cmd:") + button.id?.replaceAll("-", "");
        if (source.enabled !== false && button.id && flow?.entry === callback) return launch(label);
        if (button.action === "contact_clinic") return { label, note: "Клиника" };
        const cmd = byName.get(button.command_name.toLowerCase());
        return { label, slot, target: cmd && "cmd:" + cmd.editorKey, note: cmd ? "/" + cmd.name : "Нет команды",
          warning: !cmd || cmd.enabled === false };
      });
  }
  for (const cmd of commands?.items ?? []) {
    const starts = !!cmd.name && flow?.entry === cmd.name.toLowerCase();
    // A navigation callback delivers the reply directly, even for a typed entry.
    if (starts) nodes.push({ id: "typed:" + cmd.editorKey, key: cmd.editorKey, section: "commands",
      title: "Ввод /" + cmd.name, subtitle: "Запуск по команде", typedEntry: true,
      text: "При вводе команды запускается сценарий", disabled: cmd.enabled === false,
      routes: [launch("Начало диалога")] });
    nodes.push({ id: "cmd:" + cmd.editorKey, key: cmd.editorKey, section: "commands",
      title: cmd.name ? "/" + cmd.name : "Новая команда", subtitle: starts ? "Ответ при переходе по кнопке" : cmd.menu_label || "Команда",
      text: cmd.reply_document.blocks.map(b => b.text).join(" "),
      canAdd: (cmd.buttons?.length ?? 0) < 15, saved: commands?.saved.includes(cmd.name),
      files: cmd.files?.length, disabled: cmd.enabled === false, routes: buttons(cmd, false) });
  }
  const reply = fallback?.reply;
  if (reply) nodes.push({ id: "fallback", key: "fallback", section: "fallback", title: "Автоответ",
    subtitle: "Неизвестная команда", canAdd: (reply.buttons?.length ?? 0) < 15, disabled: !reply.enabled, files: reply.files?.length,
    text: reply.reply_document.blocks.map(b => b.text).join(" "), routes: buttons(reply, true) });
  if (flow) {
    const connected = nodes.some(n => !n.disabled && n.routes.some(r => first && r.target === first));
    nodes.push(...scenarioNodes(flow, !connected || !scenario?.entry));
  }
  return nodes;
}

export function scenarioNodes(flow: Flow, warnEntry = false): Node[] {
  return Object.entries(flow.steps).map(([key, step]) => {
    const start = key === flow.first;
    return { id: "step:" + key, key, section: "scenario", title: step.name || "Шаг без названия",
      subtitle: (start ? "Начало · " : "") + stepTypes[step.action], text: step.text,
      warning: start && warnEntry ? "Проверьте вход в сценарий" : undefined,
      routes: destinations(step).map(({ text, target }, slot) => ({
        label: text || "Вариант " + (slot + 1), slot, target: target && flow.steps[target] ? "step:" + target : undefined,
        warning: !target || !flow.steps[target],
      })) };
  });
}

export type Point = { x: number; y: number };
export const nodeWidth = 244;
export const headerHeight = 116;
export const rowHeight = 36;
export function layout(nodes: Node[], first?: string) {
  const positions: Record<string, Point> = {};
  const byId = new Map(nodes.map(n => [n.id, n]));
  const bottom: number[] = [];
  function place(node: Node, column: number) {
    const y = bottom[column] ?? 0;
    positions[node.id] = { x: column * (nodeWidth + 58), y };
    bottom[column] = y + headerHeight + node.routes.length * rowHeight + 32;
  }
  const inputs = nodes.filter(n => n.section !== "scenario");
  const linked = new Set(inputs.flatMap(n => n.routes.map(r => r.target)));
  const launchers = inputs.filter(n => n.routes.some(r => r.target?.startsWith("step:")));
  const others = inputs.filter(n => !launchers.includes(n));
  for (const n of others) place(n, !launchers.length && linked.has(n.id) && n.key !== "start" ? 1 : 0);
  for (const n of launchers) place(n, others.length && linked.has(n.id) ? 1 : 0);
  const start = bottom.length;
  const queue = first ? ["step:" + first] : [];
  const depth = new Map(queue.map(id => [id, start]));
  for (const id of queue) {
    const node = byId.get(id);
    if (!node) continue;
    const column = depth.get(id)!;
    place(node, column);
    for (const { target } of node.routes) {
      if (target && !depth.has(target)) {
        depth.set(target, column + 1);
        queue.push(target);
      }
    }
  }
  for (const n of nodes) if (!positions[n.id]) place(n, start);
  return positions;
}
