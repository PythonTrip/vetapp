"use client";

import Link from "next/link";
import * as React from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Textarea } from "@/shared/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import type { AppointmentRecord, AppointmentStatus, BookableVisitType, VisitType } from "@/features/appointments/api";
import type { PatientRecord } from "@/features/patients/api";
import { APPOINTMENT_STATUS_LABELS, BOOKABLE_VISIT_TYPES, VISIT_TYPE_LABELS } from "@/features/appointments/labels";
import { formatDateTime, fromDateTimeLocal, toDateTimeLocal } from "@/shared/lib/date-time";
import { useAppointmentsQuery, useCreateAppointment, useUpdateAppointment } from "@/features/appointments/hooks";
import { usePatientsQuery, usePatientQuery } from "@/features/patients/hooks";
import { useDebouncedValue } from "@/shared/hooks/use-debounced-value";
import { apiErrorMessage } from "@/shared/api/error-message";

function UpcomingVisit({ patientId }: { patientId: string }) {
  const [from] = React.useState(() => new Date().toISOString());
  const visits = useAppointmentsQuery({ patientId, from });
  const next = visits.data?.filter(v => v.status === "scheduled" && v.encounter_status !== "completed")
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))[0];
  if (visits.isError) return <p role="alert">Не удалось проверить ближайшие записи.</p>;
  if (!next) return null;
  return <p className="rounded-md bg-muted p-2 text-sm" role="status">Уже есть запись на {formatDateTime(next.starts_at)} · {VISIT_TYPE_LABELS[next.visit_type]}</p>;
}

export function BookingSources({ appointment }: { appointment: AppointmentRecord }) {
  const ids = appointment.source_message_ids;
  if (!appointment.source_contact_uuid || !ids?.length) return null;
  return (
    <div className="flex flex-wrap gap-2 text-sm">
      <span>Обращение{appointment.request_started_at && ` · ${formatDateTime(appointment.request_started_at)}`}</span>
      {ids.map((id, index) => (
        <Link key={id} className="text-primary underline" href={`/messages?contact=${appointment.source_contact_uuid}&message=${id}`}>
          {ids.length === 1 ? "К сообщению" : `Сообщение ${index + 1}`}
        </Link>
      ))}
    </div>
  );
}

