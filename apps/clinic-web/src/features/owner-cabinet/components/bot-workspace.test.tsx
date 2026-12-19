import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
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

describe("Telegram scenario editor", () => {
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  function selectTab(name: string) {
    fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0, ctrlKey: false });
  }

  it("opens a published command for staff without granting editing", async () => {
    const { fetcher } = setup({ editable: false });
    fireEvent.click(await screen.findByRole("button", { name: /Приветствие.*\/start/ }));
    expect(screen.getByRole("heading", { name: "/start" })).toBeInTheDocument();
    expect(screen.getByLabelText("Название в меню Telegram")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Сохранить в черновик" })).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("opens the editor directly and publishes a new command using the saved revision", async () => {
    const { writes } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "Добавить команду" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fill("Имя команды", "address");
    fill("Название в меню Telegram", "Адрес");
    fill("Сообщение 1", "Приходите в нашу клинику.");
    fireEvent.click(button("Сохранить в черновик"));
    await screen.findByText("Черновик сохранён");
    expect(writes[0]).toMatchObject({ revision: 3, base: "original-base", publish: false });
    expect(writes[0].draft.commands.at(-1)).toMatchObject({ name: "address", menu_label: "Адрес" });
    fireEvent.click(button("Опубликовать"));
    await screen.findByText("Изменения опубликованы");
    expect(writes[1]).toMatchObject({ revision: 4, base: "base-4", publish: true });
  });

  it("retains edits when saving fails and retries the same revision", async () => {
    const { writes } = setup({ failFirstWrite: true });
    fireEvent.click(await screen.findByRole("button", { name: "Добавить команду" }));
    fill("Имя команды", "address");
    fill("Название в меню Telegram", "Адрес");
    fill("Сообщение 1", "Приходите в нашу клинику.");
    fireEvent.click(button("Сохранить в черновик"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Версия черновика изменилась");
    expect(screen.getByLabelText("Сообщение 1")).toHaveValue("Приходите в нашу клинику.");
    fireEvent.click(button("Сохранить в черновик"));
    await screen.findByText("Черновик сохранён");
    expect(writes[0]).toEqual(writes[1]);
  });

  it("opens the same editor from the catalog and saves a complete visit scenario", async () => {
    const { writes } = setup();
    await screen.findByRole("button", { name: "Добавить команду" });
    selectTab("Плагины");
    fireEvent.click(button("Использовать плагин «Запись на приём»"));
    expect(screen.getByLabelText("Имя команды")).toHaveValue("visit");
    fireEvent.click(button("Сохранить в черновик"));
    await screen.findByText("Черновик сохранён");
    expect(Object.values(writes[0].draft.flow.steps).map(step => step.action)).toEqual(["question", "choice", "question", "question", "handoff"]);
    expect(Object.values(writes[0].draft.flow.steps).at(-1)?.success_text).toMatch(/согласовать время/);
  });

  it("saves an independent questionnaire in the draft library", async () => {
    const { writes } = setup();
    await screen.findByRole("button", { name: "Добавить команду" });
    selectTab("Анкеты");
    fireEvent.click(button("Создать анкету"));
    fill("Название анкеты", "До приёма");
    fireEvent.change(screen.getByPlaceholderText("Что спросить у клиента?"), { target: { value: "Как зовут питомца?" } });
    fireEvent.click(button("Сохранить в черновик"));
    await screen.findByText("Черновик сохранён");
    expect(Object.values(writes[0].draft.flow.forms ?? {})).toEqual([
      { title: "До приёма", questions: [{ text: "Как зовут питомца?", options: [] }] },
    ]);
  });
});
