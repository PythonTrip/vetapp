import { InboxCreateClientForm } from "@/app/_components/inbox-create-client-form";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { InboxPatientActions } from "@/app/_components/inbox-patient-actions";
import { ClientContext } from "@/features/inbox/components/client-context";
import { clearInboxDrafts, InboxProvider, useInbox } from "@/features/inbox/inbox-context";
import { ApiError } from "@/shared/api/client";

const CONTACT = "11111111-1111-4111-8111-111111111111";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";
const PATIENT = "55555555-5555-4555-8555-555555555555";
const LINKED_AT = "2026-11-28T12:00:00.000Z";
const CLEARED_AT = "2026-11-28T13:00:00.000Z";
const CHANGED_AT = "2026-11-28T14:00:00.000Z";

const auth = vi.hoisted(() => ({ role: "member" }));
const state = vi.hoisted(() => ({
  localName: "Анна",
  profileName: "Анна Тг" as string | null,
  username: "anna_pet" as string | null,
  clientUuid: null as string | null,
  patients: [] as { uuid: string; name: string }[],
  botStatus: "connected" as string | null,
  botError: null as Error | null,
  botExtra: {} as Record<string, unknown>,
  events: [] as Record<string, unknown>[],
  clients: [] as { uuid: string; name: string }[],
}));
const clientApi = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  put: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/messages",
}));
vi.mock("@/features/authentication/auth-provider", () => ({
  useAuth: () => ({ user: { organization: { org_role: auth.role } } }),
}));
vi.mock("@/shared/api/client", () => {
  class ApiError extends Error {
    constructor(message: string, readonly status: number) {
      super(message);
      this.name = "ApiError";
    }
  }
  return { api: clientApi, ApiError, ApiConnectionError: class ApiConnectionError extends Error {} };
});

function contact() {
  return {
    uuid: CONTACT,
    client_uuid: state.clientUuid,
    local_name: state.localName,
    profile_name: state.profileName,
    username: state.username,
  };
}

function clientRecord(id: string, name: string) {
  return { uuid: id, name, email: null, phone: null, created_at: LINKED_AT, updated_at: LINKED_AT };
}

function renderContext() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  function Open() {
    const inbox = useInbox();
    return <button type="button" onClick={() => inbox.setContactId(CONTACT)}>Открыть</button>;
  }
  render(
    <QueryClientProvider client={client}>
      <InboxProvider>
        <ClientContext CreateClientForm={InboxCreateClientForm} PatientActions={InboxPatientActions} />
        <Open />
      </InboxProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Открыть" }));
}

beforeEach(() => {
  clearInboxDrafts();
  auth.role = "member";
  state.localName = "Анна";
  state.profileName = "Анна Тг";
  state.username = "anna_pet";
  state.clientUuid = null;
  state.patients = [];
  state.botStatus = "connected";
  state.botError = null;
  state.botExtra = {};
  state.events = [];
  state.clients = [];
  clientApi.get.mockReset();
  clientApi.post.mockReset();
  clientApi.patch.mockReset();
  clientApi.put.mockReset();
  clientApi.get.mockImplementation((url: string) => {
    if (url.includes("/link-events")) return Promise.resolve(state.events);
    if (url.startsWith("/clinic-bot")) {
      if (state.botError) return Promise.reject(state.botError);
      return Promise.resolve({ status: state.botStatus, ...state.botExtra });
    }
    if (url.startsWith("/patients")) return Promise.resolve(state.patients);
    if (url.startsWith("/clients?")) {
      const query = new URL(url, "http://clinic.local").searchParams.get("q") ?? "";
      const rows = state.clients.filter((row) => row.name.includes(query));
      return Promise.resolve(rows.map((row) => clientRecord(row.uuid, row.name)));
    }
    if (url.startsWith("/clients/")) {
      const id = url.split("/").at(-1) ?? "";
      const known = [clientRecord(CLIENT, "Клиент Анны"), clientRecord(OTHER, "Другой клиент")].find((row) => row.uuid === id);
      return known ? Promise.resolve(known) : Promise.reject(new ApiError("Запись не найдена", 404));
    }
    if (url === `/contacts/${CONTACT}`) return Promise.resolve(contact());
    return Promise.reject(new ApiError("Запись не найдена", 404));
  });
  clientApi.patch.mockImplementation(async (_url: string, body: { local_name: string }) => {
    state.localName = body.local_name;
    return contact();
  });
  clientApi.put.mockImplementation(async (_url: string, body: { client_uuid: string | null }) => {
    state.clientUuid = body.client_uuid;
    return contact();
  });
  clientApi.post.mockImplementation(async (url: string, body?: { name?: string }) => {
    if (url === "/clients") return clientRecord(CLIENT, body?.name ?? "Клиент Анны");
    if (url === "/patients") {
      const name = body?.name ?? "Пациент";
      state.patients = [{ uuid: PATIENT, name }];
      return { uuid: PATIENT, name, client_uuid: CLIENT };
    }
    state.clientUuid = CLIENT;
    return contact();
  });
});

