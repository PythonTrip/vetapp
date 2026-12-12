import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import type { components } from "@vetdietderm/api-contract";
import { expect, it, vi } from "vitest";
import { GuidedIntakeSettings } from "./guided-intake-settings";

const mock = vi.hoisted(() => ({ request: vi.fn(), role: "owner" }));
vi.mock("@/shared/api/client", async importOriginal => ({
  ...await importOriginal<typeof import("@/shared/api/client")>(),
  apiRequest: mock.request,
}));
vi.mock("@/features/authentication/auth-provider", () => ({
  useAuth: () => ({ user: { organization: { org_id: "clinic", org_role: mock.role } } }),
}));

type Flow = components["schemas"]["IntakeFlow"];

const draft: Flow = {
  first: "start",
  steps: {
    start: {
      name: "Старт", action: "choice", text: "Куда идти", label: "Ответ",
      options: [{ text: "К врачу", target: "handoff" }],
    },
    handoff: { name: "Передача", action: "handoff", text: "Сотрудник подключится" },
  },
};

function openEditor(role: string) {
  mock.role = role;
  mock.request.mockReset().mockResolvedValue({
    revision: 1, published: null, draft, entries: [], entry_details: {}, template: draft,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><GuidedIntakeSettings /></QueryClientProvider>);
}

it("opens the linking field from a search hit and leaves the draft, undo stack, and simulator alone", async () => {
  openEditor("owner");
  const search = await screen.findByRole("textbox", { name: "Поиск шагов" });
  expect(screen.getByRole("heading", { name: "Старт" })).toBeInTheDocument();

  fireEvent.change(search, { target: { value: "нет такого шага" } });
  expect(screen.getByText("Шаги не найдены")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Старт" })).toBeInTheDocument();

  fireEvent.change(search, { target: { value: "передача" } });
  fireEvent.click(screen.getByRole("button", { name: /Сотрудник подключится/ }));
  expect(screen.getByRole("heading", { name: "Передача" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Старт · К врачу" }));
  await vi.waitFor(() => expect(document.activeElement).toHaveProperty("id", "intake-target-0"));
  expect(screen.getByLabelText("Шаг после выбора")).toHaveProperty("value", "handoff");

  fireEvent.change(search, { target: { value: "" } });
  expect(screen.getByRole("heading", { name: "Старт" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Начало · Выбор/ })).toHaveAttribute("aria-current", "step");
  expect(screen.getByRole("button", { name: "Отменить изменение" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Повторить изменение" })).toBeDisabled();
  expect(screen.queryByText(/Клиент ·/)).toBeNull();
  expect(screen.queryByText(/Бот ·/)).toBeNull();
  expect(mock.request).toHaveBeenCalledTimes(1);
});

it("lets a viewer search and open the source step", async () => {
  openEditor("viewer");
  const search = await screen.findByRole("textbox", { name: "Поиск шагов" });
  fireEvent.change(search, { target: { value: "передача" } });
  fireEvent.click(screen.getByRole("button", { name: /Сотрудник подключится/ }));
  expect(screen.getByRole("heading", { name: "Передача" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Старт · К врачу" }));
  expect(screen.getByRole("heading", { name: "Старт" })).toBeInTheDocument();
  const target = screen.getByLabelText("Шаг после выбора");
  expect(target.closest("fieldset")).toBeDisabled();
  expect(target).toHaveProperty("value", "handoff");
  expect(screen.queryByRole("button", { name: "Отменить изменение" })).toBeNull();
  expect(mock.request).toHaveBeenCalledTimes(1);
});
