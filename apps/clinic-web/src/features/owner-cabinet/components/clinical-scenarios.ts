import type { Snapshot, Step } from "./dialogue";

export const visitScenario = {
  name: "visit", title: "Запросить запись",
  choices: ["Первичный приём", "Повторный приём"],
  question: "Что беспокоит питомца и когда вам удобно прийти?",
  label: "Жалобы и удобное время",
} as const;

type Scenario = typeof visitScenario;

function questions(s: Scenario): Record<string, Step> {
  const owner = s.name;
  return {
    [owner + "_reason"]: {
      owner, action: "choice", name: "Причина", label: "Причина", text: "По какому вопросу вы обращаетесь?",
      options: s.choices.map(text => ({ text, target: owner + "_pet" })),
    },
    [owner + "_pet"]: {
      owner, action: "question", name: "Питомец", label: "Питомец",
      text: "Как зовут питомца? Укажите вид и возраст.", target: owner + "_details",
    },
    [owner + "_details"]: {
      owner, action: "question", name: s.label, label: s.label, text: s.question, target: owner + "_review",
    },
    [owner + "_review"]: {
      owner, action: "handoff", name: "Проверка", text: "Проверьте ответы перед отправкой в клинику.",
    },
  };
}

// A matching command name alone never gives us ownership of a clinic's dialogue.
export function scenarioState(snapshot: Pick<Snapshot, "draft" | "occupied">, s: Scenario) {
  const { commands, flow } = snapshot.draft;
  const command = commands.find(c => c.name === s.name);
  const first = flow.routes?.[s.name] ?? (flow.entry === s.name ? flow.first : undefined);
  const steps = questions(s);
  if (snapshot.occupied.includes(s.name)) return "occupied";
  if (!command) return first || Object.keys(steps).some(id => flow.steps[id]) ? "occupied" : "available";
  if (first !== s.name + "_reason" ||
      command.buttons?.length || command.file_ids?.length || flow.introductions?.includes(s.name)) return "occupied";
  for (const [id, expected] of Object.entries(steps)) {
    const step = flow.steps[id];
    if (!step || step.owner !== s.name || step.action !== expected.action ||
        step.file_ids?.length || step.document ||
        (step.label ?? "") !== (expected.label ?? "") || (step.target ?? "") !== (expected.target ?? "") ||
        (step.options?.length ?? 0) !== (expected.options?.length ?? 0) ||
        step.options?.some((o, i) => o.text !== expected.options?.[i].text || o.target !== expected.options?.[i].target)) return "occupied";
  }
  // Updating a plugin must not change a different flow that enters one of its steps.
  if (
    Object.entries(flow.routes ?? {}).some(([route, id]) => route !== s.name && id in steps) ||
    Object.entries(flow.steps).some(([id, step]) =>
      !(id in steps) && ((step.target && step.target in steps) || step.options?.some(option => option.target && option.target in steps)))
  ) return "occupied";
  return command.enabled ? "on" : "off";
}

export function installScenario(draft: Snapshot["draft"], s: Scenario) {
  draft.commands.push({
    name: s.name, menu_label: s.title, enabled: true, show_in_menu: true,
    reply_document: { version: 1, blocks: [{ text: s.title, marks: [], quote: false }] },
  });
  const flow = draft.flow;
  flow.routes ??= {};
  if (!Object.keys(flow.routes).length && flow.entry) flow.routes[flow.entry] = flow.first;
  flow.routes[s.name] = s.name + "_reason";
  Object.assign(flow.steps, questions(s));
  if (!flow.entry) {
    flow.entry = s.name;
    flow.first = flow.routes[s.name];
  }
}

export const visitFields = [
  { step: "visit_reason", label: "Вопрос о типе визита" },
  { step: "visit_pet", label: "Вопрос о питомце" },
  { step: "visit_details", label: "Вопрос о жалобах и времени" },
  { step: "visit_review", label: "Текст перед отправкой" },
] as const;

export type VisitSettings = { menu: string } & Record<typeof visitFields[number]["step"], string>;

export function visitSettings(draft: Snapshot["draft"]): VisitSettings {
  const defaults = questions(visitScenario);
  const text = (id: typeof visitFields[number]["step"]) => draft.flow.steps[id]?.text ?? defaults[id].text;
  return {
    menu: draft.commands.find(command => command.name === visitScenario.name)?.menu_label ?? visitScenario.title,
    visit_reason: text("visit_reason"),
    visit_pet: text("visit_pet"),
    visit_details: text("visit_details"),
    visit_review: text("visit_review"),
  };
}
