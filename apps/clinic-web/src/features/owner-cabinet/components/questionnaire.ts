import { plain, sync, type Draft } from "./dialogue";

export type Survey = {
  questions: { id: string; text: string; options: string[] }[];
  review: string;
};

export function newSurvey(): Survey {
  return {
    questions: [{ id: "", text: "", options: [] }],
    review: "Проверьте ответы перед отправкой в клинику.",
  };
}

// Only linear, privately owned routes can be edited as a questionnaire.
function surveyPath(draft: Draft, name: string) {
  const { routes, steps } = draft.flow;
  const ids = new Set<string>();
  let id: string | undefined = routes[name];
  while (id && Object.hasOwn(steps, id) && !ids.has(id)) {
    const step = steps[id];
    if (step.owner !== name || step.document || step.file_ids?.length) return null;
    ids.add(id);
    if (step.action === "handoff") {
      if (ids.size < 2 || Object.entries(routes).some(([key, target]) => key !== name && ids.has(target))) return null;
      for (const [key, other] of Object.entries(steps)) {
        if (ids.has(key)) continue;
        if (other.owner === name || [other, ...(other.options ?? [])].some(item => item.target && ids.has(item.target))) return null;
      }
      return [...ids];
    }
    if (step.action === "question") id = step.target;
    else if (step.action === "choice" && step.options?.length) {
      id = step.options[0].target;
      if (step.options.some(option => option.target !== id)) return null;
    } else return null;
  }
  return null;
}

export function isSurvey(draft: Draft, name: string) {
  return surveyPath(draft, name) !== null;
}

export function readSurvey(draft: Draft, name: string): Survey {
  const ids = surveyPath(draft, name);
  if (!ids) throw new Error("Не удалось прочитать анкету.");
  const review = draft.flow.steps[ids.pop()!].text;
  return {
    review,
    questions: ids.map(id => {
      const step = draft.flow.steps[id];
      return { id, text: step.text, options: (step.options ?? []).map(option => option.text) };
    }),
  };
}

export function clearSurvey(draft: Draft, name: string) {
  const ids = surveyPath(draft, name);
  if (!ids) throw new Error("Проверьте связи анкеты с другими командами.");
  for (const id of ids) delete draft.flow.steps[id];
  delete draft.flow.routes[name];
  draft.flow.introductions = draft.flow.introductions.filter(item => item !== name);
}

export function syncIntroduction(draft: Draft, name: string) {
  const command = draft.commands.find(item => item.name === name)!;
  const intro = draft.flow.introductions.filter(item => item !== name);
  if (plain(command.reply_document).trim() || command.file_ids?.length || command.buttons?.length) intro.push(name);
  draft.flow.introductions = intro;
}

export function writeSurvey(draft: Draft, name: string, survey: Survey): Draft {
  const next = structuredClone(draft);
  const { steps, routes } = next.flow;
  const command = next.commands.find(item => item.name === name)!;
  const previous = surveyPath(next, name);
  if (Object.hasOwn(routes, name)) clearSurvey(next, name);
  const makeId = () => "survey_" + crypto.randomUUID().replaceAll("-", "").slice(0, 24);
  const review = previous?.at(-1) ?? makeId();
  const ids = survey.questions.map(question => question.id || makeId());
  routes[name] = ids[0];
  survey.questions.forEach(({ text, options }, index) => {
    const target = ids[index + 1] ?? review;
    const label = Array.from(text.trim()).slice(0, 80).join("") || "Вопрос " + (index + 1);
    const base = { owner: name, name: "Вопрос " + (index + 1), label, text };
    steps[ids[index]] = options.length
      ? { ...base, action: "choice", options: options.map(text => ({ text, target })) }
      : { ...base, action: "question", target };
  });
  steps[review] = { owner: name, action: "handoff", name: "Проверка", text: survey.review };
  command.plugin = { type: "questionnaire", version: 1, settings: {} };
  syncIntroduction(next, name);
  return sync(next);
}
