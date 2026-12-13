import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AppShell } from "@/app/_components/app-shell";
import { ConversationList } from "@/features/inbox/components/conversation-list";
import { clearInboxDrafts, InboxProvider, useInbox } from "@/features/inbox/inbox-context";
import { unreadDialogLabel } from "@/features/inbox/plural";
import { ApiError } from "@/shared/api/client";

const ANNA = "11111111-1111-4111-8111-111111111111";
const BORIS = "22222222-2222-4222-8222-222222222222";
const VERA = "33333333-3333-4333-8333-333333333333";
const EVA = "44444444-4444-4444-8444-444444444444";
const CLIENT = "55555555-5555-4555-8555-555555555555";

const auth = vi.hoisted(() => ({
  user: {
    organization: { org_id: "org-1", name: "Клиника", org_role: "member" as const, status: "active" },
  },
}));
const state = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  count: 0,
  conversationsError: null as Error | null,
  countError: null as Error | null,
}));
const clientApi = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn() }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/messages",
}));
vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
    <a href={href} {...props}>{children}</a>,
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "light", setTheme: vi.fn() }),
}));
vi.mock("@/features/authentication/auth-provider", () => ({
  useAuth: () => ({ user: auth.user }),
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

function localIso(dayOffset: number, hour: number, minute: number): string {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, hour, minute).toISOString();
}

function row(partial: Record<string, unknown>) {
  return {
    contact_uuid: ANNA,
    conversation_uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    local_name: "Анна",
    profile_name: "Анна Профиль",
    username: "anna_pet",
    client_uuid: CLIENT,
    client_name: "Клиент Анны",
    patient_names: ["Барсик", "Мурка"],
    latest_at: localIso(0, 9, 5),
    preview: "есть текст",
    unread: true,
    ...partial,
  };
}

function seedRows() {
  state.rows = [
    row({}),
    row({
      contact_uuid: BORIS,
      conversation_uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
      local_name: "Борис",
      profile_name: "Борис Тг",
      username: "boris",
      client_uuid: null,
      client_name: null,
      patient_names: [],
      latest_at: localIso(-1, 15, 0),
      preview: "Изображение",
      unread: false,
    }),
    row({
      contact_uuid: VERA,
      conversation_uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
      local_name: "Вера",
      profile_name: null,
      username: null,
      client_uuid: null,
      client_name: null,
      patient_names: [],
      latest_at: localIso(-3, 8, 0),
      preview: "привет из чата",
      unread: true,
    }),
    row({
      contact_uuid: EVA,
      conversation_uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4",
      local_name: "Ева",
      profile_name: null,
      username: null,
      client_uuid: null,
      client_name: null,
      patient_names: [],
      latest_at: null,
      preview: null,
      unread: false,
    }),
  ];
  state.count = 5;
}

function installGets() {
  clientApi.get.mockImplementation((url: string) => {
    if (url === "/clinic-bot") return Promise.resolve({ status: "connected" });
    if (url === "/inbox/staff") return Promise.resolve([{ user_id: "doctor", label: "Доктор" }]);
    if (url === "/inbox/conversations") {
      if (state.conversationsError) return Promise.reject(state.conversationsError);
      return Promise.resolve(state.rows);
    }
    if (url === "/inbox/unread-count") {
      if (state.countError) return Promise.reject(state.countError);
      return Promise.resolve({ count: state.count });
    }
    return Promise.resolve(null);
  });
}

function setNarrow(narrow: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width") ? narrow : !narrow,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }));
}

function renderList({ shell = false }: { shell?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Probe() {
    const inbox = useInbox();
    return (
      <>
        <button type="button" onClick={() => inbox.setDraft(BORIS, { text: "черновик", file: null, preparedFiles: [] })}>
          Записать черновик
        </button>
        <span data-testid="draft">{inbox.drafts[BORIS]?.text ?? ""}</span>
        <span data-testid="contact">{inbox.contactId ?? ""}</span>
        <span data-testid="panel">{inbox.panel}</span>
      </>
    );
  }
  const list = (
    <InboxProvider>
      <ConversationList />
      <Probe />
    </InboxProvider>
  );
  return render(
    <QueryClientProvider client={client}>
      {shell ? <AppShell>{list}</AppShell> : list}
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  clearInboxDrafts();
  auth.user = {
    organization: { org_id: "org-1", name: "Клиника", org_role: "member", status: "active" },
  };
  state.rows = [];
  state.count = 0;
  state.conversationsError = null;
  state.countError = null;
  clientApi.get.mockReset();
  clientApi.post.mockReset();
  installGets();
  setNarrow(false);
});

it("shows order, previews, times, unread words, and link labels", async () => {
  seedRows();
  renderList();
  const anna = await screen.findByRole("button", { name: /Анна/ });
  const boris = screen.getByRole("button", { name: /Борис/ });
  const vera = screen.getByRole("button", { name: /Вера/ });
  const eva = screen.getByRole("button", { name: /Ева/ });
  expect(anna.compareDocumentPosition(boris) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(boris.compareDocumentPosition(vera) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(anna).toHaveTextContent("есть текст");
  expect(anna).toHaveTextContent("Непрочитано");
  expect(anna).toHaveTextContent("Барсик, Мурка");
  expect(within(anna).getByText("Клиент Анны")).toBeInTheDocument();
  expect(boris).toHaveTextContent("Изображение");
  expect(boris).not.toHaveTextContent("Непрочитано");
  expect(within(boris).getByText("Не привязан")).toBeInTheDocument();
  expect(vera).toHaveTextContent("привет из чата");
  expect(eva.querySelector("time")).toBeNull();
  const today = new Date();
  today.setHours(9, 5, 0, 0);
  expect(anna.querySelector("time")).toHaveTextContent(new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(today));
  expect(boris.querySelector("time")).toHaveTextContent("Вчера");
  const older = new Date();
  older.setDate(older.getDate() - 3);
  older.setHours(8, 0, 0, 0);
  expect(vera.querySelector("time")).toHaveTextContent(new Intl.DateTimeFormat("ru-RU", {
    day: "numeric", month: "numeric", year: "numeric",
  }).format(older));
});

it("searches names but not patient names or message text, and keeps the heading", async () => {
  seedRows();
  renderList();
  expect(await screen.findByText(unreadDialogLabel(5))).toBeInTheDocument();
  const search = screen.getByRole("searchbox", { name: "Имя, клиент или Telegram" });

  fireEvent.change(search, { target: { value: "Барсик" } });
  expect(screen.getByText("Диалоги не найдены")).toBeInTheDocument();
  expect(screen.queryByText("Пока нет сообщений")).not.toBeInTheDocument();
  expect(screen.getByText(unreadDialogLabel(5))).toBeInTheDocument();

  fireEvent.change(search, { target: { value: "привет из чата" } });
  expect(screen.getByText("Диалоги не найдены")).toBeInTheDocument();

  fireEvent.change(search, { target: { value: "клиент анны" } });
  expect(screen.getByRole("button", { name: /Анна/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Борис/ })).not.toBeInTheDocument();

  fireEvent.change(search, { target: { value: "ANNA_PET" } });
  expect(screen.getByRole("button", { name: /Анна/ })).toBeInTheDocument();

  fireEvent.change(search, { target: { value: "борис тг" } });
  expect(screen.getByRole("button", { name: /Борис/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Анна/ })).not.toBeInTheDocument();
});

it("filters unread and unlinked rows without changing the clinic unread heading", async () => {
  seedRows();
  renderList();
  await screen.findByRole("button", { name: /Анна/ });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Непрочитанные" }), { button: 0 });
  expect(screen.getByRole("button", { name: /Анна/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Вера/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Борис/ })).not.toBeInTheDocument();
  expect(screen.getByText(unreadDialogLabel(5))).toBeInTheDocument();

  fireEvent.change(screen.getByRole("searchbox", { name: "Имя, клиент или Telegram" }), { target: { value: "Борис" } });
  expect(screen.getByText("Диалоги не найдены")).toBeInTheDocument();
  expect(screen.getByText(unreadDialogLabel(5))).toBeInTheDocument();

  fireEvent.change(screen.getByRole("searchbox", { name: "Имя, клиент или Telegram" }), { target: { value: "" } });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Не привязаны" }), { button: 0 });
  expect(screen.queryByRole("button", { name: /Анна/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Борис/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Ева/ })).toBeInTheDocument();
  expect(screen.getByText(unreadDialogLabel(5))).toBeInTheDocument();
});

it("uses the empty-clinic sentence only when the clinic has no conversations", async () => {
  renderList();
  expect(await screen.findByText("Пока нет сообщений")).toBeInTheDocument();
  expect(screen.getByText("Переписка появится после первого сообщения боту клиники.")).toBeInTheDocument();
  fireEvent.change(screen.getByRole("searchbox", { name: "Имя, клиент или Telegram" }), { target: { value: "Анна" } });
  expect(screen.getByText("Пока нет сообщений")).toBeInTheDocument();
  expect(screen.queryByText("Диалоги не найдены")).not.toBeInTheDocument();
});

it("shows a loading sentence until the conversations arrive", async () => {
  let release: (rows: Record<string, unknown>[]) => void = () => undefined;
  clientApi.get.mockImplementation((url: string) => {
    if (url === "/clinic-bot") return Promise.resolve({ status: "connected" });
    if (url === "/inbox/conversations") return new Promise((resolve) => { release = resolve; });
    if (url === "/inbox/unread-count") return Promise.resolve({ count: 0 });
    return Promise.resolve(null);
  });
  renderList();
  expect(await screen.findByText("Загрузка диалогов…")).toBeInTheDocument();
  expect(screen.queryByText("Пока нет сообщений")).not.toBeInTheDocument();
  seedRows();
  release(state.rows);
  expect(await screen.findByRole("button", { name: /Анна/ })).toBeInTheDocument();
});

it("shows the API error and retry", async () => {
  state.conversationsError = new ApiError("Сервис недоступен", 422);
  renderList();
  expect(await screen.findByRole("alert")).toHaveTextContent("Сервис недоступен");
  expect(screen.queryByText("Загрузка диалогов…")).not.toBeInTheDocument();
  state.conversationsError = null;
  seedRows();
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByRole("button", { name: /Анна/ })).toBeInTheDocument();
});

it("shows a retry when refreshing the conversation list fails after a successful load", async () => {
  seedRows();
  renderList();
  await screen.findByRole("button", { name: /Анна/ });

  state.conversationsError = new ApiError("Список диалогов недоступен", 422);
  fireEvent(document, new Event("visibilitychange"));

  expect(await screen.findByRole("alert")).toHaveTextContent("Список диалогов недоступен");
  state.conversationsError = null;
  state.rows = [row({ local_name: "Анна Петрова" })];
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByRole("button", { name: /Анна Петрова/ })).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("selects a conversation, keeps another draft, and opens chat below md", async () => {
  seedRows();
  const view = renderList();
  await screen.findByRole("button", { name: /Анна/ });
  fireEvent.click(screen.getByRole("button", { name: "Записать черновик" }));
  fireEvent.click(screen.getByRole("button", { name: /Анна/ }));
  expect(screen.getByTestId("contact")).toHaveTextContent(ANNA);
  expect(screen.getByTestId("panel")).toHaveTextContent("list");
  expect(screen.getByTestId("draft")).toHaveTextContent("черновик");
  expect(clientApi.post).not.toHaveBeenCalled();

  view.unmount();
  setNarrow(true);
  renderList();
  fireEvent.click(await screen.findByRole("button", { name: /Борис/ }));
  expect(screen.getByTestId("panel")).toHaveTextContent("chat");
  expect(screen.getByTestId("contact")).toHaveTextContent(BORIS);
  expect(clientApi.post).not.toHaveBeenCalled();
});

it("shares the unread count between the heading and both navigation badges", async () => {
  seedRows();
  state.count = 0;
  const hidden = renderList({ shell: true });
  expect(await screen.findByRole("heading", { name: "Сообщения" })).toBeInTheDocument();
  expect(screen.queryByText(unreadDialogLabel(0))).not.toBeInTheDocument();
  expect(screen.queryByLabelText(unreadDialogLabel(1))).not.toBeInTheDocument();
  expect(screen.queryAllByLabelText(unreadDialogLabel(0))).toHaveLength(0);
  hidden.unmount();

  for (const count of [1, 2, 5]) {
    state.count = count;
    const view = renderList({ shell: true });
    expect(await screen.findByText(unreadDialogLabel(count))).toBeInTheDocument();
    const badges = screen.getAllByLabelText(unreadDialogLabel(count));
    expect(badges).toHaveLength(2);
    for (const badge of badges) {
      expect(badge).toHaveTextContent(String(count));
      expect(badge.previousElementSibling).toHaveTextContent("Сообщения");
    }
    view.unmount();
  }
});

it("combines status and assignee filters with the existing search", async () => {
  seedRows();
  state.rows[0] = row({ status: "waiting", assignee_user_id: "doctor" });
  state.rows[1] = { ...state.rows[1], status: "waiting" };
  renderList();
  await screen.findByRole("option", { name: "Доктор" });
  fireEvent.change(screen.getByLabelText("Фильтр по статусу"), { target: { value: "waiting" } });
  expect(screen.queryByRole("button", { name: /Вера/ })).toBeNull();
  fireEvent.change(screen.getByLabelText("Фильтр по ответственному"), { target: { value: "doctor" } });
  expect(screen.getByRole("button", { name: /Анна/ })).toBeVisible();
  expect(screen.queryByRole("button", { name: /Борис/ })).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Борис" } });
  expect(screen.getByText("Диалоги не найдены")).toBeVisible();
});
