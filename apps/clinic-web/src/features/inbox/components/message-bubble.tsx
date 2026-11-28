"use client";

import * as React from "react";
import { inboxApi, type ConversationMessage } from "@/features/inbox/api";
import type { PatientRecord } from "@/features/patients/api";
import { ApiError } from "@/shared/api/client";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

function deliveryLines(message: ConversationMessage): string[] {
  if (message.direction !== "outbound" || message.origin !== "telegram" || !message.delivery_status) return [];
  if (message.delivery_status === "queued") return ["Ожидает отправки"];
  if (message.delivery_status === "sent") return ["Отправлено"];
  if (message.delivery_status === "unconfirmed") {
    return [
      "Отправка не подтверждена",
      "Telegram мог принять сообщение. Отправить эту запись ещё раз нельзя.",
    ];
  }
  if (message.delivery_status === "failed") {
    const blocked = message.delivery_error?.includes("blocked by the user") ?? false;
    return ["Не удалось отправить", blocked ? "Получатель заблокировал бота" : "Сообщение не принято"];
  }
  return [];
}

function tagLabel(message: ConversationMessage, patients: PatientRecord[]): string | null {
  if (!message.patient_uuid) return null;
  if (!message.patient_current) return "историческая метка";
  return patients.find((patient) => patient.uuid === message.patient_uuid)?.name ?? "Пациент";
}

function MessageAttachment({ message }: { message: ConversationMessage }) {
  const [url, setUrl] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  const image = message.attachment_content_type?.startsWith("image/") ?? false;
  const pdf = message.attachment_content_type === "application/pdf";

  React.useEffect(() => {
    const state = { cancelled: false, url: null as string | null };
    void inboxApi.messageFile(message.uuid).then(
      (blob) => {
        if (state.cancelled) return;
        state.url = URL.createObjectURL(blob);
        setUrl(state.url);
      },
      () => {
        if (!state.cancelled) setFailed(true);
      },
    );
    return () => {
      state.cancelled = true;
      if (state.url) URL.revokeObjectURL(state.url);
    };
  }, [message.uuid]);

  if (failed) return <p className="text-sm text-foreground">Вложение недоступно</p>;
  if (!url) return <p role="status" className="text-sm text-muted-foreground">Загрузка вложения…</p>;
  return (
    <div className="space-y-2">
      {image ? <img src={url} alt="Изображение" className="max-h-80 max-w-full rounded-md" /> : null}
      <a
        href={url}
        download
        className="inline-flex h-11 min-h-11 items-center text-sm font-medium text-foreground underline"
      >
        {pdf ? "Скачать PDF" : "Скачать"}
      </a>
    </div>
  );
}

function MessageFile({ message }: { message: ConversationMessage }) {
  if (message.unsupported_attachment && !message.has_attachment) {
    return <p className="text-sm text-foreground">Пришёл файл, он не сохранён</p>;
  }
  if (!message.has_attachment) return null;
  return <MessageAttachment message={message} />;
}

export function MessageBubble({
  message,
  patients,
  canWrite,
  canRetry,
  onRetry,
  onTag,
}: {
  message: ConversationMessage;
  patients: PatientRecord[];
  canWrite: boolean;
  canRetry: boolean;
  onRetry: (messageId: string) => Promise<void>;
  onTag: (messageId: string, patientUuid: string | null) => Promise<void>;
}) {
  const [retryError, setRetryError] = React.useState<string | null>(null);
  const [tagError, setTagError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const outbound = message.direction === "outbound";
  const label = tagLabel(message, patients);
  const choices = patients.filter((patient) => message.patient_current || patient.uuid !== message.patient_uuid);
  const lines = deliveryLines(message);

  async function retry() {
    setRetryError(null);
    setBusy(true);
    try {
      await onRetry(message.uuid);
    } catch (error) {
      setRetryError(
        error instanceof ApiError && error.status === 409
          ? "Повторить можно только неудачную отправку"
          : error instanceof ApiError ? error.message : "Не удалось повторить отправку",
      );
    } finally {
      setBusy(false);
    }
  }

  async function tag(patientUuid: string | null) {
    setTagError(null);
    setBusy(true);
    try {
      await onTag(message.uuid, patientUuid);
    } catch (error) {
      setTagError(
        error instanceof ApiError && error.status === 422
          ? error.message || "Пациент не относится к текущему клиенту контакта"
          : error instanceof ApiError ? error.message : "Не удалось обновить метку",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <article data-message-id={message.uuid} data-direction={message.direction} className="flex w-full">
      <div className={cn("flex w-full max-w-[32rem] flex-col gap-1", outbound ? "ms-auto items-end" : "me-auto items-start")}>
        <p className="text-xs font-medium text-muted-foreground">{outbound ? "Исходящее" : "Входящее"}</p>
        {message.author_label ? <p className="text-xs text-muted-foreground">{message.author_label}</p> : null}
        <div className="w-fit max-w-full space-y-2 rounded-md border border-border bg-card px-3 py-2 text-start text-foreground">
          {message.body ? <p className="whitespace-pre-wrap text-sm">{message.body}</p> : null}
          <MessageFile message={message} />
          <p className="text-xs text-muted-foreground">
            {new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" }).format(new Date(message.occurred_at))}
          </p>
          {message.direction === "inbound" && message.edited_at ? (
            <p className="text-xs text-muted-foreground">изменено</p>
          ) : null}
          {lines.map((line) => <p key={line} className="text-xs text-foreground">{line}</p>)}
        </div>
        {canWrite ? (
          <Popover>
            <PopoverTrigger asChild>
              <Button type="button" variant="outline" className="h-11 min-h-11" disabled={busy}>
                {label ?? "Метка пациента"}
              </Button>
            </PopoverTrigger>
            <PopoverContent align={outbound ? "end" : "start"} className="w-64 p-2">
              <div className="flex flex-col">
                {choices.map((patient) => (
                  <Button
                    key={patient.uuid}
                    type="button"
                    variant="ghost"
                    className="h-11 min-h-11 justify-start"
                    disabled={busy}
                    onClick={() => void tag(patient.uuid)}
                  >
                    {patient.name}
                  </Button>
                ))}
                {message.patient_uuid ? (
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-11 min-h-11 justify-start"
                    disabled={busy}
                    onClick={() => void tag(null)}
                  >
                    Снять метку
                  </Button>
                ) : null}
              </div>
            </PopoverContent>
          </Popover>
        ) : label ? (
          <p className="text-sm text-foreground">{label}</p>
        ) : null}
        {tagError ? <p role="alert" className="text-sm text-destructive">{tagError}</p> : null}
        {canRetry && message.delivery_status === "failed" ? (
          <Button type="button" variant="outline" className="h-11 min-h-11" disabled={busy} onClick={() => void retry()}>
            Повторить отправку
          </Button>
        ) : null}
        {retryError ? <p role="alert" className="text-sm text-destructive">{retryError}</p> : null}
      </div>
    </article>
  );
}
