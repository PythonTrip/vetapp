import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppShell } from "@/app/_components/app-shell";
import type { InboxConversation } from "@/features/inbox/api";
import { ApiError, api } from "@/shared/api/client";
import {
  clearInboxDrafts,
  INBOX_REFRESH_MS,
  InboxProvider,
  useInbox,
} from "@/features/inbox/inbox-context";
import { InboxWorkspace, InboxWorkspaceLayout } from "@/features/inbox/workspace";

const CONTACT = "11111111-1111-4111-8111-111111111111";
const FOREIGN = "22222222-2222-4222-8222-222222222222";
const CONVERSATION = {
  contact_uuid: CONTACT,
  conversation_uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  local_name: "Контакт",
  profile_name: null,
  username: null,
  client_uuid: null,
  client_name: null,
  patient_names: [],
  latest_at: null,
  preview: null,
  unread: false,
} satisfies InboxConversation;

const navigation = vi.hoisted(() => ({ params: new URLSearchParams(), pathname: "/messages" }));
const clientApi = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
const binaryApi = vi.hoisted(() => ({ apiUpload: vi.fn(), apiBlob: vi.fn(), apiRequest: vi.fn() }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => navigation.params,
  usePathname: () => navigation.pathname,
}));
vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
    <a href={href} {...props}>{children}</a>,
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "light", setTheme: vi.fn() }),
}));
vi.mock("@/features/authentication/auth-provider", () => ({
  useAuth: () => ({ user: { organization: { name: "Клиника" } } }),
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

function installInboxGets(conversations: InboxConversation[] = [], contactError?: ApiError) {
  clientApi.get.mockImplementation((url: string) => {
    if (url === "/inbox/conversations") return Promise.resolve(conversations);
    if (url.includes("/messages/page")) return Promise.resolve({ messages: [], has_earlier: false });
    if (url.startsWith("/clinic-bot")) return Promise.resolve({ status: "connected" });
    if (url.startsWith("/patients")) return Promise.resolve([]);
    if (url.includes("/link-events")) return Promise.resolve([]);
    const contact = /^\/contacts\/([^/]+)$/.exec(url);
    if (contact?.[1]) {
      if (contactError) return Promise.reject(contactError);
      return Promise.resolve({ uuid: contact[1], client_uuid: null, local_name: "Контакт" });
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

function slot(name: string): HTMLElement {
  const element = document.querySelector(`[data-inbox-slot="${name}"]`);
  if (!(element instanceof HTMLElement)) throw new Error(`Missing inbox slot ${name}`);
  return element;
}

function renderWorkspace() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <InboxWorkspace />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  clearInboxDrafts();
  navigation.params = new URLSearchParams();
  navigation.pathname = "/messages";
  clientApi.get.mockReset();
  clientApi.post.mockReset();
  clientApi.patch.mockReset();
  binaryApi.apiUpload.mockReset();
  binaryApi.apiBlob.mockReset();
  binaryApi.apiRequest.mockReset();
  installInboxGets();
  setNarrow(false);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("renders the workspace inside the current shell", async () => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AppShell>
        <InboxWorkspace />
      </AppShell>
    </QueryClientProvider>,
  );
  const workspace = document.querySelector("[data-inbox-workspace]");
  expect(workspace).not.toBeNull();
  expect(workspace?.className).toContain("flex");
  expect(workspace?.className).toContain("min-h-0");
  expect(workspace?.className).toContain("flex-1");
  expect(workspace?.className).toContain("flex-col");
  expect(workspace?.className).toContain("overflow-hidden");
  expect(workspace?.className).toContain("@container/inbox");
  const main = workspace?.closest("main");
  expect(main?.className).toContain("has-[[data-inbox-workspace]]:overflow-hidden");
  expect(slot("list")).toBeInTheDocument();
  expect(slot("chat")).toBeInTheDocument();
  expect(slot("context")).toBeInTheDocument();
  expect(document.querySelector("[data-inbox-slot-body='context']")).toBeEmptyDOMElement();
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Переключить тему" }).length).toBeGreaterThan(0));
});

it("explains how an empty Inbox gets its first conversation without asking for a selection", async () => {
  renderWorkspace();
  expect(screen.queryByRole("heading", { name: "Выберите переписку" })).not.toBeInTheDocument();
  expect(await screen.findByText("Переписка появится после первого сообщения боту клиники.")).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Выберите переписку" })).not.toBeInTheDocument();
});

it("prompts for a selection when conversations exist, even when the search has no matches", async () => {
  installInboxGets([CONVERSATION]);
  renderWorkspace();
  expect(await screen.findByRole("heading", { name: "Выберите переписку" })).toBeInTheDocument();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "нет совпадений" } });
  expect(screen.getByText("Диалоги не найдены")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Выберите переписку" })).toBeInTheDocument();
});

it("leaves an unknown or foreign contact unselected and does not create one", async () => {
  installInboxGets([CONVERSATION]);
  navigation.params = new URLSearchParams("contact=not-a-contact");
  const first = renderWorkspace();
  expect(await screen.findByRole("heading", { name: "Выберите переписку" })).toBeInTheDocument();
  expect(api.get.mock.calls.some((call) => String(call[0]).startsWith("/contacts/"))).toBe(false);
  expect(api.post).not.toHaveBeenCalled();
  first.unmount();

  navigation.params = new URLSearchParams(`contact=${FOREIGN}`);
  installInboxGets([CONVERSATION], new ApiError("Запись не найдена", 404));
  renderWorkspace();
  await waitFor(() => expect(api.get).toHaveBeenCalledWith(`/contacts/${FOREIGN}`, "Запись не найдена"));
  expect(api.post).not.toHaveBeenCalled();
  expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-contact-id", "");
  expect(await screen.findByRole("heading", { name: "Выберите переписку" })).toBeInTheDocument();
});

it("selects a clinic contact and opens the chat panel below the shell breakpoint", async () => {
  setNarrow(true);
  navigation.params = new URLSearchParams(`contact=${CONTACT}`);
  renderWorkspace();
  await waitFor(() => expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-inbox-panel", "chat"));
  expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-contact-id", CONTACT);
  expect(screen.queryByRole("heading", { name: "Выберите переписку" })).not.toBeInTheDocument();
  expect(api.post).not.toHaveBeenCalled();

  const contextButton = within(slot("chat")).getByRole("button", { name: "Показать или скрыть контекст клиента" });
  fireEvent.click(contextButton);
  expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-inbox-panel", "context");
  const closeButton = within(slot("context")).getByRole("button", { name: "Закрыть" });
  expect(closeButton).toHaveFocus();
  fireEvent.click(closeButton);
  expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-inbox-panel", "chat");
  expect(contextButton).toHaveFocus();
  fireEvent.click(within(slot("chat")).getByRole("button", { name: "К списку" }));
  expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-inbox-panel", "list");
  expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-contact-id", CONTACT);
});

it("starts the context closed when the measured workspace is under 960px", () => {
  const original = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = () => ({
    width: 800, height: 640, top: 0, left: 0, right: 800, bottom: 640, x: 0, y: 0, toJSON() { return {}; },
  });
  try {
    renderWorkspace();
    expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-context-open", "false");
    expect(slot("list")).toBeInTheDocument();
    expect(slot("chat")).toBeInTheDocument();
  } finally {
    HTMLElement.prototype.getBoundingClientRect = original;
  }
});

it("keeps the list panel on a wide shell and hides context without removing list or chat", async () => {
  navigation.params = new URLSearchParams(`contact=${CONTACT}`);
  renderWorkspace();
  await waitFor(() => expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-contact-id", CONTACT));
  expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-inbox-panel", "list");
  expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-context-open", "true");

  fireEvent.click(within(slot("chat")).getByRole("button", { name: "Показать или скрыть контекст клиента" }));
  expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-context-open", "false");
  expect(slot("context")).toHaveAttribute("data-open", "false");
  expect(slot("list")).toBeInTheDocument();
  expect(slot("chat")).toBeInTheDocument();
  expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-contact-id", CONTACT);

  fireEvent.click(within(slot("context")).getByRole("button", { name: "Закрыть" }));
  expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-context-open", "false");
  fireEvent.click(within(slot("chat")).getByRole("button", { name: "Показать или скрыть контекст клиента" }));
  expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-context-open", "true");
});

it("refreshes open inbox queries without sending, clearing the draft, or moving the chat scroll", async () => {
  const file = new File(["png"], "skin.png", { type: "image/png" });
  let hidden = false;
  let onInterval: (() => void) | undefined;
  const realSetInterval = window.setInterval.bind(window);
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  vi.spyOn(window, "setInterval").mockImplementation((handler, timeout, ...args) => {
    if (timeout === INBOX_REFRESH_MS && typeof handler === "function") {
      onInterval = () => { handler(); };
      return 1 as unknown as ReturnType<typeof setInterval>;
    }
    return realSetInterval(handler, timeout, ...args);
  });

  function pageCalls() {
    return api.get.mock.calls.filter((call) => String(call[0]).includes("/messages/page")).length;
  }

  function listCalls() {
    return api.get.mock.calls.filter((call) => call[0] === "/inbox/conversations").length;
  }

  function DraftProbe() {
    const inbox = useInbox();
    const draft = inbox.drafts[CONTACT];
    return (
      <>
        <button
          type="button"
          onClick={() => {
            inbox.setContactId(CONTACT);
            inbox.setDraft(CONTACT, { text: "черновик", file });
            inbox.setPanel("chat");
          }}
        >
          Записать черновик
        </button>
        <span data-testid="draft-text">{draft?.text ?? ""}</span>
        <span data-testid="draft-file">{draft?.file === file ? file.name : ""}</span>
      </>
    );
  }

  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <InboxProvider>
        <InboxWorkspaceLayout />
        <DraftProbe />
      </InboxProvider>
    </QueryClientProvider>,
  );

  await waitFor(() => expect(listCalls()).toBe(1));
  fireEvent.click(screen.getByRole("button", { name: "Записать черновик" }));
  await waitFor(() => expect(screen.getByTestId("draft-text")).toHaveTextContent("черновик"));
  await waitFor(() => expect(pageCalls()).toBeGreaterThan(0));
  expect(screen.getByTestId("draft-file")).toHaveTextContent("skin.png");
  const scroller = document.querySelector("[data-inbox-scroll='chat']");
  if (!(scroller instanceof HTMLElement)) throw new Error("Missing chat scroll");
  scroller.scrollTop = 180;
  const pagesBeforeRefresh = pageCalls();

  await act(async () => {
    onInterval?.();
    await Promise.resolve();
  });
  await waitFor(() => expect(listCalls()).toBe(2));
  await waitFor(() => expect(pageCalls()).toBeGreaterThan(pagesBeforeRefresh));
  expect(api.post).not.toHaveBeenCalled();
  expect(binaryApi.apiUpload).not.toHaveBeenCalled();
  expect(screen.getByTestId("draft-text")).toHaveTextContent("черновик");
  expect(screen.getByTestId("draft-file")).toHaveTextContent("skin.png");
  expect(document.querySelector("[data-inbox-workspace]")).toHaveAttribute("data-contact-id", CONTACT);
  expect(scroller.scrollTop).toBe(180);

  hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  await act(async () => {
    onInterval?.();
    await Promise.resolve();
  });
  expect(listCalls()).toBe(2);

  hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  await waitFor(() => expect(listCalls()).toBe(3));
  expect(pageCalls()).toBeGreaterThan(pagesBeforeRefresh);
  expect(api.post).not.toHaveBeenCalled();
  expect(binaryApi.apiUpload).not.toHaveBeenCalled();
  expect(screen.getByTestId("draft-text")).toHaveTextContent("черновик");
  expect(scroller.scrollTop).toBe(180);
});
