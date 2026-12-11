import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { EncounterMessages } from "@/app/_components/encounter-messages";
import { clearPendingSendKeys } from "@/features/inbox/components/composer";
import { clearInboxDrafts, INBOX_REFRESH_MS, inboxMessagesQueryKey, setInboxDraft } from "@/features/inbox/inbox-context";

const PATIENT = "44444444-4444-4444-8444-444444444444";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const CONTACT = "11111111-1111-4111-8111-111111111111";
const CONVERSATION = "22222222-2222-4222-8222-222222222222";
const ENCOUNTER = "66666666-6666-4666-8666-666666666666";
const TAGGED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const OTHER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const LINKED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
const ARCHIVED_CONTACT = "99999999-9999-4999-8999-999999999999";

const navigation = vi.hoisted(() => ({ params: new URLSearchParams() }));
const auth = vi.hoisted(() => ({ role: "member" as string }));
const state = vi.hoisted(() => ({
  messages: [] as Record<string, unknown>[],
  linked: [] as Record<string, unknown>[],
  linkMap: {} as Record<string, string[]>,
  encounters: [] as { uuid: string; occurred_at: string; specialty: string }[],
  botStatus: "connected",
}));
const clientApi = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn() }));
const binaryApi = vi.hoisted(() => ({ apiUpload: vi.fn(), apiBlob: vi.fn(), apiRequest: vi.fn() }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => navigation.params,
  usePathname: () => "/encounter",
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
    <a href={href} {...props}>{children}</a>,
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
  return {
    api: clientApi,
    apiUpload: binaryApi.apiUpload,
    apiBlob: binaryApi.apiBlob,
    apiRequest: binaryApi.apiRequest,
    ApiError,
    ApiConnectionError: class ApiConnectionError extends Error {},
  };
});

function message(partial: Record<string, unknown>): Record<string, unknown> {
  return {
    uuid: TAGGED,
    conversation_uuid: CONVERSATION,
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
    gallery_eligible: false,
    gallery_source: null,
    linked_encounter_count: 0,
    created_at: "2026-11-28T09:00:00.000Z",
    ...partial,
  };
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <EncounterMessages encounterId={ENCOUNTER} patientId={PATIENT} />
    </QueryClientProvider>,
  );
  return client;
}

async function openPanel() {
  const client = renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Переписка" }));
  expect(screen.getByRole("button", { name: "Переписка" })).toHaveAttribute("aria-expanded", "true");
  return client;
}

beforeEach(() => {
  clearInboxDrafts();
  clearPendingSendKeys();
  navigation.params = new URLSearchParams();
  auth.role = "member";
  state.messages = [
    message({ uuid: TAGGED, body: "зуд у Рекса", patient_uuid: PATIENT, patient_current: true }),
    message({ uuid: OTHER, body: "про другого", occurred_at: "2026-11-28T10:00:00.000Z" }),
  ];
  state.linked = [{
    uuid: LINKED,
    contact_uuid: ARCHIVED_CONTACT,
    body: "архивный снимок",
    has_attachment: true,
    attachment_kind: "image",
    occurred_at: "2026-11-27T08:00:00.000Z",
  }];
  state.linkMap = {};
  state.encounters = [{ uuid: ENCOUNTER, occurred_at: "2026-11-28T12:00:00.000Z", specialty: "general" }];
  state.botStatus = "connected";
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
    if (url === "/reply-templates") return Promise.resolve([]);
    if (url.startsWith("/clinic-bot")) return Promise.resolve({ status: state.botStatus, last_error: null });
    if (url.startsWith("/encounter-message-links")) return Promise.resolve(state.linkMap);
    if (url.includes("/message-links")) return Promise.resolve(state.linked);
    if (url.includes("/conversations")) return Promise.resolve([{
      contact_uuid: CONTACT,
      conversation_uuid: CONVERSATION,
      local_name: "Анна",
      has_current_patient_tag: true,
    }]);
    if (url.endsWith("/encounters")) return Promise.resolve(state.encounters);
    if (url.startsWith("/patients?")) return Promise.resolve([{ uuid: PATIENT, name: "Рекс" }]);
    if (url === `/patients/${PATIENT}`) return Promise.resolve({ uuid: PATIENT, client_uuid: CLIENT, name: "Рекс" });
    return Promise.resolve([]);
  });
  binaryApi.apiRequest.mockImplementation((url: string) => {
    if (url === `/contacts/${CONTACT}/messages`) return Promise.resolve(state.messages);
    return Promise.resolve([]);
  });
  clientApi.post.mockResolvedValue([]);
  clientApi.put.mockResolvedValue(null);
  clientApi.patch.mockResolvedValue(null);
  binaryApi.apiUpload.mockResolvedValue({ uuid: "sent" });
});

