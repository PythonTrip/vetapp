import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ChatPanel } from "@/features/inbox/components/chat-panel";
import { AppointmentEditor } from "@/features/appointments/components/appointment-editor";
import { clearPendingSendKeys } from "@/features/inbox/components/composer";
import { clearInboxDrafts, INBOX_REFRESH_MS, InboxProvider, setInboxDraft, useInbox } from "@/features/inbox/inbox-context";
import { InboxWorkspaceLayout } from "@/features/inbox/workspace";
import { ApiConnectionError, ApiError } from "@/shared/api/client";

const CONTACT = "11111111-1111-4111-8111-111111111111";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const PATIENT = "44444444-4444-4444-8444-444444444444";
const HISTORICAL = "55555555-5555-4555-8555-555555555555";
const STAFF_USER = "66666666-6666-4666-8666-666666666666";

const navigation = vi.hoisted(() => ({ params: new URLSearchParams(), push: vi.fn() }));
const auth = vi.hoisted(() => ({ role: "member" }));
const state = vi.hoisted(() => ({
  messages: [] as Record<string, unknown>[],
  hasEarlier: false,
  botStatus: "connected" as string | null,
  clientUuid: "33333333-3333-4333-8333-333333333333" as string | null,
  patients: [] as { uuid: string; name: string }[],
  encounters: [] as { uuid: string; occurred_at: string; specialty: string }[],
  encounterLinks: {} as Record<string, string[]>,
  lastError: null as string | null,
  botError: null as Error | null,
  templates: [] as { uuid: string; title: string; body: string }[],
  earlierPage: null as { messages: Record<string, unknown>[]; has_earlier: boolean } | null,
}));
const clientApi = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn() }));
const binaryApi = vi.hoisted(() => ({ apiUpload: vi.fn(), apiBlob: vi.fn(), apiRequest: vi.fn() }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => navigation.params,
  usePathname: () => "/messages",
  useRouter: () => ({ push: navigation.push }),
}));
vi.mock("@/features/authentication/auth-provider", () => ({
  useAuth: () => ({ user: { user_id: STAFF_USER, organization: { org_role: auth.role } } }),
}));
vi.mock("@/shared/api/client", () => {
  class ApiError extends Error {
    constructor(message: string, readonly status: number) {
      super(message);
      this.name = "ApiError";
    }
  }
  class ApiConnectionError extends Error {
    constructor(message = "API unavailable") {
      super(message);
      this.name = "ApiConnectionError";
    }
  }
  return {
    api: clientApi,
    apiUpload: binaryApi.apiUpload,
    apiBlob: binaryApi.apiBlob,
    apiRequest: binaryApi.apiRequest,
    ApiError,
    ApiConnectionError,
  };
});

function message(partial: Record<string, unknown>): Record<string, unknown> {
  return {
    uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    direction: "inbound",
    origin: "telegram",
    occurred_at: "2026-11-28T09:00:00.000Z",
    edited_at: null,
    body: null,
    unsupported_attachment: false,
    attachment_content_type: null,
    attachment_kind: null,
    attachment_file_name: null,
    has_attachment: false,
    author_label: null,
    patient_uuid: null,
    patient_current: false,
    delivery_status: null,
    delivery_error: null,
    created_at: "2026-11-28T19:00:00.000Z",
    ...partial,
  };
}

function renderChat(withWorkspace = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Probe() {
    const inbox = useInbox();
    return (
      <>
        <span data-testid="pinned">{inbox.pinnedToLatest ? "yes" : "no"}</span>
        <span data-testid="newest">{inbox.newestVisibleMessageId ?? ""}</span>
        <span data-testid="draft">{inbox.drafts[CONTACT]?.text ?? ""}</span>
        <span data-testid="contact">{inbox.contactId ?? ""}</span>
        <button type="button" onClick={() => inbox.setContactId(CONTACT)}>Открыть</button>
      </>
    );
  }
  render(
    <QueryClientProvider client={client}>
      <InboxProvider>
        {withWorkspace ? <InboxWorkspaceLayout /> : <div className="flex h-96 min-h-0 flex-col">
          <ChatPanel BookingEditor={AppointmentEditor} />
        </div>}
        <Probe />
      </InboxProvider>
    </QueryClientProvider>,
  );
  return client;
}

async function openChat(withWorkspace = false) {
  const client = renderChat(withWorkspace);
  fireEvent.click(screen.getByRole("button", { name: "Открыть" }));
  await waitFor(() => expect(screen.getByTestId("contact")).toHaveTextContent(CONTACT));
  return client;
}

beforeEach(() => {
  clearInboxDrafts();
  navigation.params = new URLSearchParams();
  navigation.push.mockReset();
  auth.role = "member";
  state.messages = [];
  state.hasEarlier = false;
  state.botStatus = "connected";
  state.clientUuid = CLIENT;
  state.patients = [];
  state.encounters = [];
  state.encounterLinks = {};
  state.lastError = null;
  state.botError = null;
  state.templates = [];
  state.earlierPage = null;
  clearPendingSendKeys();
  clientApi.get.mockReset();
  clientApi.post.mockReset();
  clientApi.patch.mockReset();
  clientApi.put.mockReset();
  binaryApi.apiUpload.mockReset();
  binaryApi.apiBlob.mockReset();
  binaryApi.apiRequest.mockReset();
  Object.assign(HTMLElement.prototype, {
    hasPointerCapture: () => false,
    setPointerCapture: () => undefined,
    releasePointerCapture: () => undefined,
  });
  clientApi.get.mockImplementation((url: string) => {
    if (url === "/reply-templates") return Promise.resolve(state.templates);
    if (url.includes("/messages/page")) {
      if (url.includes("before=") && state.earlierPage) return Promise.resolve(state.earlierPage);
      return Promise.resolve({ messages: state.messages, has_earlier: state.hasEarlier });
    }
    if (url.startsWith("/clinic-bot")) {
      if (state.botError) return Promise.reject(state.botError);
      return Promise.resolve({ status: state.botStatus, bot_id: 4321, last_error: state.lastError, webhook_secret: "whsec-hidden" });
    }
    if (url.startsWith("/encounter-message-links?")) return Promise.resolve(state.encounterLinks);
    if (url.endsWith("/encounters")) return Promise.resolve(state.encounters);
    if (url.startsWith("/patients")) return Promise.resolve(state.patients);
    if (url.startsWith("/appointments?")) return Promise.resolve([{ status: "scheduled", visit_type: "primary", starts_at: "2030-12-01T10:00:00Z" }]);
    if (url.includes("/link-events")) return Promise.resolve([]);
    if (url.startsWith("/clients/")) return Promise.resolve({ uuid: CLIENT, name: "Клиент Анны" });
    if (url.startsWith("/contacts/")) {
      return Promise.resolve({ uuid: CONTACT, client_uuid: state.clientUuid, local_name: "Анна" });
    }
    return Promise.resolve(null);
  });
});

it("books the tagged patient from selected text only after review, without creating a separate encounter", async () => {
  state.patients = [PATIENT, HISTORICAL].map(uuid => ({ uuid, name: uuid, client: { name: "Анна" } }));
  clientApi.post.mockResolvedValueOnce({ uuid: "booking", patient_uuid: PATIENT });
  state.messages = [message({ body: "Повторная консультация", patient_uuid: PATIENT })];
  await openChat();
  fireEvent.click(await screen.findByRole("button", { name: "Выбрать сообщения" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "Выбрать сообщение" }));
  fireEvent.click(await screen.findByRole("button", { name: "Записать на приём" }));
  const form = within(await screen.findByRole("dialog"));
  expect(await form.findByText(/Уже есть запись/)).toBeVisible();
  expect(form.queryByLabelText("Поиск пациента")).toBeNull();
  expect(clientApi.post).not.toHaveBeenCalled();
  fireEvent.change(form.getByDisplayValue("Повторная консультация"), { target: { value: "Контроль кожи" } });
  fireEvent.change(form.getByLabelText("Начало"), { target: { value: "2030-12-03T11:00" } });
  fireEvent.click(form.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(clientApi.post).toHaveBeenCalledWith("/appointments",
    expect.objectContaining({ patient_uuid: PATIENT, notes: "Контроль кожи", source_message_ids: [state.messages[0].uuid] }), expect.any(String)));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(clientApi.post).toHaveBeenCalledTimes(1);
});

it("requires a patient choice for an untagged request with multiple pets", async () => {
  state.patients = [PATIENT, HISTORICAL].map(uuid => ({ uuid, name: uuid, client: { name: "Анна" } }));
  state.messages = [message({ body: "Хочу записаться" })];
  await openChat();
  fireEvent.click(await screen.findByRole("button", { name: "Действия с сообщением" }));
  fireEvent.click(await screen.findByRole("button", { name: "Записать на приём" }));
  const form = within(await screen.findByRole("dialog"));
  expect(form.getByDisplayValue("Хочу записаться")).toBeVisible();
  fireEvent.click(form.getByRole("button", { name: "Сохранить" }));
  expect(await form.findByRole("alert")).toHaveTextContent("Выберите пациента");
  expect(clientApi.post).not.toHaveBeenCalled();
});

