import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { components } from "@vetdietderm/api-contract";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "@/shared/api/client";
import { clearIntakeRevisionBaseline, GuidedIntakeSettings } from "./guided-intake-settings";

const mock = vi.hoisted(() => ({ request: vi.fn(), role: "owner" }));
vi.mock("@/shared/api/client", async importOriginal => ({
  ...await importOriginal<typeof import("@/shared/api/client")>(),
  apiRequest: mock.request,
}));
vi.mock("@/features/authentication/auth-provider", () => ({
  useAuth: () => ({ user: { organization: { org_id: "clinic", org_role: mock.role } } }),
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

function readOf(draft: Flow, revision = 1, published: number | null = 1): IntakeRead {
  return {
    revision, published, draft, entries: ["start", "help"], template: flow,
    entry_details: {
      start: { label: "/start", replaces: "Привет", conflict: false },
      help: { label: "/help", replaces: "Помощь", conflict: false },
    },
  };
}

const stale = new ApiError("Черновик устарел", 409, { code: "stale_revision" });

function stepList() {
  return within(screen.getByRole("navigation", { name: "Шаги" }));
}

function clickStep(name: string) {
  const button = stepList().getAllByRole("button").find(element =>
    !element.hasAttribute("aria-label") && (element.textContent ?? "").startsWith(name));
  if (!button) throw new Error(`Missing step ${name}`);
  fireEvent.click(button);
}

function openEditor(draft: Flow = flow, revision = 1, published: number | null = 1) {
  mock.role = "owner";
  mock.request.mockReset().mockResolvedValue(readOf(draft, revision, published));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  render(<QueryClientProvider client={client}><GuidedIntakeSettings /></QueryClientProvider>);
}

function calls() {
  return mock.request.mock.calls.map(call => ({
    url: String(call[0]),
    method: (call[1] as { method?: string } | undefined)?.method ?? "GET",
    body: (call[1] as { body?: { draft: Flow; revision: number } } | undefined)?.body,
  }));
}

function comparison() {
  return screen.getByRole("region", { name: "Разбор конфликта" });
}

afterEach(() => {
  cleanup();
  clearIntakeRevisionBaseline("clinic");
  mock.role = "owner";
});

it("merges edits from different steps and publishes only on the separate request", async () => {
  openEditor();
  expect(await screen.findByRole("heading", { name: "Середина" })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Текст шага"), { target: { value: "Локальный текст" } });
  fireEvent.blur(screen.getByLabelText("Текст шага"));
  expect(screen.getByRole("button", { name: "Отменить изменение" })).toBeEnabled();
  const server = structuredClone(flow);
  server.steps.ask = { ...server.steps.ask, name: "Новый вопрос" };
  mock.request.mockRejectedValueOnce(stale).mockResolvedValueOnce(readOf(server, 2, 1));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(await screen.findByText("Пересечений нет. Обе правки уже в редакторе. Сохраните черновик или опубликуйте отдельно.")).toBeInTheDocument();
  const undo = screen.getByRole("button", { name: "Отменить изменение" });
  expect(undo).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Текст шага"), { target: { value: "Временный текст" } });
  fireEvent.blur(screen.getByLabelText("Текст шага"));
  fireEvent.click(undo);
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Локальный текст");
  expect(undo).toBeDisabled();
  clickStep("Новый вопрос");
  expect(screen.getByLabelText("Название шага")).toHaveValue("Новый вопрос");
  expect(calls().some(call => call.url.includes("inbox") || call.url.endsWith("/preview"))).toBe(false);

  mock.request.mockResolvedValueOnce(readOf(server, 2, 1)).mockImplementationOnce(async (url: string, init: { method?: string; body?: { draft: Flow; revision: number } }) => {
    expect(url).toBe("/clinic-bot/intake");
    expect(init.method).toBe("PUT");
    expect(init.body?.revision).toBe(2);
    expect(init.body?.draft.steps.mid?.text).toBe("Локальный текст");
    expect(init.body?.draft.steps.ask?.name).toBe("Новый вопрос");
    return readOf(init.body!.draft, 3, 1);
  });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(await screen.findByText("Черновик сохранён.")).toBeInTheDocument();
  expect(screen.getByText(/Рабочая версия 1/)).toBeInTheDocument();
  expect(screen.queryByText("Опубликован")).toBeNull();
  expect(screen.queryByRole("region", { name: "Разбор конфликта" })).toBeNull();

  mock.request.mockImplementationOnce(async (url: string, init: { method?: string; body?: { draft: Flow; revision: number } }) => {
    expect(url).toBe("/clinic-bot/intake/publish");
    expect(init.method).toBe("POST");
    expect(init.body?.revision).toBe(3);
    return readOf(init.body!.draft, 4, 4);
  });
  fireEvent.click(screen.getByRole("button", { name: "Опубликовать" }));
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Публикация сценария" })).getByRole("button", { name: "Подтвердить публикацию" }));
  expect(await screen.findByText("Сценарий опубликован.")).toBeInTheDocument();
  expect(screen.getByText(/Рабочая версия 4/)).toBeInTheDocument();
});

it("requires a choice for the same text field and saves that choice", async () => {
  openEditor();
  await screen.findByRole("heading", { name: "Середина" });
  fireEvent.change(screen.getByLabelText("Текст шага"), { target: { value: "Локально" } });
  fireEvent.change(screen.getByLabelText("Следующий шаг"), { target: { value: "ask" } });
  const server = structuredClone(flow);
  server.steps.mid = { ...server.steps.mid, text: "Сервер" };
  mock.request.mockRejectedValueOnce(stale).mockResolvedValueOnce(readOf(server, 2, 1));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  const panel = await screen.findByRole("region", { name: "Разбор конфликта" });
  expect(within(panel).getByText("Ваша версия: Локально")).toBeInTheDocument();
  expect(within(panel).getByText("Сохранённая версия: Сервер")).toBeInTheDocument();
  const writes = () => calls().filter(call => call.method === "PUT" || call.method === "POST").length;
  const before = writes();
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(await screen.findAllByText("Выберите результат каждой конфликтной правки. Черновик не сохраняется, пока выбор не сделан.")).not.toHaveLength(0);
  expect(writes()).toBe(before);
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Локально");

  const choiceCount = mock.request.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Взять сохранённую · Шаг «Середина»: текст" }));
  expect(mock.request.mock.calls).toHaveLength(choiceCount);
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Сервер");
  expect(screen.getByLabelText("Следующий шаг")).toHaveValue("ask");
  clickStep("Передача");
  fireEvent.change(screen.getByLabelText("Текст шага"), { target: { value: "Поздняя правка" } });
  fireEvent.click(screen.getByRole("button", { name: "Оставить свою · Шаг «Середина»: текст" }));
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Поздняя правка");
  clickStep("Середина");
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Локально");
  fireEvent.click(screen.getByRole("button", { name: "Взять сохранённую · Шаг «Середина»: текст" }));

  mock.request.mockResolvedValueOnce(readOf(server, 2, 1)).mockImplementationOnce(async (_url: string, init: { body?: { draft: Flow; revision: number } }) => {
    expect(init.body?.revision).toBe(2);
    expect(init.body?.draft.steps.mid).toMatchObject({ text: "Сервер", target: "ask" });
    expect(init.body?.draft.steps.end?.text).toBe("Поздняя правка");
    return readOf(init.body!.draft, 3, 1);
  });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(await screen.findByText("Черновик сохранён.")).toBeInTheDocument();
});

it("requires a choice before saving when the other tab deletes a targeted step", async () => {
  openEditor();
  await screen.findByRole("heading", { name: "Середина" });
  clickStep("Передача");
  fireEvent.change(screen.getByLabelText("Текст шага"), { target: { value: "Локальная передача" } });
  const server = structuredClone(flow);
  delete server.steps.end;
  mock.request.mockRejectedValueOnce(stale).mockResolvedValueOnce(readOf(server, 2, 1));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  const panel = await screen.findByRole("region", { name: "Разбор конфликта" });
  expect(within(panel).getByText("Сохранённая версия: Шаг удалён")).toBeInTheDocument();
  expect(within(panel).getByText(/Локальная передача/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(await screen.findAllByText(/пока выбор не сделан/)).not.toHaveLength(0);
  expect(calls().filter(call => call.method === "PUT")).toHaveLength(1);

  fireEvent.click(screen.getByRole("button", { name: "Оставить свою · Шаг «Передача»" }));
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Локальная передача");
  mock.request.mockResolvedValueOnce(readOf(server, 2, 1)).mockImplementationOnce(async (_url: string, init: { body?: { draft: Flow } }) => {
    expect(init.body?.draft.steps.end?.text).toBe("Локальная передача");
    return readOf(init.body!.draft, 3, 1);
  });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(await screen.findByText("Черновик сохранён.")).toBeInTheDocument();
});

it("does not write when the server revision changes after the comparison opens", async () => {
  openEditor();
  await screen.findByRole("heading", { name: "Середина" });
  fireEvent.change(screen.getByLabelText("Текст шага"), { target: { value: "Локальный текст" } });
  const firstServer = structuredClone(flow);
  firstServer.steps.ask = { ...firstServer.steps.ask, name: "Новый вопрос" };
  mock.request.mockRejectedValueOnce(stale).mockResolvedValueOnce(readOf(firstServer, 2, 1));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(await screen.findByText(/Пересечений нет/)).toBeInTheDocument();

  const newer = structuredClone(flow);
  newer.steps.ask = { ...newer.steps.ask, name: "Ещё новее" };
  const before = mock.request.mock.calls.length;
  mock.request.mockResolvedValueOnce(readOf(newer, 5, 1));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(await screen.findAllByText("Ещё новее")).not.toHaveLength(0);
  expect(await screen.findByText("На сервере более новая ревизия. Сравнение обновлено, запись не выполнена.")).toBeInTheDocument();
  const next = calls().slice(before);
  expect(next.map(call => call.method)).toEqual(["GET"]);
  expect(within(comparison()).getByText(/Сравнение с ревизией 5/)).toBeInTheDocument();
});

it("requires a new destination when the deletion side has no link to reuse", async () => {
  openEditor();
  await screen.findByRole("heading", { name: "Середина" });
  fireEvent.change(screen.getByLabelText("Следующий шаг"), { target: { value: "ask" } });
  const server = structuredClone(flow);
  delete server.steps.end;
  server.steps.mid = { ...server.steps.mid, target: "" };
  clickStep("Передача");
  fireEvent.change(screen.getByLabelText("Текст шага"), { target: { value: "Локальная передача" } });
  mock.request.mockRejectedValueOnce(stale).mockResolvedValueOnce(readOf(server, 2));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  fireEvent.click(await screen.findByRole("button", { name: "Взять сохранённую · Шаг «Передача»" }));
  fireEvent.click(screen.getByRole("button", { name: "Взять сохранённую · Шаг «Середина»: следующий шаг" }));
  expect(screen.getByText(/После удаления шага назначьте в редакторе/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Сохранить черновик" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Опубликовать" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Следующий шаг"), { target: { value: "ask" } });
  expect(screen.getByRole("button", { name: "Сохранить черновик" })).toBeEnabled();
});

it("rebuilt comparison applies a newer server name after a conflict-free merge", async () => {
  openEditor();
  expect(await screen.findByRole("heading", { name: "Середина" })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Текст шага"), { target: { value: "Локальный текст" } });
  const intermediate = structuredClone(flow);
  intermediate.steps.ask = { ...intermediate.steps.ask, name: "Промежуточное" };
  mock.request.mockRejectedValueOnce(stale).mockResolvedValueOnce(readOf(intermediate, 2, 1));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(await screen.findByText(/Пересечений нет/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Следующий шаг"), { target: { value: "ask" } });

  const newer = structuredClone(flow);
  newer.steps.ask = { ...newer.steps.ask, name: "Ещё новее" };
  const before = mock.request.mock.calls.length;
  mock.request.mockResolvedValueOnce(readOf(newer, 5, 1));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(await screen.findByText("На сервере более новая ревизия. Сравнение обновлено, запись не выполнена.")).toBeInTheDocument();
  expect(calls().slice(before).map(call => call.method)).toEqual(["GET"]);
  expect(within(comparison()).queryAllByRole("button")).toHaveLength(0);
  expect(screen.queryByText("Ваша версия: Промежуточное")).toBeNull();
  clickStep("Ещё новее");
  expect(screen.getByLabelText("Название шага")).toHaveValue("Ещё новее");
  clickStep("Середина");
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Локальный текст");
  expect(screen.getByLabelText("Следующий шаг")).toHaveValue("ask");
});

it("locks conflict choices during the revision check", async () => {
  openEditor();
  await screen.findByRole("heading", { name: "Середина" });
  fireEvent.change(screen.getByLabelText("Текст шага"), { target: { value: "Локально" } });
  const server = structuredClone(flow);
  server.steps.mid = { ...server.steps.mid, text: "Сервер" };
  mock.request.mockRejectedValueOnce(stale).mockResolvedValueOnce(readOf(server, 2));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  const localChoice = await screen.findByRole("button", { name: "Оставить свою · Шаг «Середина»: текст" });
  const serverChoice = screen.getByRole("button", { name: "Взять сохранённую · Шаг «Середина»: текст" });
  fireEvent.click(localChoice);
  let finishCheck!: (latest: IntakeRead) => void;
  mock.request.mockReturnValueOnce(new Promise<IntakeRead>(resolve => { finishCheck = resolve; }))
    .mockResolvedValueOnce(readOf({ ...flow, steps: { ...flow.steps, mid: { ...flow.steps.mid, text: "Локально" } } }, 3));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(serverChoice).toBeDisabled();
  fireEvent.click(serverChoice);
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Локально");
  finishCheck(readOf(server, 2));
  expect(await screen.findByText("Черновик сохранён.")).toBeInTheDocument();
  expect(calls().at(-1)?.body?.draft.steps.mid?.text).toBe("Локально");
});

it("replaces the draft and resets both undo stacks only after confirming the saved reload", async () => {
  openEditor();
  await screen.findByRole("heading", { name: "Середина" });
  const field = screen.getByLabelText("Текст шага");
  fireEvent.change(field, { target: { value: "Локально" } });
  fireEvent.blur(field);
  const server = structuredClone(flow);
  server.steps.mid = { ...server.steps.mid, text: "Сохранённый текст" };
  mock.request.mockRejectedValueOnce(stale).mockResolvedValueOnce(readOf(server, 2));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  const reload = await screen.findByRole("button", { name: "Загрузить сохранённый сценарий" });
  fireEvent.click(reload);
  const dialog = within(await screen.findByRole("dialog", { name: "Загрузить сохранённый сценарий?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Отмена" }));
  expect(field).toHaveValue("Локально");
  expect(calls().map(call => call.method)).toEqual(["GET", "PUT", "GET"]);
  mock.request.mockResolvedValueOnce(readOf(server, 2));
  fireEvent.click(reload);
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Загрузить и заменить правки" }));
  expect(await screen.findByText("Сохранённый сценарий загружен.")).toBeInTheDocument();
  expect(field).toHaveValue("Сохранённый текст");
  expect(screen.queryByRole("region", { name: "Разбор конфликта" })).toBeNull();
  expect(screen.getByRole("button", { name: "Отменить изменение" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Повторить изменение" })).toBeDisabled();
});

it("rebuilt comparison restores a server-only name to the baseline", async () => {
  openEditor();
  expect(await screen.findByRole("heading", { name: "Середина" })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Текст шага"), { target: { value: "Локальный текст" } });
  const intermediate = structuredClone(flow);
  intermediate.steps.ask = { ...intermediate.steps.ask, name: "Промежуточное" };
  mock.request.mockRejectedValueOnce(stale).mockResolvedValueOnce(readOf(intermediate, 2, 1));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(await screen.findByText(/Пересечений нет/)).toBeInTheDocument();

  const before = mock.request.mock.calls.length;
  mock.request.mockResolvedValueOnce(readOf(structuredClone(flow), 6, 1));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  expect(await screen.findByText("На сервере более новая ревизия. Сравнение обновлено, запись не выполнена.")).toBeInTheDocument();
  expect(calls().slice(before).map(call => call.method)).toEqual(["GET"]);
  expect(within(comparison()).queryAllByRole("button")).toHaveLength(0);
  clickStep("Вопрос");
  expect(screen.getByLabelText("Название шага")).toHaveValue("Вопрос");
  clickStep("Середина");
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Локальный текст");
});

it("shows both drafts without overwriting a field until the author copies it", async () => {
  openEditor();
  await screen.findByRole("heading", { name: "Середина" });
  fireEvent.change(screen.getByLabelText("Текст шага"), { target: { value: "Локально" } });
  clearIntakeRevisionBaseline("clinic");
  const server = structuredClone(flow);
  server.steps.ask = { ...server.steps.ask, name: "Серверное имя" };
  mock.request.mockRejectedValueOnce(stale).mockResolvedValueOnce(readOf(server, 4, 1));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
  const panel = await screen.findByRole("region", { name: "Разбор конфликта" });
  expect(within(panel).getByText(/Автоматического объединения нет/)).toBeInTheDocument();
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Локально");
  clickStep("Вопрос");
  expect(screen.getByLabelText("Название шага")).toHaveValue("Вопрос");
  expect(within(panel).getByText("Сохранённая версия: Серверное имя")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Скопировать в черновик · Шаг «Вопрос»: название" }));
  expect(screen.getByLabelText("Название шага")).toHaveValue("Серверное имя");
  clickStep("Середина");
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Локально");
});

it("keeps occupied_entry on the entry field", async () => {
  openEditor();
  await screen.findByRole("heading", { name: "Середина" });
  mock.request.mockRejectedValueOnce(new ApiError("Вход занят", 409, { code: "occupied_entry" }));
  fireEvent.click(screen.getByRole("button", { name: "Опубликовать" }));
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Публикация сценария" })).getByRole("button", { name: "Подтвердить публикацию" }));
  expect(await screen.findAllByText("Вход занят")).not.toHaveLength(0);
  await vi.waitFor(() => expect(document.activeElement).toHaveProperty("id", "intake-entry"));
  expect(screen.queryByRole("region", { name: "Разбор конфликта" })).toBeNull();
});

it("hides save and publish from a viewer", async () => {
  mock.role = "viewer";
  mock.request.mockReset().mockResolvedValue(readOf(flow));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><GuidedIntakeSettings /></QueryClientProvider>);
  expect(await screen.findByRole("heading", { name: "Середина" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Сохранить черновик" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Опубликовать" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Разбор конфликта" })).toBeNull();
});
