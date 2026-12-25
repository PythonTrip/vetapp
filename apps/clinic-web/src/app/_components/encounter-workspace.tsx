"use client";

import * as React from "react";
import { useAuth } from "@/features/authentication/auth-provider";
import Link from "next/link";
import {
  CalendarCheck,
  Check,
  Loader2,
  UserRound,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { BookingSources } from "@/features/appointments/components/appointment-editor";
import { EncounterMessages } from "@/app/_components/encounter-messages";
import { VisitSummaryDialog } from "./visit-summary-dialog";
import { ClinicalTextarea } from "@/shared/ui/clinical-textarea";
import { PlanEditor } from "@/features/encounters/components/plan-editor";
import { ClinicalFormBuilder } from "@/features/clinical-builder/components/clinical-form-builder";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Skeleton } from "@/shared/ui/skeleton";
import { Slider } from "@/shared/ui/slider";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { appointmentsApi, type AppointmentRecord } from "@/features/appointments/api";
import { ApiError } from "@/shared/api/client";
import { staffSession } from "@/shared/lib/staff-session";
import {
  encounterDraft, mergeForms, onEncounterSaveSettled, putEncounterDraft, removeEncounterDraft,
  settleEncounterSave, useEncounterDrafts, type EncounterDraft, type ServerVersion,
} from "@/features/encounters/drafts";
import { encountersApi, type EncounterRecord, type EncounterSpecialty, type EncounterType, type EncounterWrite } from "@/features/encounters/api";
import { ENCOUNTER_TYPE_LABELS, SPECIALTY_LABELS } from "@/features/encounters/labels";
import { VISIT_TYPE_LABELS } from "@/features/appointments/labels";
import { formatDateTime, fromDateTimeLocal, toDateTimeLocal } from "@/shared/lib/date-time";
import { useAppointmentsQuery, useAppointmentQuery, useUpdateAppointment } from "@/features/appointments/hooks";
import { useEncounterQuery, useCreateEncounter, useEncountersQuery, useUpdateEncounter } from "@/features/encounters/hooks";
import { usePatientQuery, usePatientsQuery } from "@/features/patients/hooks";
import { useClinicalCatalogQuery, useEncounterTemplatesQuery } from "@/features/clinical-builder/hooks";
import { useDebouncedValue } from "@/shared/hooks/use-debounced-value";
import {
  adaptClinicalDocument,
  catalogFromRecords,
  createClinicalDocument,
  defaultTemplate,
  structuredTemplatesFromRecords,
  SYSTEM_CLINICAL_CATALOG,
  type ClinicalDocument,
} from "@/features/clinical-builder/model";
import { apiErrorMessage } from "@/shared/api/error-message";
import { speciesLabel } from "@/features/patients/form";
import { cn } from "@/shared/lib/utils";


function appointmentLabel(appointment: AppointmentRecord): string {
  return `${formatDateTime(appointment.starts_at)} · ${appointment.patient.name} · ${VISIT_TYPE_LABELS[appointment.visit_type]}`;
}

function objectRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function emptyForm() {
  return {
    specialty: "general" as EncounterSpecialty,
    type: "appointment" as EncounterType,
    occurredAt: toDateTimeLocal(new Date().toISOString()),
    chiefComplaint: "",
    anamnesisDoc: createClinicalDocument(defaultTemplate("general", "anamnesis")),
    examDoc: createClinicalDocument(defaultTemplate("general", "exam")),
    plan: "",
    recommendations: "",
    followUpOn: "",
    followUpTask: "",
    followUpDone: false,
    diagnoses: "",
    vasScore: null as number | null,
  };
}

type EncounterForm = ReturnType<typeof emptyForm>;

function formOf(encounter: EncounterRecord): EncounterForm {
  const documents = objectRecord(encounter.anamnesis_data?.documents);
  const freeText = encounter.anamnesis_data?.free_text;
  return {
    specialty: encounter.specialty,
    type: encounter.type,
    occurredAt: toDateTimeLocal(encounter.occurred_at),
    chiefComplaint: encounter.chief_complaint ?? "",
    anamnesisDoc: adaptClinicalDocument(
      documents.anamnesis,
      "anamnesis",
      encounter.specialty,
      encounter.anamnesis ?? (typeof freeText === "string" ? freeText : ""),
    ),
    examDoc: adaptClinicalDocument(
      documents.exam,
      "exam",
      encounter.specialty,
      encounter.exam ?? "",
    ),
    plan: encounter.plan ?? "",
    recommendations: encounter.recommendations ?? "",
    followUpOn: encounter.follow_up_on ?? "",
    followUpTask: encounter.follow_up_task ?? "",
    followUpDone: encounter.follow_up_done ?? false,
    diagnoses: encounter.diagnoses.join(", "),
    vasScore: encounter.vas_score,
  };
}

const versionOf = (encounter: EncounterRecord): ServerVersion<EncounterForm> =>
  ({ form: formOf(encounter), updatedAt: encounter.updated_at });

