import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { DialogueBuilder } from "./dialogue-builder";
import { callback, normalize, problems, rename, type Snapshot } from "./dialogue";
import { apiRequest } from "@/shared/api/client";

vi.mock("@/shared/api/client", () => ({
  apiRequest: vi.fn(),
  apiUpload: vi.fn(),
  ApiError: class extends Error {},
  ApiConnectionError: class extends Error {},
}));
const request = vi.mocked(apiRequest);
const documentFor = (text: string) => ({ version: 1 as const, blocks: [{ text, quote: false, marks: [] }] });
function fixture(): Snapshot {
  return {
    revision: 1,
    published: 1,
    base: "v1",
    files: [],
    occupied: [],
    menu_error: null,
    draft: {
      commands: ["start", "help"].map((name) => ({
        name,
        menu_label: name,
        reply_document: documentFor("Hello " + name),
        enabled: true,
      })),
      fallback: { enabled: false, reply_document: documentFor("") },
      flow: { first: "", steps: {} },
    },
  };
}
beforeEach(() => {
  request.mockReset();
  localStorage.clear();
});
async function mount(snapshot = fixture(), editable = true) {
  request.mockResolvedValueOnce(snapshot);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DialogueBuilder clinic="one" editable={editable} />
    </QueryClientProvider>,
  );
  await screen.findByText("Вход в диалог");
}
const button = (name: string) => screen.getByRole("button", { name });

it("keeps a command reply private until explicitly publishing the saved revision", async () => {
  const initial = fixture();
  await mount(initial);
  fireEvent.click(button("Изменить сообщение"));
  expect(screen.queryByLabelText("Название в меню")).toBeNull();
  fireEvent.change(screen.getByLabelText("Ответ бота"), { target: { value: "Draft response" } });
  expect(screen.getByText("Не сохранено")).toBeVisible();
  const saved = fixture();
  saved.revision = 2;
  saved.draft.commands[0].reply_document = documentFor("Draft response");
  request.mockResolvedValueOnce(saved);
  fireEvent.click(button("Сохранить"));
  await screen.findByText("Черновик сохранён");
  expect(request.mock.calls[1][1]?.body).toMatchObject({
    revision: 1,
    publish: false,
    draft: {
      commands: [
        expect.objectContaining({ reply_document: documentFor("Draft response") }),
        expect.anything(),
      ],
    },
  });
  request.mockResolvedValueOnce({ ...saved, revision: 3, published: 3 });
  fireEvent.click(button("Опубликовать"));
  await screen.findByText("Опубликовано");
  expect(request.mock.calls[2][1]?.body).toMatchObject({ revision: 2, publish: true });
});

