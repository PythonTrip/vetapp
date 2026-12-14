"use client";

import Link from "next/link";
import { ExternalLink, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { Skeleton } from "@/shared/ui/skeleton";
import type { EncounterRecord } from "@/features/encounters/api";
import type { PatientRecord } from "@/features/patients/api";
import { ENCOUNTER_STATUS_LABELS, ENCOUNTER_TYPE_LABELS, SPECIALTY_LABELS } from "@/features/encounters/labels";
import { formatDateTime } from "@/shared/lib/date-time";
import { useDeleteEncounter, useEncountersQuery } from "@/features/encounters/hooks";
import { apiErrorMessage } from "@/shared/api/error-message";

export function ClinicalOverview({ patient }: { patient: PatientRecord }) {
  const query = useEncountersQuery(patient.uuid);
  if (query.isPending) return <Skeleton className="h-20" />;
  if (query.isError) return <p role="alert">{apiErrorMessage(query.error)}</p>;
  const last = query.data.find(item => item.type === "appointment" && item.status === "completed");
  const open = query.data.find(item => item.status !== "completed");
  const tasks = query.data.filter(item => item.follow_up_on && !item.follow_up_done)
    .sort((a, b) => a.follow_up_on!.localeCompare(b.follow_up_on!));
  const href = (item: EncounterRecord) => `/encounter?patientId=${patient.uuid}&encounterId=${item.uuid}`;
  return (
    <section className="space-y-3 border-b pb-5 text-sm wrap-anywhere">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Клинический обзор</h3>
        <Button asChild variant="outline" size="sm">
          <Link href={open ? href(open) : `/encounter?patientId=${patient.uuid}`}>{open ? "Продолжить приём" : "Начать приём"}</Link>
        </Button>
      </div>
      {last && <>
        <Link className="text-primary hover:underline" href={href(last)}>Последний приём · {formatDateTime(last.occurred_at)}</Link>
        <p>{last.diagnoses.join(", ") || last.chief_complaint}</p>
        {last.prescriptions.length > 0 && <p>Назначения · {last.prescriptions.map(p => String(p.name)).join(", ")}</p>}
        {last.recommendations && <p className="whitespace-pre-wrap"><strong>Рекомендации владельцу</strong>{"\n"}{last.recommendations}</p>}
      </>}
      {tasks.map(item => <Link key={item.uuid} className="block text-primary hover:underline" href={href(item)}>
        Контроль {item.follow_up_on!.split("-").reverse().join(".")} · {item.follow_up_task || item.chief_complaint || "Открыть приём"}
      </Link>)}
    </section>
  );
}

export function EncounterPanel({ patient }: { patient: PatientRecord }) {
  const query = useEncountersQuery(patient.uuid);
  const deleteEncounter = useDeleteEncounter(patient.uuid);

  async function onDelete(encounter: EncounterRecord) {
    if (!window.confirm("Удалить приём? Фото останутся у пациента.")) return;
    try {
      await deleteEncounter.mutateAsync(encounter.uuid);
      toast.success("Приём удалён");
    } catch (cause) {
      toast.error(apiErrorMessage(cause));
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle className="text-base">Приёмы</CardTitle>
          <CardDescription>Анамнез, осмотр и план в отдельном рабочем месте.</CardDescription>
        </div>
        <Button asChild size="sm">
          <Link href={`/encounter?patientId=${patient.uuid}`}>
            <Plus className="h-4 w-4" />
            Новый приём
          </Link>
        </Button>
      </CardHeader>
      <CardContent className="space-y-2">
        {query.isPending ? <Skeleton className="h-24 w-full" /> : null}
        {query.isError ? <p className="text-sm text-destructive" role="alert">{apiErrorMessage(query.error)}</p> : null}
        {query.data?.length ? query.data.map((encounter) => (
          <div key={encounter.uuid} className="flex items-start justify-between gap-3 rounded-xl border p-3">
            <Link href={`/encounter?patientId=${patient.uuid}&encounterId=${encounter.uuid}`} className="group min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <strong>{formatDateTime(encounter.occurred_at)}</strong>
                <Badge variant="secondary">{SPECIALTY_LABELS[encounter.specialty]}</Badge>
                <Badge variant="outline">{ENCOUNTER_STATUS_LABELS[encounter.status]}</Badge>
                {encounter.vas_score != null ? <Badge>VAS {encounter.vas_score}</Badge> : null}
              </div>
              <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">
                {encounter.chief_complaint || encounter.anamnesis || ENCOUNTER_TYPE_LABELS[encounter.type]}
              </p>
              <span className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-primary opacity-80 group-hover:opacity-100">
                Открыть приём <ExternalLink className="h-3 w-3" />
              </span>
            </Link>
            <Button type="button" variant="ghost" size="icon" onClick={() => void onDelete(encounter)} aria-label="Удалить приём">
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        )) : query.data ? <p className="py-6 text-center text-sm text-muted-foreground">Приёмов ещё нет</p> : null}
      </CardContent>
    </Card>
  );
}