const CHANGED_ELSEWHERE = "Приём изменён в другом месте.";

type Props = {
  initialAppointmentId?: string;
  initialPatientId?: string;
  initialEncounterId?: string;
};

export function EncounterWorkspace({ initialAppointmentId, initialPatientId, initialEncounterId }: Props) {
  const [byAppointment, setByAppointment] = React.useState(Boolean(initialAppointmentId));
  const [appointmentId, setAppointmentId] = React.useState(initialAppointmentId ?? "");
  const [patientId, setPatientId] = React.useState(initialPatientId ?? "");
  const { user } = useAuth();
  const canSendVisitSummary = ["owner", "admin", "member"].includes(user?.organization?.org_role ?? "");
  const doctorName = user?.display_name || user?.email || "";
  const [editingEncounterId, setEditingEncounterId] = React.useState(initialEncounterId ?? "");
  const [form, setForm] = React.useState(emptyForm);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [contextQuery, setContextQuery] = React.useState("");
  const [pendingAction, setPendingAction] = React.useState<"complete" | null>(null);
  const [saveState, setSaveState] = React.useState<"idle" | "dirty" | "saving" | "saved" | "error">("idle");
  const loadedContext = React.useRef("");
  const lastPersistedForm = React.useRef("");
  const autosaveCallback = React.useRef<(() => Promise<void>) | null>(null);
  const [openedEncounterId, setOpenedEncounterId] = React.useState(initialEncounterId ?? "");
  const [linkConflict, setLinkConflict] = React.useState(false);
  // A response belongs to the screen only while the context that sent it is still selected.
  const contextGeneration = React.useRef(0);
  // The draft key of what the form holds now; its unsaved text is mirrored into the draft store.
  const screenScope = React.useRef("");
  const serverVersion = React.useRef<ServerVersion<EncounterForm> | null>(null);
  // A restored draft may be older than the server: verify before the first save.
  const unverified = React.useRef(false);
  // Whose text the form holds, for drafts that were never saved from this screen.
  const screenOwner = React.useRef({ appointmentId: "", patientId: "", label: "" });
  const drafts = useEncounterDrafts();
  const currentScope = editingEncounterId
    ? `visit:${editingEncounterId}`
    : byAppointment ? appointmentId && `appointment:${appointmentId}` : patientId && `new:${patientId}`;
  const queryClient = useQueryClient();

  const appointments = useAppointmentsQuery();
  const appointmentQuery = useAppointmentQuery(byAppointment ? appointmentId : "");
  const debouncedContextQuery = useDebouncedValue(contextQuery, 250);
  const patients = usePatientsQuery(byAppointment ? "" : debouncedContextQuery);
  const patientQuery = usePatientQuery(patientId);
  const linkedEncounterQuery = useEncounterQuery(byAppointment
    ? appointmentQuery.data?.encounter_uuid ?? ""
    : openedEncounterId);
  const patientEncounters = useEncountersQuery(patientId);
  const createEncounter = useCreateEncounter();
  const updateEncounter = useUpdateEncounter();
  const updateAppointment = useUpdateAppointment();
  const createLinkedEncounter = useMutation({
    mutationFn: (target: { appointmentId: string; patientId: string; body: EncounterWrite }) =>
      appointmentsApi.createEncounter(target.appointmentId, target.patientId, target.body),
  });
  const debouncedDoctorName = useDebouncedValue(doctorName, 250);
  const templateQuery = useEncounterTemplatesQuery(debouncedDoctorName);
  const clinicalCatalogQuery = useClinicalCatalogQuery(debouncedDoctorName);

  const clinicalCatalog = React.useMemo(() => {
    const custom = catalogFromRecords((clinicalCatalogQuery.data ?? []).filter(
      (item) => item.specialty == null || item.specialty === form.specialty,
    ));
    return {
      fields: [...SYSTEM_CLINICAL_CATALOG.fields, ...custom.fields],
      sections: [...SYSTEM_CLINICAL_CATALOG.sections, ...custom.sections],
      templates: [
        ...SYSTEM_CLINICAL_CATALOG.templates,
        ...structuredTemplatesFromRecords(templateQuery.data ?? []),
      ],
    };
  }, [clinicalCatalogQuery.data, form.specialty, templateQuery.data]);

  const selectedAppointment = appointmentQuery.data ?? null;
  const selectedPatient = patientQuery.data ?? (patients.data ?? []).find((item) => item.uuid === patientId) ?? selectedAppointment?.patient ?? null;
  const editingRecord = patientEncounters.data?.find((item) => item.uuid === editingEncounterId)
    ?? (linkedEncounterQuery.data?.uuid === editingEncounterId ? linkedEncounterQuery.data : null);
  const normalizedContextQuery = contextQuery.trim().toLocaleLowerCase("ru");
  const appointmentOptions = [...(selectedAppointment ? [selectedAppointment] : []),
    ...(appointments.data ?? []).filter((item) => item.uuid !== selectedAppointment?.uuid)];
  const filteredAppointments = appointmentOptions.filter((appointment) => {
    if (appointment.uuid === appointmentId) return true;
    if (!normalizedContextQuery) return true;
    return appointmentLabel(appointment).toLocaleLowerCase("ru").includes(normalizedContextQuery);
  });
  const filteredPatients = [...(selectedPatient ? [selectedPatient] : []),
    ...(patients.data ?? []).filter((item) => item.uuid !== selectedPatient?.uuid)];
  const patientName = selectedPatient?.name ?? "Пациент";
  const visitTime = byAppointment && selectedAppointment ? formatDateTime(selectedAppointment.starts_at) : "";
  React.useEffect(() => {
    screenOwner.current = {
      appointmentId: byAppointment ? appointmentId : "",
      patientId,
      label: `${patientName} · ${visitTime ? `запись ${visitTime}` : "без записи"}`,
    };
  });
  const contextReady = Boolean(selectedPatient) && (!byAppointment || Boolean(selectedAppointment
    && selectedAppointment.patient_uuid === patientId
    && (!selectedAppointment.encounter_uuid || linkedEncounterQuery.data)))
    && (!openedEncounterId || byAppointment || Boolean(linkedEncounterQuery.data));

  const loadEncounter = React.useCallback((encounter: EncounterRecord) => {
    const version = versionOf(encounter);
    serverVersion.current = version;
    unverified.current = false;
    setEditingEncounterId(encounter.uuid);
    setForm(version.form);
    lastPersistedForm.current = JSON.stringify(version.form);
    setSaveState("saved");
  }, []);

  const restoreDraft = React.useCallback((draft: EncounterDraft<EncounterForm>) => {
    serverVersion.current = draft.server;
    unverified.current = true;
    setEditingEncounterId(draft.encounterId);
    setForm(draft.form);
    lastPersistedForm.current = draft.persisted;
    setSaveState(draft.error ? "error" : "dirty");
    setFormError(draft.error);
    setLinkConflict(draft.conflict);
  }, []);

  // Declared before the loading effects, so it never mirrors a form that is about to be replaced.
  React.useEffect(() => {
    const scope = screenScope.current;
    if (!scope) return;
    const draft = encounterDraft(scope);
    const persisted = lastPersistedForm.current;
    if (!draft?.saving && !draft?.conflict && JSON.stringify(form) === persisted) {
      removeEncounterDraft(scope);
      return;
    }
    putEncounterDraft(scope, {
      saving: false, conflict: false, error: null,
      ...draft, ...screenOwner.current, form, persisted, server: serverVersion.current, encounterId: editingEncounterId,
    });
  }, [form, editingEncounterId]);

  React.useEffect(() => onEncounterSaveSettled<EncounterForm>((result) => {
    if (screenScope.current !== result.from) return false;
    if ("error" in result) {
      if (result.conflict) setLinkConflict(true);
      setFormError(result.error);
      setSaveState("error");
      return true;
    }
    if ("merged" in result) {
      // The base moves only together with the form that already holds the merge.
      if (result.merged) {
        serverVersion.current = result.merged.server;
        setForm(result.merged.form);
      }
      unverified.current = false;
      return true;
    }
    // Also adopts a visit created by a screen that has since been closed.
    screenScope.current = `visit:${result.encounterId}`;
    serverVersion.current = result.server;
    unverified.current = false;
    loadedContext.current = `encounter:${result.encounterId}`;
    lastPersistedForm.current = result.persisted;
    setEditingEncounterId(result.encounterId);
    setFormError(null);
    setSaveState("saved");
    return true;
  }), []);

  React.useEffect(() => {
    if (byAppointment || openedEncounterId || editingEncounterId || !patientId) return;
    const scope = `new:${patientId}`;
    if (screenScope.current === scope) return;
    screenScope.current = scope;
    const draft = encounterDraft<EncounterForm>(scope);
    if (draft) restoreDraft(draft);
  }, [byAppointment, openedEncounterId, editingEncounterId, patientId, restoreDraft]);

  React.useEffect(() => {
    // After a conflict the typed text stays until the doctor opens the saved visit.
    if (!selectedAppointment || linkConflict) return;
    setPatientId(selectedAppointment.patient_uuid);
    const linked = linkedEncounterQuery.data;
    const key = linked ? `encounter:${linked.uuid}` : `appointment:${selectedAppointment.uuid}`;
    if (loadedContext.current === key) return;
    if (selectedAppointment.encounter_uuid && !linked) return;
    loadedContext.current = key;
    const slot = `appointment:${selectedAppointment.uuid}`;
    const pending = encounterDraft<EncounterForm>(slot);
    if (pending) {
      screenScope.current = slot;
      restoreDraft(pending);
      // The appointment got another visit while this text was unsaved.
      setLinkConflict(pending.conflict || Boolean(!pending.saving && linked));
      return;
    }
    if (linked) {
      screenScope.current = `visit:${linked.uuid}`;
      const draft = encounterDraft<EncounterForm>(screenScope.current);
      if (draft) restoreDraft(draft);
      else loadEncounter(linked);
      return;
    }
    screenScope.current = slot;
    serverVersion.current = null;
    setEditingEncounterId("");
    const nextForm = {
      ...emptyForm(),
      type: "appointment" as EncounterType,
      occurredAt: toDateTimeLocal(selectedAppointment.starts_at),
      chiefComplaint: selectedAppointment.owner_problem?.trim() || (selectedAppointment.source_contact_uuid ? selectedAppointment.notes ?? "" : ""),
    };
    setForm(nextForm);
    lastPersistedForm.current = JSON.stringify(nextForm);
    setSaveState("idle");
  }, [loadEncounter, restoreDraft, selectedAppointment, linkedEncounterQuery.data, linkConflict]);

  React.useEffect(() => {
    if (byAppointment || !openedEncounterId) return;
    const encounter = linkedEncounterQuery.data;
    if (!encounter || loadedContext.current === `encounter:${encounter.uuid}`) return;
    loadedContext.current = `encounter:${encounter.uuid}`;
    screenScope.current = `visit:${encounter.uuid}`;
    const draft = encounterDraft<EncounterForm>(screenScope.current);
    if (draft) restoreDraft(draft);
    else loadEncounter(encounter);
  }, [byAppointment, openedEncounterId, loadEncounter, restoreDraft, linkedEncounterQuery.data]);

  function resetContext(loadedKey: string) {
    contextGeneration.current += 1;
    screenScope.current = "";
    serverVersion.current = null;
    unverified.current = false;
    loadedContext.current = loadedKey;
    setOpenedEncounterId("");
    setEditingEncounterId("");
    const nextForm = emptyForm();
    setForm(nextForm);
    lastPersistedForm.current = JSON.stringify(nextForm);
    setSaveState("idle");
    setFormError(null);
    setPendingAction(null);
    setLinkConflict(false);
  }

  function changeMode(next: boolean) {
    resetContext("");
    setByAppointment(next);
    setContextQuery("");
    setAppointmentId("");
    setPatientId("");
  }

  function selectPatient(nextPatientId: string) {
    resetContext(`patient:${nextPatientId}`);
    setByAppointment(false);
    setPatientId(nextPatientId);
    screenScope.current = `new:${nextPatientId}`;
    const draft = encounterDraft<EncounterForm>(screenScope.current);
    if (draft) restoreDraft(draft);
  }

  function selectAppointment(nextAppointmentId: string) {
    resetContext("");
    setByAppointment(true);
    setAppointmentId(nextAppointmentId);
    setPatientId("");
  }

  function returnToDraft(draft: EncounterDraft) {
    if (draft.appointmentId) selectAppointment(draft.appointmentId);
    else if (!draft.encounterId) selectPatient(draft.patientId);
    else {
      resetContext("");
      setByAppointment(false);
      setPatientId(draft.patientId);
      setOpenedEncounterId(draft.encounterId);
    }
  }

  async function openSavedEncounter() {
    const generation = contextGeneration.current;
    const scope = screenScope.current;
    try {
      // Keep the typed text until the server returns what replaces it.
      if (editingEncounterId) {
        const saved = await encountersApi.get(editingEncounterId);
        if (contextGeneration.current !== generation) return;
        queryClient.setQueryData(["encounter", saved.uuid], saved);
        removeEncounterDraft(scope);
        loadEncounter(saved);
      } else {
        const { data } = await appointmentQuery.refetch();
        if (contextGeneration.current !== generation || !data?.encounter_uuid) return;
        removeEncounterDraft(scope);
        screenScope.current = "";
        loadedContext.current = "";
      }
      // The doctor was warned: the saved visit replaces the unsaved text.
      setFormError(null);
      setLinkConflict(false);
    } catch (cause) {
      if (contextGeneration.current === generation) setFormError(apiErrorMessage(cause));
    }
  }

  async function saveEncounter(finalize: boolean, silent = false, startConsultation = false) {
    if (!contextReady || linkConflict) return;
    const generation = contextGeneration.current;
    const scope = currentScope;
    // Saves of one visit go one at a time, however it was opened.
    if (encounterDraft(scope)?.saving) return;
    const isCurrent = () => contextGeneration.current === generation;
    if (!patientId) {
      setFormError(byAppointment ? "Выберите запись" : "Выберите пациента");
      return;
    }
    if (byAppointment && !appointmentId) {
      setFormError("Выберите запись, по которой проводится приём");
      return;
    }
    setFormError(null);
    if (finalize) setPendingAction("complete");
    if (!finalize) setSaveState("saving");
    const target = {
      patientId,
      appointmentId: byAppointment ? appointmentId : "",
      appointment: byAppointment ? selectedAppointment : null,
      encounterId: editingEncounterId,
      form,
      known: serverVersion.current,
    };
    const owner = staffSession();
    const label = `${selectedPatient?.name ?? "Пациент"} · ${target.appointment
      ? `запись ${formatDateTime(target.appointment.starts_at)}` : "без записи"}`;
    screenScope.current = scope;
    putEncounterDraft(scope, {
      form: target.form, persisted: lastPersistedForm.current, server: target.known,
      encounterId: target.encounterId, appointmentId: target.appointmentId,
      patientId: target.patientId, label, saving: true, conflict: false, error: null,
    });
    let key = scope;
    try {
      let outgoing = target.form;
      let record = editingRecord;
      // Status and answers come from the saved visit, so never save an existing one blind.
      if (target.encounterId && (unverified.current || !record)) {
        record = await encountersApi.get(target.encounterId);
        if (staffSession() !== owner) return;
        queryClient.setQueryData(["encounter", record.uuid], record);
        const { known } = target;
        // The stored draft holds the latest text, whichever screen typed it.
        const draft = encounterDraft<EncounterForm>(scope);
        if (!draft) return;
        let merged: { form: EncounterForm; server: ServerVersion<EncounterForm> } | null = null;
        if (known && Date.parse(record.updated_at) > Date.parse(known.updatedAt)) {
          const server = versionOf(record);
          const form = mergeForms(known.form, draft.form, server.form);
          if (!form) throw new ApiError(CHANGED_ELSEWHERE, 409);
          merged = { form, server };
          outgoing = form;
          putEncounterDraft(scope, { ...draft, ...merged });
        }
        settleEncounterSave({ from: scope, merged });
      }
      const sent = JSON.stringify(outgoing);
      const payload: EncounterWrite = {
        specialty: outgoing.specialty,
        type: outgoing.type,
        status: finalize || record?.status === "completed" ? "completed" : startConsultation || record?.status === "in_progress" ? "in_progress" : "draft",
        chief_complaint: outgoing.chiefComplaint.trim() || null,
        anamnesis: outgoing.anamnesisDoc.finalText.trim() || null,
        anamnesis_data: {
          version: 1,
          specialty: outgoing.specialty,
          answers: objectRecord(record?.anamnesis_data?.answers),
          free_text: outgoing.anamnesisDoc.finalText.trim() || null,
          documents: {
            anamnesis: outgoing.anamnesisDoc,
            exam: outgoing.examDoc,
          },
        },
        exam: outgoing.examDoc.finalText.trim() || null,
        plan: outgoing.plan.trim() || null,
        recommendations: outgoing.recommendations.trim() || null,
        follow_up_on: outgoing.followUpOn || null,
        follow_up_task: outgoing.followUpTask.trim() || null,
        follow_up_done: Boolean(outgoing.followUpOn && outgoing.followUpDone),
        diagnoses: outgoing.diagnoses.split(",").map((item) => item.trim()).filter(Boolean),
        vas_score: outgoing.vasScore,
        occurred_at: outgoing.occurredAt ? fromDateTimeLocal(outgoing.occurredAt) : new Date().toISOString(),
      };
      let saved: EncounterRecord;
      if (target.encounterId) {
        saved = await updateEncounter.mutateAsync({ id: target.encounterId, body: payload });
      } else if (target.appointmentId) {
        saved = await createLinkedEncounter.mutateAsync({
          appointmentId: target.appointmentId, patientId: target.patientId, body: payload,
        });
      } else {
        saved = await createEncounter.mutateAsync({ patientId: target.patientId, body: payload });
      }
      if (staffSession() !== owner) return;
      // Caches are keyed by id, so they are safe to refresh even for a stale response.
      queryClient.setQueryData(["encounter", saved.uuid], saved);
      queryClient.setQueryData<EncounterRecord[]>(["encounters", target.patientId], (list) => list
        && [saved, ...list.filter((item) => item.uuid !== saved.uuid)]);
      void queryClient.invalidateQueries({ queryKey: ["encounters", target.patientId] });
      void queryClient.invalidateQueries({ queryKey: ["encounters", "work"] });
      if (target.appointmentId && !target.encounterId) {
        queryClient.setQueryData<AppointmentRecord>(["appointment", target.appointmentId], (current) => current
          && { ...current, encounter_uuid: saved.uuid, status: finalize ? "completed" : current.status });
        void queryClient.invalidateQueries({ queryKey: ["appointments"] });
      }
      // The draft and its lock now belong to the visit, not to the slot it was created from.
      const version = versionOf(saved);
      const visit = `visit:${saved.uuid}`;
      const draft = encounterDraft(scope);
      if (draft) {
        if (visit !== scope) removeEncounterDraft(scope);
        if (visit === scope || !encounterDraft(visit)) {
          putEncounterDraft(visit, { ...draft, persisted: sent, server: version, encounterId: saved.uuid });
          key = visit;
        }
      }
      settleEncounterSave({ from: scope, encounterId: saved.uuid, persisted: sent, server: version });
      // An existing visit is completed explicitly; a new one is completed by the create itself.
      if (finalize && target.encounterId && target.appointmentId && target.appointment?.status !== "completed") {
        await updateAppointment.mutateAsync({
          id: target.appointmentId,
          body: { encounter_uuid: saved.uuid, status: "completed" },
        });
        if (staffSession() !== owner) return;
      }
      const rest = key === visit ? encounterDraft(visit) : undefined;
      if (rest) {
        // Text typed while the request was running stays and is saved next.
        if (JSON.stringify(rest.form) === sent) removeEncounterDraft(visit);
        else putEncounterDraft(visit, { ...rest, saving: false });
      }
      if (!silent && isCurrent()) {
        toast.success(
          finalize
            ? target.appointmentId
              ? "Приём завершён и связан с записью"
              : "Приём завершён"
            : startConsultation ? "Консультация началась" : "Приём сохранён",
        );
      }
    } catch (cause) {
      if (staffSession() !== owner) return;
      const message = apiErrorMessage(cause);
      const conflict = cause instanceof ApiError && cause.status === 409
        && Boolean(target.appointmentId || cause.message === CHANGED_ELSEWHERE);
      const draft = encounterDraft(key);
      if (draft) putEncounterDraft(key, { ...draft, saving: false, conflict, error: message });
      if (!settleEncounterSave({ from: key, error: message, conflict })) toast.error(`Не сохранено: ${label}. ${message}`);
    } finally {
      if (finalize && isCurrent()) setPendingAction(null);
    }
  }

  const unsaved = Object.entries(drafts).filter(([scope, draft]) =>
    (draft.error || !draft.saving) && !(scope === currentScope && contextReady));
  const saveInFlight = !contextReady || linkConflict || Boolean(drafts[currentScope]?.saving) || createEncounter.isPending || createLinkedEncounter.isPending
    || updateEncounter.isPending || updateAppointment.isPending;
  const saveContext = byAppointment && selectedAppointment
    ? `${selectedPatient?.name ?? "Пациент"} · ${formatDateTime(selectedAppointment.starts_at)}`
    : `${selectedPatient?.name ?? "Пациент"} · без записи`;
  const formFingerprint = React.useMemo(() => JSON.stringify(form), [form]);

  React.useEffect(() => {
    autosaveCallback.current = async () => saveEncounter(false, true);
  });

  React.useEffect(() => {
    if (!patientId || (byAppointment && !appointmentId)) return;
    if (formFingerprint === lastPersistedForm.current) return;
    setSaveState("dirty");
    if (saveInFlight) return;
    const handle = window.setTimeout(() => {
      void autosaveCallback.current?.();
    }, 1100);
    return () => window.clearTimeout(handle);
  }, [appointmentId, byAppointment, formFingerprint, patientId, saveInFlight]);

  return (
    <div className="mx-auto min-w-0 w-full max-w-[1600px] space-y-5 p-3 sm:p-5 lg:p-7">
      <header className="rounded-xl border bg-card">
        <div className="flex flex-col gap-5 p-4 sm:p-5 lg:flex-row lg:items-start lg:justify-between lg:p-6">
          <h1 className="workspace-title">Клинический приём</h1>
          <div className="hidden flex-wrap gap-2 sm:flex">
            {selectedPatient ? (
              <Button asChild variant="secondary">
                <Link href={`/patients/${selectedPatient.uuid}`}>
                  <UserRound className="h-4 w-4" /> Карточка пациента
                </Link>
              </Button>
            ) : null}
            <Button type="button" onClick={() => void saveEncounter(true)} disabled={saveInFlight}>
              {pendingAction === "complete" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Завершить приём
            </Button>
          </div>
        </div>

        <div className="grid min-w-0 grid-cols-1 border-t [&>div]:min-w-0 lg:grid-cols-[auto_minmax(18rem,1.35fr)_minmax(15rem,1fr)]">
          <div className="flex items-center gap-1 border-b p-3 lg:border-b-0 lg:border-r">
            <button type="button" onClick={() => changeMode(true)} aria-pressed={byAppointment} className={cn("min-h-10 rounded-lg px-3 py-2 text-xs font-semibold transition-colors", byAppointment ? "bg-accent text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
              По записи
            </button>
            <button type="button" onClick={() => changeMode(false)} aria-pressed={!byAppointment} className={cn("min-h-10 rounded-lg px-3 py-2 text-xs font-semibold transition-colors", !byAppointment ? "bg-accent text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
              Без записи
            </button>
          </div>
          <div className="border-b p-3 lg:border-b-0 lg:border-r">
            <Input
              value={contextQuery}
              onChange={(event) => setContextQuery(event.target.value)}
              placeholder={byAppointment ? "Найти запись" : "Найти пациента"}
              className="mb-2"
              aria-label={byAppointment ? "Поиск записи" : "Поиск пациента"}
            />
            {byAppointment ? (
              <Select value={appointmentId} onValueChange={selectAppointment}>
                <SelectTrigger aria-label="Запись на приём">
                  <SelectValue placeholder="Выберите запись" />
                </SelectTrigger>
                <SelectContent>
                  {filteredAppointments.map((appointment) => (
                    <SelectItem key={appointment.uuid} value={appointment.uuid}>{appointmentLabel(appointment)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Select value={patientId} onValueChange={selectPatient}>
                <SelectTrigger aria-label="Пациент">
                  <SelectValue placeholder="Выберите пациента" />
                </SelectTrigger>
                <SelectContent>
                  {filteredPatients.map((patient) => (
                    <SelectItem key={patient.uuid} value={patient.uuid}>{patient.name} · {patient.client.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div className="flex items-center gap-2 p-3">
            <UserRound className="h-4 w-4 shrink-0 text-muted-foreground" />
            <Input value={doctorName} readOnly placeholder="Имя врача для личных шаблонов" aria-label="Имя врача" />
          </div>
        </div>
      </header>

      {formError ? <p className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive" role="alert">{formError}</p> : null}
      {unsaved.map(([scope, draft]) => (
        <div key={scope} role={draft.error ? "alert" : "status"} className={cn("flex flex-wrap items-center gap-3 rounded-xl p-3 text-sm", draft.error ? "bg-destructive/10 text-destructive" : "border")}>
          <p>Не сохранён приём: {draft.label || "открытый ранее"}. {draft.error} Введённый текст остаётся в этой вкладке до сохранения.</p>
          <Button type="button" variant="secondary" onClick={() => returnToDraft(draft)}>Вернуться к приёму</Button>
        </div>
      ))}
      {linkConflict ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border p-3 text-sm">
          <p>{editingEncounterId ? CHANGED_ELSEWHERE : "По этой записи уже есть приём."} Скопируйте несохранённый текст: сохранённый приём заменит его на экране.</p>
          <Button type="button" variant="secondary" onClick={() => void openSavedEncounter()}>Открыть сохранённый приём</Button>
        </div>
      ) : null}
      {[appointmentQuery, patientQuery, linkedEncounterQuery, patients].filter((query) => query.isError).map((query, index) => (
        <p key={index} role="alert" className="text-sm text-destructive">{apiErrorMessage(query.error)}</p>
      ))}

      {contextReady && selectedPatient ? (
        <div className="grid min-w-0 grid-cols-1 gap-3 rounded-xl border bg-card p-4 [&>div]:min-w-0 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><UserRound className="h-4 w-4" /></span>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">{selectedPatient.name}</p>
              <p className="break-words text-xs text-muted-foreground">{speciesLabel(selectedPatient.species)} · {selectedPatient.breed || "порода не указана"} · {selectedPatient.client.name}</p>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="encounter-specialty">Специальность</Label>
            <Select value={form.specialty} onValueChange={(value) => setForm((current) => {
              const specialty = value as EncounterSpecialty;
              return {
                ...current,
                specialty,
                anamnesisDoc: current.anamnesisDoc.values.length
                  ? current.anamnesisDoc
                  : createClinicalDocument(defaultTemplate(specialty, "anamnesis")),
                examDoc: current.examDoc.values.length
                  ? current.examDoc
                  : createClinicalDocument(defaultTemplate(specialty, "exam")),
              };
            })}>
              <SelectTrigger id="encounter-specialty"><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(SPECIALTY_LABELS).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="encounter-type">Тип приёма</Label>
            <Select value={form.type} onValueChange={(value) => setForm((current) => ({ ...current, type: value as EncounterType }))}>
              <SelectTrigger id="encounter-type"><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(ENCOUNTER_TYPE_LABELS).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="encounter-date">Дата и время</Label>
            <Input id="encounter-date" className="min-w-0 max-w-full" type="datetime-local" value={form.occurredAt} onChange={(event) => setForm((current) => ({ ...current, occurredAt: event.target.value }))} />
          </div>
        </div>
      ) : appointments.isPending || patients.isPending || appointmentQuery.isFetching || patientQuery.isFetching || linkedEncounterQuery.isFetching ? (
        <Skeleton className="h-24 w-full" />
      ) : (
        <div className="rounded-xl border border-dashed px-5 py-10 text-center">
          <CalendarCheck className="mx-auto h-7 w-7 text-muted-foreground" />
          <p className="mt-3 font-medium">Выберите запись или пациента</p>
          <p className="mt-1 text-sm text-muted-foreground">После выбора откроются данные и редактор приёма.</p>
        </div>
      )}

      {contextReady && selectedPatient ? (
        <>
          {canSendVisitSummary && editingRecord?.status === "completed" && (
            <div>
              <VisitSummaryDialog key={editingRecord.uuid} encounter={editingRecord} clientId={selectedPatient.client_uuid} />
            </div>
          )}
          {!editingEncounterId && selectedAppointment && <BookingSources appointment={selectedAppointment} />}
          {editingEncounterId ? (
            <EncounterMessages key={editingEncounterId} encounterId={editingEncounterId} patientId={selectedPatient.uuid} />
          ) : null}
          <section className="grid min-w-0 grid-cols-1 gap-4 rounded-xl border bg-card p-4 [&>div]:min-w-0 sm:p-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
            <div className="space-y-2">
              <Label htmlFor="chief-complaint">Жалоба</Label>
              <ClinicalTextarea rows={1} id="chief-complaint" value={form.chiefComplaint} onChange={(event) => setForm((current) => ({ ...current, chiefComplaint: event.target.value }))} placeholder="Основная причина обращения" />
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between"><Label>VAS зуда</Label><span className="text-sm font-semibold text-primary">{form.vasScore ?? "—"}</span></div>
              {form.vasScore == null ? (
                <Button type="button" variant="outline" size="sm" onClick={() => setForm((current) => ({ ...current, vasScore: 1 }))}>
                  Указать VAS
                </Button>
              ) : (
                <>
                  <Slider min={1} max={10} step={1} value={[form.vasScore]} onValueChange={([value]) => setForm((current) => ({ ...current, vasScore: value ?? 1 }))} aria-label="VAS зуда от 1 до 10" />
                  <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={() => setForm((current) => ({ ...current, vasScore: null }))}>Не указывать</button>
                </>
              )}
            </div>
          </section>

          <ClinicalFormBuilder
            kind="anamnesis"
            specialty={form.specialty}
            value={form.anamnesisDoc}
            catalog={clinicalCatalog}
            doctorName={doctorName}
            saveState={saveState}
            onChange={(anamnesisDoc: ClinicalDocument) => setForm((current) => ({ ...current, anamnesisDoc }))}
          />

          <ClinicalFormBuilder
            kind="exam"
            specialty={form.specialty}
            value={form.examDoc}
            catalog={clinicalCatalog}
            doctorName={doctorName}
            saveState={saveState}
            onChange={(examDoc: ClinicalDocument) => setForm((current) => ({ ...current, examDoc }))}
          />

          <PlanEditor
            value={form.plan}
            onChange={(plan) => setForm((current) => ({ ...current, plan }))}
          />

          <section className="space-y-3 rounded-xl border bg-card p-4 sm:p-5">
            <Label htmlFor="recommendations">Рекомендации владельцу</Label>
            <ClinicalTextarea id="recommendations" value={form.recommendations}
              placeholder="Что делать дома и когда обратиться повторно"
              onChange={event => setForm(current => ({ ...current, recommendations: event.target.value }))} />
            <div className="grid items-end gap-3 border-t pt-4 sm:grid-cols-[12rem_1fr]">
              <div className="space-y-2">
                <Label htmlFor="follow-up-on">Дата контроля</Label>
                <Input id="follow-up-on" type="date" value={form.followUpOn}
                  onChange={event => setForm(current => ({ ...current, followUpOn: event.target.value, followUpDone: false }))} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="follow-up-task">Что проверить</Label>
                <Input id="follow-up-task" value={form.followUpTask}
                  onChange={event => setForm(current => ({ ...current, followUpTask: event.target.value }))} />
              </div>
            </div>
            {form.followUpOn ? <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.followUpDone}
                onChange={event => setForm(current => ({ ...current, followUpDone: event.target.checked }))} />
              Контроль выполнен
            </label> : form.followUpTask && <p className="text-sm text-muted-foreground">Укажите дату, чтобы задача появилась на странице «Сегодня».</p>}
          </section>

          <section className="rounded-xl border bg-card p-4 sm:p-5">
            <Label htmlFor="encounter-diagnoses">Диагнозы</Label>
            <Input id="encounter-diagnoses" value={form.diagnoses} onChange={(event) => setForm((current) => ({ ...current, diagnoses: event.target.value }))} placeholder="Укажите диагнозы через запятую" className="mt-2" />
          </section>

          {templateQuery.isError ? <p className="text-sm text-destructive" role="alert">{apiErrorMessage(templateQuery.error)}</p> : null}
          <div className="sticky bottom-3 z-20 flex flex-col gap-2 rounded-xl border bg-card p-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="px-1 text-xs text-muted-foreground">
              <span className="font-semibold text-foreground">{saveContext}</span>
              <span className="block">{editingEncounterId ? "Изменения будут сохранены в существующий приём" : "Будет создан новый приём"}</span>
            </p>
            <div className="flex flex-wrap items-center gap-3">
              {editingRecord?.status === "completed" && selectedPatient && <Button asChild variant="secondary" className="min-h-11"><Link href={`/patients/${selectedPatient.uuid}?tab=gallery`}>Подготовить результаты</Link></Button>}
              <span className="hidden text-xs text-muted-foreground sm:inline">{saveState === "saving" ? "Сохраняем изменения…" : saveState === "error" ? "Автосохранение не удалось" : "Черновик сохраняется автоматически"}</span>
              {editingRecord?.status !== "completed" && editingRecord?.status !== "in_progress" && <Button type="button" variant="secondary" className="min-h-11" disabled={saveInFlight} onClick={() => void saveEncounter(false, false, true)}>Начать консультацию</Button>}
              {editingRecord?.status === "in_progress" && <span className="text-sm text-foreground">Идёт консультация</span>}
              <Button type="button" className="flex-1 sm:flex-none" onClick={() => void saveEncounter(true)} disabled={saveInFlight}>{pendingAction === "complete" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Завершить</Button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
