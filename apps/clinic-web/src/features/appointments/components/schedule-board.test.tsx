import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appointmentsApi } from "@/features/appointments/api";
import { ScheduleBoard } from "@/features/appointments/components/schedule-board";
import { patientsApi, type PatientRecord } from "@/features/patients/api";

const PATIENT = "55555555-5555-4555-8555-555555555555";
const OTHER = "66666666-6666-4666-8666-666666666666";
const navigation = vi.hoisted(() => ({ params: new URLSearchParams() }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => navigation.params,
}));

const patient = {
  uuid: PATIENT,
  name: "Бонни",
  client: { name: "Анна" },
} as PatientRecord;
const other = {
  uuid: OTHER,
  name: "Рекс",
  client: { name: "Олег" },
} as PatientRecord;

function renderBoard(viewer = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Board() {
    return (
      <QueryClientProvider client={client}>
        <ScheduleBoard viewer={viewer} />
      </QueryClientProvider>
    );
  }
  return { ...render(<Board />), Board };
}

afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
  navigation.params = new URLSearchParams();
  vi.spyOn(appointmentsApi, "list").mockResolvedValue([]);
  vi.spyOn(patientsApi, "list").mockResolvedValue([]);
  vi.spyOn(patientsApi, "get").mockImplementation(async (id: string) => id === OTHER ? other : patient);
});

it("opens the existing create dialog once for a patient query and leaves the time empty", async () => {
  navigation.params = new URLSearchParams(`patient=${PATIENT}`);
  const view = renderBoard();
  expect(await screen.findByRole("dialog")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Новая запись" })).toBeInTheDocument();
  expect(await screen.findByText("Бонни · Анна")).toBeInTheDocument();
  expect(screen.getByLabelText("Начало")).toHaveValue("");
  expect(screen.getByLabelText("Длительность, мин")).toHaveValue("30");
  expect(screen.getByText("Консультация", { selector: "span" })).toBeInTheDocument();

  navigation.params = new URLSearchParams(`patient=${OTHER}`);
  view.rerender(<view.Board />);
  expect(screen.getByText("Бонни · Анна")).toBeInTheDocument();
  expect(screen.queryByText("Рекс · Олег")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Начало")).toHaveValue("");
});

it("does not open the create dialog for a viewer or a blank patient query", async () => {
  navigation.params = new URLSearchParams(`patient=${PATIENT}`);
  const viewer = renderBoard(true);
  await waitFor(() => expect(appointmentsApi.list).toHaveBeenCalled());
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  viewer.unmount();

  navigation.params = new URLSearchParams("patient=%20%20");
  renderBoard();
  await waitFor(() => expect(appointmentsApi.list).toHaveBeenCalled());
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Новая запись" }));
  expect(screen.getByLabelText("Начало")).not.toHaveValue("");
});

it("keeps the last valid day range while the date is cleared or incomplete", async () => {
  renderBoard();
  const input = screen.getByLabelText("День");
  await waitFor(() => expect(appointmentsApi.list).toHaveBeenCalled());
  const range = (day: string) => ({
    from: new Date(`${day}T00:00:00`).toISOString(),
    to: new Date(`${day}T23:59:59.999`).toISOString(),
  });
  fireEvent.change(input, { target: { value: "2026-03-10" } });
  await waitFor(() => expect(appointmentsApi.list).toHaveBeenLastCalledWith(range("2026-03-10")));
  const calls = vi.mocked(appointmentsApi.list).mock.calls.length;
  fireEvent.change(input, { target: { value: "" } });
  expect(input).toHaveValue("");
  expect(screen.getByText("Список на 2026-03-10")).toBeInTheDocument();
  fireEvent.change(input, { target: { value: "0002-03-11" } });
  expect(appointmentsApi.list).toHaveBeenCalledTimes(calls);
  fireEvent.change(input, { target: { value: "2026-03-11" } });
  await waitFor(() => expect(appointmentsApi.list).toHaveBeenLastCalledWith(range("2026-03-11")));
});
