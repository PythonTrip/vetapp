"use client";

import * as React from "react";
import Link from "next/link";
import { Check, Clock3, Download, Ellipsis, Images, ImagePlus, Stethoscope, PawPrint, TriangleAlert } from "lucide-react";
import { inboxApi, type ConversationMessage } from "@/features/inbox/api";
import type { PatientRecord } from "@/features/patients/api";
import { ApiError } from "@/shared/api/client";
import { cn } from "@/shared/lib/utils";
import { AudioPlayer } from "./audio-player";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { Button } from "@/shared/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

const MESSAGE_TIME_FORMAT = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
const stoppedPromptErrors = new Set(["Опрос остановлен ответом сотрудника", "Этот шаг опроса уже завершён"]);

export function isButtonPressLine(message: ConversationMessage): boolean {
  return message.author_label === "Запрос клиента"
    || (message.author_label === "Бот клиники"
      && (message.body?.startsWith("Кнопка «") === true || message.body?.startsWith("Кнопка:") === true));
}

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
    if (message.delivery_error && stoppedPromptErrors.has(message.delivery_error)) {
      return ["Вопрос не отправлен", message.delivery_error];
    }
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

function useAttachment(message: ConversationMessage) {
  const key = message.has_attachment ? `${message.uuid}:${message.source_update_id}` : null;
  const [result, setResult] = React.useState<{ key: string; url: string | null } | null>(null);
  const contentType = message.attachment_content_type;
  const kind = message.attachment_kind ?? (
    contentType?.startsWith("image/") ? "image" : contentType === "application/pdf" ? "pdf" : null
  );

  React.useEffect(() => {
    if (!key) return;
    const state = { cancelled: false, url: null as string | null };
    void inboxApi.messageFile(message.uuid).then(
      (blob) => {
        if (state.cancelled) return;
        state.url = URL.createObjectURL(blob);
        setResult({ key, url: state.url });
      },
      () => {
        if (!state.cancelled) setResult({ key, url: null });
      },
    );
    return () => {
      state.cancelled = true;
      if (state.url) URL.revokeObjectURL(state.url);
    };
  }, [message.uuid, key]);

  const current = result?.key === key ? result : null;
  return { url: current?.url, failed: current?.url === null, kind, contentType };
}

