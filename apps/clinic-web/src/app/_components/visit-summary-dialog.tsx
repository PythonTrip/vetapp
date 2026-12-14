import * as React from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { encountersApi, type EncounterRecord, type VisitSummarySection } from "@/features/encounters/api";
import { useAttachmentsQuery } from "@/features/encounters/hooks";
import { inboxApi } from "@/features/inbox/api";
import { inboxDraftFor, setInboxDraft } from "@/features/inbox/inbox-context";
import { getApiBaseUrl } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { formatDateTime } from "@/shared/lib/date-time";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";

const sections: { id: VisitSummarySection; label: string }[] = [
  { id: "diagnoses", label: "Заключения" },
  { id: "recommendations", label: "Рекомендации владельцу" },
  { id: "plan", label: "План лечения" },
  { id: "prescriptions", label: "Назначения" },
];

export function VisitSummaryDialog({ encounter, clientId }: { encounter: EncounterRecord; clientId: string }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" variant="outline">Отправить владельцу</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Итог приёма для владельца</DialogTitle>
          <DialogDescription>Выберите разделы и файлы для итогового PDF.</DialogDescription>
        </DialogHeader>
        <VisitSummaryForm encounter={encounter} clientId={clientId} />
      </DialogContent>
    </Dialog>
  );
}