it.each([{ patient_uuid: HISTORICAL }, { is_internal_note: true }, { deleted_at: "2026-12-13" }])(
  "does not transfer historical patient tags, notes or deleted messages into the schedule: %o", async extra => {
    state.patients = [{ uuid: PATIENT, name: "Ричи" }];
    state.messages = [message({ body: "Скрытый текст", ...extra })];
    await openChat();
    fireEvent.click(await screen.findByRole("button", { name: "Выбрать сообщения" }));
    const check = screen.queryByRole("checkbox", { name: "Выбрать сообщение" });
    if (check) fireEvent.click(check);
    expect(screen.queryByRole("button", { name: "Записать на приём" })).toBeNull();
  },
);

it("shows an empty thread until messages arrive", async () => {
  await openChat();
  expect(await screen.findByText("В переписке пока нет сообщений")).toBeInTheDocument();
  expect(screen.getByText("Ответ в Telegram")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Отправить" })).toBeDisabled();
  expect(screen.queryByText("Бот отключён")).not.toBeInTheDocument();
});

it("writes an internal note through its own action and retains the Telegram draft", async () => {
  await openChat();
  const reply = await screen.findByLabelText("Ответ в Telegram");
  fireEvent.change(reply, { target: { value: "Черновик для владельца" } });
  fireEvent.click(screen.getByRole("button", { name: "Внутренняя заметка" }));
  const note = screen.getByLabelText("Внутренняя заметка · только для сотрудников");
  fireEvent.change(note, { target: { value: "Уточнить на следующей смене" } });
  binaryApi.apiRequest.mockResolvedValueOnce({ uuid: "note" });
  fireEvent.click(screen.getByRole("button", { name: "Добавить заметку" }));
  await waitFor(() => expect(binaryApi.apiRequest).toHaveBeenCalledWith(
    `/contacts/${CONTACT}/notes`, expect.objectContaining({
      method: "POST", body: JSON.stringify({ body: "Уточнить на следующей смене" }),
    }), "Не удалось добавить заметку",
  ));
  expect(binaryApi.apiUpload).not.toHaveBeenCalled();
  await waitFor(() => expect(note).toHaveValue(""));
  fireEvent.click(screen.getByRole("button", { name: "Вернуться к сообщению в Telegram" }));
  expect(screen.getByLabelText("Ответ в Telegram")).toHaveValue("Черновик для владельца");
});

it("keeps a quoted reply draft when Telegram rejects delivery", async () => {
  const source = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01";
  const sent = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02";
  state.messages = [message({ uuid: source, bot_id: 4321, telegram_message_id: 100, body: "Вопрос" })];
  const client = await openChat();
  fireEvent.click(await screen.findByRole("button", { name: "Действия с сообщением" }));
  fireEvent.click(await screen.findByRole("button", { name: "Ответить" }));
  const input = screen.getByLabelText("Ответ в Telegram");
  fireEvent.change(input, { target: { value: "Ответ клиники" } });
  binaryApi.apiUpload.mockResolvedValueOnce({ uuid: sent });
  fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
  await screen.findByText("Ответ ожидает доставки");
  expect((binaryApi.apiUpload.mock.calls[0]?.[1] as FormData).get("reply_to_message_uuid")).toBe(source);
  state.messages = [...state.messages, message({ uuid: sent, direction: "outbound", delivery_status: "failed" })];
  await act(() => client.invalidateQueries({ queryKey: ["inbox", "messages", CONTACT] }));
  fireEvent.click(await screen.findByRole("button", { name: "Вернуться к черновику" }));
  expect(input).toHaveValue("Ответ клиники");
  expect(screen.getByRole("button", { name: "Убрать цитату" })).toBeEnabled();
});

it.each(["edit", "delete"] as const)("updates the draft quote after confirmed source %s", async (mode) => {
  const original = "Исходное сообщение";
  const revised = "Исправленное сообщение";
  const draftText = "Набранный ответ";
  const source = message({
    body: original, direction: "outbound", delivery_status: "sent", author_user_id: STAFF_USER,
    author_label: "Врач", bot_id: 4321, telegram_message_id: 100,
  });
  state.messages = [source];
  await openChat();
  const menu = await screen.findByRole("button", { name: "Действия с сообщением" });
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("button", { name: "Ответить" }));
  const input = screen.getByLabelText("Ответ в Telegram");
  const form = within((input as HTMLTextAreaElement).form!);
  fireEvent.change(input, { target: { value: draftText } });
  expect(form.getByText(original)).toBeInTheDocument();

  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("button", { name: mode === "edit" ? "Редактировать" : "Удалить" }));
  const dialog = within(await screen.findByRole("dialog"));
  const timestamp = "2026-11-28T09:01:00.000Z";
  if (mode === "edit") {
    clientApi.patch.mockImplementationOnce(async () => {
      const updated = { ...source, body: revised, edited_at: timestamp };
      state.messages = [updated];
      return updated;
    });
    fireEvent.change(dialog.getByLabelText("Текст сообщения"), { target: { value: revised } });
  } else {
    binaryApi.apiRequest.mockImplementationOnce(async () => {
      const updated = { ...source, body: null, deleted_at: timestamp };
      state.messages = [updated];
      return updated;
    });
  }
  fireEvent.click(dialog.getByRole("button", { name: mode === "edit" ? "Сохранить" : "Удалить у клиента" }));
  await form.findByText(mode === "edit" ? revised : "Сообщение удалено");

  expect(input).toHaveValue(draftText);
  expect(form.queryByText(original)).not.toBeInTheDocument();
  expect(form.getByRole("button", { name: "Убрать цитату" })).toBeEnabled();
});

it("updates the draft quote when the refreshed conversation changes its source", async () => {
  const source = message({ body: "Исходный вопрос", bot_id: 4321, telegram_message_id: 100 });
  state.messages = [source];
  const client = await openChat();
  fireEvent.click(await screen.findByRole("button", { name: "Действия с сообщением" }));
  fireEvent.click(await screen.findByRole("button", { name: "Ответить" }));
  const input = screen.getByLabelText("Ответ в Telegram");
  const form = within((input as HTMLTextAreaElement).form!);
  fireEvent.change(input, { target: { value: "Черновик ответа" } });

  state.messages = [{ ...source, body: "Уточнённый вопрос", edited_at: "2026-11-28T09:01:00.000Z" }];
  await act(() => client.invalidateQueries({ queryKey: ["inbox", "messages", CONTACT] }));
  expect(await form.findByText("Уточнённый вопрос")).toBeInTheDocument();

  state.messages = [{ ...state.messages[0], body: null, deleted_at: "2026-11-28T09:02:00.000Z" }];
  await act(() => client.invalidateQueries({ queryKey: ["inbox", "messages", CONTACT] }));
  expect(await form.findByText("Сообщение удалено")).toBeInTheDocument();
  expect(input).toHaveValue("Черновик ответа");
  fireEvent.click(form.getByRole("button", { name: "Убрать цитату" }));
  expect(form.queryByText("Сообщение удалено")).not.toBeInTheDocument();
  expect(input).toHaveValue("Черновик ответа");
});

it("replaces the links for a historically tagged message and opens them from the count", async () => {
  const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01";
  const first = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01";
  const second = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02";
  state.messages = [message({ uuid: id, body: "Сообщение", patient_uuid: HISTORICAL })];
  state.encounters = [
    { uuid: first, occurred_at: "2026-11-20T09:00:00Z", specialty: "general" },
    { uuid: second, occurred_at: "2026-11-21T09:00:00Z", specialty: "general" },
  ];
  clientApi.put.mockImplementation(async (_, body: { encounter_ids: string[] }) => {
    state.encounterLinks[id] = body.encounter_ids;
    state.messages[0] = { ...state.messages[0], linked_encounter_count: body.encounter_ids.length };
  });
  await openChat();
  fireEvent.click(await screen.findByRole("button", { name: "Действия с сообщением" }));
  fireEvent.click(await screen.findByRole("button", { name: "Связать с приёмом" }));
  let dialog = within(await screen.findByRole("dialog"));
  const checks = await dialog.findAllByRole("checkbox");
  fireEvent.click(checks[0]);
  fireEvent.click(checks[1]);
  fireEvent.click(dialog.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(clientApi.put).toHaveBeenCalledWith("/encounter-message-links", {
    message_ids: [id], encounter_ids: [first, second],
  }, expect.any(String)));

  fireEvent.click(await screen.findByRole("button", { name: "Действия с сообщением" }));
  fireEvent.click(await screen.findByRole("button", { name: "Связано с приёмами · 2" }));
  dialog = within(await screen.findByRole("dialog"));
  const linked = await dialog.findAllByRole("checkbox");
  expect(linked[0]).toBeChecked();
  expect(linked[1]).toBeChecked();
  fireEvent.click(linked[1]);
  fireEvent.click(dialog.getByRole("button", { name: "Сохранить" }));
  expect(await screen.findByText("Связано с приёмами · 1")).toBeInTheDocument();
  expect(clientApi.put).toHaveBeenLastCalledWith("/encounter-message-links", {
    message_ids: [id], encounter_ids: [first],
  }, expect.any(String));
  expect(clientApi.patch).not.toHaveBeenCalled();
  expect(clientApi.post).not.toHaveBeenCalled();
});

