import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { components } from "@vetdietderm/api-contract";
import { useRef } from "react";
import { expect, it, vi } from "vitest";
import { IntakePreview } from "./intake-preview";

type Flow = components["schemas"]["IntakeFlow"];
type Event = components["schemas"]["IntakeEvent"];
type Answer = { label: string; value: string };
type Visit = { step: string; answer?: Answer };
type SimState = {
  run_id: string;
  path: Visit[];
  hinted: string[];
  showing_hint: boolean;
  status: "active" | "review" | "confirmed" | "cancelled";
};
type PreviewBody = { draft: Flow; events?: Event[]; run_id?: string };

const mock = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/shared/api/client", async importOriginal => ({
  ...await importOriginal<typeof import("@/shared/api/client")>(),
  apiRequest: mock.request,
}));

const calls: { url: string; method?: string; body?: PreviewBody }[] = [];
let runs = 0;

function buttonsFor(flow: Flow, state: SimState) {
  const step = flow.steps[state.path.at(-1)!.step];
  const buttons: { text: string; value: string }[] = [];
  let text = step.text;
  const reviewing = state.status === "review" || step.action === "handoff";
  if (state.status === "cancelled") return { text: "Опрос отменён.", buttons };
  if (state.status === "confirmed") return { text: "Обращение подтверждено.", buttons };
  if (reviewing) {
    text = step.action === "handoff" ? step.text : "Проверьте обращение перед отправкой.";
    text += state.path.filter(visit => visit.answer).map(visit => `\n${visit.answer!.label}: ${visit.answer!.value}`).join("");
    buttons.push({ value: "confirm", text: "Отправить в клинику" });
  } else if (step.action === "choice") {
    step.options?.forEach((option, index) => buttons.push({ value: `option-${index}`, text: option.text }));
    const stepId = state.path.at(-1)!.step;
    if (state.hinted.includes(stepId)) {
      if (state.showing_hint) text = "Выберите вариант ответа.\n" + text;
      buttons.push({ value: "handoff", text: "Передать сотруднику" });
    }
  } else if (step.action === "message") buttons.push({ value: "next", text: "Далее" });
  if (state.path.length > 1 || state.status === "review") buttons.push({ value: "back", text: reviewing ? "Исправить" : "Назад" });
  buttons.push({ value: "cancel", text: "Отменить" });
  return { text, buttons };
}

function advance(flow: Flow, state: SimState, event: Event) {
  if (state.status === "cancelled" || state.status === "confirmed") return false;
  const visit = state.path.at(-1)!;
  const step = flow.steps[visit.step];
  let target = step.target ?? "";
  if (event.kind === "button") {
    if (!buttonsFor(flow, state).buttons.some(button => button.value === event.value)) return false;
    state.showing_hint = false;
    if (event.value === "cancel") { state.status = "cancelled"; return true; }
    if (event.value === "confirm") { state.status = "confirmed"; return true; }
    if (event.value === "handoff") { state.status = "review"; return true; }
    if (event.value === "back") {
      if (state.status === "review") state.status = "active";
      else state.path.pop();
      state.path.at(-1)!.answer = undefined;
      return true;
    }
    if (step.action === "choice") {
      const option = step.options?.[Number(event.value.slice("option-".length))];
      if (!option) return false;
      visit.answer = { label: step.label ?? "", value: option.text };
      target = option.target;
    }
  } else if (state.status === "review" || !event.value.trim()) return false;
  else if (step.action === "question") visit.answer = { label: step.label ?? "", value: event.value };
  else if (step.action === "choice") {
    if (state.hinted.includes(visit.step)) return false;
    state.hinted.push(visit.step);
    state.showing_hint = true;
    return true;
  } else return false;
  state.path.push({ step: target });
  return true;
}

function previewIntake(body: PreviewBody) {
  const state: SimState = {
    run_id: body.run_id ?? `run-${++runs}`,
    path: [{ step: body.draft.first }],
    hinted: [],
    showing_hint: false,
    status: "active",
  };
  let emitted = true;
  for (const event of body.events ?? []) emitted = advance(body.draft, state, event);
  const answers = state.path.flatMap(visit => visit.answer ? [visit.answer] : []);
  const reason = state.path.find(visit => visit.answer && body.draft.steps[visit.step].action === "choice")?.answer?.value ?? null;
  return {
    state, prompt: buttonsFor(body.draft, state), emitted,
    result: state.status === "confirmed" ? { run_id: state.run_id, reason, answers } : null,
  };
}

function installPreview() {
  calls.length = 0;
  runs = 0;
  mock.request.mockReset().mockImplementation(async (url: string, init: { method?: string; body?: PreviewBody } = {}) => {
    calls.push({ url, method: init.method, body: init.body && structuredClone(init.body) });
    return previewIntake(init.body!);
  });
}

function liveTranscript() {
  const live = document.querySelector("[aria-live='polite']");
  if (!live) throw new Error("missing transcript");
  return live;
}

