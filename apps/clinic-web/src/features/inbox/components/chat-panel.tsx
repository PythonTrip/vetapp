"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, SquareCheck } from "lucide-react";
import { useAuth } from "@/features/authentication/auth-provider";
import type { AttachmentRecord } from "@/features/encounters/api";
import { inboxApi, type ConversationMessage, type InboxConversation } from "@/features/inbox/api";
import { Composer } from "@/features/inbox/components/composer";
import type { ClientContextSlots } from "./client-context";
import { useInboxBot } from "@/features/inbox/components/bot-status";
import { ComplaintDraftDialog } from "@/features/inbox/components/complaint-draft-dialog";
import { ConversationAssignee } from "@/features/inbox/components/conversation-assignee";
import { EncounterLinkDialog } from "@/features/inbox/components/encounter-link-dialog";
import { GallerySaveDialog } from "@/features/inbox/components/gallery-save-dialog";
import { isButtonPressLine, MessageBubble } from "@/features/inbox/components/message-bubble";
import { MessageChangeDialog } from "@/features/inbox/components/message-change-dialog";
import { inboxConversationsQueryKey, inboxDraftFor, inboxMessagesQueryKey, useInbox, useInboxContact } from "@/features/inbox/inbox-context";
import { patientsApi, type PatientRecord } from "@/features/patients/api";
import { ApiError } from "@/shared/api/client";
import { retryUnlessClientError } from "@/shared/api/query";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";

const DAY_FORMAT = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" });
const EMPTY_PATIENTS: PatientRecord[] = [];
const LINK_CLIENT_FIRST = "Сначала привяжите контакт к клиенту";
const SAME_PATIENT = "Выберите сообщения с меткой одного пациента";

function draftQuotePreview(message: ConversationMessage): string {
  if (message.deleted_at) return "Сообщение удалено";
  return message.body?.trim() || message.attachment_file_name || "Вложение";
}

function gallerySelectionBlock(messages: ConversationMessage[]): string | undefined {
  if (messages.some((message) => !message.gallery_eligible)) return "Оставьте в выборе только изображения и PDF до 8 МБ";
  const tags = new Set(messages.flatMap((message) => message.patient_uuid ? [message.patient_uuid] : []));
  if (tags.size > 1) return SAME_PATIENT;
}

function compareMessages(left: ConversationMessage, right: ConversationMessage): number {
  const timeOrder = Date.parse(left.occurred_at) - Date.parse(right.occurred_at);
  if (timeOrder) return timeOrder;
  // The server timestamp can distinguish messages within the same JavaScript millisecond.
  const fraction = (value: string) => Number(`0.${value.match(/\.(\d+)/)?.[1] ?? "0"}`);
  const fractionOrder = fraction(left.occurred_at) - fraction(right.occurred_at);
  if (fractionOrder) return fractionOrder;
  if (left.uuid < right.uuid) return -1;
  if (left.uuid > right.uuid) return 1;
  return 0;
}

function sameAuthor(previous: ConversationMessage | undefined, message: ConversationMessage) {
  return previous?.direction === message.direction
    && previous.origin === message.origin
    && previous.author_label === message.author_label
    && !isButtonPressLine(previous)
    && !isButtonPressLine(message);
}

function mergeMessages(current: ConversationMessage[], incoming: ConversationMessage[]): ConversationMessage[] {
  const byId = new Map(current.map((message) => [message.uuid, message]));
  for (const message of incoming) byId.set(message.uuid, message);
  return [...byId.values()];
}

