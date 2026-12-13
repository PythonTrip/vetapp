import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { components } from "@vetdietderm/api-contract";
import { expect, it, vi } from "vitest";
import BotBuilderPage from "@/app/settings/bot-builder/page";
import { BotCommandsSettings } from "./bot-commands-settings";
import { GuidedIntakeSettings } from "./guided-intake-settings";
import type { ReplyDocument } from "./command-reply-editor";
import { UnknownCommandSettings } from "./unknown-command-settings";

const mock = vi.hoisted(() => ({ request: vi.fn(), upload: vi.fn(), role: "owner" }));
vi.mock("@/shared/api/client", async importOriginal => ({
  ...await importOriginal<typeof import("@/shared/api/client")>(),
  apiRequest: mock.request,
  apiUpload: mock.upload,
}));
vi.mock("@/features/authentication/auth-provider", () => ({
  useAuth: () => ({ user: { organization: { org_id: "clinic", org_role: mock.role } } }),
}));

const plain = (text: string): ReplyDocument => ({ version: 1, blocks: [{ text, quote: false, marks: [] }] });
type Command = components["schemas"]["BotCommand"];
const commands: Command[] = [
  { name: "start", menu_label: "Начать разговор", reply_text: "Здравствуйте" },
  { name: "help", menu_label: "Как написать в клинику", reply_text: "Напишите сообщение" },
].map(command => ({ ...command, reply_document: plain(command.reply_text), buttons: [], enabled: true }));
const drafts = (saved: Command[]) => saved.map(({ name, menu_label, reply_document, enabled, show_in_menu, buttons, files }) => ({
  name, menu_label, reply_document, enabled, show_in_menu, buttons, file_ids: (files ?? []).map(file => file.id),
}));

