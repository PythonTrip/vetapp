import type { components } from "@vetdietderm/api-contract";

type S = components["schemas"];
export type Snapshot = S["BuilderRead"];
export type Step = S["IntakeStep"];
export type Command = S["BotCommandWrite"];
export type Key = NonNullable<Command["buttons"]>[number];
export type Draft = Omit<S["Workspace"], "flow"> & { flow: Omit<S["IntakeFlow"], "forms"> & Required<Pick<S["IntakeFlow"], "entry" | "introductions" | "routes">> & { forms?: Record<string, { title: string; questions: { text: string; options: string[] }[] }> } };
export const fallback = "?";
export const callback = (b: Key, name: string) =>
  "cmd:" + (name === fallback ? "unknown:" : "") + b.id?.replaceAll("-", "");
export const plain = (doc: Command["reply_document"]) => doc.blocks.map((b) => b.text).join("\n");
export const builtin = (name: string) => ["start", "help"].includes(name);
export function entries(d: Draft): Command[] {
  return [...d.commands, { ...d.fallback, name: fallback, menu_label: "Неизвестная команда" }];
}
export function normalize(input: S["Workspace"]): Draft {
  const { flow } = input;
  const routes = { ...flow.routes };
  if (!Object.keys(routes).length && flow.entry) routes[flow.entry] = flow.first;
  const forms = Object.fromEntries(Object.entries(flow.forms ?? {}).map(([id, form]) => [id, { ...form, questions: form.questions.map(question => ({ ...question, options: question.options ?? [] })) }]));
  const d = structuredClone({
    ...input,
    flow: { ...flow, forms, routes, entry: flow.entry ?? "", introductions: flow.introductions ?? [] },
  });
  const origin = entries(d).find(
    (c) => c.name === flow.entry || c.buttons?.some((b) => callback(b, c.name) === flow.entry),
  );
  for (const step of Object.values(d.flow.steps)) {
    step.owner ||= origin?.name ?? d.commands[0].name;
    if (step.document) step.text = plain(step.document);
  }
  return d;
}
export function sync(d: Draft) {
  const f = d.flow;
  f.entry = Object.keys(f.routes)[0] ?? "";
  f.first = Object.hasOwn(f.routes, f.entry) ? f.routes[f.entry] : "";
  return d;
}
export function rename(d: Draft, old: string, next: string) {
  const f = d.flow;
  if (Object.hasOwn(f.routes, old)) {
    f.routes[next] = f.routes[old];
    delete f.routes[old];
  }
  f.introductions = f.introductions.map((v) => (v === old ? next : v));
  for (const c of entries(d)) {
    if (c.name === old) c.name = next;
    for (const b of c.buttons ?? [])
      if (b.action === "command" && b.command_name === old) b.command_name = next;
  }
  for (const s of Object.values(f.steps)) {
    if (s.owner === old) s.owner = next;
    for (const item of [s, ...(s.options ?? [])]) if (item.target === "/" + old) item.target = "/" + next;
  }
}
export function mode(d: Draft, name: string) {
  return !Object.hasOwn(d.flow.routes, name)
    ? "Сообщение"
    : d.flow.introductions.includes(name)
      ? "Сообщение → диалог"
      : "Диалог";
}
export function outputs(s: Step) {
  if (s.action === "end" || s.action === "handoff") return [];
  if (s.action === "choice" || (s.action === "message" && s.options?.length)) return s.options ?? [];
  return [
    {
      text: s.action === "question" ? "После ответа" : s.action === "transition" ? "Перейти" : "Далее",
      target: s.target,
    },
  ];
}
export function problems(d: Draft, occupied: string[]) {
  const issues: { name: string; id: string; text: string }[] = [];
  const { routes, steps } = d.flow;
  const reachable = new Set<string>();
  const pending = Object.values(routes);
  while (pending.length) {
    const key = pending.pop()!;
    if (!Object.hasOwn(steps, key) || reachable.has(key)) continue;
    reachable.add(key);
    for (const out of outputs(steps[key])) if (out.target) pending.push(out.target);
  }
  const valid = new Set(d.commands.filter((c) => c.enabled !== false).map((c) => "/" + c.name));
  const sources = new Set<string>();
  const owners = new Set(entries(d).map((c) => c.name));
  for (const step of Object.values(steps)) {
    if (step.owner && !owners.has(step.owner))
      issues.push({ name: d.commands[0].name, id: "@", text: "Команда шага удалена · " + step.name });
  }
  for (const intro of d.flow.introductions)
    if (!Object.hasOwn(routes, intro) || !owners.has(intro))
      issues.push({ name: d.commands[0].name, id: "@", text: "Нет входа после сообщения · " + intro });
  const automaticLoop = (id: string) => {
    const seen = new Set<string>();
    while (Object.hasOwn(steps, id) && steps[id].action === "transition") {
      if (seen.has(id)) return true;
      seen.add(id);
      const v = steps[id].target ?? "";
      id = v.startsWith("/") ? routes[v.slice(1)] : v;
    }
    return false;
  };
  for (const c of entries(d)) {
    const name = c.name;
    const fail = (id: string, text: string) => issues.push({ name, id, text });
    if (name !== fallback) {
      sources.add(name);
      if (d.commands.filter((v) => v.name === name).length > 1) fail("@", "Имя команды повторяется");
      if (!/^[a-z0-9_]{1,32}$/.test(name)) fail("@", "Проверьте имя команды");
      if (c.show_in_menu !== false && !c.menu_label.trim()) fail("@", "Укажите название в меню");
      if (occupied.includes(name) && Object.hasOwn(routes, name))
        fail("@", "Вход занят действующим сценарием");
      if (Object.hasOwn(routes, name) && !Object.hasOwn(steps, routes[name]))
        fail("@", "Выберите первый шаг");
    }
    if (
      (name !== fallback || c.enabled) &&
      !plain(c.reply_document).trim() &&
      !c.file_ids?.length &&
      mode(d, name) !== "Диалог"
    )
      fail("#", "Введите текст или прикрепите файл");
    for (const b of c.buttons ?? []) {
      const k = callback(b, name);
      if (b.action !== "url") sources.add(k);
      if ((c.buttons ?? []).filter((v) => v.row === b.row).length > 3)
        fail("#", "В одном ряду не больше трёх кнопок");
      if (!b.label.trim()) fail("#", "Подпишите кнопку");
      if (b.action === "command" && !valid.has("/" + b.command_name)) fail("#", "Выберите активную команду");
      if (b.action === "url" && !b.url.startsWith("https://")) fail("#", "Укажите ссылку https://");
      if (Object.hasOwn(routes, k) && !Object.hasOwn(steps, routes[k])) fail("#", "Выберите шаг для кнопки");
    }
    for (const [id, s] of Object.entries(steps)) {
      if (s.owner !== name) continue;
      if (automaticLoop(id)) fail(id, "Уберите бесконечный переход");
      if (!reachable.has(id)) fail(id, "Нет пути от входа");
      if (!s.name.trim()) fail(id, "Назовите шаг");
      if (s.action !== "transition" && !s.text.trim() && !s.file_ids?.length) fail(id, "Введите текст");
      if (["choice", "question"].includes(s.action) && !s.label?.trim()) fail(id, "Укажите подпись ответа");
      const outs = outputs(s);
      if (s.action === "choice" && !outs.length) fail(id, "Добавьте вариант");
      if (new Set(outs.map((o) => o.text.trim())).size !== outs.length) fail(id, "Варианты повторяются");
      for (const o of outs) {
        if (!o.text.trim()) fail(id, "Подпишите вариант");
        if (
          !o.target ||
          !(
            Object.hasOwn(steps, o.target) ||
            valid.has(o.target) ||
            (s.action === "message" && s.options?.length && o.target.startsWith("https://"))
          )
        )
          fail(id, "Выберите назначение · " + o.text);
      }
    }
  }
  for (const k of Object.keys(routes))
    if (!sources.has(k)) issues.push({ name: d.commands[0].name, id: "@", text: "Вход удалён · " + k });
  return issues;
}
