import { fireEvent, render, screen, within } from "@testing-library/react";
import type { components } from "@vetdietderm/api-contract";
import { expect, it, vi } from "vitest";
import { IntakeNavigation, intakeStepLabels, ScenarioMap } from "./intake-navigation";

type Flow = components["schemas"]["IntakeFlow"];

const dogText = "Где именно зуд у собаки на животе, лапах, спине и голове";
const catText = "Как давно этот зуд у кошки?";

function fortyStepDraft(): Flow {
  const steps: Flow["steps"] = {};
  for (let index = 0; index < 40; index += 1) {
    const id = `s${index}`;
    steps[id] = {
      name: `Шаг ${index}`,
      action: "message",
      text: `Описание шага ${index}`,
      target: index === 39 ? "" : `s${index + 1}`,
    };
  }
  steps.s1 = {
    name: "Жалоба", action: "choice", text: "Что беспокоит?", label: "Жалоба",
    options: [{ text: "Кожный зуд", target: "s39" }, { text: "Другое", target: "s2" }],
  };
  steps.s2 = {
    name: "Срочность", action: "choice", text: "Насколько срочно?", label: "Срочность",
    options: [{ text: "Нужен врач сегодня", target: "s39" }],
  };
  steps.s37 = { name: "Зуд", action: "question", text: catText, label: "Срок", target: "s39" };
  steps.s38 = { name: "Зуд", action: "question", text: dogText, label: "Место", target: "s39" };
  steps.s39 = { name: "Передача врачу", action: "handoff", text: "Сотрудник подключится" };
  return { first: "s0", steps };
}

function renderNavigation(flow: Flow, selected: string) {
  const openStep = vi.fn();
  const openDestination = vi.fn();
  const openSource = vi.fn();
  render(<IntakeNavigation
    flow={flow} selected={selected} openStep={openStep} openDestination={openDestination} openSource={openSource}
    stepLabels={intakeStepLabels(flow.steps)} map={false} setMap={vi.fn()} />);
  return { openStep, openDestination, openSource, search: screen.getByRole("textbox", { name: "Поиск шагов" }) };
}

it("distinguishes same-name questions and opens every handoff source without changing the draft", () => {
  const flow = fortyStepDraft();
  const snapshot = structuredClone(flow);
  const { openStep, openDestination, openSource, search } = renderNavigation(flow, "s39");

  fireEvent.change(search, { target: { value: "ЗУД" } });
  const questions = screen.getAllByRole("button", { name: /Зуд/ });
  expect(questions).toHaveLength(2);
  const dog = screen.getByRole("button", { name: /Где именно зуд у собаки/ });
  const cat = screen.getByRole("button", { name: /Как давно этот зуд у кошки/ });
  expect(dog).toHaveTextContent("Вопрос");
  expect(cat).toHaveTextContent("Вопрос");
  expect(dog).toHaveTextContent("…");
  expect(cat).not.toHaveTextContent("…");
  fireEvent.click(dog);
  fireEvent.click(cat);
  expect(openStep).toHaveBeenNthCalledWith(1, "s38");
  expect(openStep).toHaveBeenNthCalledWith(2, "s37");

  fireEvent.change(search, { target: { value: "передача" } });
  const handoff = screen.getByRole("button", { name: /Сотрудник подключится/ });
  expect(handoff).toHaveTextContent("Передача сотруднику");
  expect(handoff).toHaveTextContent("Сотрудник подключится");
  fireEvent.click(screen.getByRole("button", { name: "Жалоба · Кожный зуд" }));
  fireEvent.click(screen.getByRole("button", { name: "Срочность · Нужен врач сегодня" }));
  fireEvent.click(screen.getByRole("button", { name: /Как давно этот зуд у кошки\? · Далее/ }));
  expect(openSource).toHaveBeenNthCalledWith(1, "s1", "target-0");
  expect(openSource).toHaveBeenNthCalledWith(2, "s2", "target-0");
  expect(openSource).toHaveBeenNthCalledWith(3, "s37", "target");
  expect(openStep).toHaveBeenCalledTimes(2);
  expect(openDestination).not.toHaveBeenCalled();
  expect(flow).toEqual(snapshot);
  expect(flow.steps.s1.options?.[0].target).toBe("s39");
  expect(flow.steps.s2.options?.[0].target).toBe("s39");
});

it("keeps the selected step when the query is cleared or matches nothing", () => {
  const flow = fortyStepDraft();
  const { openStep, openSource, search } = renderNavigation(flow, "s39");
  const steps = () => within(screen.getByRole("navigation", { name: "Шаги" })).getAllByRole("button");

  fireEvent.change(search, { target: { value: "нет такого шага" } });
  expect(screen.getByText("Шаги не найдены")).toBeInTheDocument();
  expect(openStep).not.toHaveBeenCalled();
  expect(openSource).not.toHaveBeenCalled();

  fireEvent.change(search, { target: { value: "   " } });
  expect(screen.queryByText("Шаги не найдены")).toBeNull();
  expect(screen.getByRole("button", { name: /Передача врачу/ })).toHaveAttribute("aria-current", "step");
  expect(steps()).toHaveLength(40);

  fireEvent.change(search, { target: { value: "зуд" } });
  fireEvent.change(search, { target: { value: "" } });
  expect(screen.getByRole("button", { name: /Передача врачу/ })).toHaveAttribute("aria-current", "step");
  expect(steps()).toHaveLength(40);
  expect(openStep).not.toHaveBeenCalled();
});

it("lists incoming links instead of a step's own outgoing routes", () => {
  const flow: Flow = {
    first: "a",
    steps: {
      a: {
        name: "Старт", action: "choice", text: "Куда дальше", label: "Ответ",
        options: [{ text: "Остаться", target: "a" }, { text: "К передаче", target: "h" }],
      },
      h: { name: "Передача", action: "handoff", text: "К сотруднику" },
    },
  };
  const snapshot = structuredClone(flow);
  const { openStep, openDestination, openSource, search } = renderNavigation(flow, "a");

  expect(screen.queryByRole("button", { name: "Первый шаг" })).toBeNull();
  expect(screen.getByRole("button", { name: "Остаться → Старт" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "К передаче → Передача" })).toBeInTheDocument();

  fireEvent.change(search, { target: { value: "старт" } });
  expect(screen.queryByRole("button", { name: /→/ })).toBeNull();
  expect(screen.queryByText("Остаться")).toBeNull();
  expect(screen.queryByText("К передаче")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Первый шаг" }));
  expect(openSource).toHaveBeenCalledExactlyOnceWith("a", "first");
  expect(openStep).not.toHaveBeenCalled();
  expect(openDestination).not.toHaveBeenCalled();

  fireEvent.change(search, { target: { value: "передача" } });
  fireEvent.click(screen.getByRole("button", { name: "Старт · К передаче" }));
  expect(openSource).toHaveBeenLastCalledWith("a", "target-1");
  expect(flow).toEqual(snapshot);
});

it("opens steps and preserves the return link on the standalone scenario map", () => {
  const openStep = vi.fn(), openDestination = vi.fn();
  render(<ScenarioMap flow={fortyStepDraft()} selected="s1" openStep={openStep} openDestination={openDestination} />);
  const map = within(screen.getByRole("region", { name: "Карта сценария" }));
  fireEvent.click(map.getByLabelText("Открыть Жалоба"));
  expect(openStep).toHaveBeenCalledWith("s1");
  fireEvent.click(map.getByTitle("Кожный зуд → Передача врачу"));
  expect(openDestination).toHaveBeenCalledWith("s1", "s39", "intake-map-route-s1-0");
});
