import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { apiRequest } from "@/shared/api/client";
import { ClinicalBot } from "./clinical-bot";
import { normalize, problems, type Snapshot } from "./dialogue";
import { applyVisitSettings, scenarioChange, scenarios, scenarioState, visitScenario, visitSettings } from "./clinical-scenarios";

vi.mock("./clinic-bot-settings", () => ({ ClinicBotSettings: () => null }));
vi.mock("@/shared/api/client", () => ({
  apiRequest: vi.fn(), ApiError: class extends Error {}, ApiConnectionError: class extends Error {},
}));

function fixture(): Snapshot {
  const reply_document = { version: 1 as const, blocks: [{ text: "Помощь", quote: false, marks: [] }] };
  return {
    revision: 3, published: 3, base: "live", occupied: [], files: [], menu_error: null,
    draft: {
      commands: ["start", "help"].map(name => ({ name, enabled: true, menu_label: name, reply_document })),
      fallback: { enabled: false, reply_document },
      flow: { entry: "help", first: "old", steps: { old: { name: "Прежний", action: "handoff", text: "Проверить" } } },
    },
  };
}

it("preserves a single legacy entry, existing replies and all steps across enable/disable", () => {
  const snapshot = fixture();
  for (const s of scenarios) {
    const enabled = scenarioChange(snapshot, s, true)!;
    expect(snapshot.draft.commands.some(c => c.name === s.name)).toBe(false);
    expect(enabled.flow.routes?.help).toBe("old");
    expect(enabled.flow.steps.old).toEqual(fixture().draft.flow.steps.old);
    expect(enabled.commands.slice(0, 2)).toEqual(fixture().draft.commands);
    expect(problems(normalize(enabled), [])).toEqual([]);
    snapshot.draft = enabled;
    expect(scenarioState(snapshot, s)).toBe("on");
    const disabled = scenarioChange(snapshot, s, false)!;
    expect(disabled.flow).toEqual(enabled.flow);
    expect(scenarioState({ ...snapshot, draft: disabled }, s)).toBe("off");
  }
});

it("rejects conflicting commands, step ids, occupied inputs, stale and unpublished drafts", () => {
  const s = scenarios[0];
  const data = fixture();
  for (const conflict of [{ occupied: ["visit"] }, { stale: true }, { revision: 4 }]) {
    expect(scenarioChange({ ...data, ...conflict }, s, true)).toBeNull();
  }
  const custom = scenarioChange(data, s, true)!;
  custom.flow.steps.visit_details.target = "old";
  expect(scenarioChange({ ...data, draft: custom }, s, false)).toBeNull();
  data.draft.flow.steps.visit_pet = data.draft.flow.steps.old;
  expect(scenarioChange(data, s, true)).toBeNull();
  data.draft.commands.push({ ...data.draft.commands[0], name: "diet" });
  expect(scenarioChange(data, scenarios[2], true)).toBeNull();
});

function mount(data: Snapshot, editable = true) {
  const request = vi.mocked(apiRequest).mockReset();
  request.mockImplementation(async (path, options) => {
    if (path === "/clinic-bot/intake/preview") return {
      state: { status: "active", path: [{ step: "visit_reason" }] }, prompt: { text: "Тестовый вопрос", buttons: [] },
    };
    if (options?.method === "PUT") return { ...data, revision: 4, published: 4,
      draft: (options.body as { draft: Snapshot["draft"] }).draft };
    return data;
  });
  render(<QueryClientProvider client={new QueryClient()}>
    <ClinicalBot clinic="one" editable={editable} openBuilder={vi.fn()} />
  </QueryClientProvider>);
  return request;
}

it("previews without publishing and uses the existing revision on confirmation", async () => {
  const request = mount(fixture());
  fireEvent.click(await screen.findByRole("button", { name: "Подключить плагин" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Название команды в меню"), { target: { value: "Запись в клинику" } });
  fireEvent.change(dialog.getByLabelText("Вопрос о жалобах и времени"), { target: { value: "Опишите симптомы и выберите удобный день." } });
  fireEvent.click(dialog.getByRole("button", { name: "Перейти к тесту" }));
  expect(await screen.findByText("Тестовый вопрос")).toBeVisible();
  expect(request).toHaveBeenCalledWith("/clinic-bot/intake/preview", expect.objectContaining({
    body: expect.objectContaining({ draft: expect.objectContaining({ steps: expect.objectContaining({
      visit_details: expect.objectContaining({ text: "Опишите симптомы и выберите удобный день." }),
    }) }) }),
  }));
  expect(request.mock.calls.some(([, opt]) => opt?.method === "PUT")).toBe(false);
  fireEvent.click(screen.getByText("Включить и опубликовать"));
  await waitFor(() => expect(request).toHaveBeenCalledWith("/clinic-bot/builder", {
    method: "PUT", body: expect.objectContaining({ publish: true, revision: 3, base: "live" }),
  }));
  expect(await screen.findByText("Включено")).toBeVisible();
  fireEvent.click(screen.getByText("Тестовый диалог"));
  expect(await screen.findByText("Тестовый вопрос")).toBeVisible();
  expect(screen.queryByText("Включить и опубликовать")).toBeNull();
  expect(request.mock.calls.filter(([, opt]) => opt?.method === "PUT")).toHaveLength(1);
});

it("leaves an unpublished shared draft untouched", async () => {
  mount({ ...fixture(), revision: 4 });
  expect(await screen.findByRole("alert")).toHaveTextContent("неопубликованные");
  expect(screen.queryByText("Настроить")).toBeNull();
});

it("shows read-only configuration to non-admin staff", async () => {
  mount(fixture(), false);
  expect(await screen.findByText("Запись на приём")).toBeVisible();
  expect(screen.queryByText("Настроить")).toBeNull();
});


it("reads settings back after publication and keeps the plugin configurable after re-enabling", () => {
  const data = fixture();
  const settings = { ...visitSettings(data.draft), menu: "Запись в клинику", visit_pet: "Кличка и возраст питомца?" };
  const enabled = { ...data, draft: applyVisitSettings(data, settings)! };
  expect(visitSettings(enabled.draft)).toEqual(settings);
  expect(scenarioState(enabled, visitScenario)).toBe("on");
  const disabled = { ...data, draft: scenarioChange(enabled, visitScenario, false)! };
  expect(scenarioState(disabled, visitScenario)).toBe("off");
  expect(applyVisitSettings(disabled, visitSettings(disabled.draft))).toEqual(enabled.draft);
  expect(applyVisitSettings(data, { ...settings, visit_review: "   " })).toBeNull();
  enabled.draft.flow.routes!.help = "visit_pet";
  expect(applyVisitSettings(enabled, settings)).toBeNull();
});
