import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { BotCommandsSettings } from "./bot-commands-settings";

const mock = vi.hoisted(() => ({ request: vi.fn(), role: "owner" }));
vi.mock("@/shared/api/client", () => ({ apiRequest: mock.request }));
vi.mock("@/features/authentication/auth-provider", () => ({
  useAuth: () => ({ user: { organization: { org_id: "clinic", org_role: mock.role } } }),
}));

const commands = [
  { name: "start", menu_label: "Начать разговор", reply_text: "Здравствуйте" },
  { name: "help", menu_label: "Как написать в клинику", reply_text: "Напишите сообщение" },
];

function open(role: string) {
  mock.role = role;
  mock.request.mockReset().mockResolvedValue({ commands, command_menu_status: "unsent" });
  render(<QueryClientProvider client={new QueryClient()}><BotCommandsSettings /></QueryClientProvider>);
}

it("сохраняет новый ответ /help и позволяет повторить публикацию меню", async () => {
  open("owner");
  const help = within(await screen.findByRole("group", { name: "/help" }));
  fireEvent.change(help.getByLabelText("Ответ бота"), { target: { value: "Ждём вашего сообщения" } });
  const saved = [commands[0], { ...commands[1], reply_text: "Ждём вашего сообщения" }];
  mock.request.mockResolvedValueOnce({ commands: saved, command_menu_status: "failed" });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить команды" }));
  expect(await screen.findByText("Меню Telegram не обновлено")).toBeTruthy();
  expect(mock.request).toHaveBeenLastCalledWith("/clinic-bot/commands", { method: "PUT", body: { commands: saved } });
  expect(help.getByDisplayValue("Ждём вашего сообщения")).toBeTruthy();
  mock.request.mockResolvedValueOnce({ commands: saved, command_menu_status: "synced" });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить команды" }));
  await vi.waitFor(() => expect(screen.queryByText("Меню Telegram не обновлено")).toBeNull());
});

it.each(["member", "viewer"])("показывает команды роли %s только для чтения", async role => {
  open(role);
  const help = within(await screen.findByRole("group", { name: "/help" }));
  expect((help.getByLabelText("Ответ бота") as HTMLTextAreaElement).readOnly).toBe(true);
  expect(screen.queryByRole("button", { name: "Сохранить команды" })).toBeNull();
});
