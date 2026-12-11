"use client";

import * as React from "react";
import Link from "next/link";
import { useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useAuth } from "@/features/authentication/auth-provider";
import { encountersApi } from "@/features/encounters/api";
import type { AttachmentRecord } from "@/features/encounters/api";
import { usePatientQuery } from "@/features/patients/hooks";
import { patientsApi, type PatientConversationLink, type PatientRecord } from "@/features/patients/api";
import { inboxApi, type ConversationMessage } from "@/features/inbox/api";
import { useInboxBot } from "@/features/inbox/components/bot-status";
import { Composer } from "@/features/inbox/components/composer";
import { EncounterLinkDialog } from "@/features/inbox/components/encounter-link-dialog";
import { GallerySaveDialog } from "@/features/inbox/components/gallery-save-dialog";
import { MessageBubble } from "@/features/inbox/components/message-bubble";
import { INBOX_REFRESH_MS, InboxProvider } from "@/features/inbox/inbox-context";
import { ApiError } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { retryUnlessClientError } from "@/shared/api/query";
import { formatDateTime } from "@/shared/lib/date-time";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";

const DAY_FORMAT = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" });
const EMPTY_LINKS: PatientConversationLink[] = [];
const EMPTY_PATIENTS: PatientRecord[] = [];
const SAME_PATIENT = "Выберите сообщения с меткой одного пациента";
const ONE_CONTACT = "Выберите сообщения одного контакта";
const FILE_LABELS: Record<string, string> = {
  image: "Изображение",
  pdf: "PDF",
  voice: "Голосовое",
  audio: "Аудио",
  document: "Документ",
  video: "Видео",
  video_note: "Кружок",
  sticker: "Стикер",
  animated_sticker: "Стикер",
};

function feedKey(contactId: string) {
  return ["inbox", "messages", contactId, "encounter-feed"] as const;
}

function canWriteRole(role: string | undefined): boolean {
  return role === "owner" || role === "admin" || role === "member";
}

function compareMessages(left: ConversationMessage, right: ConversationMessage): number {
  const timeOrder = Date.parse(left.occurred_at) - Date.parse(right.occurred_at);
  if (timeOrder) return timeOrder;
  if (left.uuid < right.uuid) return -1;
  if (left.uuid > right.uuid) return 1;
  return 0;
}

