import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { components } from "@vetdietderm/api-contract";
import { expect, it, vi } from "vitest";
import { BotCommandsSettings } from "./bot-commands-settings";
import type { ReplyDocument } from "./command-reply-editor";

const mock = vi.hoisted(() => ({ request: vi.fn(), role: "owner" }));
vi.mock("@/shared/api/client", () => ({ apiRequest: mock.request }));
vi.mock("@/features/authentication/auth-provider", () => ({
  useAuth: () => ({ user: { organization: { org_id: "clinic", org_role: mock.role } } }),
}));

const plain = (text: string): ReplyDocument => ({ version: 1, blocks: [{ text, quote: false, marks: [] }] });
type Command = components["schemas"]["BotCommand"];
const commands: Command[] = [
  { name: "start", menu_label: "Начать разговор", reply_text: "Здравствуйте" },
  { name: "help", menu_label: "Как написать в клинику", reply_text: "Напишите сообщение" },
].map(command => ({ ...command, reply_document: plain(command.reply_text), buttons: [], enabled: true }));
const drafts = (saved: Command[]) => saved.map(({ name, menu_label, reply_document, enabled, buttons }) => ({
  name, menu_label, reply_document, enabled, buttons,
}));

function open(role: string, saved = commands) {
  mock.role = role;
  mock.request.mockReset().mockResolvedValue({ commands: saved, command_menu_status: "unsent" });
  render(<QueryClientProvider client={new QueryClient()}><BotCommandsSettings /></QueryClientProvider>);
}

it("сохраняет новый ответ /help и позволяет повторить публикацию меню", async () => {
  open("owner");
  const help = within(await screen.findByRole("group", { name: "/help" }));
  fireEvent.change(help.getByLabelText("Ответ бота"), { target: { value: "Ждём вашего сообщения" } });
  const saved = [
    commands[0],
    { ...commands[1], reply_text: "Ждём вашего сообщения", reply_document: plain("Ждём вашего сообщения") },
  ];
  mock.request.mockResolvedValueOnce({ commands: saved, command_menu_status: "failed" });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить команды" }));
  expect(await screen.findByText("Меню Telegram не обновлено")).toBeTruthy();
  expect(mock.request).toHaveBeenLastCalledWith("/clinic-bot/commands", {
    method: "PUT", body: { commands: drafts(saved) },
  });
  expect(help.getByDisplayValue("Ждём вашего сообщения")).toBeTruthy();
  mock.request.mockResolvedValueOnce({ commands: saved, command_menu_status: "synced" });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить команды" }));
  await vi.waitFor(() => expect(screen.queryByText("Меню Telegram не обновлено")).toBeNull());
});

it("форматирует выделенный текст и показывает предпросмотр, полученный от API", async () => {
  open("owner");
  const start = within(await screen.findByRole("group", { name: "/start" }));
  const field = start.getByRole<HTMLTextAreaElement>("textbox", { name: "Ответ бота" });
  fireEvent.change(field, { target: { value: "🐾 Тест <>& ссылка" } });
  field.setSelectionRange(3, 7);
  fireEvent.click(start.getByRole("button", { name: "Жирный" }));
  fireEvent.click(start.getByRole("button", { name: "Цитата" }));
  field.setSelectionRange(12, 18);
  fireEvent.click(start.getByRole("button", { name: "Ссылка", exact: true }));
  fireEvent.change(start.getByLabelText("Адрес ссылки"), { target: { value: "https://example.test/" } });
  fireEvent.click(start.getByRole("button", { name: "Применить" }));
  fireEvent.click(start.getByRole("button", { name: "Добавить абзац" }));
  fireEvent.change(start.getByRole("textbox", { name: "Абзац 2" }), { target: { value: "Пункт" } });
  const paragraph = within(start.getByRole("group", { name: "Форматирование: Абзац 2" }));
  fireEvent.click(paragraph.getByRole("button", { name: "Маркированный список" }));

  const document: ReplyDocument = { version: 1, blocks: [
    { text: "🐾 Тест <>& ссылка", quote: true, marks: [
      { type: "bold", start: 2, end: 6 },
      { type: "link", start: 11, end: 17, href: "https://example.test/" },
    ] },
    { text: "• Пункт", quote: false, marks: [] },
  ] };
  const reply_text = '<blockquote>🐾 <b>Тест</b> &lt;&gt;&amp; <a href="https://example.test/">ссылка</a></blockquote>\n• Пункт';
  mock.request.mockResolvedValueOnce({ reply_text, parse_mode: "HTML" });
  fireEvent.click(start.getByRole("button", { name: "Предпросмотр" }));
  const preview = await start.findByRole("status");
  expect(preview.querySelector("blockquote b")?.textContent).toBe("Тест");
  expect(within(preview).getByRole("link", { name: "ссылка" }).getAttribute("href")).toBe("https://example.test/");
  expect(preview.textContent).toContain("<>&");
  expect(mock.request).toHaveBeenLastCalledWith("/clinic-bot/commands/preview", { method: "POST", body: document });
  expect(field.value).toBe(document.blocks[0].text);

  const saved = [{ ...commands[0], reply_text, reply_document: document }, commands[1]];
  mock.request.mockResolvedValueOnce({ commands: saved, command_menu_status: "synced" });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить команды" }));
  expect(await screen.findByText("Команды сохранены")).toBeTruthy();
  expect(mock.request).toHaveBeenLastCalledWith("/clinic-bot/commands", {
    method: "PUT", body: { commands: drafts(saved) },
  });
});

