"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PatientRecord } from "@/features/patients/api";
import { preparedGalleryFile } from "@/shared/lib/prepared-gallery-file";
import { GalleryPicker } from "./gallery-picker";
import { Files, Paperclip, Send, X } from "lucide-react";
import { useAuth } from "@/features/authentication/auth-provider";
import { inboxApi, type ConversationMessage } from "@/features/inbox/api";
import { BotStatus, type useInboxBot } from "@/features/inbox/components/bot-status";
import { inboxDraftFor, inboxMessagesQueryKey, useInbox, type InboxDraft } from "@/features/inbox/inbox-context";
import { replyTemplatesApi, replyTemplatesQueryKey } from "@/features/inbox/reply-templates-api";
import { ApiConnectionError, ApiError } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { onStaffSessionReset, staffSession, subscribeStaffSession } from "@/shared/lib/staff-session";
import { Button } from "@/shared/ui/button";
import { Label } from "@/shared/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { Textarea } from "@/shared/ui/textarea";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const ALLOWED_FILE_EXTENSIONS = new Set([
  ".jpg", ".jpeg", ".png", ".webp", ".gif", ".pdf", ".ogg", ".opus", ".mp3",
  ".m4a", ".doc", ".docx", ".xls", ".xlsx", ".txt", ".csv", ".mp4", ".webm",
]);
const EMPTY_DRAFT: InboxDraft = { text: "", file: null, preparedFiles: [] };

const pendingSendKeys = new Map<string, { fingerprint: string; keys: string[] }>();

type PreparedAttempt = {
  key: string;
  queued: boolean;
  carriedText: string;
  messageId?: string;
  replyToId?: string;
};

type PreparedBatch = {
  textQueued: boolean;
  items: Map<string, PreparedAttempt>;
};

const preparedBatches = new Map<string, PreparedBatch>();

export function clearPendingSendKeys() {
  pendingSendKeys.clear();
  preparedBatches.clear();
}

onStaffSessionReset(clearPendingSendKeys);

function withoutAfterSend(files: InboxDraft["preparedFiles"]): InboxDraft["preparedFiles"] {
  return files.map((item) => item.source === "gallery" && item.afterSend
    ? { source: item.source, id: item.id, name: item.name, contentType: item.contentType }
    : item);
}

function draftFingerprint(draft: InboxDraft): string {
  const file = draft.file;
  const prepared = draft.preparedFiles.map((item) => `${item.source}\u0000${item.id}\u0000${item.name}\u0000${item.contentType}`).join("\u0001");
  return `${draft.text}\u0000${file ? `${file.name}\u0000${file.size}\u0000${file.lastModified}` : ""}\u0000${prepared}\u0000${draft.replyTo?.id ?? ""}`;
}

function idempotencyKeysFor(contactId: string, draft: InboxDraft, count: number): string[] {
  const fingerprint = draftFingerprint(draft);
  const pending = pendingSendKeys.get(contactId);
  if (pending && pending.fingerprint === fingerprint && pending.keys.length === count) return pending.keys;
  const keys = Array.from({ length: count }, () => globalThis.crypto.randomUUID());
  pendingSendKeys.set(contactId, { fingerprint, keys });
  return keys;
}

function idempotencyKeyFor(contactId: string, draft: InboxDraft): string {
  return idempotencyKeysFor(contactId, draft, 1)[0] ?? globalThis.crypto.randomUUID();
}

function forgetIdempotencyKey(contactId: string) {
  pendingSendKeys.delete(contactId);
}

function dropChangedIdempotencyKey(contactId: string, draft: InboxDraft) {
  const pending = pendingSendKeys.get(contactId);
  if (pending && pending.fingerprint !== draftFingerprint(draft)) pendingSendKeys.delete(contactId);
}

function preparedBatch(contactId: string): PreparedBatch {
  let batch = preparedBatches.get(contactId);
  if (!batch) {
    batch = { textQueued: false, items: new Map() };
    preparedBatches.set(contactId, batch);
  }
  return batch;
}

