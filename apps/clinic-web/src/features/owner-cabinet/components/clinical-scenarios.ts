import type { Snapshot, Step } from "./dialogue";

export const scenarios = [
  {
    name: "visit", title: "Запросить запись",
    choices: ["Первичный приём", "Повторный приём"],
    question: "Что беспокоит питомца и когда вам удобно прийти?",
    label: "Жалобы и удобное время",
    hint: "Время согласует сотрудник. Запись в расписании не создаётся автоматически.",
  },
  {
    name: "skin", title: "Консультация по коже",
    choices: ["Зуд", "Изменения кожи или шерсти"],
    question: "Где появились симптомы, как давно и что уже пробовали?",
    label: "История симптомов",
    hint: "Врач получит описание симптомов и предыдущих действий владельца.",
  },
  {
    name: "diet", title: "Консультация по питанию",
    choices: ["Подбор рациона", "Оценка текущего питания"],
    question: "Укажите вес питомца, чем и сколько вы кормите его за день, включая лакомства.",
    label: "Вес и рацион",
    hint: "Врач получит исходные данные для разбора питания.",
  },
  {
    name: "followup", title: "Контроль после приёма",
    choices: ["Контроль кожи", "Контроль питания"],
    question: "Что изменилось после приёма? Какие рекомендации удалось выполнить?",
    label: "Динамика",
    hint: "Ответы поступят врачу в переписку. Фотографии можно прислать следом в чат.",
  },
] as const;

export type Scenario = typeof scenarios[number];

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
export function scenarioState(snapshot: Snapshot, s: Scenario) {
  const { commands, flow } = snapshot.draft;
  const command = commands.find(c => c.name === s.name);
  const first = flow.routes?.[s.name] ?? (flow.entry === s.name ? flow.first : undefined);
  const steps = questions(s);
  if (snapshot.occupied.includes(s.name)) return "occupied";
  if (!command) return first || Object.keys(steps).some(id => flow.steps[id]) ? "occupied" : "available";
  if (first !== s.name + "_reason" || command.menu_label !== s.title || !command.show_in_menu ||
      command.buttons?.length || command.file_ids?.length || flow.introductions?.includes(s.name)) return "occupied";
  for (const [id, expected] of Object.entries(steps)) {
    const step = flow.steps[id];
    if (!step || step.owner !== s.name || step.action !== expected.action || step.text !== expected.text ||
        (step.label ?? "") !== (expected.label ?? "") || (step.target ?? "") !== (expected.target ?? "") ||
        (step.options?.length ?? 0) !== (expected.options?.length ?? 0) ||
        step.options?.some((o, i) => o.text !== expected.options?.[i].text || o.target !== expected.options?.[i].target)) return "occupied";
  }
  return command.enabled ? "on" : "off";
}

export function scenarioChange(snapshot: Snapshot, s: Scenario, enable: boolean) {
  if (scenarioState(snapshot, s) === "occupied" || snapshot.stale ||
      snapshot.revision !== (snapshot.published ?? 0)) return null;
  const draft = structuredClone(snapshot.draft);
  const command = draft.commands.find(c => c.name === s.name);
  if (command) {
    command.enabled = enable;
  } else {
    if (!enable) return null;
    draft.commands.push({
      name: s.name, menu_label: s.title, enabled: true, show_in_menu: true,
      reply_document: { version: 1, blocks: [{ text: s.title, marks: [], quote: false }] },
    });
    // Preserve the original single-entry format when adding the first extra route.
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
  return draft;
}