function renderPreview(draft: Flow) {
  const onSource = vi.fn();
  const onError = vi.fn();
  function Preview({ draft: flow }: { draft: Flow }) {
    const headingRef = useRef<HTMLHeadingElement>(null);
    return <IntakePreview draft={flow} headingRef={headingRef} onError={onError} onSource={onSource} />;
  }
  const view = render(<Preview draft={draft} />);
  return { ...view, Preview, onSource, onError };
}

const complaint: Flow = {
  first: "ask",
  steps: {
    ask: {
      name: "Жалоба", action: "choice", text: "Что беспокоит?", label: "Жалоба",
      options: [{ text: "Зуд", target: "place" }, { text: "Другое", target: "other" }],
    },
    place: { name: "Место", action: "question", text: "Где зуд?", label: "Место", target: "hand" },
    other: { name: "Другое", action: "message", text: "Опишите иначе", target: "hand" },
    hand: { name: "Передача", action: "handoff", text: "Сотрудник подключится" },
  },
};

async function answerComplaint() {
  fireEvent.click(screen.getByRole("button", { name: "Проверить как клиент" }));
  fireEvent.click(await screen.findByRole("button", { name: "Зуд" }));
  const input = await screen.findByRole("textbox", { name: "Сообщение клиента" });
  fireEvent.change(input, { target: { value: "лапа" } });
  fireEvent.submit(input.closest("form")!);
  fireEvent.click(await screen.findByRole("button", { name: "Отправить в клинику" }));
  expect(await screen.findByRole("heading", { name: "Итог для сотрудника" })).toBeInTheDocument();
}

it("replays the edited draft through the same later step and stops when the chosen option is gone", async () => {
  installPreview();
  const { rerender, Preview, onError } = renderPreview(complaint);
  await answerComplaint();
  expect(screen.queryByRole("button", { name: "Повторить проверку" })).toBeNull();
  const staff = within(screen.getByRole("heading", { name: "Итог для сотрудника" }).parentElement!);
  expect(staff.getByText("Жалоба")).toBeInTheDocument();
  expect(staff.getByText("лапа")).toBeInTheDocument();

  const edited = structuredClone(complaint);
  edited.steps.ask = {
    ...edited.steps.ask,
    text: "Что беспокоит сейчас?",
    label: "Симптом",
    options: [{ text: "Сразу", target: "other" }, { text: "Зуд", target: "place" }],
  };
  rerender(<Preview draft={edited} />);
  const started = calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Повторить проверку" }));
  await waitFor(() => expect(liveTranscript().textContent).toContain("Что беспокоит сейчас?"));
  const replayed = calls.slice(started);
  expect(replayed.map(call => call.body?.events?.length)).toEqual([0, 1, 2, 3]);
  expect(replayed.every(call => call.url === "/clinic-bot/intake/preview" && call.method === "POST")).toBe(true);
  expect(replayed.every(call => call.body?.draft.steps.ask.text === "Что беспокоит сейчас?")).toBe(true);
  expect(replayed[0].body?.run_id).toBeUndefined();
  expect(replayed[1].body?.events).toEqual([{ kind: "button", value: "option-1" }]);
  expect(replayed[2].body?.events?.[1]).toEqual({ kind: "text", value: "лапа" });
  expect(replayed[3].body?.events?.[2]).toEqual({ kind: "button", value: "confirm" });
  const replayRun = replayed[1].body?.run_id;
  expect(replayRun).toBeTruthy();
  expect(replayed.slice(1).every(call => call.body?.run_id === replayRun)).toBe(true);
  expect(replayRun).not.toBe(calls[1].body?.run_id);

  const live = liveTranscript();
  expect(live.textContent).toContain("Где зуд?");
  expect(live.textContent).toContain("Сотрудник подключится");
  expect(live.textContent).not.toContain("Опишите иначе");
  expect(live.textContent).not.toContain("Что беспокоит?");
  const replayedStaff = within(screen.getByRole("heading", { name: "Итог для сотрудника" }).parentElement!);
  expect(replayedStaff.getByText("Симптом")).toBeInTheDocument();
  expect(replayedStaff.getByText("Зуд")).toBeInTheDocument();
  expect(replayedStaff.getByText("Место")).toBeInTheDocument();
  expect(replayedStaff.getByText("лапа")).toBeInTheDocument();
  expect(replayedStaff.queryByText("Жалоба")).toBeNull();
  expect(screen.getByText("Проверка 1")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Повторить проверку" })).toBeNull();

  const removed = structuredClone(edited);
  removed.steps.ask = { ...removed.steps.ask, options: [{ text: "Сразу", target: "other" }] };
  rerender(<Preview draft={removed} />);
  const beforeStop = calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Повторить проверку" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Итог для сотрудника" })).toBeNull());
  const stopped = calls.slice(beforeStop);
  expect(stopped).toHaveLength(1);
  expect(stopped[0].body?.events).toEqual([]);
  expect(stopped[0].url).toBe("/clinic-bot/intake/preview");
  const stoppedLive = liveTranscript();
  expect(stoppedLive.textContent).toContain("Что беспокоит сейчас?");
  expect(stoppedLive.textContent).not.toContain("Где зуд?");
  expect(stoppedLive.textContent).not.toContain("лапа");
  expect(stoppedLive.textContent).not.toContain("Клиент");
  expect(calls.every(call => call.url === "/clinic-bot/intake/preview" && call.method === "POST")).toBe(true);
  expect(onError).not.toHaveBeenCalled();
});

