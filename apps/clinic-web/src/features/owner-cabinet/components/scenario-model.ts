import { callback, entries, fallback, plain, sync, type Command, type Draft, type Key, type Step } from "./dialogue";

export type SharedForm = { title: string; questions: { text: string; options: string[] }[] };
export type ScenarioStep =
  | { type: "message"; document: Command["reply_document"]; fileIds: string[]; buttons: Key[] }
  | { type: "question"; text: string; options: string[] }
  | { type: "form"; formId: string }
  | { type: "handoff"; text: string }
  | { type: "jump"; target: string };

type StoredStep = Step & { form_id?: string; success_text?: string };
type Flow = Draft["flow"] & { forms?: Record<string, SharedForm> };
type Message = Extract<ScenarioStep, { type: "message" }>;

const documentFor = (text: string): Command["reply_document"] => ({
  version: 1, blocks: [{ text, marks: [], quote: false }],
});
const message = (document: Message["document"], fileIds: string[] = [], buttons: Key[] = []): Message =>
  ({ type: "message", document, fileIds, buttons });
const commandTarget = (target: string) => /^\/[a-z0-9_]{1,32}$/.test(target);
const externalTarget = (target: string) => commandTarget(target) || target.startsWith("https://");
const sameQuestion = (a: SharedForm["questions"][number], b: SharedForm["questions"][number]) =>
  a.text === b.text && a.options.length === b.options.length && a.options.every((text, i) => text === b.options[i]);

function project(draft: Draft, name: string) {
  const command = entries(draft).find((item) => item.name === name);
  if (!command) return null;
  const flow: Flow = draft.flow;
  const owned = Object.entries(flow.steps).filter(([, step]) => step.owner === name);
  const ids = new Set(owned.map(([id]) => id));
  const keys = new Set((command.buttons ?? []).filter((b) => b.id).map((b) => callback(b, name)));
  if (Object.entries(flow.routes).some(([route, id]) => route !== name && (ids.has(id) || keys.has(route)))) return null;
  if (Object.entries(flow.steps).some(([id, step]) =>
    !ids.has(id) && (ids.has(step.target ?? "") || step.options?.some((option) => ids.has(option.target ?? ""))))) return null;
  const steps: ScenarioStep[] = [];
  const sources: StoredStep[][] = [];
  const add = (step: ScenarioStep, source?: StoredStep) => {
    steps.push(step);
    sources.push(source ? [source] : []);
  };
  const introduction = flow.introductions.includes(name);
  let cursor = Object.hasOwn(flow.routes, name) ? flow.routes[name] : undefined;
  if (cursor === undefined || introduction) add(message(command.reply_document, command.file_ids, command.buttons));
  if (cursor === undefined) return ids.size || introduction ? null : { steps, ids, sources };
  if (!cursor || command.buttons?.length || (!introduction && command.file_ids?.length)) return null;
  const seen = new Set<string>();
  while (cursor) {
    if (seen.has(cursor) || !ids.has(cursor)) return null;
    seen.add(cursor);
    const step: StoredStep = flow.steps[cursor];
    const options = step.options ?? [];
    if ((step.form_id && step.action !== "question" && step.action !== "choice") ||
        (step.success_text && step.action !== "handoff") ||
        ((step.document || step.file_ids?.length) && step.action !== "message" && step.action !== "end")) return null;
    switch (step.action) {
      case "message":
      case "end": {
        const local = [...new Set(options.map((option) => option.target ?? "").filter((target) => !externalTarget(target)))];
        if (local.length > 1 || (local.length && !local[0]) ||
            (step.action === "end" && (step.target || options.length)) || (options.length && step.target)) return null;
        const buttons = options.map((option, index): Key => {
          const target = option.target ?? "";
          const common = { label: option.text, row: index, order: index };
          if (target === local[0]) return { ...common, action: "command", command_name: "@next" };
          return commandTarget(target)
            ? { ...common, action: "command", command_name: target.slice(1) }
            : { ...common, action: "url", url: target };
        });
        add(message(step.document ?? documentFor(step.text), step.file_ids, buttons), step);
        cursor = step.action === "end" ? undefined : options.length ? local[0] : step.target;
        if (step.action === "message" && !options.length && !cursor) return null;
        if (cursor && commandTarget(cursor)) {
          add({ type: "jump", target: cursor.slice(1) });
          cursor = undefined;
        }
        break;
      }
      case "question":
      case "choice": {
        const choice = step.action === "choice";
        const next = choice ? options[0]?.target : step.target;
        if (!next || (choice ? step.target || options.some((option) => option.target !== next) : options.length)) return null;
        const question = { text: step.text, options: options.map((option) => option.text) };
        if (step.form_id) {
          if (!flow.forms || !Object.hasOwn(flow.forms, step.form_id)) return null;
          if (steps.at(-1)?.type !== "form" || (steps.at(-1) as { formId: string }).formId !== step.form_id ||
              sources.at(-1)!.length === flow.forms[step.form_id].questions.length) {
            add({ type: "form", formId: step.form_id }, step);
          } else {
            sources.at(-1)!.push(step);
          }
          const index = sources.at(-1)!.length - 1;
          const expected = flow.forms[step.form_id].questions[index];
          if (!expected || !sameQuestion(question, expected)) return null;
        } else {
          add({ type: "question", ...question }, step);
        }
        cursor = next;
        break;
      }
      case "handoff":
        if (step.target || options.length) return null;
        add({ type: "handoff", text: step.text }, step);
        if (step.success_text) add(message(documentFor(step.success_text)));
        cursor = undefined;
        break;
      case "transition":
        if (step.text || options.length || !commandTarget(step.target ?? "")) return null;
        add({ type: "jump", target: step.target!.slice(1) }, step);
        cursor = undefined;
        break;
    }
  }
  if (seen.size !== ids.size) return null;
  if (steps.some((step, i) => step.type === "form" &&
    sources[i].length !== flow.forms?.[step.formId].questions.length)) return null;
  if (steps.at(-1)?.type === "question" || steps.at(-1)?.type === "form") return null;
  return { steps, ids, sources };
}