it("shows an unlinked contact and keeps profile fields read-only", async () => {
  renderContext();
  expect(await screen.findByText("Клиент не привязан")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Привязать клиента" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Создать клиента" })).toBeInTheDocument();
  expect(screen.queryByText("Клиент привязан")).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Анна" })).toBeInTheDocument();
  expect(screen.getByText(/Анна Тг/)).toBeInTheDocument();
  expect(screen.getByText("@anna_pet")).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});

it("keeps a renamed local name after the contact is loaded again", async () => {
  renderContext();
  fireEvent.click(await screen.findByRole("button", { name: "Изменить локальное имя" }));
  fireEvent.change(screen.getByLabelText("Локальное имя"), { target: { value: "  Новое имя  " } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(clientApi.patch).toHaveBeenCalledWith(
    `/contacts/${CONTACT}`,
    { local_name: "Новое имя" },
    "Не удалось сохранить имя",
  ));
  expect(await screen.findByRole("heading", { name: "Новое имя" })).toBeInTheDocument();
  expect(screen.queryByLabelText("Локальное имя")).not.toBeInTheDocument();
  expect(screen.getByText(/Анна Тг/)).toBeInTheDocument();
  expect(screen.getByText("@anna_pet")).toBeInTheDocument();
});

it("does not save a blank local name", async () => {
  renderContext();
  fireEvent.click(await screen.findByRole("button", { name: "Изменить локальное имя" }));
  fireEvent.change(screen.getByLabelText("Локальное имя"), { target: { value: "   " } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Введите имя");
  expect(clientApi.patch).not.toHaveBeenCalled();
});

it("links, clears, and replaces a client from search", async () => {
  state.clients = [
    { uuid: CLIENT, name: "Клиент Анны" },
    { uuid: OTHER, name: "Другой клиент" },
  ];
  renderContext();
  fireEvent.click(await screen.findByRole("button", { name: "Привязать клиента" }));
  fireEvent.change(screen.getByLabelText("Поиск клиента"), { target: { value: "Другой" } });
  fireEvent.click(await screen.findByRole("button", { name: "Другой клиент" }));
  await waitFor(() => expect(clientApi.put).toHaveBeenCalledWith(
    `/contacts/${CONTACT}/client`,
    { client_uuid: OTHER },
    "Не удалось изменить связь с клиентом",
  ));
  expect(await screen.findByText("Клиент привязан")).toBeInTheDocument();
  expect(screen.getByText("Другой клиент")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Действия с клиентом" }));
  fireEvent.click(screen.getByRole("button", { name: "Снять связь" }));
  await waitFor(() => expect(clientApi.put).toHaveBeenCalledWith(
    `/contacts/${CONTACT}/client`,
    { client_uuid: null },
    "Не удалось изменить связь с клиентом",
  ));
  expect(await screen.findByText("Клиент не привязан")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Привязать клиента" }));
  fireEvent.change(screen.getByLabelText("Поиск клиента"), { target: { value: "Анны" } });
  fireEvent.click(await screen.findByRole("button", { name: "Клиент Анны" }));
  await waitFor(() => expect(clientApi.put).toHaveBeenLastCalledWith(
    `/contacts/${CONTACT}/client`,
    { client_uuid: CLIENT },
    "Не удалось изменить связь с клиентом",
  ));
  expect(await screen.findByText("Клиент привязан")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Действия с клиентом" }));
  fireEvent.click(screen.getByRole("button", { name: "Сменить клиента" }));
  fireEvent.change(screen.getByLabelText("Поиск клиента"), { target: { value: "Другой" } });
  fireEvent.click(await screen.findByRole("button", { name: "Другой клиент" }));
  await waitFor(() => expect(clientApi.put).toHaveBeenLastCalledWith(
    `/contacts/${CONTACT}/client`,
    { client_uuid: OTHER },
    "Не удалось изменить связь с клиентом",
  ));
});

it("creates a client from the contact fields without creating a patient", async () => {
  renderContext();
  fireEvent.click(await screen.findByRole("button", { name: "Создать клиента" }));
  const form = await screen.findByRole("form", { name: "Новый клиент" });
  expect(within(form).getByLabelText("Имя клиента")).toHaveValue("Анна");
  expect(within(form).getByLabelText("Кличка")).toHaveValue("");
  fireEvent.change(within(form).getByLabelText("Имя клиента"), { target: { value: " " } });
  fireEvent.click(within(form).getByRole("button", { name: "Сохранить" }));
  expect(await within(form).findByRole("alert")).toHaveTextContent("Укажите имя клиента");
  expect(clientApi.post).not.toHaveBeenCalled();

  fireEvent.click(within(form).getByRole("button", { name: "Отмена" }));
  expect(await screen.findByText("Клиент не привязан")).toBeInTheDocument();
  expect(clientApi.post).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Создать клиента" }));
  const reopened = await screen.findByRole("form", { name: "Новый клиент" });
  expect(within(reopened).getByLabelText("Имя клиента")).toHaveValue("Анна");
  fireEvent.change(within(reopened).getByLabelText("Телефон"), { target: { value: "+79990001122" } });
  fireEvent.click(within(reopened).getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(clientApi.post).toHaveBeenCalledWith(
    "/clients",
    { name: "Анна", email: null, phone: "+79990001122" },
    "Не удалось создать клиента",
  ));
  expect(clientApi.put).toHaveBeenCalledWith(
    `/contacts/${CONTACT}/client`,
    { client_uuid: CLIENT },
    "Не удалось изменить связь с клиентом",
  );
  expect(clientApi.post).not.toHaveBeenCalledWith("/patients", expect.anything(), expect.anything());
  expect(await screen.findByText("Клиент привязан")).toBeInTheDocument();
  expect(screen.getByText("Клиент Анны")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Пациенты" })).toHaveAttribute("href", "/patients");
  expect(within(screen.getByRole("region", { name: "Пациенты" })).getAllByRole("link")).toHaveLength(1);
});

it("creates the patient from the same sidebar when a name is entered", async () => {
  renderContext();
  fireEvent.click(await screen.findByRole("button", { name: "Создать клиента" }));
  const form = await screen.findByRole("form", { name: "Новый клиент" });
  fireEvent.change(within(form).getByLabelText("Порода"), { target: { value: "корги" } });
  fireEvent.click(within(form).getByRole("button", { name: "Сохранить" }));
  expect(await within(form).findByRole("alert")).toHaveTextContent("Укажите кличку пациента");
  expect(clientApi.post).not.toHaveBeenCalled();

  fireEvent.change(within(form).getByLabelText("Кличка"), { target: { value: "Бонни" } });
  fireEvent.click(within(form).getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(clientApi.post).toHaveBeenCalledWith(
    "/patients",
    expect.objectContaining({ client_uuid: CLIENT, name: "Бонни", breed: "корги", species: "dog" }),
    "Не удалось создать пациента",
  ));
  expect(await screen.findByText("Клиент привязан")).toBeInTheDocument();
  expect(await screen.findByRole("link", { name: "Бонни" })).toHaveAttribute("href", `/patients/${PATIENT}`);
});

it("shows the API text when linking fails", async () => {
  state.clients = [{ uuid: CLIENT, name: "Клиент Анны" }];
  clientApi.put.mockRejectedValueOnce(new ApiError("Запись не найдена", 404));
  renderContext();
  fireEvent.click(await screen.findByRole("button", { name: "Привязать клиента" }));
  fireEvent.change(screen.getByLabelText("Поиск клиента"), { target: { value: "Анны" } });
  fireEvent.click(await screen.findByRole("button", { name: "Клиент Анны" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Запись не найдена");

  clientApi.post.mockRejectedValueOnce(new ApiError("Имя уже занято", 422));
  fireEvent.click(screen.getByRole("button", { name: "Создать клиента" }));
  fireEvent.click(await screen.findByRole("button", { name: "Сохранить" }));
  expect(await screen.findByText("Имя уже занято")).toBeInTheDocument();
});

it("shows link history and the patient card link to a viewer without the appointment action", async () => {
  state.clientUuid = CLIENT;
  state.patients = [{ uuid: PATIENT, name: "Бонни" }];
  state.events = [
    { uuid: "e1", actor_label: "Ира", created_at: LINKED_AT, previous_client_uuid: null, new_client_uuid: CLIENT },
    { uuid: "e2", actor_label: "Ира", created_at: CLEARED_AT, previous_client_uuid: CLIENT, new_client_uuid: null },
    { uuid: "e3", actor_label: "Олег", created_at: CHANGED_AT, previous_client_uuid: CLIENT, new_client_uuid: OTHER },
  ];
  auth.role = "viewer";
  renderContext();
  expect(await screen.findByText("Клиент привязан")).toBeInTheDocument();
  expect(await screen.findByText("Клиент Анны")).toBeInTheDocument();
  expect(screen.getByText("Анна")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Изменить локальное имя" })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Локальное имя")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Сохранить" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Привязать клиента" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Создать клиента" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Сменить клиента" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Снять связь" })).not.toBeInTheDocument();
  const linked = new Intl.DateTimeFormat("ru-RU", {
    day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(new Date(LINKED_AT));
  const history = screen.getByText("История привязок").closest("details");
  expect(history).not.toHaveAttribute("open");
  fireEvent.click(screen.getByText("История привязок"));
  expect(await screen.findByText("Привязан клиент Клиент Анны")).toBeInTheDocument();
  expect(screen.getByText("Связь снята")).toBeInTheDocument();
  expect(screen.getByText("Клиент изменён Другой клиент")).toBeInTheDocument();
  expect(screen.getByText(linked)).toBeInTheDocument();
  expect(screen.getByText(/Олег/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Бонни" })).toHaveAttribute("href", `/patients/${PATIENT}`);
  expect(screen.queryByRole("button", { name: /^Создать приём/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Запланировать визит/ })).not.toBeInTheDocument();
  expect(screen.getByText("Только просмотр")).toBeInTheDocument();
  expect(screen.getByText("В вашей роли отправка сообщений недоступна")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Перейти в настройки" })).not.toBeInTheDocument();
});

it("gives the middle patient of nine focusable clinical actions with the same patient ID for a write role", async () => {
  state.clientUuid = CLIENT;
  state.patients = Array.from({ length: 9 }, (_, index) => ({
    uuid: index === 4 ? PATIENT : `66666666-6666-4666-8666-66666666666${index}`,
    name: index === 4 ? "Бонни" : `Пациент ${index + 1}`,
  }));
  renderContext();
  const patients = within(await screen.findByRole("region", { name: "Пациенты" }));
  const rows = await patients.findAllByRole("listitem");
  expect(rows).toHaveLength(9);
  const middle = within(rows[4]!);
  const card = middle.getByRole("link", { name: "Бонни" });
  const encounter = middle.getByRole("button", { name: "Создать приём для пациента Бонни" });
  const appointment = middle.getByRole("button", { name: "Запланировать визит для пациента Бонни" });
  const gallery = middle.getByRole("link", { name: "Галерея пациента" });
  expect(gallery).toHaveAttribute("href", `/patients/${PATIENT}?tab=gallery`);
  expect(middle.getAllByRole("link")).toEqual([card, gallery]);
  expect(card).toHaveAttribute("href", `/patients/${PATIENT}`);
  fireEvent.click(encounter);
  expect(await screen.findByRole("dialog", { name: "Создать приём" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Отмена" }));

  expect(card.tabIndex).toBe(0);
  expect(encounter.tabIndex).toBe(0);
  expect(appointment.tabIndex).toBe(0);
  card.focus();
  expect(card).toHaveFocus();
  appointment.focus();
  expect(appointment).toHaveFocus();
});

it.each([
  ["owner", "disconnected", true],
  ["admin", "error", true],
  ["member", "disconnected", false],
  ["viewer", null, false],
] as const)("shows channel copy for %s when the bot is %s", async (role, status, settings) => {
  auth.role = role;
  state.botStatus = status;
  state.botExtra = { token: "123456:bot-token", last_error: "secret-error", bot_id: 99, webhook_secret: "whsec-hidden" };
  renderContext();
  expect(await screen.findByText(status === "error" ? "Ошибка подключения бота" : "Бот отключён")).toBeInTheDocument();
  expect(screen.getByText("Отправка сообщений недоступна")).toBeInTheDocument();
  expect(document.body.textContent).not.toContain("123456:bot-token");
  expect(document.body.textContent).not.toContain("secret-error");
  expect(document.body.textContent).not.toContain("whsec-hidden");
  expect(document.body.textContent).not.toContain("bot_id");
  const settingsLink = screen.queryByRole("link", { name: "Перейти в настройки" });
  if (settings) expect(settingsLink).toHaveAttribute("href", "/settings");
  else expect(settingsLink).not.toBeInTheDocument();
  if (role === "viewer") {
    expect(screen.getByText("Только просмотр")).toBeInTheDocument();
    expect(screen.getByText("В вашей роли отправка сообщений недоступна")).toBeInTheDocument();
  }
});

it("shows a failed check and updates the channel when a retry succeeds", async () => {
  auth.role = "owner";
  state.botError = new ApiError("Не удалось проверить бота", 400);
  state.botExtra = { token: "123456:bot-token" };
  renderContext();
  expect(await screen.findByText("Не удалось проверить подключение")).toBeInTheDocument();
  expect(screen.queryByText("Бот отключён")).not.toBeInTheDocument();
  expect(screen.queryByText("Не удалось проверить бота")).not.toBeInTheDocument();
  expect(document.body.textContent).not.toContain("123456:bot-token");

  state.botError = null;
  state.botStatus = "connected";
  state.botExtra = {};
  fireEvent.click(screen.getByRole("button", { name: "Проверить снова" }));
  expect(await screen.findByText("Бот подключён")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Перейти в настройки" })).toHaveAttribute("href", "/settings");
});