function retainPreparedAttempts(contactId: string, draft: InboxDraft) {
  const batch = preparedBatches.get(contactId);
  if (!batch) return;
  if (draft.preparedFiles.length === 0) {
    preparedBatches.delete(contactId);
    return;
  }
  const ids = new Set(draft.preparedFiles.map((item) => item.id));
  for (const id of batch.items.keys()) {
    if (!ids.has(id)) batch.items.delete(id);
  }
}

function attemptFor(batch: PreparedBatch, id: string, itemText: string, replyToId?: string): PreparedAttempt {
  const existing = batch.items.get(id);
  if (existing && (existing.queued || (existing.carriedText === itemText && existing.replyToId === replyToId))) return existing;
  const created = { key: globalThis.crypto.randomUUID(), queued: false, carriedText: itemText, replyToId };
  batch.items.set(id, created);
  return created;
}

function fileRejection(file: File): string | null {
  if (file.size > MAX_FILE_BYTES) return "Файл больше 20 МБ";
  const dot = file.name.lastIndexOf(".");
  if (dot <= 0 || !ALLOWED_FILE_EXTENSIONS.has(file.name.slice(dot).toLowerCase())) {
    return "Допустимы изображения, PDF, OGG, OPUS, MP3, M4A, документы Word и Excel, TXT, CSV, MP4 и WebM";
  }
  return null;
}

function ReplyTemplatePicker({ disabled, insert }: { disabled: boolean; insert: (body: string) => void }) {
  const { user } = useAuth();
  const [open, setOpen] = React.useState(false);
  const templates = useQuery({
    queryKey: replyTemplatesQueryKey(user?.organization?.org_id),
    queryFn: replyTemplatesApi.list,
    enabled: open && !disabled,
    staleTime: 0,
  });

  return (
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="size-8 shrink-0 text-muted-foreground"
          aria-label="Вставить шаблон" title="Вставить шаблон" disabled={disabled}>
          <Files />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Шаблоны ответов" side="top" align="start"
        className="max-h-[min(20rem,var(--radix-popover-content-available-height))] max-w-[calc(100vw-2rem)] overflow-y-auto p-2">
        {(templates.isFetching || templates.isPending) ? (
          <p role="status" className="px-2 py-1 text-sm text-muted-foreground">Загрузка шаблонов…</p>
        ) : templates.isError ? (
          <div className="space-y-2 px-2 py-1 text-sm">
            <p role="alert">{apiErrorMessage(templates.error)}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void templates.refetch()}>
              Повторить загрузку
            </Button>
          </div>
        ) : templates.data.length ? (
          <ul>
            {templates.data.map((template) => (
              <li key={template.uuid}>
                <Button type="button" variant="ghost"
                  className="h-auto w-full justify-start whitespace-normal text-left wrap-anywhere"
                  onClick={() => {
                    insert(template.body);
                    setOpen(false);
                  }}>
                  {template.title}
                </Button>
              </li>
            ))}
          </ul>
        ) : <p className="px-2 py-1 text-sm text-muted-foreground">Шаблонов пока нет</p>}
      </PopoverContent>
    </Popover>
  );
}

export function Composer(props: React.ComponentProps<typeof ComposerForm>) {
  // Another staff member or clinic must not inherit errors, note keys or a send in progress.
  const session = React.useSyncExternalStore(subscribeStaffSession, staffSession, staffSession);
  return <ComposerForm key={session} {...props} />;
}

