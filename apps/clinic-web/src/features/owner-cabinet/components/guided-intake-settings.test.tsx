import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { components } from "@vetdietderm/api-contract";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "@/shared/api/client";
import { GuidedIntakeSettings } from "./guided-intake-settings";

const mock = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/shared/api/client", async importOriginal => ({
  ...await importOriginal<typeof import("@/shared/api/client")>(),
  apiRequest: mock.request,
}));
vi.mock("@/features/authentication/auth-provider", () => ({
  useAuth: () => ({ user: { organization: { org_id: "clinic", org_role: "owner" } } }),
}));

type Flow = components["schemas"]["IntakeFlow"];
type IntakeRead = components["schemas"]["IntakeRead"];

const flow: Flow = {
  entry: "start",
  first: "mid",
  steps: {
    ask: {
      name: "Вопрос", action: "choice", text: "Куда идти", label: "Ответ",
      options: [{ text: "Дальше", target: "mid" }],
    },
    mid: { name: "Середина", action: "message", text: "Ждём", target: "end" },
    end: { name: "Передача", action: "handoff", text: "К сотруднику" },
  },
};

function readOf(draft: Flow, revision = 1, published: number | null = null): IntakeRead {
  return {
    revision, published, draft, entries: ["start", "help"], template: flow,
    entry_details: {
      start: { label: "/start", replaces: "Привет", conflict: false },
      help: { label: "/help", replaces: "Помощь", conflict: false },
    },
  };
}

function undoButton() {
  return screen.getByRole("button", { name: "Отменить изменение" });
}

function redoButton() {
  return screen.getByRole("button", { name: "Повторить изменение" });
}

function stepList() {
  return within(screen.getByRole("navigation", { name: "Шаги" }));
}

function clickStep(name: string) {
  const button = stepList().getAllByRole("button").find(element =>
    !element.hasAttribute("aria-label") && (element.textContent ?? "").startsWith(name));
  if (!button) throw new Error(`Missing step ${name}`);
  fireEvent.click(button);
}

function openEditor(draft: Flow = flow) {
  mock.request.mockReset().mockResolvedValue(readOf(draft));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  render(<QueryClientProvider client={client}><GuidedIntakeSettings /></QueryClientProvider>);
  return client;
}

afterEach(() => {
  cleanup();
});

it("creates a step and connects the chosen branch in a single undo operation", async () => {
  openEditor();
  await screen.findByRole("heading", { name: "Середина" });
  clickStep("Вопрос");
  fireEvent.click(screen.getByRole("button", { name: "Создать шаг для варианта 1" }));
  expect(screen.getByRole("heading", { name: "Новый шаг" })).toBeInTheDocument();
  expect(screen.getByLabelText("Следующий шаг")).toHaveValue("mid");
  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Шаг после выбора")).toHaveValue("mid");
  expect(stepList().queryByText("Новый шаг")).toBeNull();
  fireEvent.click(redoButton());
  clickStep("Вопрос");
  expect(screen.getByLabelText("Шаг после выбора")).toHaveDisplayValue("Новый шаг");
});