export function AppointmentEditor({ editing = null, initialPatient = "", initialStart = "", initialNotes = "", sourceMessageIds, inboxPatients, onBooked, viewer = false, onClose }: {
  inboxPatients?: PatientRecord[];
  initialNotes?: string;
  sourceMessageIds?: string[];
  onBooked?: (booking: AppointmentRecord) => void;
  editing?: AppointmentRecord | null;
  initialPatient?: string;
  initialStart?: string;
  viewer?: boolean;
  onClose: () => void;
}) {
  const [patientSearch, setPatientSearch] = React.useState("");
  const debouncedPatientSearch = useDebouncedValue(patientSearch, 250);
  const fixedPatient = Boolean(editing?.source_contact_uuid || inboxPatients?.length === 1);
  const patients = usePatientsQuery(debouncedPatientSearch, !inboxPatients && !fixedPatient);
  const createItem = useCreateAppointment();
  const updateItem = useUpdateAppointment();
  const [patientId, setPatientId] = React.useState(editing?.patient_uuid ?? initialPatient);
  const selectedPatientQuery = usePatientQuery(inboxPatients ? "" : patientId);
  const selectedPatient = selectedPatientQuery.data ?? (editing?.patient_uuid === patientId ? editing.patient : null);
  const patientOptions = inboxPatients ?? [...(selectedPatient ? [selectedPatient] : []),
    ...(patients.data ?? []).filter((patient) => patient.uuid !== selectedPatient?.uuid)];
  const [startsAt, setStartsAt] = React.useState(editing ? toDateTimeLocal(editing.starts_at) : initialStart);
  const [durationMin, setDurationMin] = React.useState(String(editing?.duration_min ?? 30));
  const [visitType, setVisitType] = React.useState<VisitType>(editing?.visit_type ?? "consultation");
  const [status, setStatus] = React.useState<AppointmentStatus>(editing?.status ?? "scheduled");
  const [notes, setNotes] = React.useState(editing?.notes ?? initialNotes);
  const [amountRub, setAmountRub] = React.useState(editing?.amount_rub ?? "");
  const [paid, setPaid] = React.useState(Boolean(editing?.paid));
  const [error, setError] = React.useState<string | null>(null);
  const chargeLocked = viewer || Boolean(editing?.paid);

  async function onSave() {
    if (!patientId || (inboxPatients && !inboxPatients.some(p => p.uuid === patientId))) {
      setError("Выберите пациента");
      return;
    }
    const duration = Number(durationMin);
    if (!Number.isInteger(duration) || duration < 5 || duration > 480) {
      setError("Длительность должна быть от 5 до 480 минут");
      return;
    }
    setError(null);
    const amount = amountRub.trim().replace(",", ".");
    if (!startsAt || !Number.isFinite(new Date(startsAt).getTime())) {
      setError("Укажите дату и время начала");
      return;
    }
    const body = {
      patient_uuid: patientId,
      starts_at: fromDateTimeLocal(startsAt),
      duration_min: duration,
      visit_type: visitType,
      status,
      notes: notes.trim() || null,
      ...(status === "completed" && !chargeLocked
        ? { amount_rub: amount || null, paid: amount ? paid : false }
        : {}),
    };
    try {
      if (editing) {
        await updateItem.mutateAsync({ id: editing.uuid, body });
        toast.success("Запись сохранена");
      } else {
        const bookable = BOOKABLE_VISIT_TYPES.find(type => type === visitType);
        if (!bookable) throw new Error("Выберите доступный тип визита");
        const created = await createItem.mutateAsync({ ...body, source_message_ids: sourceMessageIds, visit_type: bookable satisfies BookableVisitType });
        toast.success("Запись создана");
        onBooked?.(created);
      }
      onClose();
    } catch (cause) {
      setError(apiErrorMessage(cause));
    }
  }

  const pending = createItem.isPending || updateItem.isPending;

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{editing ? "Запись" : "Новая запись"}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-3">
          {editing && <BookingSources appointment={editing} />}
          {editing?.source_contact_uuid && (editing.encounter_uuid || editing.status === "scheduled") && (
            <Link className="text-sm text-primary underline" href={`/encounter?appointmentId=${editing.uuid}`}>
              {editing.encounter_uuid ? "Открыть приём" : "Начать приём"}
            </Link>
          )}
          <div className="space-y-2">
            <Label>Пациент</Label>
            {!inboxPatients && !fixedPatient && <>
              <Input aria-label="Поиск пациента" placeholder="Имя пациента или владельца" value={patientSearch} onChange={(event) => setPatientSearch(event.target.value)} />
              {patients.isFetching ? <p role="status" className="text-sm text-muted-foreground">Поиск…</p> : null}
              {patients.isError ? <p role="alert" className="text-sm text-destructive">{apiErrorMessage(patients.error)}</p> : null}
              {!patients.isFetching && !patients.isError && !patients.data?.length ? <p role="status" className="text-sm text-muted-foreground">Пациенты не найдены. Уточните поиск.</p> : null}
            </>}
            <Select disabled={fixedPatient} value={patientId} onValueChange={setPatientId}>
              <SelectTrigger aria-label="Пациент">
                <SelectValue placeholder="Выберите пациента" />
              </SelectTrigger>
              <SelectContent>
                {patientOptions.map((patient: PatientRecord) => (
                  <SelectItem key={patient.uuid} value={patient.uuid}>
                    {patient.name} · {patient.client.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {inboxPatients && patientId && <UpcomingVisit key={patientId} patientId={patientId} />}
          <div className="space-y-2">
            <Label htmlFor="appt-start">Начало</Label>
            <Input id="appt-start" type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="appt-duration">Длительность, мин</Label>
            <Input id="appt-duration" inputMode="numeric" value={durationMin} onChange={(event) => setDurationMin(event.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Тип визита</Label>
            <Select value={visitType} onValueChange={(value) => setVisitType(value as VisitType)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[...BOOKABLE_VISIT_TYPES, ...(editing && !BOOKABLE_VISIT_TYPES.some(type => type === editing.visit_type) ? [editing.visit_type] : [])].map(value => (
                  <SelectItem key={value} value={value}>
                    {VISIT_TYPE_LABELS[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Статус</Label>
            <Select value={status} onValueChange={(value) => setStatus(value as AppointmentStatus)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(APPOINTMENT_STATUS_LABELS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {status === "completed" ? <div className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="appt-amount">Сумма, руб.</Label>
              <Input id="appt-amount" inputMode="decimal" disabled={chargeLocked} value={amountRub} onChange={(event) => setAmountRub(event.target.value)} />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={paid} disabled={chargeLocked || amountRub.trim() === ""} onCheckedChange={(value) => setPaid(value === true)} />
              Оплачено
            </label>
          </div> : null}
          <div className="space-y-2">
            <Label htmlFor="appt-notes">{sourceMessageIds?.length || editing?.source_contact_uuid ? "Причина обращения для приёма" : "Заметки"}</Label>
            <Textarea id="appt-notes" value={notes} onChange={(event) => setNotes(event.target.value)} />
          </div>
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
            Отмена
          </Button>
          <Button type="button" onClick={() => void onSave()} disabled={pending}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Сохранить
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