export function readScenario(draft: Draft, name: string): ScenarioStep[] | null {
  return structuredClone(project(draft, name)?.steps ?? null);
}

function validateQuestion(question: SharedForm["questions"][number]) {
  if (!question.text.trim() || question.text.length > 4096) throw Error("Введите текст вопроса (до 4096 символов).");
  if (question.options.length === 1 || question.options.length > 12 ||
      question.options.some((option) => !option.trim() || option.length > 80) ||
      new Set(question.options.map((option) => option.trim())).size !== question.options.length) {
    throw Error("Добавьте от двух до двенадцати разных вариантов ответа.");
  }
}

function validateForm(form: SharedForm) {
  if (!form.title.trim() || form.title.length > 80 || !form.questions.length || form.questions.length > 399) {
    throw Error("Укажите название анкеты и добавьте вопросы.");
  }
  form.questions.forEach(validateQuestion);
}

function compile(draft: Draft, name: string, steps: ScenarioStep[], previous: NonNullable<ReturnType<typeof project>>): Draft {
  const next = structuredClone(draft);
  const flow: Flow = next.flow;
  const command = entries(next).find((item) => item.name === name)!;
  const target = (value: string) => {
    if (!next.commands.some((item) => item.name === value && item.enabled !== false)) {
      throw Error("Выберите активную команду.");
    }
    return "/" + value;
  };
  if (!steps.length) throw Error("Добавьте шаг сценария.");
  const first = steps[0];
  const hasIntro = steps.length > 1 && first.type === "message" && !first.buttons.length && !previous.sources[0]?.length;
  const standalone = steps.length === 1 && first.type === "message";
  if (name === fallback && !standalone) throw Error("Для неизвестной команды доступно только сообщение.");
  const pending: StoredStep[] = [];
  let handoff = false;
  for (const [index, step] of steps.entries()) {
    const last = index === steps.length - 1;
    const old = previous.steps[index]?.type === step.type ? previous.sources[index] : [];
    if (step.type === "message") {
      const body = plain(step.document);
      if ((!body.trim() && !step.fileIds.length) || body.length > 4096 || step.fileIds.length > 5) {
        throw Error("Введите текст сообщения (до 4096 символов) или прикрепите до пяти файлов.");
      }
      const nextButton = step.buttons.some((button) => button.action === "command" && button.command_name === "@next");
      if (nextButton && last) throw Error("Добавьте следующий шаг для кнопки.");
      if (!nextButton && step.buttons.length && !last) throw Error("Добавьте кнопку перехода к следующему шагу.");
      const labels = step.buttons.map((button) => button.label.trim());
      if (labels.some((label) => !label || label.length > (standalone ? 64 : 80)) || step.buttons.length > (standalone ? 15 : 12) ||
          (!standalone && new Set(labels).size !== labels.length)) throw Error("Проверьте подписи и количество кнопок.");
      for (const button of step.buttons) {
        if (button.action === "command" && button.command_name !== "@next") target(button.command_name);
        if (button.action === "url" && !button.url.startsWith("https://")) throw Error("Укажите ссылку https://.");
      }
      if (handoff) {
        if (!last || step.buttons.length || step.fileIds.length ||
            step.document.blocks.some((block) => block.quote || block.marks.length)) {
          throw Error("После передачи доступно только одно сообщение с обычным текстом.");
        }
        pending.at(-1)!.success_text = body;
      } else if (index === 0 && (standalone || hasIntro)) {
        command.reply_document = step.document;
        command.file_ids = step.fileIds;
        command.buttons = step.buttons;
      } else {
        const options = step.buttons.map((button) => {
          if (button.action === "contact_clinic") throw Error("Добавьте отдельный шаг передачи сотруднику.");
          return { text: button.label, target: button.action === "url" ? button.url
            : button.command_name === "@next" ? "@next" : target(button.command_name) };
        });
        pending.push({ name: old[0]?.name ?? "Сообщение", owner: name, action: last && !options.length ? "end" : "message",
          text: body, document: step.document, file_ids: step.fileIds, options });
      }
      continue;
    }
    if (handoff) throw Error("После передачи доступно только финальное сообщение.");
    if (step.type === "jump") {
      if (!last) throw Error("Переход на команду должен быть последним шагом.");
      pending.push({ owner: name, name: old[0]?.name ?? "Переход", action: "transition", text: "", target: target(step.target) });
    } else if (step.type === "handoff") {
      if (!step.text.trim() || step.text.length > 4096) throw Error("Введите текст подтверждения (до 4096 символов).");
      pending.push({ owner: name, name: old[0]?.name ?? "Передача сотруднику", action: "handoff", text: step.text });
      handoff = true;
    } else {
      if (last) throw Error("Добавьте шаг передачи после вопросов.");
      const formId = step.type === "form" ? step.formId : undefined;
      const previousStep = steps[index - 1];
      if (formId && previousStep?.type === "form" && previousStep.formId === formId) {
        throw Error("Между повторами одной анкеты добавьте отдельный шаг.");
      }
      const form = formId && flow.forms && Object.hasOwn(flow.forms, formId) ? flow.forms[formId] : undefined;
      if (step.type === "form" && !form) throw Error("Выберите анкету.");
      if (form) validateForm(form);
      const questions = step.type === "question" ? [step] : form!.questions;
      questions.forEach((question, offset) => {
        validateQuestion(question);
        const label = (old[offset]?.text === question.text && old[offset].label) || Array.from(question.text.trim()).slice(0, 80).join("");
        pending.push({ owner: name, name: old[offset]?.name ?? label, label,
          action: question.options.length ? "choice" : "question",
          text: question.text, options: question.options.map((text) => ({ text })), ...(formId && { form_id: formId }) });
      });
    }
  }
  if (name === fallback) {
    const { reply_document, file_ids, buttons } = command;
    Object.assign(next.fallback, { reply_document, file_ids, buttons });
    return next;
  }
  if (!hasIntro && !standalone) {
    command.file_ids = [];
    command.buttons = [];
  }
  if (pending.length + Object.keys(flow.steps).length - previous.ids.size > 400) throw Error("Слишком много шагов.");
  for (const id of previous.ids) delete flow.steps[id];
  let counter = 0;
  const oldIds = [...previous.ids];
  const ids = pending.map((step, index) => {
    let id = oldIds[index];
    if (!id) {
      do { id = `s_${name.slice(0, 24)}_${++counter}`; }
      while (Object.hasOwn(flow.steps, id) || oldIds.includes(id));
    }
    flow.steps[id] = step;
    return id;
  });
  pending.forEach((step, index) => {
    const destination = ids[index + 1];
    for (const option of step.options ?? []) {
      if (step.action === "choice" || option.target === "@next") option.target = destination;
    }
    if (step.action === "question" || (step.action === "message" && !step.options?.length)) step.target = destination;
  });
  if (ids.length) {
    Object.defineProperty(flow.routes, name, { value: ids[0], writable: true, enumerable: true, configurable: true });
  } else {
    delete flow.routes[name];
  }
  flow.introductions = flow.introductions.filter((entry) => entry !== name);
  if (hasIntro) flow.introductions.push(name);
  if (command.plugin) {
    const prompts = pending.slice(0, -1);
    const intake = !hasIntro && pending.at(-1)?.action === "handoff" && prompts.length &&
      prompts.every((step) => step.action === "question" || step.action === "choice");
    const compatible = command.plugin.type === "visit" || command.plugin.type === "questionnaire" ? intake
      : command.plugin.type === "contact" ? standalone && first.buttons.some((button) => button.action === "contact_clinic")
      : standalone;
    if (!compatible) command.plugin = null;
  }
  if (Object.values(flow.steps).some((step) => step.file_ids?.some((id) => command.file_ids?.includes(id)))) {
    throw Error("Загрузите отдельный файл для шага.");
  }
  return sync(next);
}

export function writeScenario(draft: Draft, name: string, steps: ScenarioStep[]): Draft {
  const previous = project(draft, name);
  if (!previous) throw Error("Этот сценарий содержит переходы, которые нельзя изменить в редакторе шагов.");
  return compile(draft, name, structuredClone(steps), previous);
}

export function saveForm(draft: Draft, id: string, form: SharedForm): Draft {
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(id)) throw Error("Проверьте идентификатор анкеты.");
  validateForm(form);
  const related = new Map<string, NonNullable<ReturnType<typeof project>>>();
  for (const step of Object.values(draft.flow.steps) as StoredStep[]) {
    if (step.form_id !== id || (step.owner && related.has(step.owner))) continue;
    const previous = step.owner ? project(draft, step.owner) : null;
    if (!previous || !previous.steps.some((item) => item.type === "form" && item.formId === id)) {
      throw Error("Анкета используется в сценарии со сложными переходами.");
    }
    related.set(step.owner!, previous);
  }
  let next = structuredClone(draft);
  const flow: Flow = next.flow;
  flow.forms = { ...flow.forms, [id]: structuredClone(form) };
  for (const [name, previous] of related) next = compile(next, name, structuredClone(previous.steps), previous);
  return next;
}
