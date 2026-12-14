import * as React from "react";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachmentsApi, encountersApi, type AttachmentRecord } from "@/features/encounters/api";
import { clientsApi, patientsApi, type PatientRecord } from "@/features/patients/api";
import { PatientsWorkspace } from "./patients";

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("@/features/authentication/auth-provider", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/features/owner-cabinet/components/registration-queue", () => ({ RegistrationQueue: () => <div>Очередь регистраций</div> }));
vi.mock("@/features/owner-cabinet/components/visit-request-queue", () => ({ VisitRequestQueue: () => <div>Очередь визитов</div> }));
vi.mock("@/features/encounters/components/encounter-panel", () => ({ ClinicalOverview: ({ patient }: { patient: PatientRecord }) => <div>Обзор: {patient.uuid}</div>, EncounterPanel: ({ patient }: { patient: PatientRecord }) => <div>Приёмы: {patient.uuid}</div> }));
vi.mock("@/features/nutrition/components/patient-nutrition", () => ({ PatientNutrition: ({ patient }: { patient: PatientRecord }) => <div>Питание: {patient.uuid}</div> }));

const patient = {
  uuid: "patient-1", name: "Рекс", species: "dog", breed: "", sex: "unspecified",
  body_weight_kg: 12, expected_adult_weight_kg: null, birth_date: null,
  life_stage: null, activity: null, bcs: null, neutered: false, pregnant: false,
  lactating: false, lactation_week: null, litter_size: null, allergies: [],
  chronic_conditions: [], feeding_notes: null,
  client: { uuid: "client-1", name: "Владелец", phone: null, email: null },
} as PatientRecord;

function mount(initialTab?: string, attachment?: AttachmentRecord) {
  vi.spyOn(clientsApi, "list").mockResolvedValue([]);
  vi.spyOn(patientsApi, "list").mockResolvedValue([patient]);
  vi.spyOn(patientsApi, "get").mockResolvedValue(patient);
  vi.spyOn(attachmentsApi, "list").mockResolvedValue(attachment ? [attachment] : []);
  vi.spyOn(encountersApi, "list").mockResolvedValue([]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><PatientsWorkspace initialPatientId={patient.uuid} initialTab={initialTab} initialAttachmentId={attachment?.uuid} /></QueryClientProvider>);
}

afterEach(() => { vi.restoreAllMocks(); replace.mockClear(); });

describe("patient screen composition", () => {
  it.each([
    ["encounters", "Приёмы", "Приёмы: patient-1"],
    ["gallery", "Галерея", "Галерея и результаты приёмов"],
    ["nutrition", "Питание", "Питание: patient-1"],
  ])("preserves the %s deep link and passes the selected patient to its feature", async (tab, label, content) => {
    mount(tab);
    expect(await screen.findByText(content)).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: label })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByText(/Чат:/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Редактировать" })).not.toBeInTheDocument();
  });

  it("scrolls the gallery to the requested attachment card and links its source", async () => {
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    mount("gallery", {
      uuid: "attachment-1",
      patient_uuid: patient.uuid,
      encounter_uuid: null,
      kind: "document",
      caption: "Осмотр",
      body_region: null,
      vas_score: null,
      content_type: "application/pdf",
      byte_size: 15,
      owner_visible: false,
      uploaded_by_owner: false,
      created_at: "2026-11-28T11:00:00Z",
      updated_at: "2026-11-28T11:00:00Z",
      message_source: {
        message_uuid: "message-1", sender_contact_uuid: "contact-1", received_at: "2026-11-28T10:00:00Z",
      },
    });
    expect(await screen.findByRole("link", { name: "Из сообщения" })).toHaveAttribute(
      "href", "/messages?contact=contact-1&message=message-1",
    );
    expect(scroll.mock.contexts).toContain(document.querySelector('[data-attachment-id="attachment-1"]'));
  });

  it("keeps the patient card and both owner queues in the default view", async () => {
    mount();
    expect(await screen.findByText("Основные данные")).toBeInTheDocument();
    expect(screen.getByText("Обзор: patient-1")).toBeInTheDocument();
    expect(screen.getByText("Очередь регистраций")).toBeInTheDocument();
    expect(screen.getByText("Очередь визитов")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Карточка" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByText("Приёмы: patient-1")).not.toBeInTheDocument();
  });

  it("still normalizes an unknown tab to the existing card URL", async () => {
    mount("unknown");
    await screen.findByText("Основные данные");
    expect(replace).toHaveBeenCalledWith("/patients/patient-1?tab=card", { scroll: false });
  });

  it("opens the card tab for the removed communications deep link", async () => {
    mount("comms");
    await screen.findByText("Основные данные");
    expect(screen.getByRole("tab", { name: "Карточка" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("tab", { name: "Коммуникации" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Follow-up|Напоминание/)).not.toBeInTheDocument();
    expect(replace).toHaveBeenCalledWith("/patients/patient-1?tab=card", { scroll: false });
  });
});
