import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "@vetdietderm/api-contract";
import { BotWorkspace } from "./bot-workspace";
import type { Snapshot } from "./dialogue";

vi.mock("./clinic-bot-settings", () => ({ ClinicBotSettings: () => null }));

afterEach(() => vi.unstubAllGlobals());

const endpoint = "/api/clinic-bot/builder";
const start: Snapshot["draft"]["commands"][number] = {
  name: "start",
  menu_label: "Приветствие",
  reply_document: { version: 1, blocks: [{ text: "Добро пожаловать!", marks: [], quote: false }] },
};
const help: typeof start = {
  name: "help",
  menu_label: "Помощь",
  reply_document: { version: 1, blocks: [{ text: "Выберите команду из меню.", marks: [], quote: false }] },
};

function setup({
  editable = true,
  failFirstWrite = false,
  commands = [start, help],
}: { editable?: boolean; failFirstWrite?: boolean; commands?: Snapshot["draft"]["commands"] } = {}) {
  let current: Snapshot = {
    base: "original-base",
    revision: 3,
    published: 2,
    files: [],
    occupied: [],
    menu_error: null,
    draft: {
      commands,
      fallback: { enabled: false, reply_document: { version: 1, blocks: [{ text: "Неизвестная команда", marks: [], quote: false }] } },
      flow: { first: "", steps: {} },
    },
  };
  const writes: components["schemas"]["BuilderWrite"][] = [];
  const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    expect(url).toBe(endpoint);
    if (options?.method === "PUT") {
      const body = JSON.parse(String(options.body)) as components["schemas"]["BuilderWrite"];
      writes.push(body);
      if (failFirstWrite && writes.length === 1) {
        return Response.json({ detail: "Версия черновика изменилась" }, { status: 409 });
      }
      const revision = current.revision + 1;
      current = {
        ...current, revision, draft: body.draft, base: "base-" + revision,
        published: body.publish ? revision : current.published,
      };
    }
    return Response.json(current);
  });
  vi.stubGlobal("fetch", fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><BotWorkspace clinic="clinic-1" editable={editable} /></QueryClientProvider>);
  return { fetcher, writes };
}

async function addCommand(title: string) {
  fireEvent.click(await screen.findByRole("button", { name: "Добавить команду" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Добавить команду" })).getByRole("button", { name: new RegExp(title) }));
  await screen.findByRole("heading", { name: title, level: 1 });
}

describe("Telegram bot workspace", () => {
  it("lets staff open commands with mutation controls disabled", async () => {
    const { fetcher } = setup({ editable: false });
    await screen.findByRole("heading", { name: "Команды бота" });
    expect(screen.queryByRole("button", { name: "Добавить команду" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Сохранить черновик" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Опубликовать" })).not.toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Отвечать на неизвестные команды" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /^Приветствие \/start/ }));
    expect(screen.getByRole("heading", { name: "Приветствие и первый контакт", level: 1 })).toBeInTheDocument();
    expect(screen.getByLabelText("Название в меню Telegram")).toBeDisabled();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("adds a command to an unpublished draft and publishes it using the latest revision and base", async () => {
    const { writes } = setup();
    expect(await screen.findByText("Черновик не опубликован")).toBeInTheDocument();
    await addCommand("Связь с клиникой");
    expect(screen.getByRole("status")).toHaveTextContent("Есть несохранённые изменения");
    expect(writes).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
    expect(await screen.findByText("Черновик сохранён")).toBeInTheDocument();
    expect(writes).toEqual([expect.objectContaining({ revision: 3, base: "original-base", publish: false })]);
    expect(writes[0].draft.commands.map(({ name }) => name)).toEqual(["start", "help", "contact"]);

    fireEvent.click(screen.getByRole("button", { name: "Опубликовать" }));
    expect(await screen.findByText("Изменения опубликованы")).toBeInTheDocument();
    expect(writes[1]).toEqual({ revision: 4, base: "base-4", draft: writes[0].draft, publish: true });
  });

  it("keeps the unsaved command after an API error and retries with the same draft", async () => {
    const { writes } = setup({ failFirstWrite: true });
    await addCommand("Связь с клиникой");
    fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Версия черновика изменилась");
    expect(screen.getByRole("status")).toHaveTextContent("Есть несохранённые изменения");

    fireEvent.click(screen.getByRole("button", { name: "Назад к списку" }));
    expect(screen.getByRole("button", { name: /^Связь с клиникой \/contact/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
    expect(await screen.findByText("Черновик сохранён")).toBeInTheDocument();
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
  });

  it("follows a /start button to the price list in the Telegram preview", async () => {
    setup({ commands: [
      { ...start, buttons: [{
        id: "cc77f73f-d4b8-479a-b561-d01289d51167",
        label: "Посмотреть цены", action: "command", command_name: "price", order: 0, row: 0,
      }] },
      {
        name: "price", menu_label: "Прайс-лист", enabled: true,
        plugin: { type: "price", version: 1, settings: {} },
        reply_document: { version: 1, blocks: [{ text: "Осмотр — 1500 ₽", marks: [], quote: false }] },
      },
      help,
    ] });
    fireEvent.click(await screen.findByRole("button", { name: /^Приветствие \/start/ }));
    const preview = within(screen.getByLabelText("Предпросмотр Telegram"));
    expect(preview.getByText("Добро пожаловать!")).toBeInTheDocument();

    fireEvent.click(preview.getByRole("button", { name: "Посмотреть цены" }));
    expect(preview.getByText("/price")).toBeInTheDocument();
    expect(preview.getByText("Осмотр — 1500 ₽")).toBeInTheDocument();

    fireEvent.click(preview.getByRole("button", { name: "Вернуться к предыдущему ответу" }));
    expect(preview.getByText("/start")).toBeInTheDocument();
  });

  it("creates the appointment flow and links it from /start in the same draft", async () => {
    const { writes } = setup();
    expect(await screen.findByText("Черновик не опубликован")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Приветствие \/start/ }));
    fireEvent.click(screen.getByRole("button", { name: "Создать команду и кнопку «Записаться на приём»" }));
    expect(writes).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Сохранить черновик" }));
    expect(await screen.findByText("Черновик сохранён")).toBeInTheDocument();

    const { draft } = writes[0];
    expect(draft.commands.find(command => command.name === "start")?.buttons).toEqual([
      expect.objectContaining({ action: "command", command_name: "visit", label: "Записаться на приём" }),
    ]);
    expect(draft.commands.find(command => command.name === "visit")?.plugin?.type).toBe("visit");
    const first = draft.flow.routes?.visit;
    expect(first).toBeTruthy();
    expect(first && draft.flow.steps[first]).toMatchObject({ owner: "visit" });
  });

  it("adds the price plugin from the catalog and blocks publication of its empty reply", async () => {
    const { writes } = setup();
    const tab = await screen.findByRole("tab", { name: "Плагины" });
    fireEvent.mouseDown(tab, { button: 0, ctrlKey: false });
    expect(screen.getByRole("heading", { name: "Каталог плагинов" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Добавить плагин «Прайс-лист»" }));
    expect(screen.getByRole("heading", { name: "Прайс-лист", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("/price · Введите текст или прикрепите файл");
    expect(screen.getByRole("button", { name: "Опубликовать" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Сохранить черновик" })).toBeEnabled();
    expect(writes).toHaveLength(0);
  });
});
