"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useCreateEncounter } from "@/features/encounters/hooks";
import type { PatientRecord } from "@/features/patients/api";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Textarea } from "@/shared/ui/textarea";

export function ComplaintDraftDialog({ draft, taggedPatient, patients, onClose }: {
  draft: string;
  taggedPatient?: string;
  patients: PatientRecord[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [patientId, setPatientId] = React.useState(taggedPatient ?? (patients.length === 1 ? patients[0].uuid : ""));
  const [complaint, setComplaint] = React.useState(draft);
  const create = useCreateEncounter(patientId);
  const patientName = patients.find((patient) => patient.uuid === taggedPatient)?.name;

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !create.isPending) onClose(); }}>
      <DialogContent showCloseButton={!create.isPending} className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Подготовить жалобу</DialogTitle>
          <DialogDescription>Проверьте текст жалобы перед созданием черновика приёма.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => {
          event.preventDefault();
          if (!patientId || !complaint.trim() || create.isPending || create.isSuccess) return;
          create.mutate({
            specialty: "general",
            type: "appointment",
            status: "draft",
            chief_complaint: complaint,
          }, {
            onSuccess: (encounter) => {
              const params = new URLSearchParams({ patientId: encounter.patient_uuid, encounterId: encounter.uuid });
              router.push(`/encounter?${params}`);
            },
          });
        }}>
          <fieldset className="space-y-3" disabled={create.isPending || create.isSuccess}>
            {taggedPatient ? (
              <p className="text-sm">{patientName ?? "Пациент из метки сообщения"}</p>
            ) : (
              <label className="block space-y-1 text-sm font-medium">
                <span>Пациент</span>
                <select className="min-h-11 w-full rounded-md border bg-background px-2" required value={patientId} onChange={(event) => setPatientId(event.target.value)}>
                  <option value="" disabled>Выберите пациента</option>
                  {patients.map((patient) => <option key={patient.uuid} value={patient.uuid}>{patient.name}</option>)}
                </select>
              </label>
            )}
            <label className="block space-y-1 text-sm font-medium">
              <span>Жалоба</span>
              <Textarea rows={6} required value={complaint} onChange={(event) => setComplaint(event.target.value)} />
            </label>
          </fieldset>
          {create.error ? <p role="alert" className="text-sm text-destructive">{apiErrorMessage(create.error)}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={create.isPending} onClick={onClose}>Отмена</Button>
            <Button type="submit" disabled={!patientId || !complaint.trim() || create.isPending || create.isSuccess}>
              {create.isPending ? "Сохранение…" : "Создать черновик"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
