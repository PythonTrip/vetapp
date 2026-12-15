import { isSurvey, newSurvey, writeSurvey } from "./questionnaire";
import { installScenario, scenarioState, visitScenario } from "./clinical-scenarios";
import { builtin, callback, entries, sync, type Command, type Draft } from "./dialogue";

export type PluginType = NonNullable<Command["plugin"]>["type"];

export const plugins = {
  welcome: { name: "start", title: "Приветствие и первый контакт", description: "Встречает владельца и показывает кнопки записи и прайса.", text: "Здравствуйте! Чем мы можем помочь вашему питомцу?" },
  questionnaire: { name: "survey", title: "Анкета", description: "Собирает ответы текстом или кнопками и отправляет их в клинику.", text: "" },
  price: { name: "price", title: "Прайс-лист", description: "Показывает стоимость услуг клиники.", text: "" },
  visit: { name: "visit", title: "Запись на приём", description: "Собирает данные о питомце и передаёт запрос на запись сотруднику.", text: visitScenario.title },
  message: { name: "message", title: "Сообщение", description: "Отвечает на команду текстом или файлом.", text: "" },
  contact: { name: "contact", title: "Связь с клиникой", description: "Предлагает написать сотруднику клиники.", text: "Нажмите кнопку, чтобы связаться с клиникой." },
} satisfies Record<PluginType, { name: string; title: string; description: string; text: string }>;

function routeKeys(command: Command) {
  return new Set([command.name, ...(command.buttons ?? []).map(button => callback(button, command.name))]);
}

function hasDialogue(draft: Draft, command: Command) {
  const keys = routeKeys(command);
  return [...keys].some(key => Object.hasOwn(draft.flow.routes, key) || draft.flow.entry === key) ||
    draft.flow.introductions.includes(command.name) ||
    Object.values(draft.flow.steps).some(step => step.owner === command.name);
}

export function pluginType(draft: Draft, name: string): PluginType | "legacy" {
  const command = entries(draft).find(item => item.name === name);
  if (!command) return "legacy";
  if (name === "visit" && (!command.plugin || command.plugin.type === "visit")) {
    const state = scenarioState({ draft, occupied: [] }, visitScenario);
    if (state === "on" || state === "off") return "visit";
  }
  if (command.plugin?.type === "questionnaire") return isSurvey(draft, name) ? "questionnaire" : "legacy";
  if (hasDialogue(draft, command)) return "legacy";
  if (command.plugin && command.plugin.type !== "visit") return command.plugin.type;
  return name === "start" ? "welcome" : "message";
}

export function addPlugin(draft: Draft, type: PluginType, occupied: string[]): { draft: Draft; name: string } {
  const plugin = plugins[type];
  let name = plugin.name;
  const singleton = type === "welcome" || type === "visit";
  const reserved = new Set([
    ...occupied,
    ...draft.commands.map(command => command.name),
    ...Object.keys(draft.flow.routes),
    draft.flow.entry,
    ...draft.flow.introductions,
    ...Object.values(draft.flow.steps).map(step => step.owner),
  ]);
  if (singleton) {
    if (!occupied.includes(name) && pluginType(draft, name) === type) return { draft, name };
    if (reserved.has(name) || (type === "visit" && scenarioState({ draft, occupied }, visitScenario) === "occupied")) {
      throw new Error(`Команда /${name} уже используется действующим сценарием.`);
    }
  } else {
    for (let suffix = 2; reserved.has(name); suffix++) name = `${plugin.name}_${suffix}`;
  }
  if (draft.commands.length >= 100) throw new Error("Можно сохранить не более 100 команд.");

  const next = structuredClone(draft);
  const metadata = { type, version: 1 as const, settings: {} };
  if (type === "visit") {
    installScenario(next, visitScenario);
    next.commands[next.commands.length - 1].plugin = metadata;
  } else {
    next.commands.push({
      name,
      menu_label: plugin.title,
      enabled: true,
      show_in_menu: true,
      plugin: metadata,
      reply_document: { version: 1, blocks: [{ text: plugin.text, marks: [], quote: false }] },
      buttons: type === "contact" ? [{
        id: crypto.randomUUID(), label: "Написать в клинику", action: "contact_clinic", order: 0, row: 0,
      }] : [],
    });
  }
  return { draft: type === "questionnaire" ? writeSurvey(next, name, newSurvey()) : sync(next), name };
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
