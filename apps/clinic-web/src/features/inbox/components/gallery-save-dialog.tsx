"use client";

import * as React from "react";
import { useMutation } from "@tanstack/react-query";
import { attachmentsApi, type AttachmentRecord } from "@/features/encounters/api";
import { BODY_REGIONS } from "@/features/encounters/body-regions";
import { useEncountersQuery } from "@/features/encounters/hooks";
import { SPECIALTY_LABELS } from "@/features/encounters/labels";
import type { ConversationMessage } from "@/features/inbox/api";
import type { PatientRecord } from "@/features/patients/api";
import { apiErrorMessage } from "@/shared/api/error-message";
import { formatDateTime } from "@/shared/lib/date-time";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";

const selectClass = "min-h-11 w-full rounded-md border bg-background px-2 text-sm";

export function GallerySaveDialog({
  messages,
  patients,
  patientsPending,
  patientsError,
  blocked,
  initialEncounterId,
  onClose,
  onSaved,
}: {
  messages: ConversationMessage[];
  patients: PatientRecord[];
  patientsPending: boolean;
  patientsError: unknown;
  blocked?: string;
  initialEncounterId?: string;
  onClose: () => void;
  onSaved: (rows: AttachmentRecord[]) => Promise<void>;
}) {
  const taggedPatient = messages.find((message) => message.patient_uuid)?.patient_uuid;
  const [patientId, setPatientId] = React.useState(
    taggedPatient && messages.every((message) => message.patient_uuid === taggedPatient) ? taggedPatient : "",
  );
  const [encounterId, setEncounterId] = React.useState(initialEncounterId ?? "");
  const [caption, setCaption] = React.useState("");
  const [region, setRegion] = React.useState("");
  const choices = patients.filter((patient) => !taggedPatient || patient.uuid === taggedPatient);
  const validPatientId = choices.some((patient) => patient.uuid === patientId) ? patientId : "";
  const encounters = useEncountersQuery(validPatientId);
  const save = useMutation({
    mutationFn: () => attachmentsApi.saveFromMessages(validPatientId, {
      message_ids: messages.map((message) => message.uuid),
      caption: caption.trim() || null,
      body_region: region || null,
      encounter_uuid: encounterId || null,
    }),
    onSuccess: onSaved,
  });
  const patientError = patientsError ? apiErrorMessage(patientsError) : null;
  const unavailable = !patientsPending && !patientError && !choices.length
    ? taggedPatient ? "Пациент с меткой не относится к текущему клиенту контакта" : "У клиента нет пациентов"
    : null;
  const error = blocked || patientError || unavailable || (save.error ? apiErrorMessage(save.error) : null);

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" showCloseButton={!save.isPending}>
        <DialogHeader>
          <DialogTitle>Добавить в галерею</DialogTitle>
          <DialogDescription>Выберите пациента для сохранения вложений.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => {
          event.preventDefault();
          if (!blocked && validPatientId && !save.isPending) save.mutate();
        }}>
          <fieldset className="space-y-3" disabled={save.isPending}>
            <label className="block space-y-1 text-sm font-medium">
              <span>Пациент</span>
              <select className={selectClass} value={validPatientId} required disabled={patientsPending || Boolean(blocked)} onChange={(event) => {
                setPatientId(event.target.value);
                setEncounterId("");
              }}>
                <option value="" disabled>{patientsPending ? "Загрузка пациентов…" : "Выберите пациента"}</option>
                {choices.map((patient) => <option key={patient.uuid} value={patient.uuid}>{patient.name}</option>)}
              </select>
            </label>
            <label className="block space-y-1 text-sm font-medium">
              <span>Клиническая подпись</span>
              <Input value={caption} onChange={(event) => setCaption(event.target.value)} />
            </label>
            <label className="block space-y-1 text-sm font-medium">
              <span>Область тела</span>
              <select className={selectClass} value={region} onChange={(event) => setRegion(event.target.value)}>
                <option value="">Не указана</option>
                {BODY_REGIONS.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
            <label className="block space-y-1 text-sm font-medium">
              <span>Приём</span>
              <select className={selectClass} value={encounterId} disabled={!validPatientId || encounters.isPending || encounters.isError} onChange={(event) => setEncounterId(event.target.value)}>
                <option value="">{validPatientId && encounters.isPending ? "Загрузка приёмов…" : "Без приёма"}</option>
                {encounters.data?.map((item) => (
                  <option key={item.uuid} value={item.uuid}>{formatDateTime(item.occurred_at)} · {SPECIALTY_LABELS[item.specialty]}</option>
                ))}
              </select>
            </label>
            {encounters.isError ? <p role="status" className="text-sm text-muted-foreground">{apiErrorMessage(encounters.error)}</p> : null}
          </fieldset>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Отмена</Button>
            <Button type="submit" disabled={!validPatientId || Boolean(blocked) || save.isPending}>
              {save.isPending ? "Сохранение…" : "Сохранить"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