function localDayKey(value: string): string {
  const date = new Date(value);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function sameAuthor(previous: ConversationMessage | undefined, message: ConversationMessage) {
  return previous?.direction === message.direction
    && previous.origin === message.origin
    && previous.author_label === message.author_label;
}

function gallerySelectionBlock(messages: ConversationMessage[]): string | undefined {
  if (messages.some((message) => !message.gallery_eligible)) return "Оставьте в выборе только изображения и PDF до 8 МБ";
  const tags = new Set(messages.flatMap((message) => message.patient_uuid ? [message.patient_uuid] : []));
  if (tags.size > 1) return SAME_PATIENT;
}

function linkedFileLabel(kind: string | null): string {
  return FILE_LABELS[kind ?? ""] ?? "Файл";
}

function useEncounterFeedRefresh(encounterId: string, patientId: string) {
  const queryClient = useQueryClient();
  React.useEffect(() => {
    let timer: number | undefined;
    const refetch = () => {
      void queryClient.refetchQueries({ queryKey: ["inbox", "messages"], type: "active" }).catch(() => undefined);
      void queryClient.refetchQueries({ queryKey: ["encounters", encounterId, "message-links"], type: "active" }).catch(() => undefined);
      void queryClient.refetchQueries({ queryKey: ["patients", patientId, "conversations"], type: "active" }).catch(() => undefined);
    };
    const stop = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    };
    const start = () => {
      stop();
      if (document.hidden) return;
      timer = window.setInterval(() => {
        if (!document.hidden) refetch();
      }, INBOX_REFRESH_MS);
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
        return;
      }
      refetch();
      start();
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [encounterId, patientId, queryClient]);
}

function patchFeeds(
  queryClient: QueryClient,
  patientId: string,
  update: (message: ConversationMessage) => ConversationMessage,
) {
  const links = queryClient.getQueryData<PatientConversationLink[]>(["patients", patientId, "conversations"]);
  for (const link of links ?? EMPTY_LINKS) {
    queryClient.setQueryData<ConversationMessage[]>(feedKey(link.contact_uuid), (current) => current?.map(update));
  }
}

function EncounterMessagePanel({ encounterId, patientId }: { encounterId: string; patientId: string }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const canWrite = canWriteRole(user?.organization?.org_role);
  const bot = useInboxBot();
  const [scope, setScope] = React.useState<"patient" | "client">("patient");
  const [chosenContactId, setChosenContactId] = React.useState<string | null>(null);
  const [selectedMessageIds, setSelectedMessageIds] = React.useState<string[]>([]);
  const [galleryMessageIds, setGalleryMessageIds] = React.useState<string[] | null>(null);
  const [encounterLink, setEncounterLink] = React.useState<{ messageIds: string[]; patientId: string } | null>(null);
  const [sentMessageIds, setSentMessageIds] = React.useState<ReadonlySet<string>>(() => new Set());
  useEncounterFeedRefresh(encounterId, patientId);

  const patientQuery = usePatientQuery(patientId);
  const clientUuid = patientQuery.data?.client_uuid ?? null;
  const conversationsQuery = useQuery({
    queryKey: ["patients", patientId, "conversations"],
    queryFn: () => patientsApi.conversations(patientId),
    retry: retryUnlessClientError,
  });
  const linksQuery = useQuery({
    queryKey: ["encounters", encounterId, "message-links"],
    queryFn: () => encountersApi.messageLinks(encounterId),
    retry: retryUnlessClientError,
  });
  const patientsQuery = useQuery({
    queryKey: ["inbox", "patients", clientUuid],
    queryFn: () => patientsApi.listByClient(clientUuid ?? ""),
    enabled: Boolean(clientUuid),
    retry: retryUnlessClientError,
  });
  const conversations = conversationsQuery.data ?? EMPTY_LINKS;
  const messageQueries = useQueries({
    queries: conversations.map((link) => ({
      queryKey: feedKey(link.contact_uuid),
      queryFn: ({ signal }: { signal: AbortSignal }) => inboxApi.listMessages(link.contact_uuid, signal),
      retry: retryUnlessClientError,
    })),
  });
  const ordered = messageQueries.flatMap((query) => query.data ?? []).slice().sort(compareMessages);
  const activeContactId = conversations.some((link) => link.contact_uuid === chosenContactId)
    ? chosenContactId
    : conversations.find((link) => link.has_current_patient_tag)?.contact_uuid ?? conversations[0]?.contact_uuid ?? null;
  const visible = ordered.filter((message) => {
    if (message.is_internal_note) return false;
    if (scope === "client") return true;
    if (message.patient_uuid === patientId) return true;
    // Replies leave the server untagged. Show only UUIDs this panel received back from send.
    return message.direction === "outbound"
      && !message.patient_uuid
      && sentMessageIds.has(message.uuid);
  });
  const patients = patientsQuery.data ?? EMPTY_PATIENTS;
  const selectedMessages = visible.filter((message) => selectedMessageIds.includes(message.uuid));
  const galleryMessages = ordered.filter((message) => galleryMessageIds?.includes(message.uuid));
  const selectedConversations = new Set(selectedMessages.map((message) => message.conversation_uuid));
  const galleryConversations = new Set(galleryMessages.map((message) => message.conversation_uuid));
  const selectedPatient = selectedMessages[0]?.patient_uuid;
  const selectionBlock = selectedConversations.size > 1 ? ONE_CONTACT : gallerySelectionBlock(selectedMessages);
  const linkBlock = selectedConversations.size > 1 ? ONE_CONTACT
    : selectedMessages.some((message) => !message.patient_uuid) ? "У каждого сообщения должна быть метка пациента"
    : selectedMessages.some((message) => message.patient_uuid !== selectedPatient) ? SAME_PATIENT
    : undefined;
  const galleryPatient = galleryMessages.find((message) => message.patient_uuid)?.patient_uuid;
  const linked = [...(linksQuery.data ?? [])].sort(compareLinked);
  const feedPending = conversationsQuery.isPending || messageQueries.some((query) => query.isPending);
  const feedFailed = conversationsQuery.isError || messageQueries.some((query) => query.isError);
  const feedError = conversationsQuery.error ?? messageQueries.find((query) => query.error)?.error;
  const feedReady = conversationsQuery.isSuccess && messageQueries.every((query) => !query.isPending);

  const rememberSent = React.useCallback((messageIds: readonly string[]) => {
    if (messageIds.length === 0) return;
    setSentMessageIds((current) => {
      const next = new Set(current);
      for (const id of messageIds) next.add(id);
      return next;
    });
  }, []);

  const retry = React.useCallback(async (messageId: string) => {
    const updated = await inboxApi.retryMessage(messageId);
    patchFeeds(queryClient, patientId, (message) => message.uuid === updated.uuid ? updated : message);
    await queryClient.invalidateQueries({ queryKey: ["inbox", "messages"] });
  }, [patientId, queryClient]);

  const tag = React.useCallback(async (messageId: string, patientUuid: string | null) => {
    const updated = await inboxApi.updateMessagePatient(messageId, patientUuid);
    patchFeeds(queryClient, patientId, (message) => message.uuid === updated.uuid ? updated : message);
    await queryClient.invalidateQueries({ queryKey: ["inbox", "messages"] });
  }, [patientId, queryClient]);

  const toggleSelection = React.useCallback((messageId: string) => {
    setSelectedMessageIds((current) => current.includes(messageId)
      ? current.filter((id) => id !== messageId)
      : [...current, messageId]);
  }, []);
  const openSingleSave = React.useCallback((messageId: string) => setGalleryMessageIds([messageId]), []);
  const openSingleLink = React.useCallback((messageId: string, nextPatientId: string) => {
    setEncounterLink({ messageIds: [messageId], patientId: nextPatientId });
  }, []);

  async function encounterLinksSaved(messageIds: string[], count: number) {
    const ids = new Set(messageIds);
    patchFeeds(queryClient, patientId, (message) =>
      ids.has(message.uuid) ? { ...message, linked_encounter_count: count } : message);
    setEncounterLink(null);
    await queryClient.invalidateQueries({ queryKey: ["encounters", encounterId, "message-links"] });
    void queryClient.invalidateQueries({ queryKey: ["inbox", "messages"] });
  }

  async function gallerySaved(rows: AttachmentRecord[]) {
    const saved = new Map(rows.flatMap((row) => {
      const id = row.message_source?.message_uuid;
      return id ? [[id, row] as const] : [];
    }));
    patchFeeds(queryClient, patientId, (message) => {
      const row = saved.get(message.uuid);
      if (!row) return message;
      return {
        ...message,
        patient_uuid: message.patient_uuid ?? row.patient_uuid,
        patient_current: true,
        gallery_source: { attachment_uuid: row.uuid, patient_uuid: row.patient_uuid },
      };
    });
    setSelectedMessageIds((current) => current.filter((id) => !saved.has(id)));
    setGalleryMessageIds(null);
    void queryClient.invalidateQueries({ queryKey: ["inbox", "messages"] });
    for (const id of new Set(rows.map((row) => row.patient_uuid))) {
      void queryClient.invalidateQueries({ queryKey: ["attachments", id] });
    }
  }

  const groups = visible.reduce<{ day: string; label: string; messages: ConversationMessage[] }[]>((days, message) => {
    const day = localDayKey(message.occurred_at);
    const last = days.at(-1);
    if (!last || last.day !== day) {
      days.push({ day, label: DAY_FORMAT.format(new Date(message.occurred_at)), messages: [message] });
    } else last.messages.push(message);
    return days;
  }, []);

  return (
    <div className="space-y-4 border-t px-4 pb-4 sm:px-5">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant={scope === "client" ? "default" : "outline"}
          aria-pressed={scope === "client"}
          onClick={() => setScope((current) => current === "client" ? "patient" : "client")}
        >
          Вся переписка клиента
        </Button>
      </div>
      <section aria-label="Связанные сообщения" className="space-y-2">
        <h3 className="text-sm font-medium">Связанные сообщения</h3>
        {linksQuery.isPending ? <p role="status" className="text-sm text-muted-foreground">Загрузка связанных сообщений…</p> : null}
        {linksQuery.isError ? <p role="alert" className="text-sm text-destructive">{apiErrorMessage(linksQuery.error)}</p> : null}
        {linksQuery.isSuccess && linked.length === 0 ? (
          <p className="text-sm text-muted-foreground">С этим приёмом пока ничего не связано</p>
        ) : null}
        {linked.length ? (
          <ul className="space-y-1">
            {linked.map((message) => {
              const file = message.has_attachment ? linkedFileLabel(message.attachment_kind) : null;
              const text = [formatDateTime(message.occurred_at), message.body?.trim(), file].filter(Boolean).join(" · ");
              return (
                <li key={message.uuid}>
                  <Link
                    href={`/messages?contact=${message.contact_uuid}&message=${message.uuid}`}
                    className="text-sm text-primary underline underline-offset-2"
                  >
                    {text}
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>
      {canWrite && conversations.length > 1 ? (
        <label className="block max-w-sm space-y-1 text-sm font-medium">
          <span>Кому ответить</span>
          <select
            aria-label="Кому ответить"
            className="min-h-11 w-full rounded-md border bg-background px-2 text-sm"
            value={activeContactId ?? ""}
            onChange={(event) => setChosenContactId(event.target.value)}
          >
            {conversations.map((link) => (
              <option key={link.contact_uuid} value={link.contact_uuid}>{link.local_name}</option>
            ))}
          </select>
        </label>
      ) : null}
      {canWrite && selectedMessages.length ? (
        <div role="group" aria-label="Выбранные сообщения" className="flex flex-wrap items-center gap-2 text-sm">
          <span>Выбрано {selectedMessages.length}</span>
          <Button type="button" variant="outline" size="sm" disabled={Boolean(selectionBlock)} onClick={() => setGalleryMessageIds(selectedMessageIds)}>
            Добавить в галерею
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={Boolean(linkBlock)} onClick={() => {
            if (selectedPatient) setEncounterLink({ messageIds: selectedMessageIds, patientId: selectedPatient });
          }}>
            Связать с приёмом
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setSelectedMessageIds([])}>Снять выбор</Button>
          {[selectionBlock, linkBlock].filter(Boolean).map((reason) => (
            <span key={reason} className="text-xs text-muted-foreground">{reason}</span>
          ))}
        </div>
      ) : null}
      <div role="region" aria-label="Лента переписки" className="max-h-[28rem] overflow-y-auto">
        {feedPending ? <p role="status" className="py-4 text-center text-sm text-muted-foreground">Загрузка переписки…</p> : null}
        {feedFailed ? (
          <p role="alert" className="py-2 text-center text-sm text-destructive">
            {feedError instanceof ApiError ? feedError.message : apiErrorMessage(feedError)}
          </p>
        ) : null}
        {conversationsQuery.isSuccess && conversations.length === 0 ? (
          <p className="py-4 text-center text-sm text-foreground">У клиента нет переписки</p>
        ) : null}
        {feedReady && conversations.length > 0 && visible.length === 0 ? (
          <p className="py-4 text-center text-sm text-foreground">
            {scope === "patient" ? "Нет сообщений с меткой этого пациента" : "В переписке пока нет сообщений"}
          </p>
        ) : null}
        {groups.map((group) => (
          <section key={group.day} className="flex flex-col py-2">
            <h3 className="mb-3 text-center text-xs font-medium text-muted-foreground">{group.label}</h3>
            {group.messages.map((message, index) => {
              const continuesGroup = sameAuthor(group.messages[index - 1], message);
              return (
                <div key={message.uuid} className={cn(index > 0 && (continuesGroup ? "mt-1" : "mt-3"))}>
                  <MessageBubble
                    message={message}
                    continuesGroup={continuesGroup}
                    patients={patients}
                    canWrite={canWrite}
                    canRetry={canWrite && bot.connected}
                    onRetry={retry}
                    onTag={tag}
                    selected={selectedMessageIds.includes(message.uuid)}
                    onToggleSelection={toggleSelection}
                    onSaveToGallery={openSingleSave}
                    onLinkEncounter={openSingleLink}
                  />
                </div>
              );
            })}
          </section>
        ))}
      </div>
      {canWrite && activeContactId ? (
        <Composer contactId={activeContactId} canWrite={canWrite} bot={bot} messages={ordered} onSent={rememberSent} />
      ) : null}
      {canWrite && galleryMessageIds ? (
        <GallerySaveDialog
          messages={galleryMessages}
          patients={patients}
          patientsPending={Boolean(clientUuid) && patientsQuery.isPending}
          patientsError={patientsQuery.error}
          blocked={galleryConversations.size > 1 ? ONE_CONTACT : gallerySelectionBlock(galleryMessages)}
          initialEncounterId={!galleryPatient || galleryPatient === patientId ? encounterId : undefined}
          onClose={() => setGalleryMessageIds(null)}
          onSaved={gallerySaved}
        />
      ) : null}
      {canWrite && encounterLink ? (
        <EncounterLinkDialog
          messageIds={encounterLink.messageIds}
          patientId={encounterLink.patientId}
          preselectedEncounterId={encounterLink.patientId === patientId ? encounterId : undefined}
          onClose={() => setEncounterLink(null)}
          onSaved={encounterLinksSaved}
        />
      ) : null}
    </div>
  );
}

function compareLinked(left: { occurred_at: string; uuid: string }, right: { occurred_at: string; uuid: string }): number {
  const timeOrder = Date.parse(left.occurred_at) - Date.parse(right.occurred_at);
  if (timeOrder) return timeOrder;
  if (left.uuid < right.uuid) return -1;
  if (left.uuid > right.uuid) return 1;
  return 0;
}

export function EncounterMessages({ encounterId, patientId }: { encounterId: string; patientId: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <section className="rounded-2xl border bg-card">
      <h2 className="text-sm font-semibold">
        <button
          type="button"
          className="flex w-full items-center justify-between gap-3 p-4 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:p-5"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
        >
          Переписка
          <ChevronDown aria-hidden="true" className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")} />
        </button>
      </h2>
      {open ? (
        <InboxProvider>
          <EncounterMessagePanel encounterId={encounterId} patientId={patientId} />
        </InboxProvider>
      ) : null}
    </section>
  );
}
