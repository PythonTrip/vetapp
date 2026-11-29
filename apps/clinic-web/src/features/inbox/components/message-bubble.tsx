"use client";

import * as React from "react";
import Link from "next/link";
import { Check, Clock3, Download, Ellipsis, PawPrint, TriangleAlert } from "lucide-react";
import { inboxApi, type ConversationMessage } from "@/features/inbox/api";
import type { PatientRecord } from "@/features/patients/api";
import { ApiError } from "@/shared/api/client";
import { cn } from "@/shared/lib/utils";
import { AudioPlayer } from "./audio-player";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

const MESSAGE_TIME_FORMAT = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });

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
    return blocked
      ? ["Не удалось отправить", "Получатель заблокировал бота", "Повторите после того, как получатель разблокирует бота"]
      : ["Не удалось отправить", "Сообщение не принято"];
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
  const contentType = message.attachment_content_type;
  const kind = message.attachment_kind ?? (
    contentType?.startsWith("image/") ? "image" : contentType === "application/pdf" ? "pdf" : null
  );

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
  const videoSticker = kind === "sticker" && contentType === "video/webm";
  const fileName = message.attachment_file_name ?? (kind === "animated_sticker" ? "sticker.tgs" : undefined);
  if (kind === "voice" || kind === "audio") {
    return <AudioPlayer url={url} label={kind === "voice" ? "Голосовое" : "Аудио"} filename={fileName} />;
  }
  const downloadLabel = kind === "pdf" ? "Скачать PDF" : kind === "animated_sticker" ? "Скачать стикер" : "Скачать";
  return (
    <div className="space-y-2">
      {kind === "image" && <img src={url} alt="Изображение" className="h-56 w-56 max-w-full rounded-md bg-foreground/5 object-contain" />}
      {kind === "video" && (
        <video src={url} controls playsInline preload="metadata" aria-label="Видео"
          className="max-h-80 w-96 max-w-full rounded-md" />
      )}
      {kind === "video_note" && (
        <video src={url} controls playsInline preload="metadata" aria-label="Кружок"
          className="aspect-square w-56 max-w-full rounded-full bg-black object-cover" />
      )}
      {kind === "sticker" && (videoSticker ? (
        <video src={url} controls muted loop playsInline preload="metadata" aria-label="Видеостикер"
          className="w-40 max-w-full" />
      ) : <img src={url} alt="Стикер" className="max-h-40 max-w-full" />)}
      {kind === "document" && <p>{fileName || "Документ"}</p>}
      <a
        href={url}
        download={fileName ?? true}
        aria-label={downloadLabel} title={downloadLabel}
        className="inline-flex min-h-6 items-center gap-1.5 text-xs text-muted-foreground hover:text-primary"
      >
        <Download className="size-3.5" />{kind === "image" ? "Фото" : downloadLabel}
      </a>
    </div>
  );
}

function MessageFile({ message }: { message: ConversationMessage }) {
  if (message.unsupported_attachment && !message.has_attachment) {
    return <p className="text-sm text-foreground">Пришёл файл, он не сохранён</p>;
  }
  if (!message.has_attachment) return null;
  return <MessageAttachment key={message.source_update_id} message={message} />;
}

