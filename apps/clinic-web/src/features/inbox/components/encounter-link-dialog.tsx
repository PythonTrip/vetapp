"use client";

import * as React from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEncountersQuery } from "@/features/encounters/hooks";
import { SPECIALTY_LABELS } from "@/features/encounters/labels";
import { inboxApi } from "@/features/inbox/api";
import { apiErrorMessage } from "@/shared/api/error-message";
import { retryUnlessClientError } from "@/shared/api/query";
import { formatDateTime } from "@/shared/lib/date-time";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";

export function EncounterLinkDialog({ messageIds, patientId, preselectedEncounterId, onClose, onSaved }: {
  messageIds: string[];
  patientId: string;
  preselectedEncounterId?: string;
  onClose: () => void;
  onSaved: (messageIds: string[], count: number) => Promise<void>;
}) {
  const encounters = useEncountersQuery(patientId);
  const links = useQuery({
    queryKey: ["inbox", "encounter-links", messageIds],
    queryFn: () => inboxApi.messageEncounterLinks(messageIds),
    retry: retryUnlessClientError,
    refetchOnMount: "always",
  });
  const [choices, setChoices] = React.useState<Record<string, boolean>>(() =>
    preselectedEncounterId ? { [preselectedEncounterId]: true } : {},
  );
  const rows = (encounters.data ?? []).map((encounter) => {
    const count = messageIds.filter((id) => links.data?.[id]?.includes(encounter.uuid)).length;
    return {
      encounter,
      checked: choices[encounter.uuid] ?? count === messageIds.length,
      mixed: choices[encounter.uuid] === undefined && count > 0 && count < messageIds.length,
    };
  });
  const encounterIds = rows.filter(({ checked }) => checked).map(({ encounter }) => encounter.uuid);
  const mixed = rows.some((row) => row.mixed);
  const save = useMutation({
    mutationFn: (ids: string[]) => inboxApi.saveEncounterLinks({ message_ids: messageIds, encounter_ids: ids }),
    onSuccess: (_, ids) => onSaved(messageIds, ids.length),
  });
  const error = save.error ?? links.error ?? encounters.error;
  const loading = links.isFetching || encounters.isPending;
  const canSave = links.isSuccess && encounters.isSuccess && !loading && !mixed && !save.isPending;

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" showCloseButton={!save.isPending}>
        <DialogHeader>
          <DialogTitle>Связать с приёмом</DialogTitle>
          <DialogDescription>Выберите приёмы для всех выбранных сообщений.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => {
          event.preventDefault();
          if (canSave) save.mutate(encounterIds);
        }}>
          {loading ? <p role="status" className="text-sm text-muted-foreground">Загрузка связей…</p> : null}
          {!loading && links.isSuccess && encounters.isSuccess ? (
            rows.length ? (
              <fieldset className="space-y-1" disabled={save.isPending} aria-label="Приёмы пациента">
                {rows.map(({ encounter, checked, mixed }) => (
                  <label key={encounter.uuid} className="flex min-h-9 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      ref={(input) => { if (input) input.indeterminate = mixed; }}
                      checked={checked}
                      onChange={(event) => {
                        const next = event.target.checked;
                        setChoices((current) => ({ ...current, [encounter.uuid]: next }));
                      }}
                    />
                    {formatDateTime(encounter.occurred_at)} · {SPECIALTY_LABELS[encounter.specialty]}
                  </label>
                ))}
              </fieldset>
            ) : <p className="text-sm text-muted-foreground">У пациента пока нет приёмов</p>
          ) : null}
          {mixed && !loading ? (
            <p className="text-sm text-muted-foreground">
              Некоторые приёмы связаны только с частью сообщений. Уточните их выбор перед сохранением.
            </p>
          ) : null}
          {error ? <p role="alert" className="text-sm text-destructive">{apiErrorMessage(error)}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Отмена</Button>
            <Button type="submit" disabled={!canSave}>{save.isPending ? "Сохранение…" : "Сохранить"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
