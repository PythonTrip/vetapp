import * as React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider, useAuth } from "@/features/authentication/auth-provider";
import { api } from "@/shared/api/client";
import { Composer } from "@/features/inbox/components/composer";
import { inboxDraftFor, InboxProvider, setInboxDraft } from "@/features/inbox/inbox-context";

const sendMessage = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/features/inbox/api", () => ({ inboxApi: { sendMessage } }));
const profile = { user_id: "a", email: "a@example.com", organization: { org_id: "org-a", org_role: "member" } };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function State() { const { status } = useAuth(); return <span data-testid="status">{status}</span>; }
function mount(client = new QueryClient()) {
  render(<React.StrictMode><QueryClientProvider client={client}><AuthProvider><State /></AuthProvider></QueryClientProvider></React.StrictMode>);
  return client;
}
describe("BFF session provider", () => {
  beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
  afterEach(() => vi.unstubAllGlobals());
  it("bootstraps once with a same-origin cookie and no browser tokens", async () => {
    vi.mocked(fetch).mockResolvedValue(json(200, profile));
    mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("authenticated"));
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("/api/auth-service/me");
    expect(init?.credentials).toBe("same-origin");
    expect(new Headers(init?.headers).has("Authorization")).toBe(false);
  });
  it("treats BFF 401 as terminal and clears cached clinical data", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json(200, profile));
    const client = mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("authenticated"));
    client.setQueryData(["patients"], ["private"]);
    vi.mocked(fetch).mockResolvedValue(json(401, { detail: "expired" }));
    await act(async () => { await expect(api.get("/patients")).rejects.toThrow("expired"); });
    expect(screen.getByTestId("status")).toHaveTextContent("unauthenticated");
    expect(client.getQueryData(["patients"])).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("does not authenticate an expired cookie", async () => {
    vi.mocked(fetch).mockResolvedValue(json(401, { detail: "expired" }));
    mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("unauthenticated"));
  });
});

describe("inbox drafts follow the staff session", () => {
  const contact = "11111111-1111-4111-8111-111111111111";
  const staffB = { ...profile, user_id: "b" };
  const otherClinic = { ...profile, organization: { org_id: "org-b", org_role: "member" } };
  const draft = { text: "черновик сотрудника А", file: null, preparedFiles: [] };
  let current: unknown = profile;

  beforeEach(() => {
    current = profile;
    sendMessage.mockReset();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/auth/logout") ? json(200, {}) : json(200, current)));
  });
  afterEach(() => vi.unstubAllGlobals());

  type Messages = React.ComponentProps<typeof Composer>["messages"];
  function Chat({ open, messages }: { open: boolean; messages: Messages }) {
    const { status, logout } = useAuth();
    if (status !== "authenticated") return <span data-testid="status">{status}</span>;
    return (
      <InboxProvider>
        <button type="button" onClick={() => void logout()}>Выйти</button>
        {open && <Composer contactId={contact} canWrite messages={messages}
          bot={{ connected: true } as React.ComponentProps<typeof Composer>["bot"]} />}
      </InboxProvider>
    );
  }
  function mountChat() {
    const client = new QueryClient();
    const tree = (open: boolean, messages: Messages = []) => (
      <QueryClientProvider client={client}><AuthProvider><Chat open={open} messages={messages} /></AuthProvider></QueryClientProvider>
    );
    const view = render(tree(true));
    return (open: boolean, messages?: Messages) => view.rerender(tree(open, messages));
  }
  const reply = () => screen.findByRole("textbox", { name: "Ответ в Telegram" });
  async function focusAs(next: unknown) {
    current = next;
    const calls = vi.mocked(fetch).mock.calls.length;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(calls));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }

  it("keeps the draft when the chat is reopened and the same profile is rechecked", async () => {
    const show = mountChat();
    fireEvent.change(await reply(), { target: { value: draft.text } });
    show(false);
    await focusAs(profile);
    show(true);
    expect(await reply()).toHaveValue(draft.text);
  });

  it.each([["another staff member", staffB], ["another clinic", otherClinic]])(
    "hides the draft from %s after a focus check", async (_label, next) => {
      mountChat();
      fireEvent.change(await reply(), { target: { value: draft.text } });
      await focusAs(next);
      expect(await reply()).toHaveValue("");
      expect(inboxDraftFor(contact)).toBeUndefined();
    });

  it("clears drafts on logout", async () => {
    mountChat();
    await reply();
    act(() => setInboxDraft(contact, draft));
    fireEvent.click(screen.getByRole("button", { name: "Выйти" }));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("unauthenticated"));
    expect(inboxDraftFor(contact)).toBeUndefined();
  });

  it.each([["success", true], ["failure", false]])(
    "ignores a late send %s from the previous session", async (_label, succeeds) => {
      let finish: () => void = () => undefined;
      sendMessage.mockImplementationOnce(() => new Promise((resolve, reject) => {
        finish = () => succeeds ? resolve({ uuid: "m1" }) : reject(new Error("late"));
      }));
      mountChat();
      fireEvent.change(await reply(), { target: { value: draft.text } });
      fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
      await focusAs(staffB);
      fireEvent.change(await reply(), { target: { value: "черновик сотрудника Б" } });
      await act(async () => { finish(); });
      expect(await reply()).toHaveValue("черновик сотрудника Б");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

  it("keeps a file added during a send after the reply is delivered", async () => {
    const added = { name: "Осмотр", contentType: "image/jpeg", source: "gallery" as const, id: "photo" };
    const replyTo = { id: "q1", label: "Анна", preview: "вопрос" };
    let finish: () => void = () => undefined;
    sendMessage.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ uuid: "m1" }); }));
    const show = mountChat();
    await reply();
    act(() => setInboxDraft(contact, { ...draft, replyTo }));
    fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
    act(() => setInboxDraft(contact, { ...draft, replyTo, preparedFiles: [added] }));
    await act(async () => { finish(); });
    expect(inboxDraftFor(contact)).toMatchObject({ pendingReplyIds: ["m1"], preparedFiles: [{ ...added, afterSend: true }] });
    show(true, [{ uuid: "m1", delivery_status: "sent" } as Messages[number]]);
    await waitFor(() => expect(inboxDraftFor(contact)?.pendingReplyIds).toBeUndefined());
    expect(inboxDraftFor(contact)?.text).toBe("");
    expect(inboxDraftFor(contact)?.preparedFiles).toEqual([added]);
  });
});