it("prepares an editable complaint in timestamp and UUID order and only creates a draft on confirmation", async () => {
  const encounter = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01";
  state.messages = [
    message({ uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa03", body: "  Третье ", patient_uuid: PATIENT, occurred_at: "2026-11-28T09:00:00.000001Z" }),
    message({ uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02", body: " Второе ", patient_uuid: PATIENT, occurred_at: "2026-11-28T09:00:00Z" }),
    message({ uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01", body: "Первое ", patient_uuid: PATIENT, occurred_at: "2026-11-28T09:00:00Z" }),
    message({ body: "  ", patient_uuid: HISTORICAL, occurred_at: "2026-11-28T10:00:00Z" }),
  ];
  clientApi.post.mockResolvedValue({ uuid: encounter, patient_uuid: PATIENT });
  await openChat();
  expect(screen.queryByRole("checkbox", { name: "Выбрать сообщение" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Выбрать сообщения" }));
  const checks = await screen.findAllByRole("checkbox", { name: "Выбрать сообщение" });
  fireEvent.click(checks[3]);
  const toolbar = within(screen.getByRole("group", { name: "Выбранные сообщения" }));
  const draftAction = toolbar.getByRole("button", { name: "Подготовить жалобу" });
  expect(draftAction).toBeDisabled();
  expect(toolbar.getByText("В выбранных сообщениях нет текста")).toBeInTheDocument();
  for (const check of checks.slice(0, 3).reverse()) fireEvent.click(check);
  expect(toolbar.getByRole("button", { name: "Связать с приёмом" })).toBeDisabled();
  fireEvent.click(draftAction);
  let dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByLabelText("Жалоба")).toHaveValue("Первое\n\nВторое\n\nТретье");
  fireEvent.click(dialog.getByRole("button", { name: "Отмена" }));
  expect(clientApi.post).not.toHaveBeenCalled();

  fireEvent.click(draftAction);
  dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Жалоба"), { target: { value: "Уточнённая жалоба" } });
  fireEvent.click(dialog.getByRole("button", { name: "Создать черновик" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(navigation.push).not.toHaveBeenCalled();
  expect(clientApi.post).toHaveBeenCalledExactlyOnceWith(`/patients/${PATIENT}/encounters`, {
    specialty: "general", type: "appointment", status: "draft", chief_complaint: "Уточнённая жалоба",
  }, expect.any(String));
  expect(clientApi.put).not.toHaveBeenCalled();
});

it("saves the eligible selection for its tagged patient and shows both gallery links", async () => {
  const first = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01";
  const second = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02";
  state.patients = [{ uuid: PATIENT, name: "Рекс" }];
  state.messages = [
    message({ uuid: first, body: "Фото", gallery_eligible: true, patient_uuid: PATIENT, patient_current: true }),
    message({ uuid: second, body: "PDF", gallery_eligible: true, patient_uuid: PATIENT, patient_current: true }),
    message({ body: "Несовместимое вложение", gallery_eligible: false }),
  ];
  clientApi.post.mockImplementation(async (path: string) => {
    expect(path).toBe(`/patients/${PATIENT}/attachments/from-messages`);
    const rows = [first, second].map((id) => ({
      uuid: id, patient_uuid: PATIENT, message_source: { message_uuid: id },
    }));
    state.messages = state.messages.map((item) => item.gallery_eligible
      ? { ...item, gallery_source: { patient_uuid: PATIENT, attachment_uuid: item.uuid } }
      : item);
    return rows;
  });
  await openChat();
  fireEvent.click(await screen.findByRole("button", { name: "Выбрать сообщения" }));
  const [photo, document, ineligible] = await screen.findAllByRole("checkbox", { name: "Выбрать сообщение" });
  fireEvent.click(ineligible);
  fireEvent.click(photo);
  const selection = screen.getByRole("group", { name: "Выбранные сообщения" });
  expect(within(selection).getByRole("button", { name: "Добавить в галерею" })).toBeDisabled();
  fireEvent.click(ineligible);
  fireEvent.click(document);
  fireEvent.click(within(selection).getByRole("button", { name: "Добавить в галерею" }));
  const dialog = await screen.findByRole("dialog", { name: "Добавить в галерею" });
  await waitFor(() => expect(within(dialog).getByLabelText("Пациент")).toHaveValue(PATIENT));
  fireEvent.change(within(dialog).getByLabelText("Клиническая подпись"), { target: { value: "Осмотр" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(clientApi.post).toHaveBeenCalledWith(
    `/patients/${PATIENT}/attachments/from-messages`,
    { message_ids: [first, second], caption: "Осмотр", body_region: null, encounter_uuid: null },
    expect.any(String),
  ));
  const links = await screen.findAllByRole("link", { name: "В галерее" });
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    `/patients/${PATIENT}?tab=gallery&attachment=${first}`,
    `/patients/${PATIENT}?tab=gallery&attachment=${second}`,
  ]);
});

it("scrolls to an older source message and shows its gallery link to a viewer", async () => {
  const target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  auth.role = "viewer";
  navigation.params = new URLSearchParams({ contact: CONTACT, message: target });
  state.messages = [message({ body: "Новое сообщение" })];
  state.hasEarlier = true;
  binaryApi.apiRequest.mockResolvedValue([
    message({ uuid: target, body: "Исходное сообщение", gallery_eligible: true,
      gallery_source: { patient_uuid: PATIENT, attachment_uuid: target } }),
    ...state.messages,
  ]);
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  try {
    renderChat();
    expect(await screen.findByText("Исходное сообщение")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "В галерее" })).toHaveAttribute(
      "href", `/patients/${PATIENT}?tab=gallery&attachment=${target}`,
    );
    expect(scroll.mock.contexts).toContain(document.querySelector(`[data-message-id="${target}"]`));
    expect(screen.queryByRole("button", { name: "Добавить в галерею" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Выбрать сообщение" })).toBeNull();
  } finally {
    scroll.mockRestore();
  }
});

it("renders direction, line breaks, edits, owner history, and delivery without the raw error", async () => {
  const inboundAt = "2026-11-20T10:30:00.000Z";
  const outboundAt = "2026-11-28T08:15:00.000Z";
  state.messages = [
    message({
      uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01",
      occurred_at: "2026-11-20T10:30:00.000Z",
      edited_at: inboundAt,
      body: "строка\nещё",
    }),
    message({
      uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02",
      direction: "outbound",
      origin: "owner_cabinet",
      occurred_at: outboundAt,
      author_label: "Доктор",
      body: "из кабинета",
      delivery_status: "queued",
      delivery_error: "blocked by the user",
    }),
    message({
      uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa03",
      direction: "outbound",
      origin: "telegram",
      occurred_at: "2026-11-28T08:16:00.000Z",
      author_label: "Смена",
      body: "в очереди",
      delivery_status: "queued",
    }),
    message({
      uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa04",
      direction: "outbound",
      origin: "telegram",
      occurred_at: "2026-11-28T08:17:00.000Z",
      body: "ушло",
      delivery_status: "sent",
    }),
    message({
      uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa05",
      direction: "outbound",
      origin: "telegram",
      occurred_at: "2026-11-28T08:18:00.000Z",
      body: "блок",
      delivery_status: "failed",
      delivery_error: "Forbidden: bot was blocked by the user",
    }),
    message({
      uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa06",
      direction: "outbound",
      origin: "telegram",
      occurred_at: "2026-11-28T08:19:00.000Z",
      body: "отказ",
      delivery_status: "failed",
      delivery_error: "telegram 400",
    }),
    message({
      uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa07",
      direction: "outbound",
      origin: "telegram",
      occurred_at: "2026-11-28T08:20:00.000Z",
      body: "неясно",
      delivery_status: "unconfirmed",
      delivery_error: "timeout secret",
    }),
  ];
  await openChat();
  expect(await screen.findByText("строка ещё")).toBeInTheDocument();
  expect(document.querySelectorAll('[data-direction="inbound"]')).toHaveLength(1);
  const broken = document.querySelector(".whitespace-pre-wrap");
  expect(broken?.textContent).toBe("строка\nещё");
  expect(screen.getByText("изменено")).toBeInTheDocument();
  expect(document.querySelectorAll('[data-direction="outbound"]').length).toBeGreaterThan(1);
  expect(screen.queryByText("Входящее")).not.toBeInTheDocument();
  expect(screen.getByText("Доктор")).toBeInTheDocument();
  expect(screen.getByText("из кабинета")).toBeInTheDocument();
  const cabinet = document.querySelector("[data-message-id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02']");
  expect(cabinet?.textContent).not.toContain("Ожидает отправки");
  expect(cabinet?.textContent).toContain(
    new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" }).format(new Date(outboundAt)),
  );
  expect(screen.getByText("Ожидает отправки")).toBeInTheDocument();
  expect(screen.getByText("Отправлено")).toBeInTheDocument();
  expect(screen.getByText("Получатель заблокировал бота")).toBeInTheDocument();
  const retryHint = screen.getByText("Повторите после того, как получатель разблокирует бота");
  expect(retryHint.closest("article")).toBe(screen.getByText("блок").closest("article"));
  expect(retryHint.closest("article")).toHaveTextContent("Повторить отправку");
  expect(screen.getByText("отказ").closest("article")).toHaveTextContent("Повторить отправку");
  expect(screen.getByText("Сообщение не принято")).toBeInTheDocument();
  expect(screen.getAllByText("Не удалось отправить")).toHaveLength(2);
  expect(screen.getByText("Отправка не подтверждена")).toBeInTheDocument();
  expect(screen.getByText("Telegram мог принять сообщение. Отправить эту запись ещё раз нельзя.")).toBeInTheDocument();
  expect(document.body.textContent).not.toContain("blocked by the user");
  expect(document.body.textContent).not.toContain("telegram 400");
  expect(document.body.textContent).not.toContain("timeout secret");
  expect(document.body.textContent).not.toContain("whsec-hidden");
  expect(screen.getAllByRole("button", { name: "Повторить отправку" })).toHaveLength(2);
  const unconfirmed = document.querySelector("[data-message-id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa07']");
  expect(unconfirmed?.textContent).not.toContain("Повторить отправку");
  expect(document.querySelector("[data-direction='inbound']")).toHaveClass("items-start");
  expect(document.querySelector("[data-direction='outbound']")).toHaveClass("items-end");
  expect(await screen.findByTestId("newest")).toHaveTextContent("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa07");
  expect(screen.getByRole("heading", {
    name: new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" }).format(new Date(inboundAt)),
  })).toBeInTheDocument();
  expect(screen.getByRole("heading", {
    name: new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" }).format(new Date(outboundAt)),
  })).toBeInTheDocument();
});

it("loads an older page without sending the draft or leaving the top message", async () => {
  const topId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa10";
  const olderId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa09";
  state.hasEarlier = true;
  state.messages = [
    message({ uuid: topId, occurred_at: "2026-11-28T09:00:00.000Z", body: "старое" }),
    message({ uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11", occurred_at: "2026-11-28T09:05:00.000Z", body: "новое" }),
  ];
  state.earlierPage = {
    messages: [message({ uuid: olderId, occurred_at: "2026-11-28T08:00:00.000Z", body: "раньше" })],
    has_earlier: false,
  };
  await openChat();
  fireEvent.change(await screen.findByLabelText("Ответ в Telegram"), { target: { value: "черновик ранее" } });
  const scroller = document.querySelector("[data-inbox-scroll='chat']");
  if (!(scroller instanceof HTMLElement)) throw new Error("Missing chat scroll");
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  const box = (top: number, height: number) => ({
    top, bottom: top + height, left: 0, right: 120, width: 120, height, x: 0, y: top, toJSON() { return {}; },
  });
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.dataset.inboxScroll === "chat") return box(0, 200);
    if (this.dataset.messageId === topId) {
      const shifted = document.querySelector(`[data-message-id="${olderId}"]`) !== null;
      return box(shifted ? 90 : 20, 30);
    }
    return box(0, 0);
  };
  try {
    scroller.scrollTop = 40;
    fireEvent.click(await screen.findByRole("button", { name: "Ранее" }));
    expect(await screen.findByText("раньше")).toBeInTheDocument();
    await waitFor(() => expect(clientApi.get).toHaveBeenCalledWith(
      `/contacts/11111111-1111-4111-8111-111111111111/messages/page?limit=50&before=${topId}`,
      "Не удалось загрузить переписку",
    ));
    expect(binaryApi.apiUpload).not.toHaveBeenCalled();
    expect(clientApi.post).not.toHaveBeenCalled();
    expect(screen.getByTestId("draft")).toHaveTextContent("черновик ранее");
    expect(screen.getByTestId("contact")).toHaveTextContent(CONTACT);
    expect(scroller.scrollTop).toBe(110);
    expect(screen.getByText("старое")).toBeInTheDocument();
  } finally {
    HTMLElement.prototype.getBoundingClientRect = originalRect;
  }
});

it("tracks whether the thread is pinned to the latest message", async () => {
  state.messages = [message({ body: "одно" })];
  await openChat();
  await screen.findByText("одно");
  const scroller = document.querySelector("[data-inbox-scroll='chat']");
  if (!(scroller instanceof HTMLElement)) throw new Error("Missing chat scroll");
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 800 });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 200 });
  scroller.scrollTop = 0;
  fireEvent.scroll(scroller);
  expect(screen.getByTestId("pinned")).toHaveTextContent("no");
  scroller.scrollTop = 600;
  fireEvent.scroll(scroller);
  expect(screen.getByTestId("pinned")).toHaveTextContent("yes");
});

it("shows a stored image or PDF and the two missing-file sentences", async () => {
  const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:message");
  const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  binaryApi.apiBlob.mockImplementation((url: string) => {
    if (url.includes("file-missing")) return Promise.reject(new ApiError("Файл не найден", 404));
    return Promise.resolve(new Blob(["file"]));
  });
  state.messages = [
    message({
      uuid: "file-image",
      body: "снимок",
      has_attachment: true,
      attachment_content_type: "image/png",
    }),
    message({
      uuid: "file-pdf",
      occurred_at: "2026-11-28T09:01:00.000Z",
      body: "бланк",
      has_attachment: true,
      attachment_content_type: "application/pdf",
    }),
    message({
      uuid: "file-missing",
      occurred_at: "2026-11-28T09:02:00.000Z",
      has_attachment: true,
      attachment_content_type: "image/jpeg",
    }),
    message({
      uuid: "file-unstored",
      occurred_at: "2026-11-28T09:03:00.000Z",
      unsupported_attachment: true,
      has_attachment: false,
    }),
  ];
  try {
    await openChat();
    expect(await screen.findByRole("img", { name: "Изображение" })).toHaveAttribute("src", "blob:message");
    expect(screen.getByRole("link", { name: "Скачать" })).toHaveAttribute("href", "blob:message");
    expect(screen.getByRole("link", { name: "Скачать PDF" })).toBeInTheDocument();
    expect(await screen.findByText("Вложение недоступно")).toBeInTheDocument();
    expect(screen.getByText("Пришёл файл, он не сохранён")).toBeInTheDocument();
    const urls = binaryApi.apiBlob.mock.calls.map((call) => String(call[0]));
    expect(urls).toEqual(["/messages/file-image/file", "/messages/file-pdf/file", "/messages/file-missing/file"]);
    expect(clientApi.get.mock.calls.some((call) => String(call[0]).includes("/attachments"))).toBe(false);
  } finally {
    createUrl.mockRestore();
    revokeUrl.mockRestore();
  }
});

it("renders conversation media and preserves download names", async () => {
  const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:message");
  const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  binaryApi.apiBlob.mockResolvedValue(new Blob(["file"]));
  state.messages = [
    message({ uuid: "voice", has_attachment: true, attachment_kind: "voice" }),
    message({ uuid: "audio", has_attachment: true, attachment_kind: "audio" }),
    message({ uuid: "video", has_attachment: true, attachment_kind: "video", body: "Видео осмотра" }),
    message({ uuid: "circle", has_attachment: true, attachment_kind: "video_note" }),
    message({ uuid: "sticker", has_attachment: true, attachment_kind: "sticker", attachment_content_type: "image/webp" }),
    message({ uuid: "video-sticker", has_attachment: true, attachment_kind: "sticker", attachment_content_type: "video/webm" }),
    message({ uuid: "animated", has_attachment: true, attachment_kind: "animated_sticker" }),
    message({ uuid: "document", has_attachment: true, attachment_kind: "document", attachment_file_name: "Отчёт.docx" }),
  ];
  try {
    await openChat();
    expect(await screen.findByLabelText("Голосовое", { selector: "audio" })).not.toHaveAttribute("controls");
    expect(screen.getByLabelText("Аудио", { selector: "audio" })).not.toHaveAttribute("controls");
    expect(screen.getByLabelText("Видео", { selector: "video" })).toHaveAttribute("controls");
    expect(screen.getByText("Видео осмотра")).toBeInTheDocument();
    expect(screen.getByLabelText("Кружок", { selector: "video" })).toHaveClass("rounded-full");
    expect(screen.getByRole("img", { name: "Стикер" })).toHaveAttribute("src", "blob:message");
    expect(screen.getByLabelText("Видеостикер", { selector: "video" })).toHaveAttribute("controls");
    const animated = screen.getByRole("link", { name: "Скачать стикер" });
    expect(animated).toHaveAttribute("download", "sticker.tgs");
    expect(animated.closest("article")?.querySelector("audio, video, img")).toBeNull();
    const document = screen.getByText("Отчёт.docx").closest("article")!;
    expect(within(document).getByRole("link", { name: "Скачать" })).toHaveAttribute("download", "Отчёт.docx");
  } finally {
    createUrl.mockRestore();
    revokeUrl.mockRestore();
  }
});

it("tags a current patient, keeps a historical tag, and shows a rejected tag", async () => {
  state.patients = [{ uuid: PATIENT, name: "Бруно" }, { uuid: HISTORICAL, name: "Бонни" }];
  state.messages = [message({
    uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa20",
    body: "вопрос",
    patient_uuid: HISTORICAL,
    patient_current: false,
  })];
  clientApi.patch.mockImplementation(async (_url: string, body: { patient_uuid: string | null }) => {
    if (body.patient_uuid === "foreign") throw new ApiError("Пациент не относится к текущему клиенту контакта", 422);
    const current = state.messages[0] ?? {};
    current.patient_uuid = body.patient_uuid;
    current.patient_current = body.patient_uuid !== null;
    return current;
  });
  await openChat();
  expect(await screen.findByText("историческая метка")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Действия с сообщением" }));
  expect(await screen.findByRole("button", { name: "Бруно" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Бонни" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Бруно" }));
  await waitFor(() => expect(clientApi.patch).toHaveBeenCalledWith(
    "/messages/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa20",
    { patient_uuid: PATIENT },
    "Не удалось обновить метку",
  ));
  expect(await screen.findByText("Бруно")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Действия с сообщением" }));
  fireEvent.click(await screen.findByRole("button", { name: "Снять метку" }));
  await waitFor(() => expect(clientApi.patch).toHaveBeenCalledWith(
    "/messages/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa20",
    { patient_uuid: null },
    "Не удалось обновить метку",
  ));
  clientApi.patch.mockRejectedValueOnce(new ApiError("Пациент не относится к текущему клиенту контакта", 422));
  const trigger = document.querySelector("[data-slot='popover-trigger']");
  if (!(trigger instanceof HTMLElement)) throw new Error("Missing tag trigger");
  if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("button", { name: "Бруно" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Пациент не относится к текущему клиенту контакта");
});

it("retries only a failed telegram send and shows the conflict detail", async () => {
  state.messages = [message({
    uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa30",
    direction: "outbound",
    body: "ещё раз",
    delivery_status: "failed",
    delivery_error: "telegram 400",
  })];
  binaryApi.apiRequest.mockRejectedValueOnce(new ApiError("Повторить можно только неудачную отправку", 409));
  await openChat();
  fireEvent.click(await screen.findByRole("button", { name: "Повторить отправку" }));
  await waitFor(() => expect(binaryApi.apiRequest).toHaveBeenCalledWith(
    "/messages/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa30/retry",
    { method: "POST" },
    "Не удалось повторить отправку",
  ));
  expect(await screen.findByRole("alert")).toHaveTextContent("Повторить можно только неудачную отправку");
});

it("inserts clinic templates into the draft and sends only after the member chooses to send", async () => {
  const template = { uuid: "template", title: "Уточнение", body: "Как питомец?\nНапишите нам." };
  state.templates = [template];
  await openChat();
  const reply = await screen.findByLabelText("Ответ в Telegram");
  const picker = screen.getByRole("button", { name: "Вставить шаблон" });
  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole("button", { name: template.title }));
  expect(reply).toHaveValue(template.body);
  expect(binaryApi.apiUpload).not.toHaveBeenCalled();

  fireEvent.change(reply, { target: { value: "Добрый день!" } });
  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole("button", { name: template.title }));
  expect(reply).toHaveValue(`Добрый день!\n${template.body}`);

  state.templates = [];
  fireEvent.click(picker);
  expect(await screen.findByText("Шаблонов пока нет")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: template.title })).not.toBeInTheDocument();
  expect(reply).toHaveValue(`Добрый день!\n${template.body}`);
  fireEvent.keyDown(screen.getByRole("dialog", { name: "Шаблоны ответов" }), { key: "Escape" });

  const edited = "Добрый день!\nКак чувствует себя питомец?";
  fireEvent.change(reply, { target: { value: edited } });
  binaryApi.apiUpload.mockResolvedValueOnce({ uuid: "sent" });
  fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
  await waitFor(() => expect(binaryApi.apiUpload).toHaveBeenCalledTimes(1));
  const payload = binaryApi.apiUpload.mock.calls[0]?.[1] as FormData;
  expect([...payload.entries()]).toEqual([["text", edited]]);
  await waitFor(() => expect(reply).toHaveValue(""));
});

it("keeps the draft, refuses a second or invalid file, and reuses the idempotency key", async () => {
  await openChat();
  const reply = await screen.findByLabelText("Ответ в Telegram");
  const send = screen.getByRole("button", { name: "Отправить" });
  expect(send).toBeDisabled();
  fireEvent.change(reply, { target: { value: "   " } });
  expect(send).toBeDisabled();
  fireEvent.change(reply, { target: { value: "привет клиенту" } });
  expect(send).toBeEnabled();

  const input = screen.getByLabelText("Файл");
  expect(input).toHaveAttribute("accept", ".jpg,.jpeg,.png,.webp,.gif,.pdf,.ogg,.opus,.mp3,.m4a,.doc,.docx,.xls,.xlsx,.txt,.csv,.mp4,.webm");
  fireEvent.change(input, { target: { files: [new File(["sticker"], "sticker.tgs", { type: "application/gzip" })] } });
  expect(await screen.findByRole("alert")).toHaveTextContent("Допустимы изображения");
  fireEvent.change(input, { target: { files: [new File([new Uint8Array(20 * 1024 * 1024 + 1)], "big.png", { type: "image/png" })] } });
  expect(await screen.findByRole("alert")).toHaveTextContent("Файл больше 20 МБ");

  const picture = new File(["png"], "skin.png", { type: "image/png" });
  fireEvent.change(input, { target: { files: [picture] } });
  expect(await screen.findByText("skin.png")).toBeInTheDocument();
  expect(screen.getByLabelText("Файл")).toBeDisabled();
  fireEvent.change(input, { target: { files: [new File(["pdf"], "second.pdf", { type: "application/pdf" })] } });
  expect(screen.getByText("skin.png")).toBeInTheDocument();
  expect(screen.queryByText("second.pdf")).not.toBeInTheDocument();

  binaryApi.apiUpload.mockRejectedValueOnce(new ApiConnectionError("API unavailable"));
  fireEvent.click(send);
  await waitFor(() => expect(binaryApi.apiUpload).toHaveBeenCalledTimes(1));
  const firstKey = (binaryApi.apiUpload.mock.calls[0]?.[4] as { "Idempotency-Key": string })["Idempotency-Key"];
  const payload = binaryApi.apiUpload.mock.calls[0]?.[1] as FormData;
  expect(payload.get("text")).toBe("привет клиенту");
  expect(payload.get("file")).toBe(picture);
  expect([...payload.keys()]).toEqual(["text", "file"]);
  expect(screen.getByTestId("draft")).toHaveTextContent("привет клиенту");

  binaryApi.apiUpload.mockRejectedValueOnce(new ApiConnectionError("API unavailable"));
  fireEvent.click(send);
  await waitFor(() => expect(binaryApi.apiUpload).toHaveBeenCalledTimes(2));
  const secondKey = (binaryApi.apiUpload.mock.calls[1]?.[4] as { "Idempotency-Key": string })["Idempotency-Key"];
  expect(secondKey).toBe(firstKey);

  fireEvent.change(reply, { target: { value: "другой текст" } });
  binaryApi.apiUpload.mockResolvedValueOnce({ uuid: "sent" });
  fireEvent.click(send);
  await waitFor(() => expect(binaryApi.apiUpload).toHaveBeenCalledTimes(3));
  const thirdKey = (binaryApi.apiUpload.mock.calls[2]?.[4] as { "Idempotency-Key": string })["Idempotency-Key"];
  expect(thirdKey).not.toBe(firstKey);
  await waitFor(() => expect(screen.getByTestId("draft")).toHaveTextContent(""));
  expect(screen.queryByText("skin.png")).not.toBeInTheDocument();
});

it("sends each prepared gallery file on confirmation, with the draft text only on the first", async () => {
  await openChat();
  const photo = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01";
  const pdf = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02";
  setInboxDraft(CONTACT, {
    text: "",
    file: null,
    preparedFiles: [
      { name: "Осмотр", contentType: "image/jpeg", source: "gallery", id: photo },
      { name: "document.pdf", contentType: "application/pdf", source: "gallery", id: pdf },
    ],
  });
  const reply = await screen.findByLabelText("Ответ в Telegram");
  expect(await screen.findByText("Осмотр")).toBeInTheDocument();
  expect(screen.getByText("document.pdf")).toBeInTheDocument();
  expect(binaryApi.apiUpload).not.toHaveBeenCalled();
  fireEvent.change(reply, { target: { value: "Только этот текст" } });
  expect(binaryApi.apiUpload).not.toHaveBeenCalled();

  binaryApi.apiUpload
    .mockResolvedValueOnce({ uuid: "sent-1" })
    .mockRejectedValueOnce(new ApiError("Файл больше 20 МБ", 413));
  fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
  await waitFor(() => expect(binaryApi.apiUpload).toHaveBeenCalledTimes(2));
  const first = binaryApi.apiUpload.mock.calls[0];
  const second = binaryApi.apiUpload.mock.calls[1];
  expect([...(first?.[1] as FormData).entries()]).toEqual([
    ["text", "Только этот текст"],
    ["gallery_attachment_id", photo],
  ]);
  expect([...(second?.[1] as FormData).entries()]).toEqual([["gallery_attachment_id", pdf]]);
  expect((first?.[1] as FormData).get("file")).toBeNull();
  const firstKey = (first?.[4] as { "Idempotency-Key": string })["Idempotency-Key"];
  const secondKey = (second?.[4] as { "Idempotency-Key": string })["Idempotency-Key"];
  expect(firstKey).not.toBe(secondKey);
  expect(await screen.findByRole("alert")).toHaveTextContent("Файл больше 20 МБ");
  expect(reply).toHaveValue("Только этот текст");
  expect(screen.getByText("Осмотр")).toBeInTheDocument();

  fireEvent.change(reply, { target: { value: "Другой текст" } });
  binaryApi.apiUpload.mockResolvedValueOnce({ uuid: "sent-2" });
  fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
  await waitFor(() => expect(binaryApi.apiUpload).toHaveBeenCalledTimes(3));
  const retried = binaryApi.apiUpload.mock.calls[2];
  expect([...(retried?.[1] as FormData).entries()]).toEqual([["gallery_attachment_id", pdf]]);
  expect((retried?.[4] as { "Idempotency-Key": string })["Idempotency-Key"]).toBe(secondKey);
  expect(binaryApi.apiUpload.mock.calls.filter((call) => (call[1] as FormData).get("gallery_attachment_id") === photo)).toHaveLength(1);
  expect((binaryApi.apiUpload.mock.calls[0]?.[4] as { "Idempotency-Key": string })["Idempotency-Key"]).toBe(firstKey);
  await waitFor(() => expect(reply).toHaveValue(""));
  expect(screen.queryByText("Осмотр")).not.toBeInTheDocument();
});

it("does not queue a sent gallery file again after the rejected file is removed", async () => {
  await openChat();
  const photo = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01";
  const pdf = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02";
  setInboxDraft(CONTACT, {
    text: "Только этот текст",
    file: null,
    preparedFiles: [
      { name: "Осмотр", contentType: "image/jpeg", source: "gallery", id: photo },
      { name: "document.pdf", contentType: "application/pdf", source: "gallery", id: pdf },
    ],
  });
  binaryApi.apiUpload
    .mockResolvedValueOnce({ uuid: "sent-1" })
    .mockRejectedValueOnce(new ApiError("Файл больше 20 МБ", 413));
  fireEvent.click(await screen.findByRole("button", { name: "Отправить" }));
  await waitFor(() => expect(binaryApi.apiUpload).toHaveBeenCalledTimes(2));
  const queuedKey = (binaryApi.apiUpload.mock.calls[0]?.[4] as { "Idempotency-Key": string })["Idempotency-Key"];

  fireEvent.click(screen.getByRole("button", { name: "Убрать document.pdf" }));
  expect(screen.queryByText("document.pdf")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
  await waitFor(() => expect(screen.queryByText("Осмотр")).not.toBeInTheDocument());
  expect(binaryApi.apiUpload).toHaveBeenCalledTimes(2);
  expect((binaryApi.apiUpload.mock.calls[0]?.[4] as { "Idempotency-Key": string })["Idempotency-Key"]).toBe(queuedKey);
  expect(screen.getByLabelText("Ответ в Telegram")).toHaveValue("");
});

it("confirms the prepared visit summary and its gallery selection in one request", async () => {
  await openChat();
  const artifact = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01";
  setInboxDraft(CONTACT, {
    text: "Черновик",
    file: null,
    preparedFiles: [
      { name: "visit-summary.pdf", contentType: "application/pdf", source: "visit-summary", id: artifact },
      { name: "attachment-1.jpg", contentType: "image/jpeg", source: "gallery", id: "photo" },
    ],
  });
  expect(await screen.findByText("visit-summary.pdf")).toBeInTheDocument();
  expect(screen.getByText("attachment-1.jpg")).toBeInTheDocument();
  expect(binaryApi.apiUpload).not.toHaveBeenCalled();
  binaryApi.apiUpload.mockResolvedValueOnce({ uuid: "sent" });
  fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
  await waitFor(() => expect(screen.queryByText("visit-summary.pdf")).not.toBeInTheDocument());
  expect(binaryApi.apiUpload).toHaveBeenCalledTimes(1);
  expect([...(binaryApi.apiUpload.mock.calls[0]?.[1] as FormData).entries()]).toEqual([
    ["text", "Черновик"], ["visit_summary_artifact_id", artifact],
  ]);
});

it("retries a failed quoted visit summary without uploading the preview again", async () => {
  const artifact = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01";
  const pdf = message({
    uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02", direction: "outbound",
    delivery_status: "failed", reply_telegram_message_id: 100,
  });
  state.messages = [pdf];
  setInboxDraft(CONTACT, {
    text: "Черновик", file: null,
    preparedFiles: [{ name: "visit-summary.pdf", contentType: "application/pdf", source: "visit-summary", id: artifact }],
    replyTo: { id: "source", label: "Анна", preview: "Вопрос" },
    pendingReplyIds: [pdf.uuid],
  });
  await openChat();
  expect(screen.getByLabelText("Ответ в Telegram")).toHaveValue("Черновик");
  expect(await screen.findByRole("button", { name: "Повторить отправку итога" })).toBeEnabled();
  binaryApi.apiRequest.mockImplementationOnce(() => {
    const delivered = { ...pdf, delivery_status: "sent" as const, reply_telegram_message_id: null };
    state.messages = [delivered];
    return Promise.resolve(delivered);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Отправить без цитаты" }));
  expect(binaryApi.apiRequest).toHaveBeenCalledWith(
    `/messages/${pdf.uuid}/retry?without_reply=true`, { method: "POST" }, "Не удалось повторить отправку",
  );
  expect(binaryApi.apiUpload).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByLabelText("Ответ в Telegram")).toHaveValue(""));
});

it("removes one prepared gallery file before send", async () => {
  await openChat();
  setInboxDraft(CONTACT, {
    text: "Черновик",
    file: null,
    preparedFiles: [
      { name: "Осмотр", contentType: "image/jpeg", source: "gallery", id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01" },
      { name: "Заключение", contentType: "application/pdf", source: "gallery", id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02" },
    ],
  });
  expect(await screen.findByText("Заключение")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Убрать Заключение" }));
  expect(screen.queryByText("Заключение")).not.toBeInTheDocument();
  expect(screen.getByText("Осмотр")).toBeInTheDocument();
  binaryApi.apiUpload.mockResolvedValueOnce({ uuid: "sent" });
  fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
  await waitFor(() => expect(binaryApi.apiUpload).toHaveBeenCalledTimes(1));
  expect([...(binaryApi.apiUpload.mock.calls[0]?.[1] as FormData).entries()]).toEqual([
    ["text", "Черновик"],
    ["gallery_attachment_id", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01"],
  ]);
});

it("uses a new idempotency key after a server response or a draft edit", async () => {
  await openChat();
  const reply = await screen.findByLabelText("Ответ в Telegram");
  const send = screen.getByRole("button", { name: "Отправить" });
  fireEvent.change(reply, { target: { value: "тот же текст" } });
  binaryApi.apiUpload.mockRejectedValueOnce(new ApiError("Подключите бота", 422));
  fireEvent.click(send);
  await waitFor(() => expect(binaryApi.apiUpload).toHaveBeenCalledTimes(1));
  const rejectedKey = (binaryApi.apiUpload.mock.calls[0]?.[4] as { "Idempotency-Key": string })["Idempotency-Key"];
  const rejectedBody = binaryApi.apiUpload.mock.calls[0]?.[1] as FormData;
  expect([...rejectedBody.keys()]).toEqual(["text"]);
  binaryApi.apiUpload.mockResolvedValueOnce({ uuid: "sent-1" });
  fireEvent.click(send);
  await waitFor(() => expect(binaryApi.apiUpload).toHaveBeenCalledTimes(2));
  const acceptedKey = (binaryApi.apiUpload.mock.calls[1]?.[4] as { "Idempotency-Key": string })["Idempotency-Key"];
  expect(acceptedKey).not.toBe(rejectedKey);

  fireEvent.change(await screen.findByLabelText("Ответ в Telegram"), { target: { value: "сеть" } });
  binaryApi.apiUpload.mockRejectedValueOnce(new ApiConnectionError("API unavailable"));
  fireEvent.click(send);
  await waitFor(() => expect(binaryApi.apiUpload).toHaveBeenCalledTimes(3));
  const networkKey = (binaryApi.apiUpload.mock.calls[2]?.[4] as { "Idempotency-Key": string })["Idempotency-Key"];
  fireEvent.change(reply, { target: { value: "сеть " } });
  fireEvent.change(reply, { target: { value: "сеть" } });
  binaryApi.apiUpload.mockRejectedValueOnce(new ApiConnectionError("API unavailable"));
  fireEvent.click(send);
  await waitFor(() => expect(binaryApi.apiUpload).toHaveBeenCalledTimes(4));
  const editedKey = (binaryApi.apiUpload.mock.calls[3]?.[4] as { "Idempotency-Key": string })["Idempotency-Key"];
  expect(editedKey).not.toBe(networkKey);
  expect(screen.getByTestId("draft")).toHaveTextContent("сеть");
  expect(screen.getByTestId("contact")).toHaveTextContent(CONTACT);
});

it("disables reply, attach, and retry when the bot is not connected", async () => {
  state.botStatus = null;
  state.lastError = "123456:bot-token";
  state.messages = [message({
    direction: "outbound",
    body: "не ушло",
    delivery_status: "failed",
    delivery_error: "telegram 400",
  })];
  await openChat();
  expect(await screen.findByText("Бот отключён")).toBeInTheDocument();
  expect(screen.getByText("Отправка сообщений недоступна")).toBeInTheDocument();
  expect(screen.getByLabelText("Ответ в Telegram")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Прикрепить файл" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Отправить" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Повторить отправку" })).not.toBeInTheDocument();
  expect(document.body.textContent).not.toContain("123456:bot-token");
  expect(document.body.textContent).not.toContain("whsec-hidden");
});

it("shows the bot warning when loading the clinic bot fails", async () => {
  state.botError = new ApiError("Не удалось проверить бота", 400);
  state.messages = [message({
    direction: "outbound",
    body: "не ушло",
    delivery_status: "failed",
    delivery_error: "telegram 400",
  })];
  await openChat();
  expect(await screen.findByText("Не удалось проверить подключение")).toBeInTheDocument();
  expect(screen.queryByText("Бот отключён")).not.toBeInTheDocument();
  expect(screen.getByText("Отправка сообщений недоступна")).toBeInTheDocument();
  expect(screen.getByLabelText("Ответ в Telegram")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Прикрепить файл" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Отправить" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Повторить отправку" })).not.toBeInTheDocument();
  expect(document.body.textContent).not.toContain("telegram 400");
  expect(document.body.textContent).not.toContain("Не удалось проверить бота");
});

it("blocks sending a draft after a failed refresh until the connection is verified again", async () => {
  const client = await openChat();
  const reply = screen.getByLabelText("Ответ в Telegram");
  const send = screen.getByRole("button", { name: "Отправить" });
  await waitFor(() => expect(reply).toBeEnabled());
  fireEvent.change(reply, { target: { value: "Ответ" } });
  expect(send).toBeEnabled();
  state.botError = new ApiError("Не удалось проверить бота", 400);
  await act(() => client.invalidateQueries({ queryKey: ["inbox", "clinic-bot"] }));
  expect(await screen.findByText("Не удалось проверить подключение")).toBeInTheDocument();
  expect(screen.queryByText("Бот отключён")).not.toBeInTheDocument();
  expect(screen.getByText("Отправка сообщений недоступна")).toBeInTheDocument();
  expect(send).toBeDisabled();

  state.botError = null;
  fireEvent.click(screen.getByRole("button", { name: "Проверить снова" }));
  await waitFor(() => expect(send).toBeEnabled());
  expect(reply).toHaveValue("Ответ");
  expect(screen.queryByText("Отправка сообщений недоступна")).not.toBeInTheDocument();
});

it("lets a viewer read a tag without sending, attaching, tagging, or retrying", async () => {
  auth.role = "viewer";
  state.messages = [message({
    direction: "outbound",
    body: "только чтение",
    delivery_status: "failed",
    patient_uuid: HISTORICAL,
    patient_current: false,
    linked_encounter_count: 2,
  })];
  await openChat();
  expect(await screen.findByText("историческая метка")).toBeInTheDocument();
  expect(screen.getByText("Связано с приёмами · 2")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Связано с приёмами · 2" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Связать с приёмом" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Подготовить жалобу" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "историческая метка" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Действия с сообщением" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Повторить отправку" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Вставить шаблон" })).not.toBeInTheDocument();
  expect(screen.getByLabelText("Ответ в Telegram")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Прикрепить файл" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Отправить" })).toBeDisabled();
});

it("shows button presses as muted lines and keeps bot replies as bubbles for viewers", async () => {
  auth.role = "viewer";
  const lineBodies = [
    "Кнопка «Помощь»: открыта команда /help",
    "Кнопка «Связаться»: запрос передан клинике",
    "Кнопка: раздел больше недоступен",
  ];
  state.messages = lineBodies.map((body, index) => message({
    uuid: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa1${index}`,
    direction: "outbound",
    author_label: index === 1 ? "Запрос клиента" : "Бот клиники",
    body,
  }));
  state.messages.push(message({
    uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa13",
    direction: "outbound",
    author_label: "Бот клиники",
    delivery_status: "sent",
    body: "Этот раздел больше недоступен.",
  }));

  await openChat();
  for (const body of lineBodies) {
    const line = await screen.findByText(body);
    expect(line.tagName).toBe("P");
    expect(line).toHaveClass("text-muted-foreground");
    expect(line.closest("article")).toBeNull();
  }
  const reply = screen.getByText("Этот раздел больше недоступен.").closest("article");
  expect(reply).toHaveTextContent("Бот клиники");
  expect(reply).toHaveTextContent("Отправлено");
  expect(screen.getByRole("button", { name: "Отправить" })).toBeDisabled();
});

it("marks pinned messages and preserves the draft and cursor while scrolled up during refresh", async () => {
  const first = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa40";
  const newest = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa41";
  state.messages = [message({ uuid: first, body: "первое" })];
  clientApi.post.mockResolvedValue(null);
  let onInterval: (() => void) | undefined;
  const realSetInterval = window.setInterval.bind(window);
  const interval = vi.spyOn(window, "setInterval").mockImplementation((handler, timeout, ...args) => {
    if (timeout === INBOX_REFRESH_MS && typeof handler === "function") {
      onInterval = () => { handler(); };
      return 1 as unknown as ReturnType<typeof setInterval>;
    }
    return realSetInterval(handler, timeout, ...args);
  });
  try {
    await openChat(true);
    fireEvent.change(await screen.findByLabelText("Ответ в Telegram"), { target: { value: "черновик обновления" } });
    await screen.findByText("первое");
    expect(screen.getByTestId("newest")).toHaveTextContent(first);
    expect(clientApi.post.mock.calls.map(([path, body]) => [path, body])).toEqual([
      [`/contacts/${CONTACT}/read`, { through_message_uuid: first }],
    ]);
    const scroller = document.querySelector("[data-inbox-scroll='chat']");
    if (!(scroller instanceof HTMLElement)) throw new Error("Missing chat scroll");
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 800 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 200 });
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    expect(screen.getByTestId("pinned")).toHaveTextContent("no");
    state.messages = [
      message({ uuid: first, body: "первое" }),
      message({ uuid: newest, occurred_at: "2026-11-28T09:10:00.000Z", body: "свежее" }),
    ];
    await act(async () => {
      onInterval?.();
      await Promise.resolve();
    });
    expect(await screen.findByText("свежее")).toBeInTheDocument();
    expect(screen.getByTestId("newest")).toHaveTextContent(newest);
    expect(screen.getByTestId("pinned")).toHaveTextContent("no");
    expect(scroller.scrollTop).toBe(0);
    expect(screen.getByTestId("draft")).toHaveTextContent("черновик обновления");
    expect(screen.getByTestId("contact")).toHaveTextContent(CONTACT);
    expect(binaryApi.apiUpload).not.toHaveBeenCalled();
    expect(clientApi.post).toHaveBeenCalledTimes(1);
    scroller.scrollTop = 600;
    fireEvent.scroll(scroller);
    expect(clientApi.post.mock.calls.map(([path, body]) => [path, body])).toEqual([
      [`/contacts/${CONTACT}/read`, { through_message_uuid: first }],
      [`/contacts/${CONTACT}/read`, { through_message_uuid: newest }],
    ]);
    await act(async () => { onInterval?.(); });
    expect(clientApi.post).toHaveBeenCalledTimes(2);
    const later = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa42";
    state.messages = [...state.messages, message({
      uuid: later, occurred_at: "2026-11-28T09:20:00.000Z", body: "ещё одно",
    })];
    await act(async () => { onInterval?.(); });
    expect(await screen.findByText("ещё одно")).toBeInTheDocument();
    await waitFor(() => expect(clientApi.post).toHaveBeenCalledTimes(3));
    expect(clientApi.post.mock.calls.at(-1)?.slice(0, 2)).toEqual([
      `/contacts/${CONTACT}/read`, { through_message_uuid: later },
    ]);
    expect(screen.getByLabelText("Ответ в Telegram")).toHaveValue("черновик обновления");
    expect(binaryApi.apiUpload).not.toHaveBeenCalled();
  } finally {
    interval.mockRestore();
  }
});

const NEXT_CONTACT = "22222222-2222-4222-8222-222222222222";
const SHORT_CONTACT = "66666666-6666-4666-8666-666666666666";
const NEXT_LATEST = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa61";
const SHORT_LATEST = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa70";

function installChatScrollbox(box: { scrollHeight: number; clientHeight: number }) {
  const elementProto = Element.prototype;
  const scrollHeightDesc = Object.getOwnPropertyDescriptor(elementProto, "scrollHeight");
  const clientHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  if (!scrollHeightDesc?.get) throw new Error("Missing scrollHeight descriptor");
  const isChat = (node: Element) => node instanceof HTMLElement && node.dataset.inboxScroll === "chat";
  Object.defineProperty(elementProto, "scrollHeight", {
    configurable: true,
    get() {
      if (isChat(this)) return box.scrollHeight;
      return scrollHeightDesc.get!.call(this);
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get() {
      if (isChat(this)) return box.clientHeight;
      return clientHeightDesc?.get ? clientHeightDesc.get.call(this) : 0;
    },
  });
  return {
    restore() {
      Object.defineProperty(elementProto, "scrollHeight", scrollHeightDesc);
      if (clientHeightDesc) Object.defineProperty(HTMLElement.prototype, "clientHeight", clientHeightDesc);
      else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
    },
  };
}

function renderContactSwitch() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Frame() {
    const inbox = useInbox();
    return (
      <>
        <div className="flex h-96 min-h-0 flex-col">
          {inbox.contactId ? <ChatPanel key={inbox.contactId} /> : <h2>Выберите переписку</h2>}
        </div>
        <span data-testid="pinned">{inbox.pinnedToLatest ? "yes" : "no"}</span>
        <span data-testid="newest">{inbox.newestVisibleMessageId ?? ""}</span>
        <span data-testid="contact">{inbox.contactId ?? ""}</span>
        <button type="button" onClick={() => inbox.setContactId(CONTACT)}>Первая</button>
        <button type="button" onClick={() => inbox.setContactId(NEXT_CONTACT)}>Вторая</button>
        <button type="button" onClick={() => inbox.setContactId(SHORT_CONTACT)}>Короткая</button>
      </>
    );
  }
  return render(
    <QueryClientProvider client={client}>
      <InboxProvider>
        <Frame />
      </InboxProvider>
    </QueryClientProvider>,
  );
}

function chatScroller(): HTMLElement {
  const scroller = document.querySelector("[data-inbox-scroll='chat']");
  if (!(scroller instanceof HTMLElement)) throw new Error("Missing chat scroll");
  return scroller;
}

function stubContactPages(pages: Record<string, { messages: Record<string, unknown>[]; has_earlier: boolean }>) {
  clientApi.get.mockImplementation((url: string) => {
    if (url.includes("/messages/page")) {
      const id = /\/contacts\/([^/]+)\/messages\/page/.exec(url)?.[1] ?? "";
      return Promise.resolve(pages[id] ?? { messages: [], has_earlier: false });
    }
    if (url.startsWith("/clinic-bot")) {
      return Promise.resolve({ status: "connected", last_error: null, webhook_secret: "whsec-hidden" });
    }
    if (url.startsWith("/patients")) return Promise.resolve([]);
    const contact = /^\/contacts\/([^/]+)$/.exec(url);
    if (contact?.[1]) return Promise.resolve({ uuid: contact[1], client_uuid: CLIENT, local_name: "Анна" });
    return Promise.resolve(null);
  });
}

const switchPages = () => ({
  [CONTACT]: {
    messages: [
      message({ uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa50", occurred_at: "2026-11-28T09:00:00.000Z", body: "раннее A" }),
      message({ uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa51", occurred_at: "2026-11-28T09:05:00.000Z", body: "конец A" }),
    ],
    has_earlier: false,
  },
  [NEXT_CONTACT]: {
    messages: [
      message({ uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa60", occurred_at: "2026-11-28T10:00:00.000Z", body: "старое следующей" }),
      message({ uuid: NEXT_LATEST, occurred_at: "2026-11-28T10:05:00.000Z", body: "свежее следующей" }),
    ],
    has_earlier: false,
  },
  [SHORT_CONTACT]: {
    messages: [
      message({ uuid: SHORT_LATEST, occurred_at: "2026-11-28T11:00:00.000Z", body: "короткое" }),
    ],
    has_earlier: false,
  },
});

async function openScrolledUpThread(box: { scrollHeight: number; clientHeight: number }) {
  box.scrollHeight = 800;
  box.clientHeight = 200;
  renderContactSwitch();
  fireEvent.click(screen.getByRole("button", { name: "Первая" }));
  expect(await screen.findByText("конец A")).toBeInTheDocument();
  const first = chatScroller();
  expect(first.scrollTop).toBe(800);
  first.dataset.probe = "first";
  first.scrollTop = 0;
  fireEvent.scroll(first);
  expect(screen.getByTestId("pinned")).toHaveTextContent("no");
}

it("opens the next long thread on its latest message after the previous thread was scrolled up", async () => {
  const box = { scrollHeight: 800, clientHeight: 200 };
  const scroll = installChatScrollbox(box);
  stubContactPages(switchPages());
  try {
    await openScrolledUpThread(box);
    fireEvent.click(screen.getByRole("button", { name: "Вторая" }));
    expect(await screen.findByText("свежее следующей")).toBeInTheDocument();
    const next = chatScroller();
    expect(next.dataset.probe).not.toBe("first");
    expect(screen.getByTestId("newest").textContent).toBe(NEXT_LATEST);
    expect(screen.getByTestId("contact").textContent).toBe(NEXT_CONTACT);
    expect({
      scrollTop: next.scrollTop,
      pinned: screen.getByTestId("pinned").textContent,
    }).toEqual({
      scrollTop: next.scrollHeight,
      pinned: "yes",
    });
  } finally {
    scroll.restore();
  }
});

it("sets pinnedToLatest when a short next thread already shows its latest message", async () => {
  const box = { scrollHeight: 800, clientHeight: 200 };
  const scroll = installChatScrollbox(box);
  stubContactPages(switchPages());
  try {
    await openScrolledUpThread(box);
    box.scrollHeight = 40;
    box.clientHeight = 200;
    fireEvent.click(screen.getByRole("button", { name: "Короткая" }));
    expect(await screen.findByText("короткое")).toBeInTheDocument();
    const next = chatScroller();
    const distance = next.scrollHeight - next.scrollTop - next.clientHeight;
    expect(next.dataset.probe).not.toBe("first");
    expect(screen.getByTestId("newest").textContent).toBe(SHORT_LATEST);
    expect({
      latestInView: distance <= 8,
      pinned: screen.getByTestId("pinned").textContent,
    }).toEqual({
      latestInView: true,
      pinned: "yes",
    });
  } finally {
    scroll.restore();
  }
});
