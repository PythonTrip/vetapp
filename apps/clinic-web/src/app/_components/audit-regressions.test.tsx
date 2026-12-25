import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appointmentsApi, type AppointmentRecord } from "@/features/appointments/api";
import { ApiError } from "@/shared/api/client";
import { clearEncounterDrafts } from "@/features/encounters/drafts";
import { bindStaffSession } from "@/shared/lib/staff-session";
import { patientsApi, type PatientRecord } from "@/features/patients/api";
import { attachmentsApi, encountersApi, type EncounterRecord } from "@/features/encounters/api";
import { clinicalCatalogApi, encounterTemplatesApi } from "@/features/clinical-builder/api";
import { EncounterWorkspace } from "@/app/_components/encounter-workspace";
import { ScheduleBoard } from "@/features/appointments/components/schedule-board";
import { inboxApi } from "@/features/inbox/api";
import { clearInboxDrafts, inboxDraftFor } from "@/features/inbox/inbox-context";

const staff = vi.hoisted(() => ({ role: "member", push: vi.fn() }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: staff.push }),
}));
vi.mock("@/features/authentication/auth-provider", () => ({
  useAuth: () => ({ user: { user_id: "doctor-1", display_name: "Врач", organization: { org_role: staff.role } } }),
}));
vi.mock("@/features/clinical-builder/components/clinical-form-builder", () => ({ ClinicalFormBuilder: () => null }));
vi.mock("@/features/encounters/components/plan-editor", () => ({ PlanEditor: () => null }));
afterEach(() => vi.restoreAllMocks());
beforeEach(() => {
  staff.role = "member";
  staff.push.mockReset();
  clearInboxDrafts();
  clearEncounterDrafts();
});
const patient = { uuid: "older-patient", client_uuid: "owner-client", name: "Older patient", species: "dog", client: { name: "Owner" } } as PatientRecord;
const appointment = { uuid: "recent-slot", patient_uuid: patient.uuid, patient, encounter_uuid: "linked-visit", starts_at: "2026-09-05T10:00:00Z", visit_type: "consultation", status: "scheduled", duration_min: 30 } as AppointmentRecord;
function setup(element: React.ReactNode, appointments: AppointmentRecord[] = []) {
  vi.spyOn(appointmentsApi, "list").mockResolvedValue(appointments);
  vi.spyOn(patientsApi, "list").mockImplementation(async (q) => q === "Older" ? [patient] : []);
  vi.spyOn(patientsApi, "get").mockResolvedValue(patient);
  vi.spyOn(encountersApi, "list").mockResolvedValue([]);
  vi.spyOn(clinicalCatalogApi, "list").mockResolvedValue([]);
  vi.spyOn(encounterTemplatesApi, "list").mockResolvedValue([]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
}

describe("audit clinical regressions", () => {
  describe("visit summary", () => {
    function renderVisit(status: EncounterRecord["status"]) {
      const record = {
        uuid: "linked-visit", patient_uuid: patient.uuid, specialty: "general", type: "appointment",
        status, chief_complaint: "Existing complaint", occurred_at: appointment.starts_at,
        diagnoses: ["Дерматит"], plan: "Уход", prescriptions: [], vas_score: null,
      } as unknown as EncounterRecord;
      vi.spyOn(appointmentsApi, "get").mockResolvedValue(appointment);
      vi.spyOn(encountersApi, "get").mockResolvedValue(record);
      vi.spyOn(attachmentsApi, "list").mockResolvedValue([]);
      setup(<EncounterWorkspace initialAppointmentId={appointment.uuid} />);
    }

    it.each([
      ["draft", "member"], ["in_progress", "member"], ["completed", "viewer"],
    ] as const)("hides the summary action for %s and %s", async (status, role) => {
      staff.role = role;
      renderVisit(status);
      expect(await screen.findByDisplayValue("Existing complaint")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Отправить владельцу" })).not.toBeInTheDocument();
    });

    it("previews the chosen sections and requires a choice between eligible recipients", async () => {
      vi.spyOn(URL, "createObjectURL").mockReturnValue("about:blank");
      const preview = vi.spyOn(encountersApi, "previewSummary").mockResolvedValue({ uuid: "summary", attachments: [] });
      vi.spyOn(encountersApi, "summaryFile").mockResolvedValue(new Blob(["%PDF-"], { type: "application/pdf" }));
      vi.spyOn(inboxApi, "messagingRecipients").mockResolvedValue({
        bot_connected: true, contacts: [
          { contact_uuid: "anna", local_name: "Анна" }, { contact_uuid: "boris", local_name: "Борис" },
        ],
      });
      const send = vi.spyOn(inboxApi, "sendMessage");
      renderVisit("completed");
      fireEvent.click(await screen.findByRole("button", { name: "Отправить владельцу" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "Заключения" }));
      fireEvent.click(screen.getByRole("button", { name: "Предпросмотр PDF" }));
      const recipient = await screen.findByLabelText("Получатель");
      const openComposer = screen.getByRole("button", { name: "Открыть черновик сообщения" });
      expect(openComposer).toBeDisabled();
      expect(preview).toHaveBeenCalledWith("linked-visit", { sections: ["diagnoses"], attachment_uuids: [] });
      expect(send).not.toHaveBeenCalled();
      fireEvent.change(recipient, { target: { value: "boris" } });
      fireEvent.click(openComposer);
      expect(staff.push).toHaveBeenCalledWith("/messages?contact=boris");
      expect(inboxDraftFor("boris")?.preparedFiles).toEqual([
        { source: "visit-summary", id: "summary", name: "visit-summary.pdf", contentType: "application/pdf" },
      ]);
      expect(send).not.toHaveBeenCalled();
    });
  });

  it("preserves the line breaks in the complaint from selected messages", async () => {
    const notes = "Проверить динамику\n\nПосле визита";
    vi.spyOn(appointmentsApi, "get").mockResolvedValue({
      ...appointment, encounter_uuid: null, source_contact_uuid: "contact", source_message_ids: ["one", "two"], notes,
    });
    setup(<EncounterWorkspace initialAppointmentId={appointment.uuid} />);
    expect(await screen.findByLabelText("Жалоба")).toHaveValue(notes);
    expect(screen.getByRole("link", { name: "Сообщение 2" })).toHaveAttribute("href", "/messages?contact=contact&message=two");
  });

  it.each([null, "   ", "Owner problem"])("uses only a nonblank owner problem for a new complaint (%s)", async problem => {
    const slot = { ...appointment, encounter_uuid: null, owner_problem: problem, notes: "Staff notes" };
    vi.spyOn(appointmentsApi, "get").mockResolvedValue(slot);
    setup(<EncounterWorkspace initialAppointmentId={slot.uuid} />);
    const complaint = await screen.findByLabelText("Жалоба");
    expect(complaint).toHaveValue(problem?.trim() ? problem : "");
    expect(screen.queryByDisplayValue("Staff notes")).not.toBeInTheDocument();
  });

  it("saves the doctor's replacement of the owner problem and preserves it on reopening", async () => {
    const slot = { ...appointment, encounter_uuid: null, owner_problem: "Owner problem", notes: "Staff notes" };
    const record = { uuid: "new-encounter", patient_uuid: patient.uuid, specialty: "general", type: "appointment", status: "in_progress", chief_complaint: "Doctor replacement", occurred_at: slot.starts_at, diagnoses: [], vas_score: null } as unknown as EncounterRecord;
    const getSlot = vi.spyOn(appointmentsApi, "get").mockResolvedValue(slot);
    const create = vi.spyOn(appointmentsApi, "createEncounter").mockResolvedValue(record);
    vi.spyOn(encountersApi, "get").mockResolvedValue(record);
    const link = vi.spyOn(appointmentsApi, "update");
    setup(<EncounterWorkspace initialAppointmentId={slot.uuid} />);
    fireEvent.change(await screen.findByDisplayValue("Owner problem"), { target: { value: "Doctor replacement" } });
    fireEvent.click(screen.getByRole("button", { name: "Начать консультацию" }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(slot.uuid, patient.uuid, expect.objectContaining({ chief_complaint: "Doctor replacement" })));
    expect(await screen.findByText("Изменения будут сохранены в существующий приём")).toBeInTheDocument();
    // The visit and its first link are one request.
    expect(link).not.toHaveBeenCalled();
    cleanup();
    getSlot.mockResolvedValue({ ...slot, encounter_uuid: record.uuid });
    setup(<EncounterWorkspace initialAppointmentId={slot.uuid} />);
    expect(await screen.findByDisplayValue("Doctor replacement")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("Owner problem")).not.toBeInTheDocument();
  });
  it("keeps an active consultation in progress during autosave", async () => {
    const record = { uuid: "linked-visit", patient_uuid: patient.uuid, specialty: "general", type: "appointment", status: "in_progress", chief_complaint: "Existing complaint", occurred_at: appointment.starts_at, diagnoses: [], vas_score: null } as unknown as EncounterRecord;
    vi.spyOn(appointmentsApi, "get").mockResolvedValue(appointment);
    vi.spyOn(encountersApi, "get").mockResolvedValue(record);
    const update = vi.spyOn(encountersApi, "update").mockResolvedValue(record);
    setup(<EncounterWorkspace initialAppointmentId={appointment.uuid} />);
    fireEvent.change(await screen.findByDisplayValue("Existing complaint"), { target: { value: "Updated complaint" } });
    await waitFor(() => expect(update).toHaveBeenCalledWith(record.uuid, expect.objectContaining({ status: "in_progress", chief_complaint: "Updated complaint" })), { timeout: 3000 });
    expect(screen.queryByRole("button", { name: "Начать консультацию" })).not.toBeInTheDocument();
  });
  it("does not offer an editable blank visit when the linked encounter fails to load", async () => {
    vi.spyOn(appointmentsApi, "get").mockResolvedValue(appointment);
    vi.spyOn(encountersApi, "get").mockRejectedValue(new Error("Visit unavailable"));
    setup(<EncounterWorkspace initialAppointmentId={appointment.uuid} />);
    await waitFor(() => expect(encountersApi.get).toHaveBeenCalled());
    expect(screen.queryByLabelText("Жалоба")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Завершить приём" })).toBeDisabled();
  });
  it("opens a linked encounter even when appointment and patient lists omit the target", async () => {
    vi.spyOn(appointmentsApi, "get").mockResolvedValue(appointment);
    vi.spyOn(encountersApi, "get").mockResolvedValue({ uuid: "linked-visit", patient_uuid: patient.uuid, specialty: "general", type: "appointment", status: "draft", chief_complaint: "Persisted complaint", occurred_at: appointment.starts_at, diagnoses: [], vas_score: null } as unknown as EncounterRecord);
    setup(<EncounterWorkspace initialAppointmentId={appointment.uuid} />);
    expect(await screen.findByDisplayValue("Persisted complaint")).toBeInTheDocument();
    expect(appointmentsApi.get).toHaveBeenCalledWith(appointment.uuid);
    expect(encountersApi.get).toHaveBeenCalledWith("linked-visit");
  });
  function twoSlots() {
    const patientB = { ...patient, uuid: "patient-b", name: "Patient B" } as PatientRecord;
    const slotA = { ...appointment, uuid: "slot-a", encounter_uuid: null, owner_problem: "Problem A" } as AppointmentRecord;
    const slotB = { ...appointment, uuid: "slot-b", encounter_uuid: null, owner_problem: "Problem B", patient_uuid: patientB.uuid, patient: patientB, starts_at: "2026-09-06T10:00:00Z" } as AppointmentRecord;
    vi.spyOn(appointmentsApi, "get").mockImplementation(async (id) => id === slotA.uuid ? slotA : slotB);
    return { patientB, slotA, slotB };
  }
  const visit = (uuid: string, patientId: string, complaint: string) => ({ uuid, patient_uuid: patientId, specialty: "general", type: "appointment", status: "draft", chief_complaint: complaint, occurred_at: appointment.starts_at, diagnoses: [], vas_score: null }) as unknown as EncounterRecord;
  async function chooseSlot(name: RegExp) {
    fireEvent.click(screen.getByRole("combobox", { name: "Запись на приём" }));
    fireEvent.click(await screen.findByRole("option", { name }));
  }

  it("ignores patient A's late save after patient B is selected", async () => {
    const { patientB, slotA, slotB } = twoSlots();
    let respond!: (record: EncounterRecord) => void;
    const create = vi.spyOn(appointmentsApi, "createEncounter")
      .mockImplementationOnce(() => new Promise((resolve) => { respond = resolve; }))
      .mockResolvedValue(visit("visit-b", patientB.uuid, "Edited B"));
    const update = vi.spyOn(encountersApi, "update").mockResolvedValue(visit("visit-b", patientB.uuid, "Edited B"));
    vi.spyOn(encountersApi, "get").mockResolvedValue(visit("visit-b", patientB.uuid, "Edited B"));
    setup(<EncounterWorkspace initialAppointmentId={slotA.uuid} />, [slotA, slotB]);
    fireEvent.click(await screen.findByRole("button", { name: "Начать консультацию" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await chooseSlot(/Patient B/);
    expect(await screen.findByDisplayValue("Problem B")).toBeInTheDocument();
    respond(visit("visit-a", patient.uuid, "Problem A"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Начать консультацию" })).toBeEnabled());
    expect(screen.getByLabelText("Жалоба")).toHaveValue("Problem B");
    expect(screen.getByText("Будет создан новый приём")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Жалоба"), { target: { value: "Edited B" } });
    await waitFor(() => expect(create).toHaveBeenLastCalledWith(slotB.uuid, patientB.uuid, expect.objectContaining({ chief_complaint: "Edited B" })), { timeout: 3000 });
    expect(update).not.toHaveBeenCalledWith("visit-a", expect.anything());
  });

  it("keeps the typed text on a link conflict until the saved visit is opened", async () => {
    const { slotA } = twoSlots();
    const create = vi.spyOn(appointmentsApi, "createEncounter").mockRejectedValue(new ApiError("По этой записи уже создан приём", 409));
    vi.spyOn(encountersApi, "get").mockResolvedValue(visit("other-visit", patient.uuid, "Saved elsewhere"));
    setup(<EncounterWorkspace initialAppointmentId={slotA.uuid} />, [slotA]);
    fireEvent.change(await screen.findByLabelText("Жалоба"), { target: { value: "Typed here" } });
    fireEvent.click(screen.getByRole("button", { name: "Начать консультацию" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("уже создан приём");
    expect(screen.getByLabelText("Жалоба")).toHaveValue("Typed here");
    expect(screen.getByRole("button", { name: "Завершить" })).toBeDisabled();
    await new Promise((resolve) => setTimeout(resolve, 1400));
    expect(create).toHaveBeenCalledTimes(1);
    vi.mocked(appointmentsApi.get).mockResolvedValue({ ...slotA, encounter_uuid: "other-visit" });
    fireEvent.click(screen.getByRole("button", { name: "Открыть сохранённый приём" }));
    expect(await screen.findByDisplayValue("Saved elsewhere")).toBeInTheDocument();
  });

  const typeComplaint = (value: string) => fireEvent.change(screen.getByLabelText("Жалоба"), { target: { value } });

  it.each([
    ["autosave", null], ["manual save", "Начать консультацию"], ["completion", "Завершить"],
  ])("reports and restores patient A's text when a create fails after switching (%s)", async (_, button) => {
    const { slotA, slotB } = twoSlots();
    let fail!: (cause: Error) => void;
    const create = vi.spyOn(appointmentsApi, "createEncounter")
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }))
      .mockImplementation(() => new Promise(() => {}));
    setup(<EncounterWorkspace initialAppointmentId={slotA.uuid} />, [slotA, slotB]);
    expect(await screen.findByDisplayValue("Problem A")).toBeInTheDocument();
    typeComplaint("Text of A");
    if (button) fireEvent.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await chooseSlot(/Patient B/);
    expect(await screen.findByDisplayValue("Problem B")).toBeInTheDocument();
    fail(new ApiError("Сервер недоступен", 500));
    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent("Older patient · запись");
    expect(notice).toHaveTextContent("Сервер недоступен");
    expect(screen.getByLabelText("Жалоба")).toHaveValue("Problem B");
    fireEvent.click(screen.getByRole("button", { name: "Вернуться к приёму" }));
    expect(await screen.findByDisplayValue("Text of A")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Сервер недоступен");
  });

  it("restores the text after a 409 that arrived on another patient and keeps the conflict", async () => {
    const { slotA, slotB } = twoSlots();
    let fail!: (cause: Error) => void;
    vi.spyOn(appointmentsApi, "createEncounter")
      .mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
    setup(<EncounterWorkspace initialAppointmentId={slotA.uuid} />, [slotA, slotB]);
    expect(await screen.findByDisplayValue("Problem A")).toBeInTheDocument();
    typeComplaint("Text of A");
    fireEvent.click(screen.getByRole("button", { name: "Начать консультацию" }));
    await chooseSlot(/Patient B/);
    expect(await screen.findByDisplayValue("Problem B")).toBeInTheDocument();
    fail(new ApiError("По этой записи уже создан приём", 409));
    fireEvent.click(await screen.findByRole("button", { name: "Вернуться к приёму" }));
    expect(await screen.findByDisplayValue("Text of A")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Открыть сохранённый приём" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Завершить" })).toBeDisabled();
  });

  function existingVisit() {
    const { slotA, slotB } = twoSlots();
    const linked = { ...slotA, encounter_uuid: "visit-a" } as AppointmentRecord;
    vi.mocked(appointmentsApi.get).mockImplementation(async (id) => id === linked.uuid ? linked : slotB);
    vi.spyOn(encountersApi, "get").mockResolvedValue(visit("visit-a", patient.uuid, "Saved A"));
    let respond!: (record: EncounterRecord) => void;
    let fail!: (cause: Error) => void;
    const update = vi.spyOn(encountersApi, "update")
      .mockImplementationOnce(() => new Promise((resolve, reject) => { respond = resolve; fail = reject; }))
      .mockImplementation(async (_, body) => ({ ...visit("visit-a", patient.uuid, ""), ...body }) as EncounterRecord);
    setup(<EncounterWorkspace initialAppointmentId={linked.uuid} />, [linked, slotB]);
    return { update, respond: (record: EncounterRecord) => respond(record), fail: (cause: Error) => fail(cause) };
  }
  const typeRecommendations = (value: string) => fireEvent.change(screen.getByLabelText("Рекомендации владельцу"), { target: { value } });
  async function leaveAndReturn() {
    await chooseSlot(/Patient B/);
    expect(await screen.findByDisplayValue("Problem B")).toBeInTheDocument();
    await chooseSlot(/Older patient/);
  }

  it("reports and restores the text when an update fails after switching", async () => {
    const { update, fail } = existingVisit();
    expect(await screen.findByDisplayValue("Saved A")).toBeInTheDocument();
    typeRecommendations("Unsaved advice");
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await chooseSlot(/Patient B/);
    expect(await screen.findByDisplayValue("Problem B")).toBeInTheDocument();
    fail(new ApiError("Сервер недоступен", 500));
    expect(await screen.findByRole("alert")).toHaveTextContent("Older patient · запись");
    expect(screen.getByLabelText("Рекомендации владельцу")).toHaveValue("");
    await chooseSlot(/Older patient/);
    expect(await screen.findByDisplayValue("Unsaved advice")).toBeInTheDocument();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2), { timeout: 3000 });
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("keeps both edits when the visit is reopened while its update is running", async () => {
    const { update, respond } = existingVisit();
    expect(await screen.findByDisplayValue("Saved A")).toBeInTheDocument();
    typeRecommendations("Sent advice");
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await leaveAndReturn();
    expect(await screen.findByDisplayValue("Sent advice")).toBeInTheDocument();
    typeComplaint("Later complaint");
    // One save of a visit at a time: nothing is sent before the earlier response.
    await new Promise((resolve) => setTimeout(resolve, 1400));
    expect(update).toHaveBeenCalledTimes(1);
    respond({ ...visit("visit-a", patient.uuid, "Saved A"), recommendations: "Sent advice" });
    await waitFor(() => expect(update).toHaveBeenLastCalledWith("visit-a", expect.objectContaining({
      chief_complaint: "Later complaint", recommendations: "Sent advice",
    })), { timeout: 3000 });
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("drops unsaved clinical text when the staff session changes", async () => {
    const { update, fail } = existingVisit();
    bindStaffSession("doctor-1:clinic");
    expect(await screen.findByDisplayValue("Saved A")).toBeInTheDocument();
    typeRecommendations("Private text");
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await chooseSlot(/Patient B/);
    bindStaffSession(null);
    fail(new ApiError("Нет доступа", 401));
    await chooseSlot(/Older patient/);
    expect(await screen.findByDisplayValue("Saved A")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("Private text")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("searches the server for no-appointment patients", async () => {
    setup(<EncounterWorkspace />);
    fireEvent.change(screen.getByRole("textbox", { name: "Поиск пациента" }), { target: { value: "Older" } });
    await waitFor(() => expect(patientsApi.list).toHaveBeenCalledWith("Older"));
  });
  it("searches the server in the booking dialog", async () => {
    setup(<ScheduleBoard />);
    fireEvent.click(screen.getByRole("button", { name: "Новая запись" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Поиск пациента" }), { target: { value: "Older" } });
    await waitFor(() => expect(patientsApi.list).toHaveBeenCalledWith("Older"));
  });
  it("offers only bookable types for new appointments", async () => {
    setup(<ScheduleBoard />);
    fireEvent.click(screen.getByRole("button", { name: "Новая запись" }));
    const typeControl = screen.getByText("Консультация", { selector: "span" }).closest("button")!;
    fireEvent.click(typeControl);
    expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["Первичный", "Повторный", "Консультация", "Курирование"]);
  });
  it("keeps a legacy appointment type selectable while rescheduling", async () => {
    setup(<ScheduleBoard />, [{ ...appointment, visit_type: "recheck" }]);
    fireEvent.click(await screen.findByText("Повторный осмотр"));
    const typeControl = screen.getByText("Повторный осмотр", { selector: '[data-slot="select-value"]' }).closest("button")!;
    fireEvent.click(typeControl);
    expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["Первичный", "Повторный", "Консультация", "Курирование", "Повторный осмотр"]);
  });
});