it("keeps local scenario edits while saving commands and refreshes the launch options", async () => {
  mock.role = "owner";
  const draft = { entry: "start", first: "end", steps: {
    end: { action: "handoff", name: "Передача", text: "Спасибо" },
  } };
  let saved = false;
  mock.request.mockReset().mockImplementation(async (path, options) => {
    if (path === "/clinic-bot/intake") return { revision: 1, draft, entry_details: {
      start: { label: "/start", replaces: saved ? "Новый ответ" : "Здравствуйте" },
    } };
    if (path === "/clinic-bot/unknown-command") return { enabled: false, reply_document: plain(""), reply_text: "" };
    if (options?.method === "PUT") saved = true;
    return { commands, command_menu_status: "unsent" };
  });
  render(<QueryClientProvider client={new QueryClient()}><BotBuilderPage /></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Открыть Передача" }));
  fireEvent.change(await screen.findByLabelText("Текст шага"), { target: { value: "Мы свяжемся с вами" } });
  expect(within(screen.getByLabelText("Предпросмотр")).getByText("Мы свяжемся с вами")).toBeTruthy();
  expect(mock.request.mock.calls.map(([url]) => url).sort()).toEqual(["/clinic-bot/commands", "/clinic-bot/intake", "/clinic-bot/unknown-command"]);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Команды" }), { button: 0 });
  fireEvent.click(await screen.findByRole("button", { name: "Сохранить команды" }));
  await screen.findByText("Команды сохранены");
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Сценарий" }), { button: 0 });
  expect(screen.getByLabelText("Текст шага")).toHaveValue("Мы свяжемся с вами");
  fireEvent.click(screen.getByText("Начало диалога", { selector: "summary" }));
  expect(await screen.findByText(/Текущий ответ: Новый ответ/)).toBeTruthy();
});

const scenarioNotice = "Часть команд может сначала отвечать по запущенному сценарию.";

it("показывает заменяемый ответ и блокирует конфликтующий вход перед публикацией", async () => {
  const draft = { entry: "help", first: "question", steps: {
    question: { action: "question", name: "Вопрос", text: "Что случилось?", label: "Ответ" },
  } };
  mock.role = "owner";
  const key = "cmd:11223344556677889900112233445566";
  mock.request.mockReset().mockResolvedValue({ revision: 3, draft, entry_details: {
    help: { label: "/help", replaces: "Помощь по командам", conflict: true },
    [key]: { label: "/start → «Опрос»", replaces: "Запрос передан клинике.", conflict: false },
  } });
  render(<QueryClientProvider client={new QueryClient()}><GuidedIntakeSettings /></QueryClientProvider>);
  const publish = await screen.findByRole<HTMLButtonElement>("button", { name: "Опубликовать" });
  expect(publish.disabled).toBe(true);
  expect(screen.getByRole("alert").textContent).toContain("/help");
  fireEvent.change(screen.getByLabelText("Вход в сценарий"), { target: { value: key } });
  expect(screen.getByText(/Текущий ответ: Запрос передан клинике/)).toBeTruthy();
  expect(publish.disabled).toBe(false);
  fireEvent.click(publish);
  const confirmation = await screen.findByRole("dialog", { name: "Публикация сценария" });
  expect(within(confirmation).getByText("/start → «Опрос»")).toBeTruthy();
  expect(mock.request).toHaveBeenCalledTimes(1);
  fireEvent.click(within(confirmation).getByRole("button", { name: "Подтвердить публикацию" }));
  await vi.waitFor(() => expect(mock.request).toHaveBeenLastCalledWith("/clinic-bot/intake/publish", {
    method: "POST", body: { revision: 3, draft: { ...draft, entry: key } },
  }));
});

function open(role: string, saved = commands, flowRunning = false) {
  mock.role = role;
  mock.request.mockReset().mockResolvedValue({
    commands: saved, command_menu_status: "unsent", flow_running: flowRunning,
  });
  render(<QueryClientProvider client={new QueryClient()}><BotCommandsSettings /></QueryClientProvider>);
}

function openUnknownReply(role: string, replyText = "") {
  mock.role = role;
  mock.request.mockReset().mockImplementation(async path => path === "/clinic-bot/commands"
    ? { commands }
    : { enabled: Boolean(replyText), reply_document: plain(replyText), reply_text: replyText });
  render(<QueryClientProvider client={new QueryClient()}><UnknownCommandSettings /></QueryClientProvider>);
}

it("возвращает переключатель в выключенное положение, если API отклоняет пустой ответ", async () => {
  openUnknownReply("owner");
  const toggle = await screen.findByRole("switch", { name: "Включить автоматический ответ" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(toggle);
  mock.request.mockRejectedValueOnce(new Error("Добавьте текст или файл"));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить ответ" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Добавьте текст или файл");
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  fireEvent.change(screen.getByRole("textbox", { name: "Ответ бота" }), { target: { value: "Подсказка" } });
  fireEvent.click(toggle);
  mock.request.mockResolvedValueOnce({ enabled: true, reply_document: plain("Подсказка"), reply_text: "Подсказка" });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить ответ" }));
  expect(await screen.findByText("Ответ сохранён")).toBeTruthy();
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(mock.request).toHaveBeenLastCalledWith("/clinic-bot/unknown-command", {
    method: "PUT",
    body: {
      enabled: true, reply_document: plain("Подсказка"), buttons: undefined, file_ids: [], draft_id: expect.any(String),
    },
  });
});

it.each(["member", "viewer"])("показывает ответ на неизвестную команду роли %s только для чтения", async role => {
  openUnknownReply(role, "Подсказка");
  const toggle = await screen.findByRole<HTMLButtonElement>("switch", { name: "Включить автоматический ответ" });
  expect(toggle.disabled).toBe(true);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("group", { name: "Ответ бота" }).textContent).toBe("Подсказка");
  expect(screen.queryByRole("button", { name: "Сохранить ответ" })).toBeNull();
});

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
    method: "PUT", body: { commands: drafts(saved), draft_id: expect.any(String) },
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
    method: "PUT", body: { commands: drafts(saved), draft_id: expect.any(String) },
  });
});