it.each(["member", "viewer"])("показывает команды роли %s только для чтения", async role => {
  open(role);
  const help = within(await screen.findByRole("group", { name: "/help" }));
  expect(help.getByRole("group", { name: "Ответ бота" }).textContent).toBe("Напишите сообщение");
  expect(help.queryByRole("button", { name: "Предпросмотр" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Сохранить команды" })).toBeNull();
});

it("сохраняет переход, ссылку и запрос, сохраняя идентификатор при переносе", async () => {
  const id = "6a51a12c-7958-4c1d-a59b-ac6a1b1332ff";
  open("owner", [commands[0], {
    ...commands[1], buttons: [{ id, label: "К началу", row: 0, order: 0, action: "command", command_name: "start" }],
  }]);
  const help = within(await screen.findByRole("group", { name: "/help" }));
  const navigation = within(help.getByRole("group", { name: "Кнопка 1" }));
  expect(navigation.getByRole("option", { name: "/start" })).toBeTruthy();
  fireEvent.change(navigation.getByLabelText("Ряд"), { target: { value: "2" } });
  fireEvent.change(navigation.getByLabelText("Порядок в ряду"), { target: { value: "3" } });

  fireEvent.click(help.getByRole("button", { name: "Добавить кнопку" }));
  const link = within(help.getByRole("group", { name: "Кнопка 2" }));
  fireEvent.change(link.getByLabelText("Текст кнопки"), { target: { value: "Сайт" } });
  fireEvent.change(link.getByLabelText("Действие"), { target: { value: "url" } });
  fireEvent.change(link.getByLabelText("HTTPS-ссылка"), { target: { value: "https://example.test/" } });

  fireEvent.click(help.getByRole("button", { name: "Добавить кнопку" }));
  const contact = within(help.getByRole("group", { name: "Кнопка 3" }));
  fireEvent.change(contact.getByLabelText("Текст кнопки"), { target: { value: "Связаться" } });
  fireEvent.change(contact.getByLabelText("Действие"), { target: { value: "contact_clinic" } });

  const saved: Command[] = [commands[0], {
    ...commands[1], buttons: [
      { id, label: "К началу", row: 1, order: 2, action: "command", command_name: "start" },
      { label: "Сайт", row: 0, order: 0, action: "url", url: "https://example.test/" },
      { label: "Связаться", row: 0, order: 1, action: "contact_clinic" },
    ],
  }];
  mock.request.mockResolvedValueOnce({ commands: saved, command_menu_status: "synced" });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить команды" }));
  expect(await screen.findByText("Команды сохранены")).toBeTruthy();
  expect(mock.request).toHaveBeenLastCalledWith("/clinic-bot/commands", {
    method: "PUT", body: { commands: drafts(saved) },
  });
});
