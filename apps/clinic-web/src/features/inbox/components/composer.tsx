"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Paperclip, Send, X } from "lucide-react";
import { inboxApi } from "@/features/inbox/api";
import { inboxMessagesQueryKey, useInbox, type InboxDraft } from "@/features/inbox/inbox-context";
import { ApiConnectionError, ApiError } from "@/shared/api/client";
import { Button } from "@/shared/ui/button";
import { Label } from "@/shared/ui/label";
import { Textarea } from "@/shared/ui/textarea";

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const ALLOWED_FILE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
]);
const ALLOWED_FILE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "gif", "pdf"]);
const EMPTY_DRAFT: InboxDraft = { text: "", file: null };

const pendingSendKeys = new Map<string, { fingerprint: string; key: string }>();

export function clearPendingSendKeys() {
  pendingSendKeys.clear();
}

function draftFingerprint(draft: InboxDraft): string {
  const file = draft.file;
  return `${draft.text}\u0000${file ? `${file.name}\u0000${file.size}\u0000${file.lastModified}` : ""}`;
}

function idempotencyKeyFor(contactId: string, draft: InboxDraft): string {
  const fingerprint = draftFingerprint(draft);
  const pending = pendingSendKeys.get(contactId);
  if (pending && pending.fingerprint === fingerprint) return pending.key;
  const key = globalThis.crypto.randomUUID();
  pendingSendKeys.set(contactId, { fingerprint, key });
  return key;
}

function forgetIdempotencyKey(contactId: string) {
  pendingSendKeys.delete(contactId);
}

function dropChangedIdempotencyKey(contactId: string, draft: InboxDraft) {
  const pending = pendingSendKeys.get(contactId);
  if (pending && pending.fingerprint !== draftFingerprint(draft)) pendingSendKeys.delete(contactId);
}

function fileRejection(file: File): string | null {
  const type = file.type.toLowerCase();
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  const allowed = type ? ALLOWED_FILE_TYPES.has(type) : ALLOWED_FILE_EXTENSIONS.has(extension);
  if (!allowed) return "Допустимы JPEG, PNG, WebP, GIF и PDF";
  if (file.size > MAX_FILE_BYTES) return "Файл больше 8 МБ";
  return null;
}

export function Composer({
  contactId,
  canWrite,
  botConnected,
  botUnavailable,
}: {
  contactId: string;
  canWrite: boolean;
  botConnected: boolean;
  botUnavailable: boolean;
}) {
  const { drafts, setDraft } = useInbox();
  const queryClient = useQueryClient();
  const fileInput = React.useRef<HTMLInputElement>(null);
  const replyInput = React.useRef<HTMLTextAreaElement>(null);
  const [fileError, setFileError] = React.useState<string | null>(null);
  const [sendError, setSendError] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);
  const draft = drafts[contactId] ?? EMPTY_DRAFT;
  const canCompose = canWrite && botConnected;
  const hasPayload = draft.text.trim().length > 0 || draft.file !== null;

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

  function updateDraft(next: InboxDraft) {
    dropChangedIdempotencyKey(contactId, next);
    setDraft(contactId, next);
  }

  function onFile(event: React.ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0];
    event.target.value = "";
    if (!selected || draft.file) return;
    const rejection = fileRejection(selected);
    if (rejection) {
      setFileError(rejection);
      return;
    }
    setFileError(null);
    updateDraft({ text: draft.text, file: selected });
  }

  async function send() {
    const text = draft.text.trim();
    if (!canCompose || sending || (!text && !draft.file)) return;
    const body = new FormData();
    if (text) body.append("text", text);
    if (draft.file) body.append("file", draft.file);
    const idempotencyKey = idempotencyKeyFor(contactId, draft);
    setSending(true);
    setSendError(null);
    try {
      await inboxApi.sendMessage(contactId, body, idempotencyKey);
      forgetIdempotencyKey(contactId);
      updateDraft({ text: "", file: null });
      setFileError(null);
      await queryClient.invalidateQueries({ queryKey: inboxMessagesQueryKey(contactId) }).catch(() => undefined);
    } catch (error) {
      if (error instanceof ApiConnectionError) {
        setSendError("Не удалось отправить сообщение");
      } else {
        forgetIdempotencyKey(contactId);
        setSendError(error instanceof ApiError ? error.message : "Не удалось отправить сообщение");
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <form
      className="shrink-0 space-y-1.5 border-t bg-card px-3 py-2 md:px-4"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <Label htmlFor="inbox-reply" className="sr-only">Ответ в Telegram</Label>
      {botUnavailable ? (
        <div role="status" className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
          <p>Бот отключён</p>
          <p>Отправка сообщений недоступна</p>
        </div>
      ) : null}
      {!canWrite && !botUnavailable ? (
        <p className="text-xs text-muted-foreground">В вашей роли отправка сообщений недоступна</p>
      ) : null}
      <div className="rounded-xl border border-input bg-background p-1 focus-within:border-ring">
        {draft.file ? (
          <div className="flex items-center gap-1.5 px-2 pb-0.5">
            <Paperclip aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate text-sm" title={draft.file.name}>{draft.file.name}</span>
            <Button type="button" variant="ghost" size="icon" aria-label="Убрать файл" title="Убрать файл" className="size-8 shrink-0" disabled={sending} onClick={() => updateDraft({ text: draft.text, file: null })}>
              <X />
            </Button>
          </div>
        ) : null}
        <div className="flex min-w-0 items-end gap-1">
          <input
            ref={fileInput}
            aria-label="Файл"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,.jpg,.jpeg,.png,.webp,.gif,.pdf"
            className="sr-only"
            tabIndex={-1}
            disabled={!canCompose || sending || draft.file !== null}
            onChange={onFile}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-11 shrink-0 text-muted-foreground"
            aria-label="Прикрепить файл"
            title="Прикрепить файл"
            disabled={!canCompose || sending || draft.file !== null}
            onClick={() => fileInput.current?.click()}
          >
            <Paperclip />
          </Button>
          <Textarea
            ref={replyInput}
            id="inbox-reply"
            rows={1}
            value={draft.text}
            placeholder="Написать в Telegram…"
            disabled={!canCompose || sending}
            className="max-h-[min(8rem,25dvh)] min-h-11 min-w-0 flex-1 resize-none overflow-y-auto rounded-md border-0 bg-transparent px-1 py-3 leading-5 shadow-none focus-visible:ring-1 focus-visible:ring-inset dark:bg-transparent"
            onChange={(event) => updateDraft({ text: event.target.value, file: draft.file })}
          />
          <Button
            type="submit"
            size="icon"
            className="size-11 shrink-0"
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