function MessageFile({ message, attachment, save, block }: {
  message: ConversationMessage;
  attachment: ReturnType<typeof useAttachment>;
  save?: () => void;
  block?: string;
}) {
  const [photoRatio, setPhotoRatio] = React.useState(1);
  const { url, failed, kind, contentType } = attachment;
  if (message.unsupported_attachment && !message.has_attachment) return <p>Пришёл файл, он не сохранён</p>;
  if (!message.has_attachment) return null;

  if (failed) return <p className="text-sm text-foreground">Вложение недоступно</p>;
  if (!url) return <p role="status" className="text-sm text-muted-foreground">Загрузка вложения…</p>;
  const videoSticker = kind === "sticker" && contentType === "video/webm";
  const fileName = message.attachment_file_name ?? (kind === "animated_sticker" ? "sticker.tgs" : undefined);
  if (kind === "voice" || kind === "audio") {
    return <AudioPlayer url={url} label={kind === "voice" ? "Голосовое" : "Аудио"} filename={fileName} />;
  }
  const visual = kind === "image" || kind === "video" || kind === "video_note" || kind === "sticker";
  const downloadLabel = kind === "pdf" ? "Скачать PDF" : kind === "animated_sticker" ? "Скачать стикер" : "Скачать";
  return (
    <div className="relative w-fit max-w-full">
      {kind === "image" && (
        <Dialog>
          <DialogTrigger asChild>
            <button type="button" className="block max-w-full cursor-zoom-in overflow-hidden rounded-md focus-visible:ring-2 focus-visible:ring-ring" aria-label="Увеличить фотографию">
              <img src={url} alt="Изображение" onLoad={({ currentTarget }) => {
                if (currentTarget.naturalHeight) setPhotoRatio(currentTarget.naturalWidth / currentTarget.naturalHeight);
              }} className="block h-auto max-h-[min(40dvh,20rem)] w-auto max-w-full rounded-md" />
            </button>
          </DialogTrigger>
          <DialogContent aria-describedby={undefined} style={{ width: `min(96vw, ${90 * photoRatio}dvh)` }} className="max-w-[96vw] gap-0 overflow-hidden border-0 bg-card p-0 sm:max-w-[96vw] [&_[data-slot=dialog-close]]:bg-card [&_[data-slot=dialog-close]]:p-2">
            <DialogTitle className="sr-only">Фотография</DialogTitle>
            <img src={url} alt={fileName || "Увеличенная фотография"} className="block h-auto w-full" />
          </DialogContent>
        </Dialog>
      )}
      {kind === "video" && (
        <video src={url} controls playsInline preload="metadata" aria-label="Видео"
          className="max-h-80 w-auto max-w-full rounded-md" />
      )}
      {kind === "video_note" && (
        <video src={url} controls playsInline preload="metadata" aria-label="Кружок"
          className="aspect-square w-56 max-w-full rounded-full bg-black object-cover" />
      )}
      {kind === "sticker" && (videoSticker ? (
        <video src={url} controls muted loop playsInline preload="metadata" aria-label="Видеостикер"
          className="w-40 max-w-full" />
      ) : <img src={url} alt="Стикер" className="max-h-40 max-w-full" />)}
      {!visual && <p className="text-sm">{fileName || (kind === "pdf" ? "Документ PDF" : "Файл")}</p>}
      <div className={cn(
        "flex items-center gap-0.5 pointer-fine:opacity-0 group-hover/message:opacity-100 group-focus-within/message:opacity-100",
        visual && "absolute right-1 rounded-md bg-card/95 shadow-sm",
        visual && (kind === "image" ? "bottom-1" : "top-1"),
      )}>
        <a href={url} download={fileName ?? true} aria-label={downloadLabel} title={downloadLabel}
          className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
          <Download className="size-4" />
        </a>
        {save && <Button type="button" size="icon" variant="ghost" className="size-8" disabled={Boolean(block)}
          aria-label="Добавить в галерею" title={block || "Добавить в галерею"} onClick={save}><ImagePlus /></Button>}
      </div>
    </div>
  );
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
  onBook,
  gallerySaveBlock,
  onReply,
  onChangeMessage,
  onOpenSource,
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
  onBook?: () => void;
  gallerySaveBlock?: string;
  onReply?: () => void;
  onChangeMessage?: (mode: "edit" | "delete") => void;
  onOpenSource?: (messageId: string) => void;
}) {
  const [retryError, setRetryError] = React.useState<string | null>(null);
  const [tagError, setTagError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [actionsOpen, setActionsOpen] = React.useState(false);
  const attachment = useAttachment(message);
  const outbound = message.direction === "outbound";
  const label = tagLabel(message, patients);
  const choices = message.appointment_uuid ? [] : patients.filter((patient) => message.patient_current || patient.uuid !== message.patient_uuid);
  const lines = deliveryLines(message);
  const DeliveryIcon = message.delivery_status === "queued" ? Clock3 : Check;
  const deliveryIssue = lines.length > 1;
  const time = MESSAGE_TIME_FORMAT.format(new Date(message.occurred_at));
  if (isButtonPressLine(message)) {
    return (
      <p data-message-id={message.uuid} data-direction={message.direction} className="wrap-anywhere text-center text-xs text-muted-foreground">
        {message.body} <time className="ms-1 whitespace-nowrap tabular-nums" dateTime={message.occurred_at}>{time}</time>
      </p>
    );
  }
  const source = message.gallery_source;
  const linkedCount = message.linked_encounter_count ?? 0;
  const encounterLabel = linkedCount > 0 ? `Связано с приёмами · ${linkedCount}` : "Связать с приёмом";

  const canSave = canWrite && message.gallery_eligible && onSaveToGallery && !source;
  const hasActions = !message.deleted_at && !message.is_internal_note && Boolean(
    onBook || onReply || onChangeMessage || attachment.url || (canWrite && (choices.length || message.patient_uuid || canSave)),
  );
  const reply = message.reply_source;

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
    <article onContextMenu={(event) => {
      if (hasActions && event.currentTarget.contains(event.target as Node)) { event.preventDefault(); setActionsOpen(true); }
    }} data-message-id={message.uuid} data-direction={message.direction} className={cn("flex flex-col gap-1", outbound ? "items-end" : "items-start")}>
      {message.author_label && (!continuesGroup || message.is_internal_note) ? <p className="px-1 text-xs text-muted-foreground">{message.author_label}</p> : null}
      <div className={cn("group/message flex max-w-full min-w-0 items-start gap-1 sm:max-w-[min(92%,32rem)]", outbound && "flex-row-reverse")}>
        {canWrite && onToggleSelection && !message.is_internal_note && !message.deleted_at ? (
          <label className="grid size-8 shrink-0 cursor-pointer place-items-center any-pointer-coarse:size-11">
            <input type="checkbox" className="size-4 accent-primary" aria-label="Выбрать сообщение" checked={selected} onChange={() => onToggleSelection(message.uuid)} />
          </label>
        ) : null}
        <div className={cn(
          "min-w-0 rounded-xl px-3 py-1.5 text-sm leading-5 wrap-anywhere",
          outbound ? "rounded-br-sm bg-accent" : "rounded-bl-sm border border-border bg-card",
          attachment.kind === "image" && "p-1",
          continuesGroup && (outbound ? "rounded-tr-sm" : "rounded-tl-sm"),
          message.is_internal_note && "border border-border bg-muted",
        )}>
          {message.is_internal_note && <p className="mb-1 text-xs font-medium">Внутренняя заметка</p>}
          {!message.deleted_at && message.reply_telegram_message_id != null && (
            <div className="mb-1 border-s-2 border-primary/60 ps-2 text-xs text-muted-foreground">
              {reply ? (
                <button type="button" className="block max-w-full text-start hover:text-foreground focus-visible:outline-ring"
                  onClick={() => onOpenSource?.(reply.uuid)}>
                  {!reply.deleted && reply.label && <span className="block font-medium">{reply.label}</span>}
                  <span className="line-clamp-2">{reply.deleted ? "Сообщение удалено" : reply.preview || "Вложение"}</span>
                </button>
              ) : <span>Исходное сообщение недоступно</span>}
            </div>
          )}
          <MessageFile message={message} attachment={attachment} block={gallerySaveBlock} save={canSave ? () => onSaveToGallery(message.uuid) : undefined} />
          <div className={cn(!message.body && "text-end", attachment.kind === "image" && "px-1")}>
            {message.deleted_at ? <span className="me-2 text-muted-foreground">Сообщение удалено</span>
              : message.body ? <span className="whitespace-pre-wrap">{message.body}</span> : null}
            <span className={cn("inline-flex items-center gap-1 whitespace-nowrap align-baseline text-xs text-muted-foreground", message.body && "ms-2")}>
              {!message.deleted_at && message.edited_at ? <span>изменено</span> : null}
              <time className="tabular-nums" dateTime={message.occurred_at}>{time}</time>
              {!message.deleted_at && lines.length === 1 ? (
                <span className="inline-flex" title={lines[0]}>
                  <DeliveryIcon aria-hidden="true" className="size-3" />
                  <span className="sr-only">{lines[0]}</span>
                </span>
              ) : null}
            </span>
          </div>
        </div>
        {hasActions ? (
          <Popover open={actionsOpen} onOpenChange={setActionsOpen}>
            <PopoverTrigger asChild>
              <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground pointer-fine:opacity-0 group-hover/message:opacity-100 focus:opacity-100 data-[state=open]:opacity-100 any-pointer-coarse:size-11 any-pointer-coarse:opacity-100" aria-label="Действия с сообщением" title="Действия с сообщением">
                <Ellipsis aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent aria-label="Действия с сообщением" align={outbound ? "end" : "start"} collisionPadding={8} className="max-h-(--radix-popover-content-available-height) w-56 overflow-y-auto p-1.5 shadow-sm">
              {onReply && <Button type="button" variant="ghost" size="sm" className="w-full justify-start"
                onClick={() => { setActionsOpen(false); onReply(); }}>Ответить</Button>}
              {onBook && <Button type="button" variant="ghost" size="sm" className="w-full justify-start"
                onClick={() => { setActionsOpen(false); onBook(); }}>Записать на приём</Button>}
              {onChangeMessage && (
                <>
                  <Button type="button" variant="ghost" size="sm" className="w-full justify-start"
                    onClick={() => { setActionsOpen(false); onChangeMessage("edit"); }}>Редактировать</Button>
                  <Button type="button" variant="ghost" size="sm" className="w-full justify-start text-destructive"
                    onClick={() => { setActionsOpen(false); onChangeMessage("delete"); }}>Удалить</Button>
                </>
              )}
              {attachment.url && <a href={attachment.url} download={message.attachment_file_name ?? true} className="flex h-9 items-center gap-2 rounded-md px-2 text-sm hover:bg-muted" onClick={() => setActionsOpen(false)}><Download className="size-4" />Скачать файл</a>}
              {canWrite && message.patient_uuid && onLinkEncounter ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => {
                  setActionsOpen(false);
                  if (message.patient_uuid) onLinkEncounter(message.uuid, message.patient_uuid);
                }}>
                  {encounterLabel}
                </Button>
              ) : null}
              {canSave ? (
                <div className="flex flex-wrap items-center gap-x-2">
                  <Button type="button" variant="ghost" size="sm" disabled={Boolean(gallerySaveBlock)} onClick={() => { setActionsOpen(false); onSaveToGallery(message.uuid); }}>
                    Добавить в галерею
                  </Button>
                  {gallerySaveBlock ? <span className="text-xs text-muted-foreground">{gallerySaveBlock}</span> : null}
                </div>
              ) : null}
              {canWrite && choices.length > 0 && <p className="px-2 py-1 text-xs font-medium text-muted-foreground">Метка пациента</p>}
              {canWrite && choices.map((patient) => (
                <Button key={patient.uuid} type="button" variant="ghost" size="sm" className="h-auto min-h-9 w-full justify-start whitespace-normal text-left any-pointer-coarse:min-h-11" disabled={busy} onClick={() => void tag(patient.uuid)}>
                  {patient.name}
                </Button>
              ))}
              {canWrite && !message.appointment_uuid && message.patient_uuid ? (
                <Button type="button" variant="ghost" size="sm" className="min-h-9 w-full justify-start any-pointer-coarse:min-h-11" disabled={busy} onClick={() => void tag(null)}>
                  Снять метку
                </Button>
              ) : null}
            </PopoverContent>
          </Popover>
        ) : null}
      </div>
      {(label || source || message.appointment_uuid || linkedCount > 0) && (
        <div aria-label="Привязки сообщения" className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-1 px-1 text-xs text-muted-foreground [&_svg]:size-3.5">
          {label && <span className="inline-flex min-w-0 items-center gap-1"><PawPrint /><span className="truncate" title={label}>{label}</span></span>}
          {message.appointment_uuid && <Link className="font-medium text-primary hover:underline" href={`/schedule?appointmentId=${message.appointment_uuid}`}>Открыть запись</Link>}
          {source && <Link className="inline-flex items-center gap-1 text-primary hover:underline" href={`/patients/${source.patient_uuid}?tab=gallery&attachment=${source.attachment_uuid}`}><Images />В галерее</Link>}
          {linkedCount > 0 && <span className="inline-flex items-center gap-1"><Stethoscope />{encounterLabel}</span>}
        </div>
      )}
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
        {canRetry && message.delivery_status === "failed" && !stoppedPromptErrors.has(message.delivery_error ?? "") ? (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void retry()}>
            Повторить отправку
          </Button>
        ) : null}
        {retryError ? <p role="alert" className="text-sm text-destructive">{retryError}</p> : null}
    </article>
  );
});