it("adds a branch from the message and blocks publication until both destinations exist", async () => {
  await mount();
  fireEvent.click(button("Добавить · Продолжить"));
  fireEvent.click(button("Выбор"));
  expect(screen.getByLabelText("Вариант 1")).toHaveValue("Да");
  expect(button("Опубликовать")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Текст сообщения"), { target: { value: "Continue?" } });
  fireEvent.click(button("Добавить · Да"));
  fireEvent.click(button("Завершение"));
  fireEvent.click(button("Соединить · Нет"));
  fireEvent.click(button("Диалог завершён."));
  expect(button("Опубликовать")).toBeEnabled();
  expect(screen.getByText("Сообщение → диалог")).toBeVisible();
});

it("simulates a question and confirmation without a write to the inbox or publication", async () => {
  const initial = fixture();
  initial.draft.flow = {
    entry: "start",
    first: "ask",
    steps: {
      ask: { name: "Name", action: "question", text: "Name?", label: "Name", target: "finish" },
      finish: { name: "Review", action: "handoff", text: "Check" },
    },
  };
  await mount(initial, false);
  expect(screen.queryByText("Сохранить")).toBeNull();
  request.mockResolvedValueOnce({
    state: { path: [{ step: "ask" }], status: "active" },
    prompt: { text: "Name?", buttons: [] },
  });
  fireEvent.click(button("Проверить"));
  const log = within(screen.getByRole("log"));
  await log.findByText("Name?");
  request.mockResolvedValueOnce({
    state: { path: [{ step: "finish" }], status: "active" },
    prompt: { text: "Check Bob", buttons: [{ text: "Confirm", value: "confirm" }] },
  });
  fireEvent.change(screen.getByLabelText("Ответ клиента"), { target: { value: "Bob" } });
  fireEvent.click(button("Отправить"));
  await log.findByText("Check Bob");
  request.mockResolvedValueOnce({
    state: { path: [{ step: "finish" }], status: "confirmed" },
    result: { answers: [{ label: "Name", value: "Bob" }] },
  });
  fireEvent.click(button("Confirm"));
  await waitFor(() => expect(log.getByText(/Требует ответа/)).toHaveTextContent("Bob"));
  expect(request.mock.calls.slice(1).map(([path]) => path)).toEqual(
    Array(3).fill("/clinic-bot/intake/preview"),
  );
  expect(request.mock.calls.at(-1)?.[1]?.body).toMatchObject({
    events: [
      { kind: "text", value: "Bob" },
      { kind: "button", value: "confirm" },
    ],
  });
});

it("retains legacy button entries and rewrites command references while detecting automatic loops", () => {
  const input = fixture().draft;
  const key = {
    id: crypto.randomUUID(),
    row: 0,
    order: 0,
    label: "Ask",
    action: "command" as const,
    command_name: "help",
  };
  input.commands[0].buttons = [key];
  input.flow = {
    entry: callback(key, "start"),
    first: "go",
    steps: { go: { action: "transition", text: "", name: "Open", target: "/help" } },
  };
  const draft = normalize(input);
  expect(draft.flow.steps.go.owner).toBe("start");
  rename(draft, "help", "info");
  expect(draft.commands[0].buttons?.[0]).toMatchObject({ command_name: "info" });
  expect(draft.flow.steps.go.target).toBe("/info");
  expect(problems(draft, [])).toEqual([]);
  draft.flow.steps.go.target = "go";
  expect(problems(draft, [])).toContainEqual(
    expect.objectContaining({ id: "go", text: "Уберите бесконечный переход" }),
  );
});

it("sends the configured automatic response and command buttons together, retaining their identity", async () => {
  const input = fixture();
  const key = {
    id: crypto.randomUUID(),
    label: "Open",
    row: 0,
    order: 0,
    action: "command" as const,
    command_name: "start",
  };
  input.draft.fallback = { enabled: true, reply_document: documentFor("Try again"), buttons: [key] };
  await mount(input);
  fireEvent.click(screen.getByRole("button", { name: /Автоответ/ }));
  fireEvent.click(button("Изменить сообщение"));
  fireEvent.change(screen.getByLabelText("Диалог"), { target: { value: "/help" } });
  fireEvent.change(screen.getByLabelText("Текст кнопки"), { target: { value: "Help" } });
  request.mockResolvedValueOnce({ ...input, revision: 2 });
  fireEvent.click(button("Сохранить"));
  await screen.findByText("Черновик сохранён");
  expect(request.mock.calls.at(-1)?.[1]?.body).toMatchObject({
    draft: { fallback: { buttons: [{ ...key, label: "Help", command_name: "help" }] } },
  });
});

it("retains local content on a stale save and keeps connection settings out of the inspector", async () => {
  await mount();
  fireEvent.click(button("Изменить сообщение"));
  fireEvent.change(screen.getByLabelText("Ответ бота"), { target: { value: "New" } });
  request.mockRejectedValueOnce(new Error("conflict"));
  fireEvent.click(button("Сохранить"));
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Ответ бота")).toHaveValue("New");
  expect(screen.getByText("Не сохранено")).toBeVisible();
  expect(screen.queryByLabelText(/токен/i)).toBeNull();
});

it("leaves intentional client-driven cycles available but marks disconnected steps", () => {
  const draft = normalize(fixture().draft);
  draft.flow.routes.start = "ask";
  draft.flow.steps = {
    ask: {
      name: "Menu",
      owner: "start",
      text: "Choose",
      action: "choice",
      label: "Pick",
      options: [{ text: "Again", target: "ask" }],
    },
    lost: { name: "Bye", owner: "start", text: "Done", action: "end" },
  };
  expect(problems(draft, [])).toEqual([{ name: "start", id: "lost", text: "Нет пути от входа" }]);
});

it("undoes and redoes graph edits without publishing them", async () => {
  await mount();
  fireEvent.click(button("Добавить · Продолжить"));
  fireEvent.click(button("Вопрос"));
  fireEvent.click(button("Отменить изменение"));
  expect(screen.getByText("Опубликовано")).toBeVisible();
  expect(screen.queryByLabelText("Подпись ответа")).toBeNull();
  fireEvent.click(button("Повторить изменение"));
  expect(screen.getByLabelText("Подпись ответа")).toBeVisible();
  expect(request).toHaveBeenCalledTimes(1);
});

it("keeps the viewport fixed on selection and commits just one move per drag", async () => {
  await mount();
  const card = document.querySelector<HTMLElement>('[data-node="#"]')!;
  const initial = card.style.left;
  const view = card.closest(".overflow-auto")!;
  const scroll = vi.fn();
  Object.defineProperty(view, "scrollTo", { value: scroll });
  fireEvent.click(within(card).getByTitle("Hello start"));
  fireEvent.click(within(card).getByRole("button", { name: "Сообщение" }));
  expect(scroll).not.toHaveBeenCalled();
  expect(card.style.left).toBe(initial);
  const grip = within(card).getByLabelText(/Переместить/);
  Object.defineProperty(grip, "setPointerCapture", { value: vi.fn() });
  const down = () => fireEvent.pointerDown(grip, { pointerId: 1, button: 0, clientX: 10, clientY: 50 });
  const move = (x: number) => fireEvent.pointerMove(grip, { pointerId: 1, clientX: x, clientY: 50 });
  down();
  move(12);
  fireEvent.pointerUp(grip, { pointerId: 1 });
  expect(localStorage.length).toBe(0);
  down();
  move(80);
  fireEvent.pointerCancel(grip, { pointerId: 1 });
  expect(card.style.left).toBe(initial);
  down();
  move(50);
  move(110);
  fireEvent.pointerUp(grip, { pointerId: 1 });
  expect(parseFloat(card.style.left)).toBe(parseFloat(initial) + 100);
  expect(scroll).not.toHaveBeenCalled();
  fireEvent.click(button("Отменить изменение"));
  expect(card.style.left).toBe(initial);
  fireEvent.click(button("Повторить изменение"));
  expect(parseFloat(card.style.left)).toBe(parseFloat(initial) + 100);
});

it("clones a cyclic branch once and preserves the original route", async () => {
  const snapshot = fixture();
  snapshot.draft.flow = {
    entry: "start",
    first: "menu",
    routes: { start: "menu" },
    steps: {
      menu: { name: "Menu", action: "message", owner: "start", text: "Choose", target: "again" },
      again: { name: "Again", action: "message", owner: "start", text: "Return", target: "menu" },
    },
  };
  await mount(snapshot);
  fireEvent.click(button("Menu"));
  fireEvent.click(button("Копировать ветку"));
  expect(document.querySelectorAll("article[data-node]")).toHaveLength(5);
  request.mockResolvedValueOnce(snapshot);
  fireEvent.click(button("Сохранить"));
  const body = request.mock.calls.at(-1)![1]!.body as { draft: Snapshot["draft"] };
  const { steps, routes } = body.draft.flow;
  expect(routes?.start).toBe("menu");
  const root = Object.keys(steps).find((id) => steps[id].name.includes("копия"))!;
  expect(steps[root].target).not.toBe("again");
  expect(steps[steps[root].target!].target).toBe(root);
  expect(steps.again.target).toBe("menu");
  await waitFor(() => expect(screen.queryByText("Не сохранено")).toBeNull());
});
