"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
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
  const [fileError, setFileError] = React.useState<string | null>(null);
  const [sendError, setSendError] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);
  const draft = drafts[contactId] ?? EMPTY_DRAFT;
  const canCompose = canWrite && botConnected;
  const hasPayload = draft.text.trim().length > 0 || draft.file !== null;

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
      className="shrink-0 space-y-2 border-t bg-card p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <Label htmlFor="inbox-reply">Ответ в Telegram</Label>
      {botUnavailable ? (
        <div role="status" className="space-y-1 text-sm text-foreground">
          <p>Бот отключён</p>
          <p>Отправка сообщений недоступна</p>
        </div>
      ) : null}
      <Textarea
        id="inbox-reply"
        value={draft.text}
        disabled={!canCompose || sending}
        className="min-h-11"
        onChange={(event) => updateDraft({ text: event.target.value, file: draft.file })}
      />
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInput}
          aria-label="Файл"
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,.jpg,.jpeg,.png,.webp,.gif,.pdf"
          className="sr-only"
          disabled={!canCompose || sending || draft.file !== null}
          onChange={onFile}
        />
        <Button
          type="button"
          variant="outline"
          className="h-11 min-h-11"
          disabled={!canCompose || sending || draft.file !== null}
          onClick={() => fileInput.current?.click()}
        >
          Прикрепить файл
        </Button>
        <Button type="submit" className="h-11 min-h-11" disabled={!canCompose || sending || !hasPayload}>
          Отправить
        </Button>
      </div>
      {draft.file ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 break-all text-sm text-foreground">{draft.file.name}</span>
          <Button
            type="button"
            variant="ghost"
            className="h-11 min-h-11"
            onClick={() => updateDraft({ text: draft.text, file: null })}
          >
            Убрать файл
          </Button>
        </div>
      ) : null}
      {fileError ? <p role="alert" className="text-sm text-destructive">{fileError}</p> : null}
      {sendError ? <p role="alert" className="text-sm text-destructive">{sendError}</p> : null}
    </form>
  );
}