it("starts on the patient tag and returns to it after the client conversation", async () => {
  await openPanel();
  expect(await screen.findByText("зуд у Рекса")).toBeInTheDocument();
  expect(screen.queryByText("про другого")).not.toBeInTheDocument();
  const widen = screen.getByRole("button", { name: "Вся переписка клиента" });
  expect(widen).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(widen);
  expect(await screen.findByText("про другого")).toBeInTheDocument();
  expect(screen.getByText("зуд у Рекса")).toBeInTheDocument();
  expect(widen).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(widen);
  expect(widen).toHaveAttribute("aria-pressed", "false");
  expect(screen.queryByText("про другого")).not.toBeInTheDocument();
  expect(screen.getByText("зуд у Рекса")).toBeInTheDocument();
  expect(clientApi.get.mock.calls.some(([url]) => String(url).includes("/messages/page"))).toBe(false);
  expect(binaryApi.apiRequest).toHaveBeenCalledWith(
    `/contacts/${CONTACT}/messages`,
    expect.anything(),
    "Не удалось загрузить переписку",
  );
});

it("lists linked files outside the live filter and links back to the inbox", async () => {
  await openPanel();
  const link = await screen.findByRole("link", { name: /архивный снимок/ });
  expect(link).toHaveAttribute("href", `/messages?contact=${ARCHIVED_CONTACT}&message=${LINKED}`);
  expect(link).toHaveTextContent("Изображение");
  expect(screen.queryByText("про другого")).not.toBeInTheDocument();
});

it("saves to the gallery and links the current encounter without writing the clinical note", async () => {
  state.messages = [message({
    uuid: TAGGED,
    body: "фото осмотра",
    patient_uuid: PATIENT,
    patient_current: true,
    gallery_eligible: true,
  })];
  clientApi.post.mockImplementation((url: string) => {
    expect(url).toBe(`/patients/${PATIENT}/attachments/from-messages`);
    state.messages = state.messages.map((item) => item.uuid === TAGGED
      ? { ...item, gallery_source: { attachment_uuid: TAGGED, patient_uuid: PATIENT } }
      : item);
    return Promise.resolve([{
      uuid: TAGGED,
      patient_uuid: PATIENT,
      message_source: { message_uuid: TAGGED },
    }]);
  });
  clientApi.put.mockImplementation((url: string, body: { message_ids: string[]; encounter_ids: string[] }) => {
    expect(url).toBe("/encounter-message-links");
    state.linked = body.message_ids.map((id) => ({
      uuid: id,
      contact_uuid: CONTACT,
      body: "фото осмотра",
      has_attachment: true,
      attachment_kind: "image",
      occurred_at: "2026-11-28T09:00:00.000Z",
    }));
    return Promise.resolve(null);
  });
  await openPanel();
  const article = (await screen.findByText("фото осмотра")).closest("article");
  if (!(article instanceof HTMLElement)) throw new Error("Missing message");
  fireEvent.click(within(article).getByRole("button", { name: "Действия с сообщением" }));
  fireEvent.click(screen.getByRole("button", { name: "Добавить в галерею" }));
  const gallery = await screen.findByRole("dialog", { name: "Добавить в галерею" });
  await waitFor(() => expect(within(gallery).getByLabelText("Приём")).toHaveValue(ENCOUNTER));
  fireEvent.click(within(gallery).getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(clientApi.post).toHaveBeenCalledWith(
    `/patients/${PATIENT}/attachments/from-messages`,
    expect.objectContaining({ message_ids: [TAGGED], encounter_uuid: ENCOUNTER }),
    expect.any(String),
  ));
  expect(await screen.findByRole("link", { name: "В галерее" })).toHaveAttribute(
    "href",
    `/patients/${PATIENT}?tab=gallery&attachment=${TAGGED}`,
  );
  fireEvent.click(within(article).getByRole("button", { name: "Действия с сообщением" }));
  fireEvent.click(screen.getByRole("button", { name: "Связать с приёмом" }));
  const linker = await screen.findByRole("dialog", { name: "Связать с приёмом" });
  expect(await within(linker).findByRole("checkbox")).toBeChecked();
  fireEvent.click(within(linker).getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(clientApi.put).toHaveBeenCalledWith("/encounter-message-links", {
    message_ids: [TAGGED],
    encounter_ids: [ENCOUNTER],
  }, expect.any(String)));
  expect(await screen.findByRole("link", { name: /фото осмотра/ })).toHaveAttribute(
    "href",
    `/messages?contact=${CONTACT}&message=${TAGGED}`,
  );
  expect(clientApi.patch).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Подготовить жалобу" })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Жалоба")).not.toBeInTheDocument();
});

