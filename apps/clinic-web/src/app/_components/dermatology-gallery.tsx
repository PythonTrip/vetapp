"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/features/authentication/auth-provider";
import { inboxApi, type MessagingRecipient } from "@/features/inbox/api";
import { preparedGalleryFile } from "@/shared/lib/prepared-gallery-file";
import { inboxDraftFor, setInboxDraft, type InboxDraft, type PreparedGalleryFile } from "@/features/inbox/inbox-context";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Slider } from "@/shared/ui/slider";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { BODY_REGIONS } from "@/features/encounters/body-regions";
import { ApiError, getApiBaseUrl } from "@/shared/api/client";
import { attachmentsApi, type AttachmentRecord, type EncounterRecord } from "@/features/encounters/api";
import { SPECIALTY_LABELS } from "@/features/encounters/labels";
import { formatDateTime } from "@/shared/lib/date-time";
import { useAttachmentsQuery, useDeleteAttachment, useEncountersQuery, useUpdateAttachment, useUploadAttachment } from "@/features/encounters/hooks";
import { apiErrorMessage } from "@/shared/api/error-message";
import { staffSession } from "@/shared/lib/staff-session";

function AttachmentThumb({ attachment }: { attachment: AttachmentRecord }) {
  const [url, setUrl] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    if (!attachment.content_type.startsWith("image/")) return;
    attachmentsApi
      .file(attachment.uuid)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [attachment.uuid, attachment.content_type]);

  if (!attachment.content_type.startsWith("image/")) {
    return (
      <div className="flex h-40 items-center justify-center rounded-lg bg-muted text-xs">
        <a className="text-primary underline underline-offset-2" href={`${getApiBaseUrl()}/attachments/${attachment.uuid}/file`}>Скачать PDF</a>
      </div>
    );
  }
  if (failed) {
    return (
      <div className="flex h-40 items-center justify-center rounded-lg bg-muted text-xs text-destructive">
        Не удалось загрузить фото
      </div>
    );
  }
  if (!url) return <Skeleton className="h-40 w-full" />;
  return <img src={url} alt={attachment.caption || "Поражение"} className="h-40 w-full rounded-lg object-cover" />;
}

