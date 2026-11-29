"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Files, Paperclip, Send, X } from "lucide-react";
import { useAuth } from "@/features/authentication/auth-provider";
import { inboxApi } from "@/features/inbox/api";
import { BotStatus, type useInboxBot } from "@/features/inbox/components/bot-status";
import { inboxMessagesQueryKey, useInbox, type InboxDraft } from "@/features/inbox/inbox-context";
import { replyTemplatesApi, replyTemplatesQueryKey } from "@/features/inbox/reply-templates-api";
import { ApiConnectionError, ApiError } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Label } from "@/shared/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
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
        <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0 text-muted-foreground"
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

export function Composer({
  contactId,
  canWrite,
  bot,
}: {
  contactId: string;
  canWrite: boolean;
  bot: ReturnType<typeof useInboxBot>;
}) {
  const { drafts, setDraft } = useInbox();
  const queryClient = useQueryClient();
  const fileInput = React.useRef<HTMLInputElement>(null);
  const replyInput = React.useRef<HTMLTextAreaElement>(null);
  const [fileError, setFileError] = React.useState<string | null>(null);
  const [sendError, setSendError] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);
  const draft = drafts[contactId] ?? EMPTY_DRAFT;
  const canCompose = canWrite && bot.connected;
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
      <BotStatus bot={bot} />
      {!canWrite && bot.connected ? (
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
          {canWrite && (
            <ReplyTemplatePicker key={contactId} disabled={sending}
              insert={(body) => updateDraft({ ...draft, text: draft.text ? `${draft.text}\n${body}` : body })} />
          )}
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
