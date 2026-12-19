import { builtin, callback, entries, sync, type Command, type Draft, type Key } from "./dialogue";
import type { ScenarioStep, SharedForm } from "./scenario-model";

export const plugins = {
  welcome: { name: "start", title: "Приветствие и первый контакт", description: "Поприветствуйте клиента и предложите быстрые действия." },
  visit: { name: "visit", title: "Запись на приём", description: "Соберите заявку и передайте сотруднику для согласования времени." },
  price: { name: "price", title: "Прайс-лист", description: "Покажите стоимость услуг и предложите записаться на приём." },
  questionnaire: { name: "survey", title: "Анкета перед приёмом", description: "Соберите сведения о питомце и передайте ответы в клинику." },
  contact: { name: "contact", title: "Связь с клиникой", description: "Предложите клиенту обратиться к сотруднику." },
};
export type PluginType = keyof typeof plugins;
export type EditorState = {
  original?: string;
  name: string;
  title: string;
  enabled: boolean;
  visible: boolean;
  steps: ScenarioStep[];
  formId?: string;
  complex?: boolean;
  stepTexts?: Record<string, string>;
  templateForm?: { id: string; form: SharedForm };
};

export function message(text = "", buttons: Key[] = []): ScenarioStep {
  return { type: "message", document: { version: 1, blocks: [{ text, marks: [], quote: false }] }, fileIds: [], buttons };
}

export function formKey() {
  return "f_" + crypto.randomUUID().replaceAll("-", "").slice(0, 24);
}

export function formEditor(id: string, form?: SharedForm): EditorState {
  return {
    name: "", title: form?.title ?? "", visible: false, enabled: true, formId: id,
    steps: (form?.questions ?? [{ text: "", options: [] }]).map(q => ({ ...q, type: "question" })),
  };
}

export function newCommand(draft: Draft, occupied: string[], type?: PluginType): EditorState {
  const template = type && plugins[type];
  const used = new Set([...draft.commands.map(c => c.name), ...occupied, ...Object.keys(draft.flow.routes)]);
  let name = template?.name ?? "";
  if (template) {
    for (let i = 2; used.has(name); i++) name = template.name + "_" + i;
  }
  const state: EditorState = { name, title: template?.title ?? "", enabled: true, visible: true, steps: [message()] };
  const actions: Key[] = [];
  function link(target: string, label: string) {
    if (draft.commands.some(c => c.name === target && c.enabled !== false))
      actions.push({ action: "command", id: crypto.randomUUID(), command_name: target, row: actions.length, order: 0, label });
  }
  if (type === "welcome" || type === "contact" || type === "price") {
    if (type !== "contact") link("visit", "Записаться на приём");
    if (type === "welcome") link("price", "Посмотреть цены");
    if (type !== "price" || !actions.length) {
      actions.push({ action: "contact_clinic", id: crypto.randomUUID(), row: actions.length, order: 0, label: "Написать в клинику" });
    }
    state.steps = [message(type === "price" ? "Стоимость услуг клиники" : type === "contact"
      ? "Нажмите кнопку, чтобы связаться с сотрудником." : "Здравствуйте! Чем мы можем помочь вам и вашему питомцу?", actions)];
  }
  if (type === "visit" || type === "questionnaire") {
    const visit = type === "visit";
    const id = formKey();
    state.templateForm = { id, form: { title: "Перед первым приёмом", questions: [
      { text: "Как зовут вашего питомца?", options: [] },
      { text: "Кто ваш питомец?", options: ["Собака", "Кошка", "Другой"] },
      { text: "Что беспокоит питомца?", options: [] },
    ] } };
    state.steps = [
      message(visit ? "Ответьте на несколько вопросов, чтобы оставить заявку на приём." : "Расскажите о вашем питомце."),
      { type: "form", formId: id },
    ];
    if (visit) state.steps.push({ type: "question", text: "Когда вам удобно прийти?", options: [] });
    state.steps.push({ type: "handoff", text: "Проверьте ответы перед отправкой в клинику." },
      message(visit ? "Спасибо! Администратор напишет вам в этом чате, чтобы согласовать время." : "Анкета отправлена. Спасибо!"));
  }
  return state;
}

export function formUsers(draft: Draft, id: string) {
  return [...new Set(Object.values(draft.flow.steps).filter(s => s.form_id === id).map(s => "/" + s.owner))];
}

function routeKeys(command: Command) {
  return new Set([command.name, ...(command.buttons ?? []).map(button => callback(button, command.name))]);
}

export function removeCommand(draft: Draft, name: string): Draft {
  if (builtin(name)) throw new Error(`Команду /${name} нельзя удалить.`);
  const command = draft.commands.find(item => item.name === name);
  if (!command) throw new Error("Команда не найдена.");

  const keys = routeKeys(command);
  const ownedSteps = new Set(Object.entries(draft.flow.steps)
    .filter(([, step]) => step.owner === name).map(([id]) => id));
  const fromOtherRoute = Object.entries(draft.flow.routes).some(([route, target]) => !keys.has(route) && ownedSteps.has(target)) ||
    (!keys.has(draft.flow.entry) && ownedSteps.has(draft.flow.first));
  const fromOtherStep = Object.entries(draft.flow.steps).some(([id, step]) =>
    !ownedSteps.has(id) && [step, ...(step.options ?? [])].some(({ target }) =>
      target === "/" + name || (target && ownedSteps.has(target))));
  const fromOtherCommand = entries(draft).some(item => item.name !== name &&
    item.buttons?.some(button => button.action === "command" && button.command_name === name));
  if (fromOtherRoute || fromOtherStep || fromOtherCommand) {
    throw new Error(`На команду /${name} или её шаги ссылается другой сценарий. Уберите эти ссылки перед удалением.`);
  }

  const next = structuredClone(draft);
  next.commands = next.commands.filter(item => item.name !== name);
  next.flow.introductions = next.flow.introductions.filter(item => item !== name);
  for (const key of keys) delete next.flow.routes[key];
  for (const id of ownedSteps) delete next.flow.steps[id];
  return sync(next);
}
