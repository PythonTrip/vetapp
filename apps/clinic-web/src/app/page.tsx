"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Stethoscope } from "lucide-react";
import { useAppointmentsQuery } from "@/features/appointments/hooks";
import { APPOINTMENT_STATUS_LABELS, VISIT_TYPE_LABELS } from "@/features/appointments/labels";
import { encountersApi } from "@/features/encounters/api";
import { ENCOUNTER_STATUS_LABELS } from "@/features/encounters/labels";
import { useInboxConversations } from "@/features/inbox/inbox-context";
import { apiErrorMessage } from "@/shared/api/error-message";
import { retryUnlessClientError } from "@/shared/api/query";
import { formatDateTime, toDateTimeLocal } from "@/shared/lib/date-time";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";

const refresh = 30_000;

function Queue({ title, query, empty, children }: {
  title: string;
  query: { isPending: boolean; error: unknown };
  empty: string;
  children: ReactNode[];
}) {
  return (
    <Card className="min-w-0 gap-3">
      <CardHeader className="flex items-center justify-between">
        <CardTitle>{title}</CardTitle>
        {!query.isPending && !query.error && <span className="text-sm tabular-nums text-muted-foreground">{children.length}</span>}
      </CardHeader>
      <CardContent className="divide-y text-sm wrap-anywhere">
        {query.isPending && <p role="status">Загрузка…</p>}
        {query.error != null && <p role="alert" className="text-destructive">{apiErrorMessage(query.error)}</p>}
        {!query.isPending && !query.error && !children.length && <p className="text-muted-foreground">{empty}</p>}
        {children}
      </CardContent>
    </Card>
  );
}

export default function Today() {
  const [day, setDay] = useState("");
  useEffect(() => {
    const update = () => setDay(toDateTimeLocal(new Date().toISOString()).slice(0, 10));
    update();
    const timer = window.setInterval(update, refresh);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return day ? <DailyWork day={day} /> : <p className="p-5" role="status">Загрузка…</p>;
}

function DailyWork({ day }: { day: string }) {
  const start = new Date(day + "T00:00:00");
  const end = new Date(day + "T23:59:59.999");
  const appointments = useAppointmentsQuery({ from: start.toISOString(), to: end.toISOString() }, refresh);
  const inbox = useInboxConversations(refresh);
  const work = useQuery({
    queryKey: ["encounters", "work", day],
    queryFn: () => encountersApi.openWork(day),
    retry: retryUnlessClientError,
    refetchInterval: refresh,
  });
  const replies = (inbox.data ?? []).filter(row => row.requires_reply);
  const visits = appointments.data ?? [];
  const scheduled = new Set(visits.map(item => item.encounter_uuid));
  const unfinished = (work.data ?? []).filter(item => item.status !== "completed" && !scheduled.has(item.uuid));
  const due = (work.data ?? []).filter(item => item.follow_up_on && item.follow_up_on <= day && !item.follow_up_done)
    .sort((a, b) => a.follow_up_on!.localeCompare(b.follow_up_on!));
  const rowStyle = "block py-3 first:pt-0 last:pb-0 hover:text-primary";
  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 p-4 sm:p-6 lg:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="workspace-title">Сегодня</h1>
          <p className="mt-1 text-sm text-muted-foreground">{start.toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" })}</p>
        </div>
        <Button asChild><Link href="/encounter"><Stethoscope />Приём без записи</Link></Button>
      </header>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="grid min-w-0 gap-4">
          <Queue title="Расписание" query={appointments} empty="На сегодня записей нет">
            {visits.map(item => (
              <div key={item.uuid} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-3 first:pt-0 last:pb-0">
                <Link className="font-semibold tabular-nums hover:underline" href={`/schedule?appointmentId=${item.uuid}`}>
                  {toDateTimeLocal(item.starts_at).slice(11)}
                </Link>
                <div className="min-w-0 flex-1">
                  <Link className="font-medium hover:underline" href={`/patients/${item.patient_uuid}`}>{item.patient.name}</Link>
                  <p className="text-muted-foreground">{VISIT_TYPE_LABELS[item.visit_type]} · {item.patient.client.name}</p>
                  {(item.owner_problem || item.notes) && <p className="mt-1 line-clamp-2">{item.owner_problem || item.notes}</p>}
                </div>
                {item.encounter_uuid || item.status === "scheduled" ?
                  <Link className="text-primary hover:underline" href={`/encounter?appointmentId=${item.uuid}`}>
                    {item.encounter_status === "completed" ? "Итог приёма" : item.encounter_uuid ? "Продолжить" : "Начать приём"}
                  </Link> : APPOINTMENT_STATUS_LABELS[item.status]}
              </div>
            ))}
          </Queue>
          <Queue title="Незавершённые приёмы" query={work} empty="Нет других незавершённых приёмов">
            {unfinished.map(item => (
              <Link key={item.uuid} className={rowStyle} href={`/encounter?patientId=${item.patient_uuid}&encounterId=${item.uuid}`}>
                <strong>{item.patient_name}</strong> · {ENCOUNTER_STATUS_LABELS[item.status]} · {formatDateTime(item.occurred_at)}
                <p className="line-clamp-2 text-muted-foreground">{item.chief_complaint}</p>
              </Link>
            ))}
          </Queue>
        </div>
        <div className="grid min-w-0 gap-4">
          <Queue title="Требуют ответа" query={inbox} empty="Все обращения обработаны">
            {replies.map(row => (
              <Link key={row.contact_uuid} className={rowStyle} href={`/messages?contact=${row.contact_uuid}`}>
                <strong>{row.client_name || row.local_name}</strong> {row.patient_names.join(", ")}
                <p className="line-clamp-2 text-muted-foreground">{row.preview}</p>
              </Link>
            ))}
          </Queue>
          <Queue title="Контроль" query={work} empty="Нет задач на сегодня и просроченных">
            {due.map(item => (
              <Link key={item.uuid} className={rowStyle} href={`/encounter?patientId=${item.patient_uuid}&encounterId=${item.uuid}#follow-up-on`}>
                <strong>{item.patient_name}</strong> · {item.follow_up_on === day ? "Сегодня" :
                  <span className="text-destructive">Просрочено · {item.follow_up_on!.split("-").reverse().join(".")}</span>}
                <p>{item.follow_up_task || item.chief_complaint || "Проверить результат приёма"}</p>
              </Link>
            ))}
          </Queue>
        </div>
      </div>
    </div>
  );
}
