"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Plus, Stethoscope, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Skeleton } from "@/shared/ui/skeleton";
import { AppointmentEditor } from "./appointment-editor";
import type { AppointmentRecord } from "@/features/appointments/api";
import { VISIT_TYPE_LABELS } from "@/features/appointments/labels";
import { formatDateTime } from "@/shared/lib/date-time";
import { useAppointmentQuery, useAppointmentsQuery, useDeleteAppointment } from "@/features/appointments/hooks";
import { apiErrorMessage } from "@/shared/api/error-message";
import { speciesLabel } from "@/features/patients/form";
import { consultationState, VISIT_STATUS_STYLES } from "@/shared/domain/visits";

function startOfDay(date: Date): Date {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  return next;
}

function endOfDay(date: Date): Date {
  const next = new Date(date);
  next.setHours(23, 59, 59, 999);
  return next;
}

function toDateInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// A cleared or half-typed date input must not reach the range query.
function isDay(value: string): boolean {
  return /^(19|20|21)\d{2}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00`));
}

export function ScheduleBoard({ queue, requestCount, viewer = false }: {
  queue?: React.ReactNode;
  requestCount?: number;
  viewer?: boolean;
}) {
  const [view, setView] = React.useState<"appointments" | "requests">("appointments");
  const [day, setAcceptedDay] = React.useState(toDateInput(new Date()));
  const [dayInput, setDayInput] = React.useState(day);
  const setDay = React.useCallback((value: string) => {
    setDayInput(value);
    if (isDay(value)) setAcceptedDay(value);
  }, []);
  const selected = new Date(`${day}T00:00:00`);
  const range = {
    from: startOfDay(selected).toISOString(),
    to: endOfDay(selected).toISOString(),
  };
  const query = useAppointmentsQuery(range);
  const [now, setNow] = React.useState(Date.now);
  const refresh = query.refetch;
  React.useEffect(() => {
    const update = () => { if (!document.hidden) { setNow(Date.now()); void refresh(); } };
    const timer = window.setInterval(update, 30_000);
    document.addEventListener("visibilitychange", update);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", update); };
  }, [refresh]);
  const deleteItem = useDeleteAppointment();
  const [editor, setEditor] = React.useState<{ editing?: AppointmentRecord; initialPatient?: string; initialStart?: string } | null>(null);
  const appointmentId = useSearchParams().get("appointmentId") ?? "";
  const requested = useAppointmentQuery(appointmentId);
  const consumedId = React.useRef("");
  React.useEffect(() => {
    if (!requested.data || consumedId.current === appointmentId) return;
    consumedId.current = appointmentId;
    setDay(toDateInput(new Date(requested.data.starts_at)));
    setEditor({ editing: requested.data });
  }, [appointmentId, requested.data, setDay]);
  const requestedPatient = useSearchParams().get("patient");
  const consumedPatient = React.useRef(false);
  React.useEffect(() => {
    if (consumedPatient.current) return;
    const patient = requestedPatient?.trim() ?? "";
    if (!patient) return;
    consumedPatient.current = true;
    if (viewer) return;
    setEditor({ initialPatient: patient });
  }, [requestedPatient, viewer]);

  const items = query.data ?? [];
  const scheduleTab = "min-h-11 border-b-2 border-transparent px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:border-primary aria-pressed:text-foreground";

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 p-4 sm:p-6 lg:p-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="workspace-title">Расписание и заявки</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            День клиники: создание, перенос, отмена и переход в карточку пациента.
          </p>
        </div>
        <Button type="button" onClick={() => setEditor({ initialStart: `${day}T10:00` })}>
          <Plus className="h-4 w-4" />
          Новая запись
        </Button>
      </div>

      {queue && (
        <nav aria-label="Разделы расписания" className="flex flex-wrap gap-1 border-b">
          <button type="button" aria-pressed={view === "appointments"} className={scheduleTab} onClick={() => setView("appointments")}>
            Расписание
          </button>
          <button type="button" aria-pressed={view === "requests"} className={scheduleTab} onClick={() => setView("requests")}>
            Заявки владельцев{requestCount === undefined ? "" : ` · ${requestCount}`}
          </button>
        </nav>
      )}
      {queue && <div hidden={view !== "requests"}>{queue}</div>}

      {requested.isError && <p role="alert">{apiErrorMessage(requested.error)}</p>}
      <div hidden={view !== "appointments"} className="space-y-6">

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-2">
          <Label htmlFor="schedule-day">День</Label>
          <Input id="schedule-day" type="date" value={dayInput} onChange={(event) => setDay(event.target.value)} />
        </div>
        <Button type="button" variant="outline" onClick={() => setDay(toDateInput(new Date()))}>
          Сегодня
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Список на {day}</CardTitle>
          <CardDescription>Откройте запись, чтобы изменить время или статус. Результаты публикуются в карточке пациента, в разделе «Галерея».</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {query.isPending ? <Skeleton className="h-24 w-full" /> : null}
          {query.isError ? (
            <p className="text-sm text-destructive" role="alert">
              {apiErrorMessage(query.error)}
            </p>
          ) : null}
          {items.map((item) => (
            <div key={item.uuid} className="flex flex-col items-start justify-between gap-3 rounded-lg border p-3 sm:flex-row">
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setEditor({ editing: item })}>
                <div className="flex flex-wrap items-center gap-2">
                  <strong>{formatDateTime(item.starts_at)}</strong>
                  <Badge variant="outline">{item.duration_min} мин</Badge>
                  <Badge variant="secondary">{VISIT_TYPE_LABELS[item.visit_type]}</Badge>
                  <Badge className={VISIT_STATUS_STYLES[consultationState(item.status, item.starts_at, item.encounter_status, now).tone]}>{consultationState(item.status, item.starts_at, item.encounter_status, now).label}</Badge>
                </div>
                <p className="mt-1 text-sm">
                  {item.patient.name} · {speciesLabel(item.patient.species)} · {item.patient.client.name}
                </p>
                {item.notes ? <p className="text-sm text-muted-foreground">{item.notes}</p> : null}
                {item.amount_rub != null && <p className="text-sm">{item.paid ? "Оплачено" : "К оплате"}: {item.amount_rub} руб.</p>}
              </button>
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                {(item.encounter_uuid || item.status === "scheduled") && <Button asChild variant="outline" size="sm">
                  <Link href={`/encounter?appointmentId=${item.uuid}`}>
                    <Stethoscope className="h-4 w-4" />
                    {item.encounter_uuid ? "Открыть приём" : "Начать приём"}
                  </Link>
                </Button>}
                <Button asChild variant="ghost" size="sm">
                  <Link href={`/patients/${item.patient_uuid}`}>Карточка</Link>
                </Button>
                {(item.status === "completed" || item.encounter_status === "completed") && <Button asChild variant="outline" size="sm"><Link href={`/patients/${item.patient_uuid}?tab=gallery`}>Результаты</Link></Button>}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Удалить запись: ${item.patient.name}`}
                  onClick={() => {
                    if (!window.confirm("Удалить запись?")) return;
                    void deleteItem.mutateAsync(item.uuid).then(
                      () => toast.success("Запись удалена"),
                      (cause) => toast.error(apiErrorMessage(cause)),
                    );
                  }}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </div>
          ))}
          {!query.isPending && items.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">На этот день записей нет</p>
          ) : null}
        </CardContent>
      </Card>

      {editor && <AppointmentEditor {...editor} viewer={viewer} onClose={() => setEditor(null)} />}
      </div>
    </div>
  );
}
