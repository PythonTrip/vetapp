import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/features/authentication/auth-provider";
import { InstanceLockScreen } from "@/features/authentication/instance-lock-screen";
import { OrganizationSettings } from "@/features/authentication/organization-settings";
import { api } from "@/shared/api/client";
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
const user = { user_id: "clinic-user", email: "person@example.com", display_name: "Врач", role: "member" };
const clinic = { org_id: "clinic-1", name: "Клиника", org_role: "owner", status: "active" };
function mount(children: React.ReactNode) {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={query}><AuthProvider><InstanceLockScreen>{children}</InstanceLockScreen></AuthProvider></QueryClientProvider>);
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); sessionStorage.clear(); });
describe("clinic settings", () => {
  it("offers a fresh hosted login after cancellation without showing an error", async () => {
    window.history.replaceState(null, "", "/?login=cancelled");
    try {
      vi.stubGlobal("fetch", vi.fn(async (input) => String(input).endsWith("/me")
        ? new Response("{}", { status: 401 }) : json({ enabled: true })));
      mount(<h1>Пациенты</h1>);
      expect(await screen.findByText(/Вход отменён/)).toHaveAttribute("role", "status");
      expect(screen.queryByRole("alert")).toBeNull();
      const form = screen.getByRole("button", { name: "Войти через Syndex ID" }).closest("form");
      expect(form).toHaveAttribute("action", "/api/auth-service/oidc/start");
      expect(form).toHaveAttribute("target", "_top");
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });
  it("posts the Local password directly to Syndex ID and offers hosted sign-in", async () => {
    const action = "https://syndexid.syndex-ai.ru/oauth/embedded";
    const submit = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});
    const fetchMock = vi.fn().mockImplementation(async (input) => {
      if (String(input).endsWith("/me")) return new Response("{}", { status: 401 });
      if (String(input).endsWith("/oidc/config"))
        return json({ enabled: true, embedded: true, embedded_action: action, recovery: "/recover" });
      return json({ action, fields: { state: "opaque" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    mount(<h1>Пациенты</h1>);
    const password = await screen.findByLabelText("Пароль");
    const form = password.closest("form");
    expect(form).toHaveAttribute("action", action);
    expect(form).toHaveAttribute("method", "post");
    expect(form).toHaveAttribute("target", "_top");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(form?.querySelector('[name="state"]')).toBeNull();
    fireEvent.submit(form!);
    await waitFor(() => expect(submit).toHaveBeenCalledOnce());
    const [url, init] = fetchMock.mock.calls.at(-1)!;
    expect(url).toMatch(/\/oidc\/embedded$/);
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin" });
    expect(init.body).toBeUndefined();
    expect(form?.querySelector('[name="state"]')).toHaveValue("opaque");
    expect(screen.getByRole("button", { name: "Войти через Syndex ID" })).toBeInTheDocument();
    expect(screen.queryByText("Пациенты")).toBeNull();
  });
  it("opens the clinic without a workspace switch or create-organization step", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => json({ ...user, organization: clinic })));
    mount(<h1>Пациенты</h1>);
    await screen.findByRole("heading", { name: "Пациенты" });
    expect(screen.queryByRole("button", { name: "Создать организацию" })).not.toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    await api.get("/clients");
    expect(new Headers(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.headers).has("X-Vetapp-Workspace")).toBe(false);
  });
  it("shows the OIDC staff roster and finds the account name by its VetApp user ID", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/me")) return json({ ...user, display_name: null, oidc: true, organization: clinic, memberships: [clinic] });
      if (url.endsWith("/members")) return json({ members: [
        { ...user, display_name: "Имя владельца", org_role: "owner" },
        { user_id: "colleague", email: "doctor@example.com", display_name: "Имя врача", org_role: "member" },
      ] });
      return new Response("{}", { status: 403 });
    }));
    mount(<OrganizationSettings />);
    expect(await screen.findAllByText("Имя владельца")).toHaveLength(2);
    expect(screen.getByRole("heading", { name: "Команда" })).toBeInTheDocument();
    expect(screen.getByText("Имя врача")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Удалить" })).not.toBeInTheDocument();
    expect(calls.some(url => url.endsWith("/invites"))).toBe(false);
  });
  it("lets an owner rename the clinic and keeps the name read-only for a member", async () => {
    const calls: Array<{ url: string; method: string; body: string | null; workspace: string | null }> = [];
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : null, workspace: headers.get("X-Vetapp-Workspace") });
      if (url.endsWith("/me")) return json({ ...user, organization: clinic });
      if (url.endsWith("/members")) return json({ members: [{ ...user, org_role: "owner" }] });
      if (url.endsWith("/invites")) return json({ invites: [] });
      return json({ ...clinic, name: "Новая клиника" });
    }));
    mount(<OrganizationSettings />);
    expect(await screen.findByRole("heading", { name: "Клиника" })).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Создать организацию" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Организация необязательна/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Название клиники"), { target: { value: "Новая клиника" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить", exact: true }));
    await screen.findByText("Название сохранено");
    const saved = calls.find(call => call.method === "PATCH" && call.url.endsWith("/organizations/clinic-1"));
    expect(saved?.body).toBe(JSON.stringify({ name: "Новая клиника" }));
    expect(calls.every(call => call.workspace === null)).toBe(true);

    cleanup();
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/me")) return json({ ...user, organization: { ...clinic, org_role: "member" } });
      if (url.endsWith("/members")) return json({ members: [{ ...user, org_role: "member" }] });
      return json({ invites: [] });
    }));
    mount(<OrganizationSettings />);
    expect(await screen.findByRole("heading", { name: "Клиника" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Название клиники")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Сохранить", exact: true })).not.toBeInTheDocument();
  });
});