it.each(["member", "viewer"])("показывает команды роли %s только для чтения", async role => {
  open(role);
  const help = within(await screen.findByRole("group", { name: "/help" }));
  expect(help.getByRole("group", { name: "Ответ бота" }).textContent).toBe("Напишите сообщение");
  expect(help.queryByRole("button", { name: "Предпросмотр" })).toBeNull();
  expect(help.queryByLabelText(/Добавить файл/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Сохранить команды" })).toBeNull();
  const panel = within(screen.getByRole("region", { name: "Проверка команд" }));
  expect(panel.getByRole("heading", { name: "Проверка команд" })).toBeTruthy();
  expect(panel.getByText("Здравствуйте")).toBeTruthy();
  expect(panel.queryByRole("textbox")).toBeNull();
  expect((help.getByLabelText("Название в меню") as HTMLInputElement).readOnly).toBe(true);
  expect((help.getByRole("checkbox", { name: "Показывать в меню Telegram" }) as HTMLInputElement).disabled).toBe(true);
  expect(mock.request.mock.calls.map(([url]) => url)).toEqual(["/clinic-bot/commands"]);
});

it("загружает файл и сохраняет порядок оставшихся вложений", async () => {
  const attachment = (id: string) => ({
    id, file_name: `${id}.png`, content_type: "image/png", byte_size: 8, attachment_kind: "image" as const,
  });
  const first = attachment("first");
  const second = attachment("second");
  const added = attachment("added");
  open("admin", [{ ...commands[0], files: [first, second] }, commands[1]]);
  const start = within(await screen.findByRole("group", { name: "/start" }));
  const file = new File(["png"], added.file_name, { type: "image/png" });
  mock.upload.mockReset().mockResolvedValueOnce(added);
  fireEvent.change(start.getByLabelText(/Добавить файл/), { target: { files: [file] } });
  await start.findByText(added.file_name);
  const [url, form] = mock.upload.mock.calls[0];
  expect(url).toBe("/clinic-bot/commands/files");
  expect(form.get("file")).toBe(file);
  expect(form.get("draft_id")).toEqual(expect.any(String));
  fireEvent.click(start.getByRole("button", { name: "Выше: added.png" }));
  fireEvent.click(start.getByRole("button", { name: "Удалить: first.png" }));
  fireEvent.change(start.getByLabelText("Ответ бота"), { target: { value: "" } });

  const saved = [{ ...commands[0], reply_text: "", reply_document: plain(""), files: [added, second] }, commands[1]];
  mock.request.mockResolvedValueOnce({ commands: saved, command_menu_status: "unsent" });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить команды" }));
  await screen.findByText("Команды сохранены");
  expect(mock.request).toHaveBeenLastCalledWith("/clinic-bot/commands", {
    method: "PUT", body: { commands: drafts(saved), draft_id: form.get("draft_id") },
  });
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
    method: "PUT", body: { commands: drafts(saved), draft_id: expect.any(String) },
  });
});

it("фильтрует отображение, но перемещает и сохраняет команды в общем порядке", async () => {
  const hours = { ...commands[1], name: "hours", menu_label: "Часы работы", show_in_menu: false };
  const prices = { ...commands[1], name: "prices", menu_label: "Цены", enabled: false };
  open("owner", [commands[0], hours, prices, commands[1]]);
  const search = await screen.findByRole("searchbox", { name: "Поиск команд" });
  const filter = screen.getByLabelText("Фильтр команд");
  fireEvent.change(filter, { target: { value: "menu" } });
  expect(screen.getByRole("group", { name: "/start" })).toBeTruthy();
  expect(screen.queryByRole("group", { name: "/prices" })).toBeNull();
  fireEvent.change(filter, { target: { value: "disabled" } });
  expect(screen.getByRole("group", { name: "/prices" })).toBeTruthy();
  expect(screen.queryByRole("group", { name: "/hours" })).toBeNull();
  fireEvent.change(filter, { target: { value: "hidden" } });
  fireEvent.change(search, { target: { value: "РАБОТЫ" } });
  const row = within(screen.getByRole("group", { name: "/hours" }));
  fireEvent.click(row.getByRole("button", { name: "Выше" }));
  const moved = [hours, commands[0], prices, commands[1]];
  mock.request.mockResolvedValueOnce({ commands: moved, command_menu_status: "synced" });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить команды" }));
  await screen.findByText("Команды сохранены");
  expect(mock.request).toHaveBeenLastCalledWith("/clinic-bot/commands", {
    method: "PUT", body: { commands: drafts(moved), draft_id: expect.any(String) },
  });
});