it("undoes and redoes an added step, a changed destination, and a deleted step", async () => {
  openEditor();
  expect(await screen.findByRole("heading", { name: "Середина" })).toBeInTheDocument();
  expect(undoButton()).toBeDisabled();
  expect(redoButton()).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "Добавить шаг" }));
  expect(screen.getByRole("heading", { name: "Новый шаг" })).toBeInTheDocument();
  fireEvent.click(undoButton());
  expect(screen.queryByRole("heading", { name: "Новый шаг" })).toBeNull();
  expect(screen.getByRole("heading", { name: "Середина" })).toBeInTheDocument();
  expect(stepList().queryByRole("button", { name: /Новый шаг/ })).toBeNull();
  fireEvent.click(redoButton());
  expect(screen.getByRole("heading", { name: "Новый шаг" })).toBeInTheDocument();
  expect(stepList().getByRole("button", { name: /Новый шаг/ })).toHaveAttribute("aria-current", "step");
  fireEvent.click(undoButton());

  clickStep("Вопрос");
  const destination = () => screen.getByLabelText("Шаг после выбора");
  expect(destination()).toHaveValue("mid");
  fireEvent.change(destination(), { target: { value: "end" } });
  fireEvent.click(undoButton());
  expect(destination()).toHaveValue("mid");
  fireEvent.click(redoButton());
  expect(destination()).toHaveValue("end");
  fireEvent.click(undoButton());
  expect(destination()).toHaveValue("mid");

  clickStep("Середина");
  fireEvent.click(screen.getByRole("button", { name: "Удалить шаг" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Первый шаг"), { target: { value: "ask" } });
  fireEvent.change(dialog.getByLabelText("«Вопрос» · вариант 1 «Дальше»"), { target: { value: "end" } });
  expect(dialog.queryByRole("alert")).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Переназначить и удалить" }));
  expect(await screen.findByRole("heading", { name: "Вопрос" })).toBeInTheDocument();
  expect(stepList().queryByRole("button", { name: /Середина/ })).toBeNull();
  expect(screen.getByLabelText("Первый шаг")).toHaveValue("ask");
  expect(screen.getByLabelText("Шаг после выбора")).toHaveValue("end");

  fireEvent.click(undoButton());
  expect(screen.getByRole("heading", { name: "Середина" })).toBeInTheDocument();
  expect(screen.getByLabelText("Первый шаг")).toHaveValue("mid");
  expect(screen.getByLabelText("Следующий шаг")).toHaveValue("end");
  clickStep("Вопрос");
  expect(redoButton()).toBeEnabled();
  expect(screen.getByLabelText("Шаг после выбора")).toHaveValue("mid");
  fireEvent.click(redoButton());
  expect(screen.getByRole("heading", { name: "Вопрос" })).toBeInTheDocument();
  expect(stepList().queryByRole("button", { name: /Середина/ })).toBeNull();
  expect(screen.getByLabelText("Первый шаг")).toHaveValue("ask");
  expect(screen.getByLabelText("Шаг после выбора")).toHaveValue("end");
});

it("keeps text edits out of the session stack until blur and commits them before a structural change", async () => {
  openEditor();
  await screen.findByRole("heading", { name: "Середина" });
  fireEvent.change(screen.getByLabelText("Следующий шаг"), { target: { value: "ask" } });
  expect(undoButton()).toBeEnabled();

  const text = screen.getByLabelText("Текст шага");
  fireEvent.focus(text);
  expect(undoButton()).toBeDisabled();
  expect(redoButton()).toBeDisabled();
  fireEvent.change(text, { target: { value: "ЖдёмA" } });
  fireEvent.change(text, { target: { value: "ЖдёмAB" } });
  fireEvent.change(text, { target: { value: "ЖдёмABC" } });
  fireEvent.keyDown(text, { key: "z", ctrlKey: true });
  expect(text).toHaveValue("ЖдёмABC");
  expect(undoButton()).toBeDisabled();
  fireEvent.change(text, { target: { value: "ЖдёмAB" } });
  expect(undoButton()).toBeDisabled();
  fireEvent.blur(text);
  expect(undoButton()).toBeEnabled();
  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Ждём");
  expect(screen.getByLabelText("Следующий шаг")).toHaveValue("ask");
  fireEvent.click(redoButton());
  expect(screen.getByLabelText("Текст шага")).toHaveValue("ЖдёмAB");
  fireEvent.click(undoButton());
  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Следующий шаг")).toHaveValue("end");
  expect(undoButton()).toBeDisabled();

  clickStep("Вопрос");
  const option = screen.getByLabelText("Вариант 1");
  fireEvent.change(option, { target: { value: "Да" } });
  fireEvent.change(option, { target: { value: "Дальше!" } });
  fireEvent.change(option, { target: { value: "Дальше" } });
  fireEvent.blur(option);
  expect(undoButton()).toBeDisabled();

  const name = screen.getByLabelText("Название шага");
  fireEvent.change(name, { target: { value: "Вопрос1" } });
  fireEvent.change(name, { target: { value: "Вопрос12" } });
  fireEvent.blur(name);
  const stepText = screen.getByLabelText("Текст шага");
  fireEvent.change(stepText, { target: { value: "Куда" } });
  fireEvent.change(stepText, { target: { value: "Куда и" } });
  fireEvent.blur(stepText);
  const label = screen.getByLabelText("Подпись ответа");
  fireEvent.change(label, { target: { value: "Ответ1" } });
  fireEvent.blur(label);
  fireEvent.change(screen.getByLabelText("Вариант 1"), { target: { value: "Далее" } });
  fireEvent.change(screen.getByLabelText("Вариант 1"), { target: { value: "Далее же" } });
  fireEvent.blur(screen.getByLabelText("Вариант 1"));

  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Вариант 1")).toHaveValue("Дальше");
  expect(screen.getByLabelText("Подпись ответа")).toHaveValue("Ответ1");
  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Подпись ответа")).toHaveValue("Ответ");
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Куда и");
  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Куда идти");
  expect(screen.getByLabelText("Название шага")).toHaveValue("Вопрос12");
  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Название шага")).toHaveValue("Вопрос");
  expect(undoButton()).toBeDisabled();

  fireEvent.change(screen.getByLabelText("Текст шага"), { target: { value: "Новый текст" } });
  fireEvent.change(screen.getByLabelText("Шаг после выбора"), { target: { value: "end" } });
  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Шаг после выбора")).toHaveValue("mid");
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Новый текст");
  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Куда идти");
  expect(undoButton()).toBeDisabled();
});

it("restores the step where a text edit began after navigating from another edited step", async () => {
  openEditor();
  await screen.findByRole("heading", { name: "Середина" });
  const firstText = screen.getByLabelText("Текст шага");
  fireEvent.change(firstText, { target: { value: "Первая правка" } });
  fireEvent.blur(firstText);
  clickStep("Передача");
  const secondText = screen.getByLabelText("Текст шага");
  const original = (secondText as HTMLTextAreaElement).value;
  fireEvent.change(secondText, { target: { value: "Вторая правка" } });
  fireEvent.blur(secondText);
  fireEvent.click(undoButton());
  expect(screen.getByRole("heading", { name: "Передача" })).toBeInTheDocument();
  expect(screen.getByLabelText("Текст шага")).toHaveValue(original);
});

it("records one entry for entry, first, action, and option add or remove", async () => {
  openEditor();
  await screen.findByRole("heading", { name: "Середина" });
  clickStep("Середина");
  fireEvent.change(screen.getByLabelText("Вход в сценарий"), { target: { value: "help" } });
  fireEvent.change(screen.getByLabelText("Первый шаг"), { target: { value: "ask" } });
  fireEvent.change(screen.getByLabelText("Действие"), { target: { value: "question" } });
  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Действие")).toHaveValue("message");
  expect(screen.getByLabelText("Первый шаг")).toHaveValue("ask");
  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Первый шаг")).toHaveValue("mid");
  expect(screen.getByLabelText("Вход в сценарий")).toHaveValue("help");
  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Вход в сценарий")).toHaveValue("start");
  expect(undoButton()).toBeDisabled();
  fireEvent.click(redoButton());
  fireEvent.click(redoButton());
  fireEvent.click(redoButton());
  expect(screen.getByLabelText("Вход в сценарий")).toHaveValue("help");
  expect(screen.getByLabelText("Первый шаг")).toHaveValue("ask");
  expect(screen.getByLabelText("Действие")).toHaveValue("question");

  fireEvent.click(undoButton());
  fireEvent.click(undoButton());
  fireEvent.click(undoButton());
  clickStep("Вопрос");
  fireEvent.click(screen.getByRole("button", { name: "Добавить вариант" }));
  expect(screen.getByLabelText("Вариант 2")).toHaveValue("");
  fireEvent.click(undoButton());
  expect(screen.queryByLabelText("Вариант 2")).toBeNull();
  fireEvent.click(redoButton());
  expect(screen.getByLabelText("Вариант 2")).toHaveValue("");
  fireEvent.click(undoButton());
  fireEvent.click(screen.getByRole("button", { name: "Удалить вариант 1" }));
  expect(screen.queryByLabelText("Вариант 1")).toBeNull();
  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Вариант 1")).toHaveValue("Дальше");
  expect(screen.queryByLabelText("Вариант 2")).toBeNull();
});

it("ignores navigation and another tab, and clears stacks on save, publish, and reload", async () => {
  const client = openEditor();
  await screen.findByRole("heading", { name: "Середина" });
  fireEvent.click(screen.getByRole("button", { name: "Карта" }));
  fireEvent.click(screen.getByRole("button", { name: "К редактору" }));
  fireEvent.click(screen.getByRole("button", { name: "Шаги" }));
  fireEvent.click(screen.getByRole("button", { name: "Редактор" }));
  const search = screen.getByRole("textbox", { name: "Поиск шагов" });
  fireEvent.focus(search);
  fireEvent.change(search, { target: { value: "передача" } });
  fireEvent.blur(search);
  expect(undoButton()).toBeDisabled();
  expect(redoButton()).toBeDisabled();

  const other = structuredClone(flow);
  other.steps.mid = { ...other.steps.mid, text: "Чужая правка" };
  client.setQueryData(["guided-intake", "clinic"], readOf(other, 8));
  expect(await screen.findByDisplayValue("Чужая правка")).toBeInTheDocument();
  expect(undoButton()).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Текст шага"), { target: { value: "Своя правка" } });
  fireEvent.blur(screen.getByLabelText("Текст шага"));
  const remoteWhileDirty = structuredClone(other);
  remoteWhileDirty.steps.mid = { ...remoteWhileDirty.steps.mid, text: "Ещё чужая" };
  client.setQueryData(["guided-intake", "clinic"], readOf(remoteWhileDirty, 9));
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Своя правка");
  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Чужая правка");
  expect(undoButton()).toBeDisabled();

  fireEvent.click(redoButton());
  expect(redoButton()).toBeDisabled();
  mock.request.mockResolvedValueOnce(readOf(flow, 2));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(await screen.findByText("Черновик сохранён.")).toBeInTheDocument();
  expect(undoButton()).toBeDisabled();
  expect(redoButton()).toBeDisabled();

  fireEvent.change(screen.getByLabelText("Следующий шаг"), { target: { value: "ask" } });
  expect(undoButton()).toBeEnabled();
  mock.request.mockImplementationOnce(async (_url: string, init: { method?: string; body?: { draft: Flow; revision: number } }) => (
    readOf(init.body!.draft, 3, 3)
  ));
  fireEvent.click(screen.getByRole("button", { name: "Опубликовать" }));
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Публикация сценария" })).getByRole("button", { name: "Подтвердить публикацию" }));
  expect(await screen.findByText("Сценарий опубликован.")).toBeInTheDocument();
  expect(undoButton()).toBeDisabled();
  expect(redoButton()).toBeDisabled();
  expect(screen.getByLabelText("Следующий шаг")).toHaveValue("ask");

  fireEvent.change(screen.getByLabelText("Следующий шаг"), { target: { value: "end" } });
  fireEvent.click(undoButton());
  expect(redoButton()).toBeEnabled();
  mock.request.mockRejectedValueOnce(new Error("Сеть недоступна"));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(await screen.findByText("Сеть недоступна")).toBeInTheDocument();
  expect(undoButton()).toBeDisabled();
  expect(redoButton()).toBeEnabled();
  fireEvent.click(redoButton());
  expect(screen.getByLabelText("Следующий шаг")).toHaveValue("end");

  mock.request.mockRejectedValueOnce(new ApiError("Вход занят", 409, { code: "occupied_entry" }));
  fireEvent.click(screen.getByRole("button", { name: "Опубликовать" }));
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Публикация сценария" })).getByRole("button", { name: "Подтвердить публикацию" }));
  expect(await screen.findAllByText("Вход занят")).not.toHaveLength(0);
  expect(screen.getByLabelText("Следующий шаг")).toHaveValue("end");
  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Следующий шаг")).toHaveValue("ask");
  expect(redoButton()).toBeEnabled();
  fireEvent.click(redoButton());

  const latest = structuredClone(flow);
  latest.steps.mid = { ...latest.steps.mid, target: "ask" };
  mock.request.mockRejectedValueOnce(new ApiError("Черновик устарел", 409, { code: "stale_revision" }))
    .mockResolvedValueOnce(readOf(latest, 4, 3));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(await screen.findByRole("region", { name: "Разбор конфликта" })).toBeInTheDocument();
  expect(screen.getByLabelText("Следующий шаг")).toHaveValue("end");
  expect(undoButton()).toBeEnabled();
  fireEvent.click(undoButton());
  expect(screen.getByLabelText("Следующий шаг")).toHaveValue("ask");
  expect(undoButton()).toBeDisabled();
  expect(redoButton()).toBeEnabled();
});

it("caps the session stack at 100 entries", async () => {
  openEditor();
  await screen.findByRole("heading", { name: "Середина" });
  for (let index = 0; index < 101; index += 1) {
    fireEvent.change(screen.getByLabelText("Первый шаг"), { target: { value: index % 2 === 0 ? "ask" : "end" } });
  }
  expect(undoButton()).toBeEnabled();
  for (let index = 0; index < 99; index += 1) fireEvent.click(undoButton());
  expect(undoButton()).toBeEnabled();
  fireEvent.click(undoButton());
  expect(undoButton()).toBeDisabled();
});
