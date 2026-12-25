import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
function setup(element: React.ReactNode, appointments: AppointmentRecord[] = [],
  visits: () => Promise<EncounterRecord[]> = async () => []) {
  vi.spyOn(appointmentsApi, "list").mockResolvedValue(appointments);
  vi.spyOn(patientsApi, "list").mockImplementation(async (q) => q === "Older" ? [patient] : []);
  vi.spyOn(patientsApi, "get").mockResolvedValue(patient);
  vi.spyOn(encountersApi, "list").mockImplementation(visits);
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

  const pause = (ms = 1400) => new Promise((resolve) => setTimeout(resolve, ms));
  const complaintField = () => screen.findByLabelText("Жалоба");

  // A server that keeps one visit, so that lost fields are visible in it.
  function serverVisit() {
    const { slotA } = twoSlots();
    const linked = { ...slotA, encounter_uuid: "visit-a" } as AppointmentRecord;
    vi.mocked(appointmentsApi.get).mockResolvedValue(linked);
    let tick = 0;
    const server = { record: { ...visit("visit-a", patient.uuid, "Saved A"), updated_at: "2026-09-05T10:00:00Z" } as EncounterRecord };
    const write = (body: object) => {
      tick += 1;
      server.record = { ...server.record, ...body, updated_at: `2026-09-05T10:00:0${tick}Z` } as EncounterRecord;
      return server.record;
    };
    vi.spyOn(encountersApi, "get").mockImplementation(async () => server.record);
    const update = vi.spyOn(encountersApi, "update").mockImplementation(async (_, body) => write(body));
    const openFromSchedule = () => setup(<EncounterWorkspace initialAppointmentId={linked.uuid} />, [linked]);
    const openFromCard = () => setup(<EncounterWorkspace initialPatientId={patient.uuid} initialEncounterId="visit-a" />);
    return { server, write, update, openFromSchedule, openFromCard };
  }

  it("keeps one draft for a visit opened from the schedule and from the patient card", async () => {
    const { server, update, openFromSchedule, openFromCard } = serverVisit();
    openFromSchedule();
    expect(await screen.findByDisplayValue("Saved A")).toBeInTheDocument();
    typeRecommendations("Typed in the schedule");
    cleanup();
    openFromCard();
    expect(await screen.findByDisplayValue("Typed in the schedule")).toBeInTheDocument();
    typeComplaint("Typed in the card");
    await waitFor(() => expect(server.record.chief_complaint).toBe("Typed in the card"), { timeout: 3000 });
    cleanup();
    openFromSchedule();
    expect(await screen.findByDisplayValue("Typed in the card")).toBeInTheDocument();
    await pause();
    expect(server.record).toMatchObject({ chief_complaint: "Typed in the card", recommendations: "Typed in the schedule" });
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("holds one save lock for a visit across both entry points", async () => {
    const { write, update, openFromSchedule, openFromCard } = serverVisit();
    let respond!: () => void;
    update.mockImplementationOnce((_, body) => new Promise((resolve) => { respond = () => resolve(write(body)); }));
    openFromSchedule();
    expect(await screen.findByDisplayValue("Saved A")).toBeInTheDocument();
    typeRecommendations("First");
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1), { timeout: 3000 });
    cleanup();
    openFromCard();
    expect(await screen.findByDisplayValue("First")).toBeInTheDocument();
    typeComplaint("Second");
    await pause();
    expect(update).toHaveBeenCalledTimes(1);
    respond();
    await waitFor(() => expect(update).toHaveBeenLastCalledWith("visit-a", expect.objectContaining({
      chief_complaint: "Second", recommendations: "First",
    })), { timeout: 3000 });
  });

  it.each([
    ["merges fields another device changed", "Other device", true],
    ["asks instead of overwriting the same field", "Their advice", false],
  ])("%s under an unsaved draft", async (_, theirs, merges) => {
    const { server, write, update, openFromSchedule } = serverVisit();
    openFromSchedule();
    expect(await screen.findByDisplayValue("Saved A")).toBeInTheDocument();
    typeRecommendations("My advice");
    cleanup();
    write(merges ? { chief_complaint: theirs } : { recommendations: theirs });
    openFromSchedule();
    expect(await screen.findByDisplayValue("My advice")).toBeInTheDocument();
    if (merges) {
      await waitFor(() => expect(server.record).toMatchObject({ chief_complaint: theirs, recommendations: "My advice" }), { timeout: 3000 });
      expect(screen.getByLabelText("Жалоба")).toHaveValue(theirs);
      return;
    }
    expect(await screen.findByRole("alert", {}, { timeout: 3000 })).toHaveTextContent("изменён в другом месте");
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Рекомендации владельцу")).toHaveValue("My advice");
    fireEvent.click(screen.getByRole("button", { name: "Открыть сохранённый приём" }));
    expect(await screen.findByDisplayValue(theirs)).toBeInTheDocument();
  });

  // A restored draft whose verification GET is held, after another device changed the complaint.
  async function verifying() {
    const visitServer = serverVisit();
    const { server, write, openFromSchedule } = visitServer;
    const { slotB } = twoSlots();
    const linked = { ...slotB, uuid: "slot-a", patient_uuid: patient.uuid, patient, encounter_uuid: "visit-a", starts_at: appointment.starts_at } as AppointmentRecord;
    vi.mocked(appointmentsApi.get).mockImplementation(async (id) => id === linked.uuid ? linked : slotB);
    openFromSchedule();
    expect(await screen.findByDisplayValue("Saved A")).toBeInTheDocument();
    typeRecommendations("My advice");
    cleanup();
    write({ chief_complaint: "Other device" });
    const open = () => setup(<EncounterWorkspace initialAppointmentId={linked.uuid} />, [linked, slotB]);
    open();
    expect(await screen.findByDisplayValue("My advice")).toBeInTheDocument();
    let respond!: () => void;
    const reads = vi.mocked(encountersApi.get).mock.calls.length;
    vi.mocked(encountersApi.get).mockImplementationOnce(() => new Promise((resolve) => { respond = () => resolve(server.record); }));
    await waitFor(() => expect(encountersApi.get).toHaveBeenCalledTimes(reads + 1), { timeout: 3000 });
    return { ...visitServer, open, respond: () => respond() };
  }

  it.each(["leaving and returning", "a remount"])("keeps the other device's change across %s during the check", async (kind) => {
    const { server, update, respond, open } = await verifying();
    if (kind === "a remount") {
      cleanup();
      open();
    } else {
      await leaveAndReturn();
    }
    expect(await screen.findByDisplayValue("My advice")).toBeInTheDocument();
    respond();
    expect(await screen.findByDisplayValue("Other device")).toBeInTheDocument();
    await pause();
    expect(server.record).toMatchObject({ chief_complaint: "Other device", recommendations: "My advice" });
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("keeps text typed during the check together with the other device's change", async () => {
    const { update, respond } = await verifying();
    fireEvent.change(screen.getByLabelText("Что проверить"), { target: { value: "Typed meanwhile" } });
    respond();
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update).toHaveBeenNthCalledWith(1, "visit-a", expect.objectContaining({
      chief_complaint: "Other device", recommendations: "My advice", follow_up_task: "Typed meanwhile",
    }));
    expect(await screen.findByDisplayValue("Other device")).toBeInTheDocument();
    await pause();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("raises the conflict when text typed during the check clashes", async () => {
    const { update, respond } = await verifying();
    typeComplaint("Mine");
    respond();
    expect(await screen.findByRole("alert")).toHaveTextContent("изменён в другом месте");
    await pause();
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Жалоба")).toHaveValue("Mine");
    expect(screen.getByRole("button", { name: "Завершить" })).toBeDisabled();
  });

  it.each([false, true])("sends text typed during a PATCH once more, without a false conflict (remount: %s)", async (remount) => {
    const { server, write, update, openFromSchedule } = serverVisit();
    let respond!: () => void;
    update.mockImplementationOnce((_, body) => new Promise((resolve) => { respond = () => resolve(write(body)); }));
    openFromSchedule();
    expect(await screen.findByDisplayValue("Saved A")).toBeInTheDocument();
    typeRecommendations("First");
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1), { timeout: 3000 });
    if (remount) {
      cleanup();
      openFromSchedule();
      expect(await screen.findByDisplayValue("First")).toBeInTheDocument();
    }
    typeComplaint("Second");
    respond();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2), { timeout: 3000 });
    await pause();
    expect(update).toHaveBeenCalledTimes(2);
    expect(server.record).toMatchObject({ chief_complaint: "Second", recommendations: "First" });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  const openWalkIn = (visits?: () => Promise<EncounterRecord[]>) =>
    setup(<EncounterWorkspace initialPatientId={patient.uuid} />, [], visits);

  it.each(["walk-in", "appointment"])("adopts a %s visit created by a closed screen without a second POST", async (kind) => {
    const { slotA } = twoSlots();
    let respond!: () => void;
    const created = visit("new-visit", patient.uuid, "First text");
    const create = kind === "walk-in"
      ? vi.spyOn(encountersApi, "create") : vi.spyOn(appointmentsApi, "createEncounter");
    create.mockImplementation(() => new Promise((resolve) => { respond = () => resolve(created); }));
    const update = vi.spyOn(encountersApi, "update").mockResolvedValue(created);
    vi.spyOn(encountersApi, "get").mockResolvedValue(created);
    const open = () => kind === "walk-in" ? openWalkIn()
      : setup(<EncounterWorkspace initialAppointmentId={slotA.uuid} />, [slotA]);
    open();
    fireEvent.change(await complaintField(), { target: { value: "First text" } });
    fireEvent.click(screen.getByRole("button", { name: "Начать консультацию" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    cleanup();
    open();
    expect(await screen.findByDisplayValue("First text")).toBeInTheDocument();
    typeComplaint("Second text");
    await pause();
    respond();
    await waitFor(() => expect(update).toHaveBeenCalledWith("new-visit", expect.objectContaining({ chief_complaint: "Second text" })), { timeout: 3000 });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("shows a failed create on the screen that replaced the one that sent it", async () => {
    let fail!: () => void;
    const create = vi.spyOn(encountersApi, "create")
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new ApiError("Сервер недоступен", 500)); }))
      .mockImplementation(() => new Promise(() => {}));
    openWalkIn();
    fireEvent.change(await complaintField(), { target: { value: "Kept text" } });
    fireEvent.click(screen.getByRole("button", { name: "Начать консультацию" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    cleanup();
    openWalkIn();
    expect(await screen.findByDisplayValue("Kept text")).toBeInTheDocument();
    fail();
    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер недоступен");
    expect(screen.getByLabelText("Жалоба")).toHaveValue("Kept text");
  });

  it("starts a blank visit while the earlier one still has unsaved text", async () => {
    const first = visit("first-visit", patient.uuid, "First visit");
    const create = vi.spyOn(encountersApi, "create").mockResolvedValueOnce(first)
      .mockResolvedValue(visit("second-visit", patient.uuid, "Second visit"));
    const update = vi.spyOn(encountersApi, "update").mockRejectedValue(new ApiError("Сервер недоступен", 500));
    vi.spyOn(encountersApi, "get").mockResolvedValue(first);
    openWalkIn();
    fireEvent.change(await complaintField(), { target: { value: "First visit" } });
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(await screen.findByText("Изменения будут сохранены в существующий приём")).toBeInTheDocument();
    typeRecommendations("Only for the first visit");
    await waitFor(() => expect(update).toHaveBeenCalled(), { timeout: 3000 });
    cleanup();
    openWalkIn();
    expect(await complaintField()).toHaveValue("");
    expect(screen.getByLabelText("Рекомендации владельцу")).toHaveValue("");
    expect(screen.getByRole("alert")).toHaveTextContent("Сервер недоступен");
    update.mockClear();
    typeComplaint("Second visit");
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Вернуться к приёму" }));
    expect(await screen.findByDisplayValue("Only for the first visit")).toBeInTheDocument();
  });

  it.each(["loading", "failed"])("keeps a completed visit completed while its list is %s", async (state) => {
    const completed = {
      ...visit("done-visit", patient.uuid, "Done"), status: "completed",
      anamnesis_data: { version: 1, specialty: "general", answers: { q1: "yes" } },
    } as unknown as EncounterRecord;
    vi.spyOn(encountersApi, "create").mockResolvedValue(completed);
    vi.spyOn(encountersApi, "get").mockResolvedValue(completed);
    const update = vi.spyOn(encountersApi, "update").mockResolvedValue(completed);
    openWalkIn(() => state === "loading"
      ? new Promise(() => {}) : Promise.reject(new ApiError("Список недоступен", 400)));
    fireEvent.change(await complaintField(), { target: { value: "Done" } });
    fireEvent.click(screen.getByRole("button", { name: "Завершить" }));
    expect(await screen.findByText("Изменения будут сохранены в существующий приём")).toBeInTheDocument();
    typeRecommendations("After completion");
    await waitFor(() => expect(update).toHaveBeenCalledWith("done-visit", expect.objectContaining({
      status: "completed", anamnesis_data: expect.objectContaining({ answers: { q1: "yes" } }),
    })), { timeout: 3000 });
  });

  it("sends an offline-paused create to the patient it was typed for", async () => {
    const patientB = { ...patient, uuid: "patient-b", name: "Patient B" } as PatientRecord;
    const create = vi.spyOn(encountersApi, "create").mockResolvedValue(visit("visit-a", patient.uuid, "Text of A"));
    openWalkIn();
    vi.mocked(patientsApi.list).mockResolvedValue([patient, patientB]);
    fireEvent.change(await complaintField(), { target: { value: "Text of A" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Поиск пациента" }), { target: { value: "Patient" } });
    await waitFor(() => expect(patientsApi.list).toHaveBeenCalledWith("Patient"));
    try {
      onlineManager.setOnline(false);
      fireEvent.click(screen.getByRole("button", { name: "Начать консультацию" }));
      fireEvent.click(screen.getByRole("combobox", { name: "Пациент" }));
      fireEvent.click(await screen.findByRole("option", { name: /Patient B/ }));
      expect(create).not.toHaveBeenCalled();
    } finally {
      onlineManager.setOnline(true);
    }
    await waitFor(() => expect(create).toHaveBeenCalledWith(patient.uuid, expect.objectContaining({ chief_complaint: "Text of A" })));
    expect(create).toHaveBeenCalledTimes(1);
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