function ComposerForm({
  contactId,
  canWrite,
  bot,
  patients = [],
  onSent,
  allowNotes = false,
  messages,
}: {
  contactId: string;
  canWrite: boolean;
  bot: ReturnType<typeof useInboxBot>;
  patients?: PatientRecord[];
  onSent?: (messageIds: readonly string[]) => void;
  allowNotes?: boolean;
  messages: readonly ConversationMessage[];
}) {
  const { drafts, setDraft } = useInbox();
  const queryClient = useQueryClient();
  const fileInput = React.useRef<HTMLInputElement>(null);
  const replyInput = React.useRef<HTMLTextAreaElement>(null);
  const [fileError, setFileError] = React.useState<string | null>(null);
  const [sendError, setSendError] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);
  const [noteMode, setNoteMode] = React.useState(false);
  const [noteError, setNoteError] = React.useState<string | null>(null);
  const noteAttempt = React.useRef<{ text: string; key: string } | null>(null);
  const stored = drafts[contactId] ?? EMPTY_DRAFT;
  const draft: InboxDraft = { ...EMPTY_DRAFT, ...stored, preparedFiles: stored.preparedFiles ?? [] };
  const summary = draft.preparedFiles.find((item) => item.source === "visit-summary");
  const pendingReplyIds = draft.pendingReplyIds;
  const trackedReplies = pendingReplyIds?.map((id) => messages.find((message) => message.uuid === id));
  const failedSummary = summary ? trackedReplies?.find((message) => message?.delivery_status === "failed") : undefined;
  const replyFailed = trackedReplies?.some((message) => message?.delivery_status === "failed");
  const replyUnconfirmed = trackedReplies?.some((message) => message?.delivery_status === "unconfirmed");
  const replySent = Boolean(trackedReplies?.length && trackedReplies.every((message) => message?.delivery_status === "sent"));
  const canCompose = canWrite && bot.connected && !pendingReplyIds;
  const hasPayload = draft.text.trim().length > 0 || draft.file !== null || draft.preparedFiles.length > 0;

  React.useLayoutEffect(() => {
    const input = replyInput.current;
    if (!input || CSS.supports("field-sizing", "content")) return;
    const resize = () => {
      input.style.height = "auto";
      input.style.height = `${input.scrollHeight}px`;
    };
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [draft.text]);

  React.useEffect(() => {
    if (!replySent) return;
    const latest = inboxDraftFor(contactId);
    if (latest?.pendingReplyIds !== pendingReplyIds) return;
    forgetIdempotencyKey(contactId);
    preparedBatches.delete(contactId);
    const added = latest?.preparedFiles.filter((item) => item.source === "gallery" && item.afterSend) ?? [];
    setDraft(contactId, { ...EMPTY_DRAFT, preparedFiles: withoutAfterSend(added), noteText: latest?.noteText });
  }, [contactId, pendingReplyIds, replySent, setDraft]);

  function updateDraft(next: InboxDraft) {
    const merged = { noteText: draft.noteText, replyTo: draft.replyTo, pendingReplyIds, ...next };
    dropChangedIdempotencyKey(contactId, merged);
    retainPreparedAttempts(contactId, merged);
    setDraft(contactId, merged);
  }

  function onFile(event: React.ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0];
    event.target.value = "";
    if (!selected || draft.file || draft.preparedFiles.length > 0) return;
    const rejection = fileRejection(selected);
    if (rejection) {
      setFileError(rejection);
      return;
    }
    setFileError(null);
    updateDraft({ text: draft.text, file: selected, preparedFiles: draft.preparedFiles });
  }

  async function send() {
    const text = draft.text.trim();
    const prepared = draft.preparedFiles;
    if (!canCompose || sending || (!text && !draft.file && prepared.length === 0)) return;
    setSending(true);
    setSendError(null);
    const session = staffSession();
    const stale = () => session !== staffSession();
    const sentIds: string[] = [];
    function newBody() {
      const body = new FormData();
      if (draft.replyTo) body.append("reply_to_message_uuid", draft.replyTo.id);
      return body;
    }
    try {
      if (summary) {
        const body = newBody();
        if (text) body.append("text", text);
        body.append("visit_summary_artifact_id", summary.id);
        // The server queues the entire immutable selection in one transaction.
        const sent = await inboxApi.sendMessage(contactId, body, idempotencyKeyFor(contactId, draft));
        sentIds.push(sent.uuid);
      } else if (prepared.length === 0) {
        const body = newBody();
        if (text) body.append("text", text);
        if (draft.file) body.append("file", draft.file);
        const sent = await inboxApi.sendMessage(contactId, body, idempotencyKeyFor(contactId, draft));
        sentIds.push(sent.uuid);
      } else {
        const batch = preparedBatch(contactId);
        let offerText = !batch.textQueued;
        for (const item of prepared) {
          if (batch.items.get(item.id)?.queued) continue;
          const itemText = offerText ? text : "";
          offerText = false;
          const attempt = attemptFor(batch, item.id, itemText, draft.replyTo?.id);
          const body = newBody();
          if (itemText) body.append("text", itemText);
          body.append("gallery_attachment_id", item.id);
          const sent = await inboxApi.sendMessage(contactId, body, attempt.key);
          if (stale()) return;
          sentIds.push(sent.uuid);
          attempt.queued = true;
          attempt.messageId = sent.uuid;
          if (itemText) batch.textQueued = true;
        }
      }
      if (stale()) return;
      // The gallery may have added files to this draft while the request was in flight.
      const added = (inboxDraftFor(contactId)?.preparedFiles ?? [])
        .filter((item) => !prepared.some((sentFile) => sentFile.id === item.id));
      if (draft.replyTo) {
        const batchIds = [...(preparedBatches.get(contactId)?.items.values() ?? [])]
          .flatMap((item) => item.messageId ? [item.messageId] : []);
        updateDraft({
          ...draft,
          file: added.length ? null : draft.file,
          preparedFiles: [
            ...withoutAfterSend(prepared),
            ...added.map((item) => item.source === "gallery" ? { ...item, afterSend: true } : item),
          ],
          pendingReplyIds: batchIds.length ? batchIds : sentIds,
        });
      } else {
        forgetIdempotencyKey(contactId);
        updateDraft({ text: "", file: null, preparedFiles: added, replyTo: undefined });
      }
      setFileError(null);
      onSent?.(sentIds);
      await queryClient.invalidateQueries({ queryKey: inboxMessagesQueryKey(contactId) }).catch(() => undefined);
    } catch (error) {
      if (stale()) return;
      if (sentIds.length > 0) onSent?.(sentIds);
      if (prepared.length > 0) {
        await queryClient.invalidateQueries({ queryKey: inboxMessagesQueryKey(contactId) }).catch(() => undefined);
      }
      if (error instanceof ApiConnectionError) {
        setSendError("Не удалось отправить сообщение");
      } else {
        if (prepared.length === 0) forgetIdempotencyKey(contactId);
        setSendError(error instanceof ApiError ? error.message : "Не удалось отправить сообщение");
      }
    } finally {
      setSending(false);
    }
  }

  function restoreReply() {
    const failedIds = new Set(trackedReplies?.filter((message) => message?.delivery_status === "failed").map((message) => message?.uuid));
    const batch = preparedBatches.get(contactId);
    if (batch) {
      for (const [id, attempt] of batch.items) {
        if (failedIds.has(attempt.messageId)) batch.items.delete(id);
      }
      batch.textQueued = [...batch.items.values()].some((attempt) => attempt.queued && Boolean(attempt.carriedText));
    }
    forgetIdempotencyKey(contactId);
    updateDraft({ ...draft, pendingReplyIds: undefined });
  }

  async function retrySummary(message: ConversationMessage, withoutReply: boolean) {
    setSending(true);
    setSendError(null);
    try {
      await inboxApi.retryMessage(message.uuid, withoutReply);
      await queryClient.invalidateQueries({ queryKey: inboxMessagesQueryKey(contactId) }).catch(() => undefined);
    } catch (error) {
      setSendError(apiErrorMessage(error));
    } finally {
      setSending(false);
    }
  }

  async function addNote() {
    const text = draft.noteText?.trim();
    if (!text || sending || !canWrite) return;
    setSending(true);
    setNoteError(null);
    if (noteAttempt.current?.text !== text) noteAttempt.current = { text, key: crypto.randomUUID() };
    const session = staffSession();
    try {
      await inboxApi.addNote(contactId, text, noteAttempt.current.key);
      if (session !== staffSession()) return;
      noteAttempt.current = null;
      const latest = inboxDraftFor(contactId) ?? EMPTY_DRAFT;
      setDraft(contactId, { ...latest, noteText: "" });
      await queryClient.invalidateQueries({ queryKey: ["inbox"] });
    } catch (cause) {
      setNoteError(cause instanceof ApiError ? cause.message : "Не удалось добавить заметку");
    } finally {
      setSending(false);
    }
  }

  const switchMode = allowNotes && canWrite ? (
    <Button type="button" variant="ghost" size="sm" disabled={sending} onClick={() => setNoteMode(!noteMode)}>
      {noteMode ? "Вернуться к сообщению в Telegram" : "Внутренняя заметка"}
    </Button>
  ) : null;

  if (noteMode && allowNotes && canWrite) return (
    <form className="shrink-0 space-y-2 border-t bg-muted/50 px-3 py-2 md:px-4"
      onSubmit={(event) => { event.preventDefault(); void addNote(); }}>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <Label htmlFor="inbox-staff-note">Внутренняя заметка · только для сотрудников</Label>
        {switchMode}
      </div>
      <Textarea id="inbox-staff-note" maxLength={4096} disabled={sending} value={draft.noteText ?? ""}
        onChange={(event) => setDraft(contactId, { ...draft, noteText: event.target.value })} />
      {noteError && <p role="alert" className="text-sm text-destructive">{noteError}</p>}
      <Button type="submit" size="sm" disabled={sending || !draft.noteText?.trim()}>Добавить заметку</Button>
    </form>
  );

  return (
    <form
      className="shrink-0 space-y-1.5 border-t bg-card px-3 py-2 md:px-4 md:py-2"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <Label htmlFor="inbox-reply" className="sr-only">Ответ в Telegram</Label>
      <BotStatus bot={bot} />
      {switchMode}
      {pendingReplyIds && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" role="status">
          <span>{replyFailed ? "Не удалось доставить ответ. Черновик сохранён."
            : replyUnconfirmed ? "Доставка ответа пока не подтверждена" : "Ответ ожидает доставки"}</span>
          {failedSummary && (
            <>
              <Button type="button" variant="outline" size="sm" disabled={!canWrite || !bot.connected || sending}
                onClick={() => void retrySummary(failedSummary, false)}>
                Повторить отправку итога
              </Button>
              {failedSummary.reply_telegram_message_id != null && (
                <Button type="button" variant="outline" size="sm" disabled={!canWrite || !bot.connected || sending}
                  onClick={() => void retrySummary(failedSummary, true)}>
                  Отправить без цитаты
                </Button>
              )}
            </>
          )}
          {replyFailed && !summary && <Button type="button" variant="outline" size="sm" onClick={restoreReply}>Вернуться к черновику</Button>}
          {replyUnconfirmed && !replyFailed && <Button type="button" variant="ghost" size="sm" onClick={() => {
            forgetIdempotencyKey(contactId);
            preparedBatches.delete(contactId);
            updateDraft({ ...EMPTY_DRAFT, replyTo: undefined, pendingReplyIds: undefined });
          }}>Очистить черновик</Button>}
        </div>
      )}
      {!canWrite && bot.connected ? (
        <p className="text-xs text-muted-foreground">В вашей роли отправка сообщений недоступна</p>
      ) : null}
      <div className="rounded-lg border border-input bg-background p-1 focus-within:border-ring">
        {draft.replyTo && (
          <div className="flex items-center gap-2 border-s-2 border-primary/60 px-2 text-xs text-muted-foreground">
            <div className="min-w-0 flex-1">
              <p className="font-medium">Ответ · {draft.replyTo.label}</p>
              <p className="truncate">{draft.replyTo.preview}</p>
            </div>
            <Button type="button" variant="ghost" size="icon" className="size-8" aria-label="Убрать цитату" disabled={sending || Boolean(pendingReplyIds)}
              onClick={() => updateDraft({ ...draft, replyTo: undefined })}><X /></Button>
          </div>
        )}
        {draft.file ? (
          <div className="flex items-center gap-1.5 px-2 pb-0.5">
            <Paperclip aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate text-sm" title={draft.file.name}>{draft.file.name}</span>
            <Button type="button" variant="ghost" size="icon" aria-label="Убрать файл" title="Убрать файл" className="size-8 shrink-0" disabled={sending || Boolean(pendingReplyIds)} onClick={() => updateDraft({ text: draft.text, file: null, preparedFiles: draft.preparedFiles })}>
              <X />
            </Button>
          </div>
        ) : null}
        {draft.preparedFiles.map((item) => (
          <div key={item.id} className="flex items-center gap-1.5 px-2 pb-0.5">
            <Paperclip aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate text-sm" title={item.name}>{item.name}</span>
            {(!summary || item.source === "visit-summary") && (
              <Button type="button" variant="ghost" size="icon"
                aria-label={summary ? "Убрать итог и вложения" : `Убрать ${item.name}`}
                title={summary ? "Убрать итог и вложения" : "Убрать файл"}
                className="size-8 shrink-0" disabled={sending || Boolean(pendingReplyIds)}
                onClick={() => updateDraft({
                  ...draft, preparedFiles: summary ? [] : draft.preparedFiles.filter((file) => file.id !== item.id),
                })}>
                <X />
              </Button>
            )}
          </div>
        ))}
        <div className="flex min-w-0 items-center gap-1">
          <input
            ref={fileInput}
            aria-label="Файл"
            type="file"
            accept={[...ALLOWED_FILE_EXTENSIONS].join(",")}
            className="sr-only"
            tabIndex={-1}
            disabled={!canCompose || sending || draft.file !== null || draft.preparedFiles.length > 0}
            onChange={onFile}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0 text-muted-foreground"
            aria-label="Прикрепить файл"
            title="Прикрепить файл"
            disabled={!canCompose || sending || draft.file !== null || draft.preparedFiles.length > 0}
            onClick={() => fileInput.current?.click()}
          >
            <Paperclip />
          </Button>
          {canWrite && (
            <GalleryPicker patients={patients} disabled={!canCompose || sending || Boolean(draft.file || summary)}
              selected={draft.preparedFiles.map((item) => item.id)}
              choose={(item) => updateDraft({ ...draft, preparedFiles: [...draft.preparedFiles, preparedGalleryFile(item)] })} />
          )}
          {canWrite && (
            <ReplyTemplatePicker key={contactId} disabled={sending || Boolean(pendingReplyIds)}
              insert={(body) => updateDraft({ ...draft, text: draft.text ? `${draft.text}\n${body}` : body })} />
          )}
          <Textarea
            ref={replyInput}
            id="inbox-reply"
            rows={1}
            value={draft.text}
            placeholder="Написать сообщение…"
            disabled={!canCompose || sending}
            className="max-h-[min(8rem,25dvh)] min-h-9 min-w-0 flex-1 resize-none overflow-y-auto rounded-md border-0 bg-transparent px-1.5 py-2 leading-5 shadow-none focus-visible:ring-1 focus-visible:ring-inset dark:bg-transparent"
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            onChange={(event) => updateDraft({ text: event.target.value, file: draft.file, preparedFiles: draft.preparedFiles })}
          />
          <Button
            type="submit"
            size="sm"
            className="size-9 shrink-0"
            disabled={!canCompose || sending || !hasPayload}
            aria-label="Отправить"
            title="Отправить"
          >
            <Send />
          </Button>
        </div>
      </div>

      {fileError ? <p role="alert" className="text-sm text-destructive">{fileError}</p> : null}
      {sendError ? <p role="alert" className="text-sm text-destructive">{sendError}</p> : null}
    </form>
  );
}