it("stops at a removed option whose caption matches the cancel button", async () => {
  installPreview();
  const original = structuredClone(complaint);
  original.steps.ask.options = [{ text: "Отменить", target: "place" }, { text: "Другое", target: "other" }];
  const { rerender, Preview } = renderPreview(original);
  fireEvent.click(screen.getByRole("button", { name: "Проверить как клиент" }));
  const [option] = await screen.findAllByRole("button", { name: "Отменить" });
  fireEvent.click(option);
  await screen.findByText(/Где зуд/);

  const edited = structuredClone(complaint);
  edited.steps.ask.text = "Что беспокоит сейчас?";
  rerender(<Preview draft={edited} />);
  const before = calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Повторить проверку" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Повторить проверку" })).toBeNull());

  expect(calls.slice(before).map(call => call.body?.events)).toEqual([[]]);
  expect(liveTranscript()).toHaveTextContent("Что беспокоит сейчас?");
  expect(screen.getByRole("button", { name: "Отменить" })).toBeEnabled();
});

it("replays the cancel button when the edited prompt has an option with the same caption", async () => {
  installPreview();
  const { rerender, Preview } = renderPreview(complaint);
  fireEvent.click(screen.getByRole("button", { name: "Проверить как клиент" }));
  fireEvent.click(await screen.findByRole("button", { name: "Отменить" }));
  await screen.findByText(/Опрос отменён/);

  const edited = structuredClone(complaint);
  edited.steps.ask.options = [{ text: "Отменить", target: "place" }, { text: "Другое", target: "other" }];
  rerender(<Preview draft={edited} />);
  const before = calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Повторить проверку" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Повторить проверку" })).toBeNull());

  expect(calls.slice(before).map(call => call.body?.events)).toEqual([[], [{ kind: "button", value: "cancel" }]]);
  expect(liveTranscript()).toHaveTextContent("Опрос отменён.");
});

it("keeps a bot reply link only while its step exists and does not send a text event the prompt rejects", async () => {
  installPreview();
  const { rerender, Preview, onSource, onError } = renderPreview(complaint);
  fireEvent.click(screen.getByRole("button", { name: "Проверить как клиент" }));
  fireEvent.click(await screen.findByRole("button", { name: "Зуд" }));
  await screen.findByText(/Где зуд/);
  fireEvent.click(screen.getByRole("button", { name: "Место →" }));
  expect(onSource).toHaveBeenCalledExactlyOnceWith("place");

  const deleted = structuredClone(complaint);
  delete deleted.steps.place;
  rerender(<Preview draft={deleted} />);
  expect(screen.queryByRole("button", { name: "Место →" })).toBeNull();
  expect(screen.getByText(/Где зуд/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Жалоба →" })).toBeInTheDocument();

  const named = {
    first: "name",
    steps: {
      name: { name: "Кличка", action: "question" as const, text: "Как зовут?", label: "Кличка", target: "hand" },
      hand: { name: "Передача", action: "handoff" as const, text: "Сотрудник подключится" },
    },
  };
  rerender(<Preview draft={named} />);
  fireEvent.click(screen.getByRole("button", { name: "Начать новую проверку" }));
  const nameInput = await screen.findByRole("textbox", { name: "Сообщение клиента" });
  fireEvent.change(nameInput, { target: { value: "Барсик" } });
  fireEvent.submit(nameInput.closest("form")!);
  fireEvent.click(await screen.findByRole("button", { name: "Отправить в клинику" }));
  await screen.findByRole("heading", { name: "Итог для сотрудника" });

  const messageOnly = structuredClone(named);
  messageOnly.steps.name = { name: "Кличка", action: "message", text: "Как зовут?", target: "hand" };
  rerender(<Preview draft={messageOnly} />);
  const before = calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Повторить проверку" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Итог для сотрудника" })).toBeNull());
  const textReplay = calls.slice(before);
  expect(textReplay).toHaveLength(1);
  expect(textReplay[0]).toMatchObject({ url: "/clinic-bot/intake/preview", method: "POST" });
  expect(textReplay[0].body?.events).toEqual([]);
  expect(liveTranscript().textContent).toContain("Как зовут?");
  expect(liveTranscript().textContent).not.toContain("Барсик");
  expect(calls.every(call => call.url === "/clinic-bot/intake/preview" && call.method === "POST")).toBe(true);
  expect(onError).not.toHaveBeenCalled();
});