function localDayKey(value: string): string {
  const date = new Date(value);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function canWriteRole(role: string | undefined): boolean {
  return role === "owner" || role === "admin" || role === "member";
}

function messageAtTop(scroller: HTMLElement): { id: string; offset: number } | null {
  const scrollerTop = scroller.getBoundingClientRect().top;
  const nodes = scroller.querySelectorAll<HTMLElement>("[data-message-id]");
  for (const node of nodes) {
    const box = node.getBoundingClientRect();
    if (box.bottom <= scrollerTop + 0.5) continue;
    const id = node.dataset.messageId;
    if (!id) continue;
    return { id, offset: box.top - scrollerTop };
  }
  const first = nodes.item(0);
  if (!first?.dataset.messageId) return null;
  const box = first.getBoundingClientRect();
  return { id: first.dataset.messageId, offset: box.top - scrollerTop };
}

export function ChatPanel({ conversation, renderHeader, BookingEditor }: Pick<ClientContextSlots, "BookingEditor"> & {
  conversation?: InboxConversation;
  renderHeader?: (selection: React.ReactNode) => React.ReactNode;
}) {
  const { user } = useAuth();
  const { contactId, targetMessageId: linkedMessageId, drafts, pinnedToLatest, setPinnedToLatest, setNewestVisibleMessageId, setDraft } = useInbox();
  const queryClient = useQueryClient();
  const scrollerRef = React.useRef<HTMLDivElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const pendingAnchor = React.useRef<{ id: string; offset: number; version: number } | null>(null);
  const [historyVersion, setHistoryVersion] = React.useState(0);
  const [earlierMessages, setEarlierMessages] = React.useState<ConversationMessage[]>([]);
  const [previousPage, setPreviousPage] = React.useState<ConversationMessage[]>();
  const [hasEarlierOverride, setHasEarlierOverride] = React.useState<boolean | null>(null);
  const [loadingEarlier, setLoadingEarlier] = React.useState(false);
  const [earlierError, setEarlierError] = React.useState<string | null>(null);
  const [selecting, setSelecting] = React.useState(false);
  const [selectedMessageIds, setSelectedMessageIds] = React.useState<string[]>([]);
  const [galleryMessageIds, setGalleryMessageIds] = React.useState<string[] | null>(null);
  const [encounterLink, setEncounterLink] = React.useState<{ messageIds: string[]; patientId: string } | null>(null);
  const [complaint, setComplaint] = React.useState<{ draft: string; taggedPatient?: string } | null>(null);
  const [booking, setBooking] = React.useState<{ ids: string[]; notes: string; patient?: string; client: string } | null>(null);
  const [quotedMessageId, setQuotedMessageId] = React.useState<string | null>(null);
  const [messageChange, setMessageChange] = React.useState<{ mode: "edit" | "delete"; message: ConversationMessage } | null>(null);
  const targetMessageId = quotedMessageId ?? linkedMessageId;
  const pendingReplies = contactId ? drafts[contactId]?.pendingReplyIds : undefined;
  const draftReplyId = contactId ? drafts[contactId]?.replyTo?.id : undefined;
  const scrolledTarget = React.useRef<string | null>(null);
  const canWrite = canWriteRole(user?.organization?.org_role);
  const contactQuery = useInboxContact();
  const latestQuery = useQuery({
    queryKey: inboxMessagesQueryKey(contactId),
    queryFn: () => inboxApi.messagePage(contactId ?? ""),
    enabled: Boolean(contactId),
    retry: retryUnlessClientError,
  });
  const clientUuid = contactQuery.data?.client_uuid ?? null;
  const patientsQuery = useQuery({
    queryKey: ["inbox", "patients", clientUuid],
    queryFn: () => patientsApi.listByClient(clientUuid ?? ""),
    enabled: Boolean(clientUuid),
    retry: retryUnlessClientError,
  });
  const bot = useInboxBot();
  const page = latestQuery.data?.messages;
  if (page && page !== previousPage) {
    setPreviousPage(page);
    // A rolling refresh can drop messages from the first page while someone is reading them.
    if (previousPage) {
      const latestIds = new Set(page.map((message) => message.uuid));
      const displaced = previousPage.filter((message) => !latestIds.has(message.uuid));
      if (displaced.length) setEarlierMessages((current) => mergeMessages(current, displaced));
    }
  }
  const latestMessages = page ?? [];
  const ordered = React.useMemo(() => mergeMessages(earlierMessages, page ?? []).sort(compareMessages), [earlierMessages, page]);
  const draftReplySource = draftReplyId ? ordered.find((message) => message.uuid === draftReplyId) : undefined;
  const newestId = latestMessages.at(-1)?.uuid ?? null;
  const hasEarlier = hasEarlierOverride ?? Boolean(latestQuery.data?.has_earlier);
  const patients = patientsQuery.data ?? EMPTY_PATIENTS;
  const clientBlock = clientUuid ? undefined : contactQuery.data ? LINK_CLIENT_FIRST : "Контекст клиента недоступен";
  const selectedMessages = ordered.filter((message) => selectedMessageIds.includes(message.uuid));
  const galleryMessages = ordered.filter((message) => galleryMessageIds?.includes(message.uuid));
  const selectionBlock = clientBlock || gallerySelectionBlock(selectedMessages);
  const selectedPatient = selectedMessages[0]?.patient_uuid;
  const linkBlock = selectedMessages.some((message) => !message.patient_uuid)
    ? "У каждого сообщения должна быть метка пациента"
    : selectedMessages.some((message) => message.patient_uuid !== selectedPatient) ? SAME_PATIENT : undefined;
  const complaintMessages = selectedMessages.filter((message) => message.body?.trim() && !message.deleted_at && !message.is_internal_note);
  const complaintPatients = new Set(complaintMessages.flatMap((message) => message.patient_uuid ?? []));
  const complaintPatient = complaintPatients.values().next().value;
  const bookingTags = new Set(selectedMessages.flatMap(m => m.patient_uuid ?? []));
  const bookingPatient = bookingTags.values().next().value;
  const bookingPatients = patients.filter(patient => !booking?.patient || patient.uuid === booking.patient);
  function canBook(patientId?: string | null) {
    return canWrite && BookingEditor && clientUuid && patients.some(p => !patientId || patientId === p.uuid);
  }
  const selectedText = complaintMessages.map(message => message.body?.trim()).join("\n\n");
  const complaintBlock = !complaintMessages.length ? "В выбранных сообщениях нет текста"
    : complaintPatients.size > 1 ? SAME_PATIENT
    : !complaintPatient && !patients.length ? clientBlock || "Выберите пациента, добавленного к клиенту"
    : undefined;
  const targetLoaded = ordered.some((message) => message.uuid === targetMessageId);
  const targetHistory = useQuery({
    queryKey: ["inbox", "source-history", contactId, targetMessageId],
    queryFn: ({ signal }) => inboxApi.listMessages(contactId ?? "", signal),
    enabled: Boolean(contactId && targetMessageId && latestQuery.isSuccess && !targetLoaded),
    retry: retryUnlessClientError,
  });

  React.useEffect(() => {
    if (!contactId || !draftReplySource) return;
    const draft = inboxDraftFor(contactId);
    if (draft?.replyTo?.id !== draftReplySource.uuid) return;
    const preview = draftQuotePreview(draftReplySource);
    if (preview === draft.replyTo.preview) return;
    setDraft(contactId, { ...draft, replyTo: { ...draft.replyTo, preview } });
  }, [contactId, draftReplySource, setDraft]);

  React.useEffect(() => {
    if (!targetHistory.data || !targetMessageId || targetLoaded) return;
    if (!targetHistory.data.some((message) => message.uuid === targetMessageId)) return;
    setEarlierMessages((current) => mergeMessages(targetHistory.data, current));
    setHasEarlierOverride(false);
  }, [targetHistory.data, targetLoaded, targetMessageId]);

  React.useLayoutEffect(() => {
    if (!targetMessageId) {
      scrolledTarget.current = null;
      return;
    }
    if (scrolledTarget.current === targetMessageId) return;
    setPinnedToLatest(false);
    const target = scrollerRef.current?.querySelector<HTMLElement>(`[data-message-id="${targetMessageId}"]`);
    if (target) {
      target.scrollIntoView?.({ block: "center" });
      scrolledTarget.current = targetMessageId;
    }
  }, [targetMessageId, targetLoaded, setPinnedToLatest]);

  React.useEffect(() => {
    if (!latestQuery.isSuccess || !latestQuery.data) return;
    setNewestVisibleMessageId(latestQuery.data.messages.at(-1)?.uuid ?? null);
  }, [latestQuery.data, latestQuery.isSuccess, setNewestVisibleMessageId]);

  React.useLayoutEffect(() => {
    if (pendingAnchor.current || !pinnedToLatest || (targetMessageId && scrolledTarget.current !== targetMessageId)) return;
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.scrollTop = scroller.scrollHeight;
  }, [contactId, newestId, pinnedToLatest, targetMessageId]);

  React.useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;
    if (!pinnedToLatest || !scroller || !content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (!pendingAnchor.current && scroller.clientHeight > 0) scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(scroller);
    observer.observe(content);
    return () => observer.disconnect();
  }, [pinnedToLatest]);

  React.useLayoutEffect(() => {
    const anchor = pendingAnchor.current;
    const scroller = scrollerRef.current;
    if (!anchor || !scroller || anchor.version === historyVersion) return;
    const node = scroller.querySelector(`[data-message-id="${CSS.escape(anchor.id)}"]`);
    if (node instanceof HTMLElement) {
      const next = node.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTop += next - anchor.offset;
    }
    pendingAnchor.current = null;
    if (scroller.clientHeight > 0) {
      const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      setPinnedToLatest(distance <= 8);
    }
  }, [historyVersion, setPinnedToLatest]);

  function onScroll() {
    const scroller = scrollerRef.current;
    if (!scroller || scroller.clientHeight === 0) return;
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    setPinnedToLatest(distance <= 8);
  }

  async function loadEarlier() {
    const scroller = scrollerRef.current;
    const oldest = ordered[0];
    if (!contactId || !scroller || !oldest || loadingEarlier) return;
    setEarlierError(null);
    setLoadingEarlier(true);
    try {
      const page = await inboxApi.messagePage(contactId, { before: oldest.uuid, limit: 50 });
      const anchor = messageAtTop(scroller);
      if (anchor) pendingAnchor.current = { ...anchor, version: historyVersion };
      setEarlierMessages((current) => mergeMessages(current, page.messages));
      setHasEarlierOverride(page.has_earlier);
      setHistoryVersion((version) => version + 1);
    } catch (error) {
      pendingAnchor.current = null;
      setEarlierError(error instanceof ApiError ? error.message : "Не удалось загрузить переписку");
    } finally {
      setLoadingEarlier(false);
    }
  }

  const retry = React.useCallback(async (messageId: string) => {
    const updated = await inboxApi.retryMessage(messageId);
    setEarlierMessages((current) => current.map((message) => message.uuid === updated.uuid ? updated : message));
    if (contactId) await queryClient.invalidateQueries({ queryKey: inboxMessagesQueryKey(contactId) });
  }, [contactId, queryClient]);

  const tag = React.useCallback(async (messageId: string, patientUuid: string | null) => {
    const updated = await inboxApi.updateMessagePatient(messageId, patientUuid);
    setEarlierMessages((current) => current.map((message) => message.uuid === updated.uuid ? updated : message));
    if (contactId) await queryClient.invalidateQueries({ queryKey: inboxMessagesQueryKey(contactId) });
  }, [contactId, queryClient]);

  const toggleSelection = React.useCallback((messageId: string) => {
    setSelectedMessageIds((current) => current.includes(messageId)
      ? current.filter((id) => id !== messageId)
      : [...current, messageId]);
  }, []);

  function startReply(message: ConversationMessage) {
    if (!contactId || pendingReplies) return;
    const draft = inboxDraftFor(contactId) ?? { text: "", file: null, preparedFiles: [] };
    setDraft(contactId, { ...draft, replyTo: {
      id: message.uuid,
      label: message.author_label ?? contactQuery.data?.local_name ?? "Клиент",
      preview: draftQuotePreview(message),
    } });
  }

  function openQuote(messageId: string) {
    scrolledTarget.current = null;
    setPinnedToLatest(false);
    const source = scrollerRef.current?.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
    if (source) source.scrollIntoView?.({ block: "center" });
    setQuotedMessageId(messageId);
  }

  function applyMessageChange(message: ConversationMessage) {
    const key = inboxMessagesQueryKey(contactId);
    const refresh = (row: ConversationMessage): ConversationMessage => {
      if (row.uuid === message.uuid) return { ...row, ...message };
      if (row.reply_source?.uuid !== message.uuid) return row;
      return { ...row, reply_source: { ...row.reply_source, deleted: Boolean(message.deleted_at),
        preview: message.body?.slice(0, 180) || message.attachment_file_name } };
    };
    setEarlierMessages((current) => current.map(refresh));
    void queryClient.cancelQueries({ queryKey: key }).then(() => {
      queryClient.setQueryData<Awaited<ReturnType<typeof inboxApi.messagePage>>>(key, (current) =>
        current && { ...current, messages: current.messages.map(refresh) });
      void queryClient.invalidateQueries({ queryKey: key });
    });
    void queryClient.invalidateQueries({ queryKey: inboxConversationsQueryKey });
  }

  const openSingleSave = React.useCallback((messageId: string) => setGalleryMessageIds([messageId]), []);
  const openSingleLink = React.useCallback((messageId: string, patientId: string) => {
    setEncounterLink({ messageIds: [messageId], patientId });
  }, []);

  async function updateMessages(messageIds: string[], patch: Partial<ConversationMessage>) {
    const ids = new Set(messageIds);
    const update = (message: ConversationMessage) =>
      ids.has(message.uuid) ? { ...message, ...patch } : message;
    const key = inboxMessagesQueryKey(contactId);
    await queryClient.cancelQueries({ queryKey: key });
    queryClient.setQueryData<Awaited<ReturnType<typeof inboxApi.messagePage>>>(key, (current) =>
      current && { ...current, messages: current.messages.map(update) });
    queryClient.setQueriesData<ConversationMessage[]>({ queryKey: ["inbox", "source-history", contactId] }, (current) =>
      current?.map(update));
    setEarlierMessages((current) => current.map(update));
    void queryClient.invalidateQueries({ queryKey: key });
  }

  async function encounterLinksSaved(messageIds: string[], count: number) {
    await updateMessages(messageIds, { linked_encounter_count: count });
    setEncounterLink(null);
  }

  async function gallerySaved(rows: AttachmentRecord[]) {
    const saved = new Map(rows.map((row) => [row.message_source?.message_uuid, row]));
    const update = (message: ConversationMessage): ConversationMessage => {
      const row = saved.get(message.uuid);
      if (!row) return message;
      return {
        ...message,
        patient_uuid: message.patient_uuid ?? row.patient_uuid,
        patient_current: true,
        gallery_source: { attachment_uuid: row.uuid, patient_uuid: row.patient_uuid },
      };
    };
    const key = inboxMessagesQueryKey(contactId);
    await queryClient.cancelQueries({ queryKey: key });
    queryClient.setQueryData<Awaited<ReturnType<typeof inboxApi.messagePage>>>(key, (current) =>
      current && { ...current, messages: current.messages.map(update) });
    setEarlierMessages((current) => current.map(update));
    setSelectedMessageIds((current) => current.filter((id) => !saved.has(id)));
    setGalleryMessageIds(null);
    void queryClient.invalidateQueries({ queryKey: key });
    for (const patientId of new Set(rows.map((row) => row.patient_uuid))) {
      void queryClient.invalidateQueries({ queryKey: ["attachments", patientId] });
    }
  }

  const groups = React.useMemo(() => {
    const days: { day: string; label: string; messages: ConversationMessage[] }[] = [];
    for (const message of ordered) {
      const day = localDayKey(message.occurred_at);
      const last = days.at(-1);
      if (!last || last.day !== day) {
        days.push({ day, label: DAY_FORMAT.format(new Date(message.occurred_at)), messages: [message] });
      } else last.messages.push(message);
    }
    return days;
  }, [ordered]);

  function toggleMode() {
    setSelecting(!selecting);
    setSelectedMessageIds([]);
  }

  const selectionButton = canWrite && ordered.length > 0 ? (
    <Button type="button" variant="ghost" size="icon" className="size-9 aria-pressed:bg-accent aria-pressed:text-primary any-pointer-coarse:size-11"
      aria-label="Выбрать сообщения" title="Выбрать сообщения" aria-pressed={selecting} onClick={toggleMode}>
      <SquareCheck />
    </Button>
  ) : null;

  return (
    <div data-inbox-chat-body className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {renderHeader ? renderHeader(selectionButton) : selectionButton}
      {conversation && <ConversationAssignee conversation={conversation} canWrite={canWrite} />}
      {canWrite && selectedMessages.length ? (
        <div role="group" aria-label="Выбранные сообщения" className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-sm">
          <span>Выбрано {selectedMessages.length}</span>
          {canBook(bookingPatient) && bookingTags.size <= 1 && selectedMessages.length <= 100 &&
            !selectedMessages.some(m => m.appointment_uuid || m.deleted_at || m.is_internal_note) && (
              <Button size="sm" onClick={() => setBooking({ ids: selectedMessages.map(m => m.uuid), notes: selectedText, patient: bookingPatient, client: clientUuid! })}>
                Записать на приём
              </Button>
            )}
          <Button type="button" variant="outline" size="sm" disabled={Boolean(selectionBlock)} onClick={() => setGalleryMessageIds(selectedMessageIds)}>
            Добавить в галерею
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={Boolean(linkBlock)} onClick={() => {
            if (selectedPatient) setEncounterLink({ messageIds: selectedMessageIds, patientId: selectedPatient });
          }}>
            Связать с приёмом
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={Boolean(complaintBlock)} onClick={() => {
            setComplaint({
              draft: selectedText,
              taggedPatient: complaintPatient,
            });
          }}>
            Подготовить жалобу
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={toggleMode}>Снять выбор</Button>
          {[...new Set([selectionBlock, linkBlock, complaintBlock].filter(Boolean))].map((reason) => (
            <span key={reason} className="text-xs text-muted-foreground">{reason}</span>
          ))}
        </div>
      ) : null}
      <div
        ref={scrollerRef}
        data-inbox-scroll="chat"
        tabIndex={0}
        aria-label="Лента переписки"
        className="min-h-0 flex-1 overflow-y-auto bg-muted/50 overscroll-y-contain [overflow-anchor:none] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring scrollbar-thin"
        onScroll={onScroll}
      >
        <div ref={contentRef} className="mx-auto flex min-h-full w-full max-w-[60rem] flex-col justify-end gap-4 px-3 py-5 lg:px-8 2xl:px-12">
          {hasEarlier ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="self-center"
              disabled={loadingEarlier}
              onClick={() => void loadEarlier()}
            >
              Ранее
            </Button>
          ) : null}
          {earlierError ? <p role="alert" className="text-center text-sm text-destructive">{earlierError}</p> : null}
          {targetMessageId && !targetLoaded && targetHistory.isFetching ? <p role="status" className="text-center text-sm text-muted-foreground">Поиск исходного сообщения…</p> : null}
          {targetMessageId && !targetLoaded && (targetHistory.isError || (targetHistory.data && !targetHistory.data.some((message) => message.uuid === targetMessageId))) ? (
            <p role="status" className="text-center text-sm text-muted-foreground">Исходное сообщение недоступно</p>
          ) : null}
          {latestQuery.isLoading ? <p role="status" className="text-center text-sm text-muted-foreground">Загрузка переписки…</p> : null}
          {latestQuery.isError ? (
            <p role="alert" className="text-center text-sm text-destructive">
              {latestQuery.error instanceof ApiError ? latestQuery.error.message : "Не удалось загрузить переписку"}
            </p>
          ) : null}
          {latestQuery.isSuccess && ordered.length === 0 ? (
            <p className="py-8 text-center text-sm text-foreground">В переписке пока нет сообщений</p>
          ) : null}
          {groups.map((group) => (
            <section key={group.day} className="flex flex-col">
              <h3 className="mb-3 text-center text-xs font-medium text-muted-foreground">{group.label}</h3>
              {group.messages.map((message, index) => {
                const continuesGroup = sameAuthor(group.messages[index - 1], message);
                const reachable = canWrite && bot.connected && message.origin === "telegram"
                  && message.telegram_message_id != null && message.bot_id === bot.botId && !message.deleted_at;
                const own = message.direction === "outbound" && message.author_user_id === user?.user_id
                  && message.delivery_status === "sent";
                return (
                  <div key={message.uuid} className={cn(index > 0 && (continuesGroup ? "mt-1" : "mt-3"))}>
                    <MessageBubble
                      message={message}
                      continuesGroup={continuesGroup}
                      patients={patients}
                      canWrite={canWrite}
                      canRetry={canWrite && bot.connected && !pendingReplies?.includes(message.uuid)}
                      onRetry={retry}
                      onTag={tag}
                      selected={selectedMessageIds.includes(message.uuid)}
                      onToggleSelection={selecting ? toggleSelection : undefined}
                      onSaveToGallery={openSingleSave}
                      onLinkEncounter={openSingleLink}
                      onBook={!selecting && !message.deleted_at && !message.is_internal_note && !message.appointment_uuid && (message.body?.trim() || message.has_attachment) && canBook(message.patient_uuid)
                        ? () => setBooking({ ids: [message.uuid], notes: message.body?.trim() ?? "", patient: message.patient_uuid ?? undefined, client: clientUuid! })
                        : undefined}
                      gallerySaveBlock={clientBlock}
                      onReply={reachable && !pendingReplies ? () => startReply(message) : undefined}
                      onChangeMessage={reachable && own ? (mode) => setMessageChange({ mode, message }) : undefined}
                      onOpenSource={openQuote}
                    />
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      </div>
      {!pinnedToLatest ? (
        <div className="relative z-10 h-0">
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="absolute right-3 bottom-3 size-11 rounded-full bg-card"
            aria-label="К последним сообщениям"
            title="К последним сообщениям"
            onClick={() => {
              scrollerRef.current?.focus({ preventScroll: true });
              setPinnedToLatest(true);
            }}
          >
            <ArrowDown />
          </Button>
        </div>
      ) : null}
      {contactId ? (
        <Composer
          patients={patients}
          contactId={contactId}
          canWrite={canWrite}
          bot={bot}
          allowNotes
          messages={ordered}
        />
      ) : null}
      {messageChange && (
        <MessageChangeDialog {...messageChange} onChanged={applyMessageChange} onClose={() => setMessageChange(null)} />
      )}
      {canWrite && galleryMessageIds ? (
        <GallerySaveDialog
          messages={galleryMessages}
          patients={patients}
          patientsPending={patientsQuery.isPending}
          patientsError={patientsQuery.error}
          blocked={clientBlock || gallerySelectionBlock(galleryMessages)}
          onClose={() => setGalleryMessageIds(null)}
          onSaved={gallerySaved}
        />
      ) : null}
      {canWrite && encounterLink ? (
        <EncounterLinkDialog
          {...encounterLink}
          onClose={() => setEncounterLink(null)}
          onSaved={encounterLinksSaved}
        />
      ) : null}
      {BookingEditor && canWrite && booking && booking.client === clientUuid && bookingPatients.length > 0 && (
        <BookingEditor inboxPatients={bookingPatients} initialNotes={booking.notes} sourceMessageIds={booking.ids}
          initialPatient={bookingPatients.length === 1 ? bookingPatients[0].uuid : ""}
          onBooked={(created) => {
            void updateMessages(booking.ids, { appointment_uuid: created.uuid, patient_uuid: created.patient_uuid, patient_current: true });
            if (selecting) toggleMode();
          }} onClose={() => setBooking(null)} />
      )}
      {canWrite && complaint ? (
        <ComplaintDraftDialog {...complaint} patients={patients} onClose={() => setComplaint(null)} />
      ) : null}
    </div>
  );
}