it("queues a reply and then blocks send when the bot is disconnected", async () => {
  const queued = message({
    uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4",
    direction: "outbound",
    origin: "telegram",
    body: "ответ владельцу",
    delivery_status: "queued",
    occurred_at: new Date().toISOString(),
  });
  binaryApi.apiUpload.mockImplementation(async () => {
    state.messages = [...state.messages, queued];
    return queued;
  });
  await openPanel();
  await screen.findByText("зуд у Рекса");
  fireEvent.change(screen.getByLabelText("Ответ в Telegram"), { target: { value: "ответ владельцу" } });
  fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
  await waitFor(() => expect(binaryApi.apiUpload).toHaveBeenCalledWith(
    `/contacts/${CONTACT}/messages`,
    expect.any(FormData),
    "Не удалось отправить сообщение",
    true,
    expect.objectContaining({ "Idempotency-Key": expect.any(String) }),
  ));
  expect(await screen.findByText("Ожидает отправки")).toBeInTheDocument();
  expect(clientApi.post).not.toHaveBeenCalled();
  state.botStatus = "disconnected";
  fireEvent.click(screen.getByRole("button", { name: "Переписка" }));
  fireEvent.click(screen.getByRole("button", { name: "Переписка" }));
  expect(await screen.findByText("Бот отключён")).toBeInTheDocument();
  expect(screen.getByText("Отправка сообщений недоступна")).toBeInTheDocument();
  expect(screen.getByLabelText("Ответ в Telegram")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Отправить" })).toBeDisabled();
});

it("keeps a concurrent untagged reply outside the patient feed after sending", async () => {
  const ownReply = message({ uuid: "own-reply", direction: "outbound", body: "Ответ из приёма" });
  const otherReply = message({ uuid: "other-reply", direction: "outbound", body: "Ответ из другого окна" });
  binaryApi.apiUpload.mockImplementation(async () => {
    state.messages = [...state.messages, ownReply, otherReply];
    return ownReply;
  });
  await openPanel();
  await screen.findByText("зуд у Рекса");
  fireEvent.change(screen.getByLabelText("Ответ в Telegram"), { target: { value: ownReply.body } });
  fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
  expect(await screen.findByText("Ответ из приёма")).toBeInTheDocument();
  expect(screen.queryByText("Ответ из другого окна")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Вся переписка клиента" }));
  expect(await screen.findByText("Ответ из другого окна")).toBeInTheDocument();
});

it.each(["failed", "sent"])("tracks a quoted reply from the encounter until delivery is %s", async (status) => {
  const reply = message({ uuid: "reply", direction: "outbound", delivery_status: "queued" });
  const quote = { id: TAGGED, label: "Анна", preview: "зуд у Рекса" };
  setInboxDraft(CONTACT, { text: "Ответ из приёма", file: null, preparedFiles: [], replyTo: quote });
  binaryApi.apiUpload.mockImplementation(async () => {
    state.messages = [...state.messages, reply];
    return reply;
  });
  const client = await openPanel();
  const input = await screen.findByLabelText("Ответ в Telegram");
  fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
  expect(await screen.findByText("Ответ ожидает доставки")).toBeInTheDocument();
  expect(input).toHaveValue("Ответ из приёма");
  expect(input).toBeDisabled();
  expect((binaryApi.apiUpload.mock.calls[0]?.[1] as FormData).get("reply_to_message_uuid")).toBe(TAGGED);

  state.messages = state.messages.map((item) => item.uuid === reply.uuid ? { ...item, delivery_status: status } : item);
  await act(() => client.invalidateQueries({ queryKey: inboxMessagesQueryKey(CONTACT) }));
  if (status === "failed") {
    fireEvent.click(await screen.findByRole("button", { name: "Вернуться к черновику" }));
    expect(input).toHaveValue("Ответ из приёма");
    expect(screen.getByRole("button", { name: "Убрать цитату" })).toBeEnabled();
  } else {
    await waitFor(() => expect(input).toHaveValue(""));
    expect(screen.queryByRole("button", { name: "Убрать цитату" })).not.toBeInTheDocument();
  }
  expect(input).toBeEnabled();
});

it("shows the feed and linked messages to a viewer without write controls", async () => {
  auth.role = "viewer";
  state.messages = [message({
    uuid: TAGGED,
    body: "только чтение",
    patient_uuid: PATIENT,
    patient_current: true,
    direction: "outbound",
    origin: "telegram",
    delivery_status: "failed",
    gallery_eligible: true,
  })];
  await openPanel();
  expect(await screen.findByText("только чтение")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /архивный снимок/ })).toBeInTheDocument();
  expect(screen.queryByLabelText("Ответ в Telegram")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Добавить в галерею" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Связать с приёмом" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Подготовить жалобу" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Повторить отправку" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Метка пациента" })).not.toBeInTheDocument();
});

it("refetches the feed on the inbox interval", async () => {
  const handlers: Array<() => void> = [];
  const realSetInterval = window.setInterval.bind(window);
  const interval = vi.spyOn(window, "setInterval").mockImplementation((handler, timeout, ...args) => {
    if (timeout === INBOX_REFRESH_MS && typeof handler === "function") {
      handlers.push(() => { handler(); });
      return handlers.length as unknown as ReturnType<typeof setInterval>;
    }
    return realSetInterval(handler, timeout, ...args);
  });
  try {
    await openPanel();
    await screen.findByText("зуд у Рекса");
    const calls = () => binaryApi.apiRequest.mock.calls.filter(([url]) => url === `/contacts/${CONTACT}/messages`).length;
    const before = calls();
    expect(before).toBeGreaterThan(0);
    expect(handlers.length).toBeGreaterThan(0);
    for (const handler of handlers) handler();
    await waitFor(() => expect(calls()).toBeGreaterThan(before));
  } finally {
    interval.mockRestore();
  }
});