it("показывает предупреждение о сценарии без запуска и остановки", async () => {
  open("owner");
  await screen.findByRole("group", { name: "/start" });
  expect(screen.queryByText(scenarioNotice)).toBeNull();
  cleanup();
  open("owner", commands, true);
  const notice = await screen.findByText(scenarioNotice);
  expect(notice.textContent).toBe(scenarioNotice);
  expect(notice.querySelector("button, a")).toBeNull();
  expect(screen.queryByRole("button", { name: "Запустить" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Остановить" })).toBeNull();
  expect(mock.request.mock.calls.map(([url]) => url)).toEqual(["/clinic-bot/commands"]);
});

it("блокирует удаление цели и показывает сохранённую выключенную копию", async () => {
  const hours = { ...commands[1], name: "hours", menu_label: "Часы работы" };
  const start: Command = {
    ...commands[0], buttons: [{ label: "Часы", row: 0, order: 0, action: "command", command_name: "hours" }],
  };
  const saved = [start, commands[1], hours];
  open("admin", saved);
  const row = within(await screen.findByRole("group", { name: "/hours" }));
  fireEvent.click(row.getByRole("button", { name: "Удалить" }));
  expect(screen.getByText("Команду нельзя удалить: на неё ссылаются /start")).toBeTruthy();
  const copy = { ...hours, name: "hours_2", enabled: false, show_in_menu: false };
  mock.request.mockResolvedValueOnce({ commands: [...saved, copy], command_menu_status: "synced" });
  fireEvent.click(row.getByRole("button", { name: "Дублировать" }));
  const copied = within(await screen.findByRole("group", { name: "/hours_2" }));
  expect(copied.getByRole<HTMLInputElement>("checkbox", { name: "Команда включена" }).checked).toBe(false);
  expect(copied.getByRole<HTMLInputElement>("checkbox", { name: "Показывать в меню Telegram" }).checked).toBe(false);
  expect(mock.request).toHaveBeenLastCalledWith("/clinic-bot/commands", {
    method: "PUT", body: { commands: drafts(saved), draft_id: expect.any(String), duplicate_command: "hours" },
  });
});

function simulator() {
  return within(screen.getByRole("region", { name: "Проверка команд" }));
}

const forbiddenRequest = /telegram|\/inbox|\/contacts\/|\/messages|\/read/i;

it("показывает несохранённый ответ и не пишет в переписку", async () => {
  const start: Command = {
    ...commands[0],
    buttons: [
      { label: "Помощь", row: 0, order: 0, action: "command", command_name: "help" },
      { label: "Сайт", row: 0, order: 1, action: "url", url: "https://clinic.example/help" },
      { label: "В клинику", row: 1, order: 0, action: "contact_clinic" },
      { label: "Архив", row: 1, order: 1, action: "command", command_name: "gone" },
    ],
  };
  const help: Command = {
    ...commands[1],
    buttons: [{ label: "К началу", row: 0, order: 0, action: "command", command_name: "start" }],
  };
  open("owner", [start, help]);
  await screen.findByRole("group", { name: "/start" });
  const helpEditor = within(screen.getByRole("group", { name: "/help" }));
  fireEvent.change(helpEditor.getByLabelText("Ответ бота"), { target: { value: "Черновик помощи" } });
  fireEvent.click(simulator().getByRole("button", { name: "Помощь" }));
  expect(simulator().getByDisplayValue("/help")).toBeTruthy();
  expect(simulator().getByText("Черновик помощи")).toBeTruthy();
  expect(helpEditor.getByDisplayValue("Черновик помощи")).toBeTruthy();
  fireEvent.click(simulator().getByRole("button", { name: "К началу" }));
  expect(simulator().getByDisplayValue("/start")).toBeTruthy();
  expect(simulator().getByText("Здравствуйте")).toBeTruthy();
  fireEvent.click(simulator().getByRole("button", { name: "Помощь" }));
  expect(simulator().getByText("Черновик помощи")).toBeTruthy();
  fireEvent.click(simulator().getByRole("button", { name: "К началу" }));

  fireEvent.click(simulator().getByRole("button", { name: "В клинику" }));
  expect(simulator().getByRole("status").textContent).toBe("Запрос передан клинике. Сотрудник ответит в этом чате.");
  expect(simulator().getByDisplayValue("/start")).toBeTruthy();
  expect(simulator().getByText("Здравствуйте")).toBeTruthy();

  fireEvent.click(simulator().getByRole("button", { name: "Сайт" }));
  expect(simulator().getByRole("status").textContent).toBe("https://clinic.example/help");
  expect(simulator().getByText("Здравствуйте")).toBeTruthy();
  expect(simulator().queryByText("Запрос передан клинике. Сотрудник ответит в этом чате.")).toBeNull();

  fireEvent.click(simulator().getByRole("button", { name: "Архив" }));
  expect(simulator().getByText("Этот раздел больше недоступен.")).toBeTruthy();
  expect(simulator().queryByText("Здравствуйте")).toBeNull();
  fireEvent.click(simulator().getByRole("button", { name: "/start" }));
  expect(simulator().getByText("Здравствуйте")).toBeTruthy();
  expect(simulator().queryByText("Этот раздел больше недоступен.")).toBeNull();

  const urls = mock.request.mock.calls.map(([url]) => String(url));
  expect(urls).toEqual(["/clinic-bot/commands"]);
  expect(urls.some(url => forbiddenRequest.test(url))).toBe(false);
});

it("показывает формат черновика, ряды кнопок и имена файлов", async () => {
  const savedHtml = '<blockquote><b>Жирный</b> <i>курсив</i> <u>черта</u> <a href="https://example.test/">ссылка</a></blockquote>';
  const document: ReplyDocument = { version: 1, blocks: [{
    text: "Жирный курсив черта ссылка", quote: true, marks: [
      { type: "bold", start: 0, end: 6 },
      { type: "italic", start: 7, end: 13 },
      { type: "underline", start: 14, end: 19 },
      { type: "link", start: 20, end: 26, href: "https://example.test/" },
    ],
  }] };
  const attachment = (id: string, fileName: string) => ({
    id, file_name: fileName, content_type: "image/png", byte_size: 8, attachment_kind: "image" as const,
  });
  const start: Command = {
    ...commands[0], reply_text: savedHtml, reply_document: document,
    files: [attachment("second", "second.png"), attachment("first", "first.png")],
    buttons: [
      { label: "Нижний", row: 1, order: 0, action: "contact_clinic" },
      { label: "Сайт", row: 0, order: 1, action: "url", url: "https://clinic.example/help" },
      { label: "Помощь", row: 0, order: 0, action: "command", command_name: "help" },
    ],
  };
  open("admin", [start, commands[1]]);
  const region = await screen.findByRole("region", { name: "Проверка команд" });
  const panel = within(region);
  expect(region.querySelector("blockquote b")?.textContent).toBe("Жирный");
  expect(region.querySelector("i")?.textContent).toBe("курсив");
  expect(region.querySelector("u")?.textContent).toBe("черта");
  expect(panel.getByRole("link", { name: "ссылка" }).getAttribute("href")).toBe("https://example.test/");
  expect(panel.getAllByRole("listitem").map(item => item.textContent)).toEqual(["second.png", "first.png"]);
  expect(panel.getAllByRole("button").map(button => button.textContent)).toEqual(["Помощь", "Сайт", "Нижний"]);
  expect(mock.request.mock.calls.map(([url]) => url)).toEqual(["/clinic-bot/commands"]);

  mock.request.mockImplementation((url: string, init?: { method?: string; body?: ReplyDocument }) => {
    if (url === "/clinic-bot/commands/preview") {
      const text = init?.body?.blocks.map(block => block.text).join("\n") ?? "";
      return Promise.resolve({
        reply_text: `<blockquote><b>${text}</b> <i>курсив</i> <u>черта</u> <a href="https://draft.example/new">ссылка</a></blockquote>`,
        parse_mode: "HTML",
      });
    }
    return Promise.resolve({ commands: [start, commands[1]], command_menu_status: "unsent", flow_running: false });
  });
  const field = within(screen.getByRole("group", { name: "/start" })).getByLabelText("Ответ бота");
  fireEvent.change(field, { target: { value: "Черновик старта" } });
  const link = await panel.findByRole("link", { name: "ссылка" });
  expect(link.getAttribute("href")).toBe("https://draft.example/new");
  expect(region.querySelector("blockquote b")?.textContent).toBe("Черновик старта");
  expect(region.querySelector("i")?.textContent).toBe("курсив");
  expect(region.querySelector("u")?.textContent).toBe("черта");
  expect((field as HTMLTextAreaElement).value).toBe("Черновик старта");
  const previewCall = [...mock.request.mock.calls].reverse().find(([url]) => url === "/clinic-bot/commands/preview");
  expect(previewCall?.[1]).toMatchObject({ method: "POST" });
  expect(JSON.stringify(previewCall?.[1]?.body)).toContain("Черновик старта");
  expect(mock.request.mock.calls.map(([url]) => String(url)).some(url => forbiddenRequest.test(url))).toBe(false);
});

it("открывает скрытую, выключенную и ещё не сохранённую команду", async () => {
  const hours: Command = {
    ...commands[1], name: "hours", menu_label: "Часы работы", reply_text: "Мы закрыты",
    reply_document: plain("Мы закрыты"), enabled: false, show_in_menu: false,
    buttons: [{ label: "Назад", row: 0, order: 0, action: "command", command_name: "start" }],
  };
  const start: Command = {
    ...commands[0],
    buttons: [{ label: "Часы", row: 0, order: 0, action: "command", command_name: "hours" }],
  };
  open("owner", [start, hours, commands[1]]);
  const row = within(await screen.findByRole("group", { name: "/hours" }));
  expect((row.getByRole("checkbox", { name: "Команда включена" }) as HTMLInputElement).checked).toBe(false);
  expect((row.getByRole("checkbox", { name: "Показывать в меню Telegram" }) as HTMLInputElement).checked).toBe(false);
  fireEvent.change(screen.getByLabelText("Фильтр команд"), { target: { value: "menu" } });
  expect(screen.queryByRole("group", { name: "/hours" })).toBeNull();
  fireEvent.click(simulator().getByRole("button", { name: "Часы" }));
  expect(simulator().getByText("Мы закрыты")).toBeTruthy();
  fireEvent.click(simulator().getByRole("button", { name: "Назад" }));
  expect(simulator().getByText("Здравствуйте")).toBeTruthy();
  fireEvent.click(simulator().getByRole("button", { name: "Часы" }));
  expect(simulator().getByText("Мы закрыты")).toBeTruthy();
  fireEvent.click(simulator().getByRole("button", { name: "Назад" }));

  fireEvent.click(screen.getByRole("button", { name: "Добавить команду" }));
  const created = within(screen.getByRole("group", { name: "Новая команда" }));
  fireEvent.change(created.getByLabelText("Имя команды"), { target: { value: "prices" } });
  fireEvent.change(created.getByLabelText("Название в меню"), { target: { value: "Цены" } });
  fireEvent.change(created.getByLabelText("Ответ бота"), { target: { value: "Черновик цен" } });
  const startGroup = within(screen.getByRole("group", { name: "/start" }));
  fireEvent.click(startGroup.getByRole("button", { name: "Добавить кнопку" }));
  const added = within(startGroup.getByRole("group", { name: "Кнопка 2" }));
  fireEvent.change(added.getByLabelText("Текст кнопки"), { target: { value: "Цены" } });
  fireEvent.change(added.getByLabelText("Команда"), { target: { value: "prices" } });
  fireEvent.click(simulator().getByRole("button", { name: "Цены" }));
  expect(simulator().getByDisplayValue("/prices")).toBeTruthy();
  expect(simulator().getByText("Черновик цен")).toBeTruthy();
  expect(screen.queryByText("Команды сохранены")).toBeNull();
  expect(mock.request.mock.calls.map(([url]) => url)).toEqual(["/clinic-bot/commands"]);
});

it("проверяет команду напрямую без кнопки перехода из /start", async () => {
  open("owner", commands);
  await screen.findByRole("group", { name: "/help" });
  fireEvent.change(simulator().getByLabelText("Команда для проверки"), { target: { value: "help" } });
  expect(simulator().getByText("Напишите сообщение")).toBeInTheDocument();
});

it("связывает автоответ и команды на карте без публикации и сохраняет раскладку кнопок", async () => {
  mock.role = "owner";
  const fallback = { enabled: true, reply_document: plain("Нет команды"), reply_text: "Нет команды", buttons: [] };
  mock.request.mockReset().mockImplementation(async (path, options) => {
    if (path === "/clinic-bot/intake") return { revision: 0, draft: null, entry_details: {}, template: { steps: {} } };
    if (path === "/clinic-bot/unknown-command") return { ...fallback, ...options?.body };
    return { commands, command_menu_status: "unsent" };
  });
  render(<QueryClientProvider client={new QueryClient()}><BotBuilderPage /></QueryClientProvider>);
  const map = within(screen.getByRole("region", { name: "Карта бота" }));
  fireEvent.click(await map.findByRole("button", { name: "Добавить переход из Автоответ" }));
  fireEvent.click(map.getByRole("button", { name: "Связать с /help" }));
  expect(screen.getByLabelText("Текст кнопки")).toHaveValue("/help");
  fireEvent.change(screen.getByLabelText("Текст кнопки"), { target: { value: "Помощь" } });
  fireEvent.click(map.getByRole("button", { name: "Добавить переход из Автоответ" }));
  fireEvent.click(map.getByRole("button", { name: "Связать с /start" }));
  fireEvent.click(screen.getByRole("button", { name: "Помощь" }));
  fireEvent.click(screen.getByRole("button", { name: "Сдвинуть вправо" }));
  fireEvent.click(map.getByRole("button", { name: "Открыть /help" }));
  fireEvent.change(within(screen.getByRole("group", { name: "/help" })).getByLabelText("Ответ бота"), { target: { value: "Редакция" } });
  expect(map.getByText("Редакция")).toBeInTheDocument();
  fireEvent.click(map.getByRole("button", { name: "Открыть Автоответ" }));
  expect(mock.request.mock.calls.every(([, options]) => !options?.method)).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Сохранить ответ" }));
  await screen.findByText("Ответ сохранён");
  const put = mock.request.mock.calls.find(([, options]) => options?.method === "PUT");
  expect(put?.[1].body.buttons).toEqual([
    { label: "Помощь", action: "command", command_name: "help", row: 0, order: 1 },
    { label: "/start", action: "command", command_name: "start", row: 0, order: 0 },
  ]);
});

it("opens a hidden incomplete command instead of submitting the entire menu", async () => {
  mock.role = "owner";
  mock.request.mockReset().mockImplementation(async path => {
    if (path === "/clinic-bot/intake") return { revision: 0, draft: null, entry_details: {}, template: { steps: {} } };
    if (path === "/clinic-bot/unknown-command") return { enabled: false, reply_document: plain("") };
    return { commands, command_menu_status: "unsent" };
  });
  render(<QueryClientProvider client={new QueryClient()}><BotBuilderPage /></QueryClientProvider>);
  const map = within(screen.getByRole("region", { name: "Карта бота" }));
  fireEvent.click(await map.findByRole("button", { name: "Открыть /help" }));
  fireEvent.click(screen.getByRole("button", { name: "Добавить команду" }));
  fireEvent.click(map.getByRole("button", { name: "Открыть /start" }));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить команды" }));
  expect(await screen.findByText(/Проверьте имя команды/)).toBeInTheDocument();
  expect(screen.getByLabelText("Имя команды")).toHaveValue("");
  expect(mock.request.mock.calls.every(([, options]) => !options?.method)).toBe(true);
});

it("keeps the viewport and selected command through filtering, renaming and saving", async () => {
  mock.role = "owner";
  const storage = "bot-map:v1:clinic";
  localStorage.setItem(storage, JSON.stringify({ "cmd:info": { x: 123, y: 456 } }));
  const items = [...commands, { ...commands[1], name: "info", menu_label: "Информация" }];
  mock.request.mockReset().mockImplementation(async (path, options) => {
    if (path === "/clinic-bot/intake") return { revision: 0, draft: null, entry_details: {}, template: { steps: {} } };
    if (path === "/clinic-bot/unknown-command") return { enabled: false, reply_document: plain("") };
    return { commands: options?.body.commands ?? items, command_menu_status: "unsent" };
  });
  render(<QueryClientProvider client={new QueryClient()}><BotBuilderPage /></QueryClientProvider>);
  const map = within(screen.getByRole("region", { name: "Карта бота" }));
  const info = await map.findByRole("button", { name: "Открыть /info" });
  fireEvent.click(map.getByLabelText("Увеличить"));
  const viewport = map.getByLabelText("Полотно карты");
  fireEvent.keyDown(viewport, { key: "ArrowLeft" });
  const transform = () => (viewport.firstElementChild as HTMLElement).style.transform;
  const before = transform();
  fireEvent.click(info);
  expect(transform()).toBe(before);
  fireEvent.change(screen.getByLabelText("Поиск команд"), { target: { value: "start" } });
  expect(screen.getByLabelText("Имя команды")).toHaveValue("info");
  fireEvent.change(screen.getByLabelText("Имя команды"), { target: { value: "details" } });
  fireEvent.change(screen.getByLabelText("Поиск команд"), { target: { value: "zzz" } });
  expect(screen.getByLabelText("Имя команды")).toHaveValue("details");
  fireEvent.click(screen.getByRole("button", { name: "Сохранить команды" }));
  await screen.findByText("Команды сохранены");
  expect(map.getByLabelText("Открыть /details").closest("article")).toHaveStyle({ left: "123px", top: "456px" });
  expect(JSON.parse(localStorage.getItem(storage)!)).toEqual({ "cmd:details": { x: 123, y: 456 } });
  localStorage.removeItem(storage);
});
