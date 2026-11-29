import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReplyTemplatesSettings } from "@/features/inbox/components/reply-templates-settings";
import { ApiError } from "@/shared/api/client";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));

vi.mock("@/features/authentication/auth-provider", () => ({
  useAuth: () => ({ user: { organization: { org_id: "clinic", org_role: "admin" } } }),
}));
vi.mock("@/shared/api/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/shared/api/client")>(),
  api,
}));

afterEach(() => vi.unstubAllGlobals());

function renderSettings() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ReplyTemplatesSettings />
    </QueryClientProvider>,
  );
}

it("creates, edits, and deletes templates, keeping the form and list on API errors", async () => {
  const first = { uuid: "template", title: "Запись", body: "Добрый день!" };
  const edited = { ...first, title: "Обновление", body: "Приём подтверждён." };
  let rows: (typeof first)[] = [];
  api.get.mockImplementation(async () => rows);
  api.post.mockRejectedValueOnce(new ApiError("Введите текст шаблона от 1 до 4096 символов.", 422));
  api.post.mockImplementationOnce(async () => {
    rows = [first];
    return first;
  });
  api.patch.mockImplementationOnce(async () => {
    rows = [edited];
    return edited;
  });
  api.delete.mockRejectedValueOnce(new ApiError("Не удалось удалить шаблон", 500));
  api.delete.mockImplementationOnce(async () => { rows = []; });
  vi.stubGlobal("confirm", () => true);
  renderSettings();

  fireEvent.click(await screen.findByRole("button", { name: "Добавить шаблон" }));
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: first.title } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить шаблон" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Введите текст шаблона от 1 до 4096 символов.");
  expect(screen.getByText("Шаблонов пока нет")).toBeInTheDocument();
  expect(screen.getByLabelText("Название")).toHaveValue(first.title);

  fireEvent.change(screen.getByLabelText("Текст ответа"), { target: { value: first.body } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить шаблон" }));
  fireEvent.click(await screen.findByRole("button", { name: "Изменить шаблон «Запись»" }));
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: edited.title } });
  fireEvent.change(screen.getByLabelText("Текст ответа"), { target: { value: edited.body } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить шаблон" }));
  const remove = await screen.findByRole("button", { name: "Удалить шаблон «Обновление»" });
  expect(api.patch).toHaveBeenCalledWith("/reply-templates/template",
    { title: edited.title, body: edited.body }, "Не удалось сохранить шаблон");

  fireEvent.click(remove);
  expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось удалить шаблон");
  expect(screen.getByText(edited.body)).toBeInTheDocument();
  fireEvent.click(remove);
  await waitFor(() => expect(screen.queryByText(edited.body)).not.toBeInTheDocument());
  expect(screen.getByText("Шаблонов пока нет")).toBeInTheDocument();
});