function VisitSummaryForm({ encounter, clientId }: { encounter: EncounterRecord; clientId: string }) {
  const router = useRouter();
  const [selectedSections, setSelectedSections] = React.useState<VisitSummarySection[]>([]);
  const [selectedFiles, setSelectedFiles] = React.useState<string[]>([]);
  const [recipient, setRecipient] = React.useState("");
  const [pdfUrl, setPdfUrl] = React.useState<string | null>(null);
  const gallery = useAttachmentsQuery(encounter.patient_uuid);
  const galleryFiles = gallery.data?.filter((item) => item.encounter_uuid === encounter.uuid) ?? [];
  const hasContent = {
    diagnoses: encounter.diagnoses.some((item) => item.trim()),
    recommendations: Boolean(encounter.recommendations?.trim()),
    plan: Boolean(encounter.plan?.trim()),
    prescriptions: encounter.prescriptions.length > 0,
  };
  const preview = useMutation({
    mutationFn: async () => {
      const artifact = await encountersApi.previewSummary(encounter.uuid, {
        sections: selectedSections,
        attachment_uuids: selectedFiles,
      });
      const pdf = await encountersApi.summaryFile(encounter.uuid, artifact.uuid);
      return { artifact, pdf };
    },
  });
  const recipients = useQuery({
    queryKey: ["visit-summary", "recipients", clientId, preview.data?.artifact.uuid],
    queryFn: () => inboxApi.messagingRecipients(clientId),
    enabled: Boolean(preview.data),
    retry: false,
  });
  const pdf = preview.data?.pdf;
  React.useEffect(() => {
    if (!pdf) {
      setPdfUrl(null);
      return;
    }
    const url = URL.createObjectURL(pdf);
    setPdfUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [pdf]);

  const contacts = recipients.data?.contacts ?? [];
  const contactId = contacts.length === 1 ? contacts[0]?.contact_uuid : recipient;
  const existingDraft = contactId ? inboxDraftFor(contactId) : undefined;
  const canContinue = Boolean(preview.data && pdfUrl && recipients.data?.bot_connected
    && !recipients.isError && contacts.some((contact) => contact.contact_uuid === contactId));

  function toggle<T extends string>(id: T, checked: boolean, update: React.Dispatch<React.SetStateAction<T[]>>) {
    preview.reset();
    setPdfUrl(null);
    setRecipient("");
    update((current) => checked ? [...current, id] : current.filter((value) => value !== id));
  }

  function openComposer() {
    if (!canContinue || !contactId || !preview.data) return;
    const { artifact } = preview.data;
    setInboxDraft(contactId, {
      text: inboxDraftFor(contactId)?.text ?? "",
      file: null,
      preparedFiles: [
        { source: "visit-summary", id: artifact.uuid, name: "visit-summary.pdf", contentType: "application/pdf" },
        ...artifact.attachments.map((file) => ({
          source: "gallery" as const, id: file.uuid, name: file.name, contentType: file.content_type,
        })),
      ],
    });
    router.push(`/messages?contact=${contactId}`);
  }

  return (
    <>
      <fieldset disabled={preview.isPending} className="space-y-2">
        <legend className="mb-2 text-sm font-medium">Разделы</legend>
        {sections.map(({ id, label }) => (
          <label key={id} className="flex items-center gap-2 text-sm has-disabled:text-muted-foreground">
            <input type="checkbox" disabled={!hasContent[id]} checked={selectedSections.includes(id)}
              onChange={(event) => toggle(id, event.target.checked, setSelectedSections)} />
            {label}
          </label>
        ))}
      </fieldset>
      <fieldset disabled={preview.isPending} className="space-y-2">
        <legend className="mb-2 text-sm font-medium">Вложения этого приёма</legend>
        {gallery.isPending && <p role="status" className="text-sm">Загрузка вложений…</p>}
        {gallery.isError && <p role="alert" className="text-sm text-destructive">{apiErrorMessage(gallery.error)}</p>}
        {gallery.isSuccess && galleryFiles.length === 0 && <p className="text-sm text-muted-foreground">Нет вложений</p>}
        {galleryFiles.map((file, index) => (
          <div key={file.uuid} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={selectedFiles.includes(file.uuid)}
                onChange={(event) => toggle(file.uuid, event.target.checked, setSelectedFiles)} />
              {file.content_type === "application/pdf" ? "Документ" : "Изображение"} {index + 1} · {formatDateTime(file.created_at)}
            </label>
            <a className="text-primary underline" href={`${getApiBaseUrl()}/attachments/${file.uuid}/file`}>
              Открыть файл
            </a>
          </div>
        ))}
      </fieldset>
      <div>
        <Button type="button" variant="outline"
          disabled={preview.isPending || Boolean(preview.data) || (!selectedSections.length && !selectedFiles.length)}
          onClick={() => preview.mutate()}>
          {preview.isPending ? "Готовим предпросмотр…" : "Предпросмотр PDF"}
        </Button>
      </div>
      {preview.isError && <p role="alert" className="text-sm text-destructive">{apiErrorMessage(preview.error)}</p>}
      {preview.data && pdfUrl && (
        <>
          <div className="space-y-2">
            <iframe title="Предпросмотр итога приёма" src={pdfUrl} className="h-[45dvh] w-full rounded-md border" />
            <a href={pdfUrl} download="visit-summary.pdf" className="text-sm text-primary underline">Скачать PDF</a>
          </div>
          {recipients.isPending && <p role="status" className="text-sm">Проверяем получателей…</p>}
          {recipients.isError && (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="text-sm text-destructive">{apiErrorMessage(recipients.error)}</p>
              <Button type="button" variant="outline" size="sm" onClick={() => void recipients.refetch()}>Повторить</Button>
            </div>
          )}
          {recipients.data && !recipients.data.bot_connected && <p role="alert">Подключите бота клиники</p>}
          {recipients.data?.bot_connected && contacts.length === 0 && (
            <p role="alert">Контакт ещё не писал текущему боту клиники</p>
          )}
          {contacts.length > 0 && (
            <label className="grid gap-2 text-sm">
              Получатель
              <select className="w-full rounded-md border bg-background p-2" value={contactId ?? ""}
                onChange={(event) => setRecipient(event.target.value)}>
                {contacts.length > 1 && <option value="" disabled>Выберите контакт</option>}
                {contacts.map((contact) => (
                  <option key={contact.contact_uuid} value={contact.contact_uuid}>{contact.local_name}</option>
                ))}
              </select>
            </label>
          )}
          {(existingDraft?.file || Boolean(existingDraft?.preparedFiles.length)) && (
            <p className="text-sm text-muted-foreground">Итог заменит файлы в черновике этого получателя.</p>
          )}
          <Button type="button" disabled={!canContinue} onClick={openComposer}>Открыть черновик сообщения</Button>
        </>
      )}
    </>
  );
}