export const MessageBubble = React.memo(function MessageBubble({
  message,
  continuesGroup = false,
  patients,
  canWrite,
  canRetry,
  onRetry,
  onTag,
  selected,
  onToggleSelection,
  onSaveToGallery,
  onLinkEncounter,
  gallerySaveBlock,
}: {
  message: ConversationMessage;
  continuesGroup?: boolean;
  patients: PatientRecord[];
  canWrite: boolean;
  canRetry: boolean;
  onRetry: (messageId: string) => Promise<void>;
  onTag: (messageId: string, patientUuid: string | null) => Promise<void>;
  selected?: boolean;
  onToggleSelection?: (messageId: string) => void;
  onSaveToGallery?: (messageId: string) => void;
  onLinkEncounter?: (messageId: string, patientId: string) => void;
  gallerySaveBlock?: string;
}) {
  const [retryError, setRetryError] = React.useState<string | null>(null);
  const [tagError, setTagError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [actionsOpen, setActionsOpen] = React.useState(false);
  const outbound = message.direction === "outbound";
  const label = tagLabel(message, patients);
  const choices = patients.filter((patient) => message.patient_current || patient.uuid !== message.patient_uuid);
  const lines = deliveryLines(message);
  const DeliveryIcon = message.delivery_status === "queued" ? Clock3 : Check;
  const deliveryIssue = lines.length > 1;
  const time = MESSAGE_TIME_FORMAT.format(new Date(message.occurred_at));
  const source = message.gallery_source;
  const linkedCount = message.linked_encounter_count ?? 0;
  const encounterLabel = linkedCount > 0 ? `Связано с приёмами · ${linkedCount}` : "Связать с приёмом";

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
    setActionsOpen(false);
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
    <article data-message-id={message.uuid} data-direction={message.direction} className={cn("flex flex-col gap-1", outbound ? "items-end" : "items-start")}>
      {message.author_label && !continuesGroup ? <p className="px-1 text-xs text-muted-foreground">{message.author_label}</p> : null}
      <div className={cn("group/message flex max-w-full min-w-0 items-start gap-1 sm:max-w-[min(92%,32rem)]", outbound && "flex-row-reverse")}>
        {canWrite && onToggleSelection ? (
          <label className="grid size-8 shrink-0 cursor-pointer place-items-center any-pointer-coarse:size-11">
            <input type="checkbox" className="size-4 accent-primary" aria-label="Выбрать сообщение" checked={selected} onChange={() => onToggleSelection(message.uuid)} />
          </label>
        ) : null}
        <div className={cn(
          "min-w-0 rounded-xl px-3 py-1.5 text-sm leading-5 wrap-anywhere",
          outbound ? "rounded-br-sm bg-accent" : "rounded-bl-sm border border-border bg-card",
          continuesGroup && (outbound ? "rounded-tr-sm" : "rounded-tl-sm"),
        )}>
          <MessageFile message={message} />
          <div className={cn(!message.body && "text-end")}>
            {message.body ? <span className="whitespace-pre-wrap">{message.body}</span> : null}
            <span className={cn("inline-flex items-center gap-1 whitespace-nowrap align-baseline text-xs text-muted-foreground", message.body && "ms-2")}>
              {message.direction === "inbound" && message.edited_at ? <span>изменено</span> : null}
              <time className="tabular-nums" dateTime={message.occurred_at}>{time}</time>
              {lines.length === 1 ? (
                <span className="inline-flex" title={lines[0]}>
                  <DeliveryIcon aria-hidden="true" className="size-3" />
                  <span className="sr-only">{lines[0]}</span>
                </span>
              ) : null}
            </span>
          </div>
        </div>
        {canWrite && (choices.length > 0 || message.patient_uuid || (message.gallery_eligible && onSaveToGallery)) ? (
          <Popover open={actionsOpen} onOpenChange={setActionsOpen}>
            <PopoverTrigger asChild>
              <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground pointer-fine:opacity-0 group-hover/message:opacity-100 focus:opacity-100 data-[state=open]:opacity-100 any-pointer-coarse:size-11 any-pointer-coarse:opacity-100" aria-label="Действия с сообщением" title="Действия с сообщением">
                <Ellipsis aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent aria-label="Действия с сообщением" align={outbound ? "end" : "start"} collisionPadding={8} className="max-h-(--radix-popover-content-available-height) w-56 overflow-y-auto p-1.5 shadow-sm">
              {canWrite && message.patient_uuid && onLinkEncounter ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => {
                  setActionsOpen(false);
                  if (message.patient_uuid) onLinkEncounter(message.uuid, message.patient_uuid);
                }}>
                  {encounterLabel}
                </Button>
              ) : null}
              {canWrite && message.gallery_eligible && onSaveToGallery ? (
                <div className="flex flex-wrap items-center gap-x-2">
                  <Button type="button" variant="ghost" size="sm" disabled={Boolean(gallerySaveBlock)} onClick={() => { setActionsOpen(false); onSaveToGallery(message.uuid); }}>
                    Добавить в галерею
                  </Button>
                  {gallerySaveBlock ? <span className="text-xs text-muted-foreground">{gallerySaveBlock}</span> : null}
                </div>
              ) : null}
              {choices.length > 0 && <p className="px-2 py-1 text-xs font-medium text-muted-foreground">Метка пациента</p>}
              {choices.map((patient) => (
                <Button key={patient.uuid} type="button" variant="ghost" size="sm" className="h-auto min-h-9 w-full justify-start whitespace-normal text-left any-pointer-coarse:min-h-11" disabled={busy} onClick={() => void tag(patient.uuid)}>
                  {patient.name}
                </Button>
              ))}
              {message.patient_uuid ? (
                <Button type="button" variant="ghost" size="sm" className="min-h-9 w-full justify-start any-pointer-coarse:min-h-11" disabled={busy} onClick={() => void tag(null)}>
                  Снять метку
                </Button>
              ) : null}
            </PopoverContent>
          </Popover>
        ) : null}
      </div>
      {source ? (
        <Link className="text-xs text-primary underline underline-offset-2" href={`/patients/${source.patient_uuid}?tab=gallery&attachment=${source.attachment_uuid}`}>
          В галерее
        </Link>
      ) : null}
      {linkedCount > 0 ? <span className="text-xs text-muted-foreground">{encounterLabel}</span> : null}
      {label ? (
        <Badge variant="secondary" className="max-w-full gap-1 rounded-full font-normal">
          <PawPrint aria-hidden="true" />
          <span className="truncate" title={label}>{label}</span>
        </Badge>
      ) : null}
      {deliveryIssue ? (
        <div className="max-w-[32rem] text-end text-xs text-muted-foreground">
          <p className={cn("flex items-center justify-end gap-1 font-medium", message.delivery_status === "failed" ? "text-destructive" : "text-foreground")}>
            <TriangleAlert aria-hidden="true" className="size-3" />
            {lines[0]}
          </p>
          <p>{lines[1]}</p>
          {canRetry && lines[2] ? <p>{lines[2]}</p> : null}
        </div>
      ) : null}
        {tagError ? <p role="alert" className="text-sm text-destructive">{tagError}</p> : null}
        {canRetry && message.delivery_status === "failed" ? (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void retry()}>
            Повторить отправку
          </Button>
        ) : null}
        {retryError ? <p role="alert" className="text-sm text-destructive">{retryError}</p> : null}
    </article>
  );
});
