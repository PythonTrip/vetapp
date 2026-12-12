import { fireEvent, render, screen, within } from "@testing-library/react";
import type { components } from "@vetdietderm/api-contract";
import { expect, it, vi } from "vitest";
import { intakeStepLabels } from "./intake-navigation";
import { IntakeStepRemoval } from "./intake-step-removal";

type Flow = components["schemas"]["IntakeFlow"];

function firstStepRemoval(flow: Flow) {
  const onRemove = vi.fn();
  render(<IntakeStepRemoval flow={flow} selected="a" stepLabels={intakeStepLabels(flow.steps)} onInspect={vi.fn()} onRemove={onRemove} />);
  fireEvent.click(screen.getByRole("button", { name: "Удалить шаг" }));
  return { onRemove, dialog: within(screen.getByRole("dialog")) };
}

it("blocks a replacement that traps the reachable branch and commits the corrected draft once", async () => {
  const handoff = { name: "Передача", action: "handoff", text: "К сотруднику" } as const;
  const flow: Flow = { first: "a", steps: {
    a: { name: "Начало", action: "choice", text: "Выберите", label: "Ответ",
      options: [{ text: "Далее", target: "b" }, { text: "К сотруднику", target: "h" }] },
    b: { name: "Второй шаг", action: "message", text: "Сообщение", target: "a" },
    h: handoff,
  } };
  const { onRemove, dialog } = firstStepRemoval(flow);
  const replaceFirst = dialog.getByLabelText("Первый шаг");
  const replaceTarget = dialog.getByLabelText("«Второй шаг» · следующий шаг");
  const confirm = dialog.getByRole<HTMLButtonElement>("button", { name: "Переназначить и удалить" });
  fireEvent.change(replaceFirst, { target: { value: "b" } });
  fireEvent.change(replaceTarget, { target: { value: "b" } });
  expect(dialog.getByRole("alert").textContent).toContain("Из шага «Второй шаг» больше нельзя дойти до передачи сотруднику");
  expect(confirm.disabled).toBe(true);
  fireEvent.click(confirm);
  expect(onRemove).not.toHaveBeenCalled();
  expect(flow.steps.b.target).toBe("a");

  fireEvent.change(replaceTarget, { target: { value: "h" } });
  expect(dialog.queryByRole("alert")).toBeNull();
  fireEvent.click(confirm);
  await vi.waitFor(() => {
    expect(onRemove).toHaveBeenCalledExactlyOnceWith({
      first: "b", steps: { b: { ...flow.steps.b, target: "h" }, h: handoff },
    });
  });
});

it("preserves a cycle with an exit and a previously unfinished independent branch", async () => {
  const flow: Flow = { first: "a", steps: {
    a: { name: "Начало", action: "message", text: "Начало", target: "b" },
    b: { name: "Выбор", action: "choice", text: "Выберите", label: "Ответ",
      options: [{ text: "Назад", target: "a" }, { text: "Выход", target: "h" }, { text: "Черновик", target: "draft" }] },
    h: { name: "Передача", action: "handoff", text: "К сотруднику" },
    draft: { name: "Незаконченный шаг", action: "message", text: "", target: "" },
  } };
  const { onRemove, dialog } = firstStepRemoval(flow);
  fireEvent.change(dialog.getByLabelText("Первый шаг"), { target: { value: "b" } });
  fireEvent.change(dialog.getByLabelText("«Выбор» · вариант 1 «Назад»"), { target: { value: "b" } });
  expect(dialog.queryByRole("alert")).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Переназначить и удалить" }));
  await vi.waitFor(() => {
    expect(onRemove).toHaveBeenCalledExactlyOnceWith({
      first: "b", steps: {
        b: { ...flow.steps.b, options: [{ text: "Назад", target: "b" }, { text: "Выход", target: "h" }, { text: "Черновик", target: "draft" }] },
        h: flow.steps.h,
        draft: flow.steps.draft,
      },
    });
  });
});
