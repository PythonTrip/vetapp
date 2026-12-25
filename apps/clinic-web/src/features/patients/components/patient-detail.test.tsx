import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/shared/api/client";
import { clientsApi, patientsApi, type PatientConversationLink, type PatientRecord } from "@/features/patients/api";
import { PatientDetail } from "@/features/patients/components/patient-detail";
import { PatientsWorkspace } from "@/features/patients/components/patients-workspace";

const PATIENT = "11111111-1111-4111-8111-111111111111";
const ANNA = "22222222-2222-4222-8222-222222222222";
const BORIS = "33333333-3333-4333-8333-333333333333";
const push = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));

const patient = {
  uuid: PATIENT,
  name: "Бонни",
  species: "cat",
  breed: "",
  sex: "unspecified",
  body_weight_kg: null,
  expected_adult_weight_kg: null,
  birth_date: null,
  life_stage: null,
  activity: null,
  bcs: null,
  neutered: false,
  pregnant: false,
  lactating: false,
  lactation_week: null,
  litter_size: null,
  allergies: [],
  chronic_conditions: [],
  feeding_notes: null,
  client: { uuid: "55555555-5555-4555-8555-555555555555", name: "Владелец", phone: null, email: null },
} as PatientRecord;

function link(partial: Partial<PatientConversationLink> & Pick<PatientConversationLink, "contact_uuid" | "local_name">): PatientConversationLink {
  return {
    conversation_uuid: `${partial.contact_uuid.slice(0, 8)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
    has_current_patient_tag: false,
    ...partial,
  };
}

function setViewport(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  window.matchMedia = (query: string) => ({
    matches: width <= 767 && query.includes("767"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
    onchange: null,
  }) as MediaQueryList;
}

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PatientDetail
        patientId={patient.uuid}
        activeTab="card"
        onTabChange={() => undefined}
        onOpenPatientList={() => undefined}
        onDirtyChange={() => undefined}
        renderTab={() => null}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  push.mockReset();
  vi.spyOn(patientsApi, "get").mockResolvedValue(patient);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openMessages() {
  fireEvent.click(await screen.findByRole("button", { name: "Сообщения" }));
}

it.each([1280, 375])("opens the only linked contact at %ipx, including for a viewer", async (width) => {
  setViewport(width);
  vi.spyOn(patientsApi, "conversations").mockResolvedValue([
    link({ contact_uuid: ANNA, local_name: "Анна", has_current_patient_tag: true }),
  ]);
  renderCard();
  await openMessages();
  await waitFor(() => expect(push).toHaveBeenCalledWith(`/messages?contact=${ANNA}`));
  expect(patientsApi.conversations).toHaveBeenCalledWith(PATIENT);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /созда/i })).not.toBeInTheDocument();
});

it.each([1280, 375])("asks which conversation to open and marks only a current tag at %ipx", async (width) => {
  setViewport(width);
  vi.spyOn(patientsApi, "conversations").mockResolvedValue([
    link({ contact_uuid: ANNA, local_name: "Анна", has_current_patient_tag: true }),
    link({ contact_uuid: BORIS, local_name: "Борис", has_current_patient_tag: false }),
  ]);
  renderCard();
  await openMessages();
  expect(await screen.findByRole("heading", { name: "Переписки владельца" })).toBeInTheDocument();
  expect(push).not.toHaveBeenCalled();
  const current = screen.getByRole("button", { name: /Анна/ });
  const historical = screen.getByRole("button", { name: /Борис/ });
  expect(current).toHaveTextContent("Есть сообщения о Бонни");
  expect(historical).not.toHaveTextContent("Есть сообщения о Бонни");
  fireEvent.click(historical);
  expect(push).toHaveBeenCalledWith(`/messages?contact=${BORIS}`);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

it.each([1280, 375])("explains a missing contact and does not create one at %ipx", async (width) => {
  setViewport(width);
  const createPatient = vi.spyOn(patientsApi, "create").mockResolvedValue(patient);
  vi.spyOn(patientsApi, "conversations").mockResolvedValue([]);
  renderCard();
  await openMessages();
  expect(await screen.findByText("Нет связанного Telegram-контакта")).toBeInTheDocument();
  expect(screen.getByText("Переписка появится, когда контакт будет привязан к этому клиенту.")).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /созда/i })).not.toBeInTheDocument();
  expect(push).not.toHaveBeenCalled();
  expect(createPatient).not.toHaveBeenCalled();
});

it("disables a second press while conversations are loading and retries a failed load", async () => {
  let release: (rows: PatientConversationLink[]) => void = () => undefined;
  const conversations = vi.spyOn(patientsApi, "conversations").mockImplementation(
    () => new Promise((resolve) => { release = resolve; }),
  );
  renderCard();
  await openMessages();
  const loading = await screen.findByRole("button", { name: "Загрузка переписок…" });
  expect(loading).toBeDisabled();
  fireEvent.click(loading);
  expect(conversations).toHaveBeenCalledTimes(1);

  release([]);
  expect(await screen.findByText("Нет связанного Telegram-контакта")).toBeInTheDocument();

  conversations.mockRejectedValueOnce(new ApiError("Запись не найдена", 404));
  fireEvent.click(screen.getByRole("button", { name: "Сообщения" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Запись не найдена");
  conversations.mockResolvedValueOnce([link({ contact_uuid: ANNA, local_name: "Анна" })]);
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith(`/messages?contact=${ANNA}`));
});

it("does not navigate to the inbox after leaving the patient card during loading", async () => {
  let release: (rows: PatientConversationLink[]) => void = () => undefined;
  vi.spyOn(patientsApi, "conversations").mockImplementation(
    () => new Promise((resolve) => { release = resolve; }),
  );
  const card = renderCard();
  await openMessages();
  expect(screen.getByRole("button", { name: "Загрузка переписок…" })).toBeDisabled();

  card.unmount();
  await act(async () => {
    release([link({ contact_uuid: ANNA, local_name: "Анна" })]);
  });

  expect(push).not.toHaveBeenCalled();
});

async function startEditing() {
  fireEvent.click(await screen.findByRole("button", { name: "Редактировать" }));
}

it("saves owner and patient with one request and keeps the form open when it fails", async () => {
  const update = vi.spyOn(patientsApi, "updateWithClient").mockRejectedValueOnce(new ApiError("Сбой записи", 500));
  const updateClient = vi.spyOn(clientsApi, "update");
  renderCard();
  await startEditing();
  fireEvent.change(screen.getByLabelText("Имя клиента"), { target: { value: "Новый владелец" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Сбой записи");

  update.mockResolvedValueOnce(patient);
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Редактировать" })).toBeInTheDocument());
  expect(update).toHaveBeenLastCalledWith(PATIENT, expect.objectContaining({
    client_uuid: patient.client.uuid,
    client: expect.objectContaining({ name: "Новый владелец" }),
    patient: expect.objectContaining({ name: "Бонни" }),
  }));
  expect(updateClient).not.toHaveBeenCalled();
});

it.each(["Неделя лактации", "Размер помёта"])("rejects a fractional «%s» before any write", async (label) => {
  const update = vi.spyOn(patientsApi, "updateWithClient");
  renderCard();
  await startEditing();
  fireEvent.change(screen.getByLabelText(label), { target: { value: "1,5" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(`Поле «${label}» должно быть целым числом`);
  expect(update).not.toHaveBeenCalled();
});

function sentRequests(fetchMock: ReturnType<typeof vi.fn>, method: string) {
  return (fetchMock.mock.calls as [string, RequestInit][])
    .filter(([, init]) => init.method === method)
    .map(([url, init]) => ({ url, key: new Headers(init.headers).get("Idempotency-Key"), body: JSON.parse(init.body as string) }));
}

const formPatient = {
  name: "Бонни", breed: "", sex: "unspecified", body_weight_kg: null, expected_adult_weight_kg: null,
  birth_date: null, life_stage: null, activity: null, neutered: false, pregnant: false, lactating: false,
  lactation_week: null, litter_size: null, bcs: null, allergies: [], chronic_conditions: [], feeding_notes: null,
};

it("sends the combined update as one JSON object", async () => {
  const fetchMock = vi.fn(async () => Response.json(patient));
  vi.stubGlobal("fetch", fetchMock);
  renderCard();
  await startEditing();
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Редактировать" })).toBeInTheDocument());

  expect(sentRequests(fetchMock, "PATCH")).toEqual([{
    url: `/api/patients/${PATIENT}/with-client`,
    key: null,
    body: {
      client_uuid: patient.client.uuid,
      client: { name: "Владелец", email: null, phone: null },
      patient: { ...formPatient, species: "cat" },
    },
  }]);
});

it("repeats a lost combined creation with the same key and body and never creates the owner separately", async () => {
  vi.spyOn(patientsApi, "list").mockResolvedValue([]);
  vi.spyOn(clientsApi, "list").mockResolvedValue([]);
  const fetchMock = vi.fn()
    .mockRejectedValueOnce(new TypeError("network"))
    .mockImplementation(async () => Response.json(patient));
  vi.stubGlobal("fetch", fetchMock);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PatientsWorkspace queue={null} renderTab={() => null} />
    </QueryClientProvider>,
  );
  fireEvent.click((await screen.findAllByRole("button", { name: "Добавить пациента" }))[0]);
  fireEvent.click(screen.getByRole("button", { name: "Новый владелец" }));
  fireEvent.change(screen.getByLabelText("Имя клиента"), { target: { value: "Анна" } });
  fireEvent.change(screen.getByLabelText("Кличка"), { target: { value: "Бонни" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось связаться с API");
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith(`/patients/${PATIENT}?tab=card`, { scroll: false }));

  const sent = sentRequests(fetchMock, "POST");
  expect(sent[0]).toEqual({
    url: "/api/patients/with-client",
    key: expect.stringMatching(/^[0-9a-f-]{36}$/),
    body: { client: { name: "Анна", email: null, phone: null }, patient: { ...formPatient, species: "dog" } },
  });
  expect(sent).toEqual([sent[0], sent[0]]);
});