export function DermatologyGallery({
  patientId,
  clientId,
  targetAttachmentId,
}: {
  patientId: string;
  clientId: string;
  targetAttachmentId?: string;
}) {
  const router = useRouter();
  const { user } = useAuth();
  const canShare = ["owner", "admin", "member"].includes(user?.organization?.org_role ?? "");
  const attachments = useAttachmentsQuery(patientId);
  const encounters = useEncountersQuery(patientId);
  const upload = useUploadAttachment(patientId);
  const share = useUpdateAttachment(patientId);
  const remove = useDeleteAttachment(patientId);
  const [sharingId, setSharingId] = React.useState<string | null>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const [caption, setCaption] = React.useState("");
  const [bodyRegion, setBodyRegion] = React.useState("");
  const [vasScore, setVasScore] = React.useState<number | null>(null);
  const [encounterId, setEncounterId] = React.useState("none");
  const [error, setError] = React.useState<string | null>(null);
  const [sendError, setSendError] = React.useState<string | null>(null);
  const [preparing, setPreparing] = React.useState(false);
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);
  const [recipientChoices, setRecipientChoices] = React.useState<MessagingRecipient[] | null>(null);
  const pendingFiles = React.useRef<{ files: PreparedGalleryFile[]; session: number }>({ files: [], session: 0 });
  const [replacement, setReplacement] = React.useState<{ contactUuid: string; files: PreparedGalleryFile[]; session: number } | null>(null);
  const scrollToAttachment = React.useCallback((card: HTMLDivElement | null) => {
    card?.scrollIntoView?.({ block: "center" });
  }, []);

  async function onFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError(null);
    const form = new FormData();
    form.set("file", file);
    form.set("kind", file.type === "application/pdf" ? "document" : "lesion_photo");
    if (caption.trim()) form.set("caption", caption.trim());
    if (bodyRegion) form.set("body_region", bodyRegion);
    if (vasScore != null) form.set("vas_score", String(vasScore));
    if (encounterId !== "none") form.set("encounter_uuid", encounterId);
    try {
      await upload.mutateAsync(form);
      toast.success("Фото добавлено");
      setCaption("");
    } catch (cause) {
      setError(apiErrorMessage(cause));
    }
  }

  async function onShare(item: AttachmentRecord, visible: boolean) {
    setSharingId(item.uuid);
    try {
      await share.mutateAsync({ id: item.uuid, body: { owner_visible: visible } });
      toast.success(visible ? "Файл показан владельцу" : "Файл скрыт от владельца");
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 403) return;
      toast.error(apiErrorMessage(cause));
    } finally {
      setSharingId(null);
    }
  }

  async function onDelete(item: AttachmentRecord) {
    if (!window.confirm("Удалить файл?")) return;
    try {
      await remove.mutateAsync(item.uuid);
      toast.success("Файл удалён");
    } catch (cause) {
      toast.error(apiErrorMessage(cause));
    }
  }

  function saveAndOpen(contactUuid: string, draft: InboxDraft) {
    setInboxDraft(contactUuid, draft);
    router.push(`/messages?contact=${contactUuid}`);
  }

  function openComposer(contactUuid: string, files: PreparedGalleryFile[], session: number) {
    setRecipientChoices(null);
    // The files were picked by a staff member or clinic that is no longer signed in.
    if (session !== staffSession()) return;
    const draft = inboxDraftFor(contactUuid) ?? { text: "", file: null, preparedFiles: [] };
    if (draft.file || draft.preparedFiles.some((item) => item.source === "visit-summary")) {
      if (draft.pendingReplyIds) {
        setSendError("В этом чате ответ с другим вложением ещё ожидает доставки. Черновик не изменён.");
      } else {
        setReplacement({ contactUuid, files, session });
      }
      return;
    }
    const added = files.filter((file) => !draft.preparedFiles.some((item) => item.id === file.id));
    saveAndOpen(contactUuid, {
      ...draft,
      preparedFiles: [
        ...draft.preparedFiles,
        ...(draft.pendingReplyIds ? added.map((file) => ({ ...file, afterSend: true })) : added),
      ],
    });
  }

  function replaceAttachment() {
    if (!replacement) return;
    setReplacement(null);
    const { contactUuid, files, session } = replacement;
    const draft = inboxDraftFor(contactUuid);
    if (session !== staffSession() || !draft) return;
    saveAndOpen(contactUuid, { ...draft, file: null, preparedFiles: files });
  }

  function chooseRecipient(contactUuid: string) {
    openComposer(contactUuid, pendingFiles.current.files, pendingFiles.current.session);
  }

  async function sendToOwner(items: AttachmentRecord[]) {
    if (!canShare || preparing || recipientChoices !== null || items.length === 0) return;
    setPreparing(true);
    setSendError(null);
    const session = staffSession();
    try {
      const result = await inboxApi.messagingRecipients(clientId);
      if (!result.bot_connected) {
        setSendError("Подключите бота клиники");
        return;
      }
      if (result.contacts.length === 0) {
        setSendError("Контакт ещё не писал текущему боту клиники");
        return;
      }
      const files = items.map(preparedGalleryFile);
      if (result.contacts.length === 1) {
        const only = result.contacts[0];
        if (only) openComposer(only.contact_uuid, files, session);
        return;
      }
      pendingFiles.current = { files, session };
      setRecipientChoices(result.contacts);
    } catch (cause) {
      setSendError(apiErrorMessage(cause));
    } finally {
      setPreparing(false);
    }
  }

  function toggleSelected(id: string) {
    setSelectedIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  const encounterById = new Map((encounters.data ?? []).map((item: EncounterRecord) => [item.uuid, item]));
  const galleryItems = attachments.data ?? [];
  const selectedItems = galleryItems.filter((item) => selectedIds.includes(item.uuid));
  const sendBusy = preparing || recipientChoices !== null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Галерея и результаты приёмов</CardTitle>
        <CardDescription>Добавьте заключение, рекомендации или фото, выберите приём и откройте доступ владельцу. Без привязки к приёму файл останется в общих документах питомца.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="photo-caption">Подпись</Label>
            <Input id="photo-caption" value={caption} onChange={(event) => setCaption(event.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Область тела</Label>
            <Select value={bodyRegion || "none"} onValueChange={(value) => setBodyRegion(value === "none" ? "" : value)}>
              <SelectTrigger>
                <SelectValue placeholder="Не указана" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Не указана</SelectItem>
                {BODY_REGIONS.map((region) => (
                  <SelectItem key={region} value={region}>
                    {region}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>VAS {vasScore ?? "не указан"}</Label>
            <Slider min={1} max={10} step={1} value={[vasScore ?? 5]} onValueChange={([value]) => setVasScore(value ?? 5)} />
            <Button type="button" variant="ghost" size="sm" onClick={() => setVasScore(null)}>
              Сбросить VAS
            </Button>
          </div>
          <div className="space-y-2">
            <Label>Приём</Label>
            <Select value={encounterId} onValueChange={setEncounterId}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Без приёма</SelectItem>
                {(encounters.data ?? []).map((encounter) => (
                  <SelectItem key={encounter.uuid} value={encounter.uuid}>
                    {formatDateTime(encounter.occurred_at)} · {SPECIALTY_LABELS[encounter.specialty]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <input ref={fileRef} type="file" accept="image/*,application/pdf" className="hidden" onChange={(event) => void onFile(event)} />
        <Button type="button" onClick={() => fileRef.current?.click()} disabled={upload.isPending}>
          {upload.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
          Загрузить фото или PDF
        </Button>
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        {sendError ? (
          <p className="text-sm text-destructive" role="alert">
            {sendError}
          </p>
        ) : null}
        {canShare && selectedItems.length > 0 ? (
          <div role="group" aria-label="Выбранные файлы" className="flex flex-wrap items-center gap-2 text-sm">
            <span>Выбрано {selectedItems.length}</span>
            <Button type="button" variant="outline" size="sm" disabled={sendBusy} onClick={() => void sendToOwner(selectedItems)}>
              Отправить владельцу
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={sendBusy} onClick={() => setSelectedIds([])}>
              Снять выбор
            </Button>
          </div>
        ) : null}
        {attachments.isPending ? <Skeleton className="h-40 w-full" /> : null}
        {attachments.isError ? (
          <p className="text-sm text-destructive" role="alert">
            {apiErrorMessage(attachments.error)}
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          {galleryItems.map((item) => {
            const linked = item.encounter_uuid ? encounterById.get(item.encounter_uuid) : undefined;
            const source = item.message_source;
            return (
              <div key={item.uuid} data-attachment-id={item.uuid} ref={item.uuid === targetAttachmentId ? scrollToAttachment : undefined} className="rounded-xl border p-2">
                <AttachmentThumb attachment={item} />
                <div className="mt-2 flex items-start justify-between gap-2">
                  {canShare ? (
                    <input
                      type="checkbox"
                      className="mt-1 size-4 shrink-0 accent-primary"
                      aria-label={`Выбрать ${item.caption || "файл"}`}
                      checked={selectedIds.includes(item.uuid)}
                      disabled={sendBusy}
                      onChange={() => toggleSelected(item.uuid)}
                    />
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-medium">{item.caption || "Без подписи"}</p>
                    <p className="text-xs text-muted-foreground">{formatDateTime(item.created_at)}</p>
                    {source ? (
                      <div className="flex flex-wrap items-center gap-x-2 text-xs">
                        <Link className="text-primary underline underline-offset-2" href={`/messages?contact=${source.sender_contact_uuid}&message=${source.message_uuid}`}>Из сообщения</Link>
                        <time className="text-muted-foreground" dateTime={source.received_at}>{formatDateTime(source.received_at)}</time>
                      </div>
                    ) : null}
                    <div className="mt-1 flex flex-wrap gap-1">
                      {item.body_region ? <Badge variant="outline">{item.body_region}</Badge> : null}
                      {item.vas_score != null ? <Badge>VAS {item.vas_score}</Badge> : null}
                      {linked ? <Badge variant="secondary">{SPECIALTY_LABELS[linked.specialty]}</Badge> : null}
                      {item.uploaded_by_owner ? <Badge variant="secondary">От владельца</Badge> : null}
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <Label htmlFor={`share-${item.uuid}`} className="text-xs">Показывать владельцу</Label>
                      <Switch
                        id={`share-${item.uuid}`}
                        checked={item.owner_visible}
                        disabled={!canShare || sharingId === item.uuid}
                        onCheckedChange={(checked) => void onShare(item, checked)}
                      />
                    </div>
                    <p className="mt-2 text-xs text-muted-foreground">{item.owner_visible ? "Доступен владельцу" : "Недоступен владельцу"}{linked ? ` · ${formatDateTime(linked.occurred_at)}` : " · Без привязки к приёму"}</p>
                    {canShare ? (
                      <Button type="button" variant="outline" size="sm" className="mt-2" disabled={sendBusy} onClick={() => void sendToOwner([item])}>
                        Отправить владельцу
                      </Button>
                    ) : null}
                    <label className="mt-3 block space-y-1 text-xs"><span>Приём для этого файла</span><select aria-label={`Приём для ${item.caption || "файла"}`} className="min-h-11 w-full min-w-0 rounded-md border bg-background px-2 text-sm" value={item.encounter_uuid ?? ""} disabled={!canShare || share.isPending} onChange={async event => {
                      try { await share.mutateAsync({ id: item.uuid, body: { encounter_uuid: event.target.value || null } }); toast.success("Привязка файла сохранена"); }
                      catch (cause) { toast.error(apiErrorMessage(cause)); }
                    }}><option value="">Без приёма</option>{encounters.data?.map(encounter => <option key={encounter.uuid} value={encounter.uuid}>{formatDateTime(encounter.occurred_at)} · {SPECIALTY_LABELS[encounter.specialty]}</option>)}</select></label>
                  </div>
                  <Button type="button" variant="ghost" size="icon" onClick={() => void onDelete(item)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
        {attachments.data && attachments.data.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Фотографий ещё нет</p>
        ) : null}
        <Dialog open={recipientChoices !== null} onOpenChange={(open) => { if (!open) setRecipientChoices(null); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Кому отправить</DialogTitle>
              <DialogDescription>Выберите контакт, который уже писал текущему боту клиники.</DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              {recipientChoices?.map((contact) => (
                <Button
                  key={contact.contact_uuid}
                  type="button"
                  variant="outline"
                  className="h-auto min-h-11 w-full justify-start whitespace-normal text-left"
                  onClick={() => chooseRecipient(contact.contact_uuid)}
                >
                  {contact.local_name}
                </Button>
              ))}
            </div>
          </DialogContent>
        </Dialog>
        <Dialog open={replacement !== null} onOpenChange={(open) => { if (!open) setReplacement(null); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Заменить вложение?</DialogTitle>
              <DialogDescription>В черновике этого чата уже есть другое вложение. Текст, заметка и цитата сохранятся.</DialogDescription>
            </DialogHeader>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setReplacement(null)}>Отмена</Button>
              <Button type="button" onClick={replaceAttachment}>Заменить вложение</Button>
            </div>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
