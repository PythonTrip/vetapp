"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown } from "lucide-react";
import { useAuth } from "@/features/authentication/auth-provider";
import { inboxApi, type ConversationMessage } from "@/features/inbox/api";
import { Composer } from "@/features/inbox/components/composer";
import { MessageBubble } from "@/features/inbox/components/message-bubble";
import { inboxMessagesQueryKey, useInbox, useInboxContact } from "@/features/inbox/inbox-context";
import { patientsApi, type PatientRecord } from "@/features/patients/api";
import { ApiError } from "@/shared/api/client";
import { retryUnlessClientError } from "@/shared/api/query";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";

const DAY_FORMAT = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" });
const EMPTY_PATIENTS: PatientRecord[] = [];

function compareMessages(left: ConversationMessage, right: ConversationMessage): number {
  if (left.occurred_at < right.occurred_at) return -1;
  if (left.occurred_at > right.occurred_at) return 1;
  if (left.uuid < right.uuid) return -1;
  if (left.uuid > right.uuid) return 1;
  return 0;
}

function sameAuthor(previous: ConversationMessage | undefined, message: ConversationMessage) {
  return previous?.direction === message.direction
    && previous.origin === message.origin
    && previous.author_label === message.author_label;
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

export function ChatPanel() {
  const { user } = useAuth();
  const { contactId, pinnedToLatest, setPinnedToLatest, setNewestVisibleMessageId } = useInbox();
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
  const botQuery = useQuery({
    queryKey: ["inbox", "clinic-bot"],
    queryFn: () => inboxApi.clinicBot(),
    retry: retryUnlessClientError,
  });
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
  const newestId = latestMessages.at(-1)?.uuid ?? null;
  const hasEarlier = hasEarlierOverride ?? Boolean(latestQuery.data?.has_earlier);
  const botConnected = botQuery.data?.status === "connected";
  const botUnavailable = botQuery.isError || (botQuery.isSuccess && !botConnected);
  const patients = patientsQuery.data ?? EMPTY_PATIENTS;

  React.useEffect(() => {
    if (!latestQuery.isSuccess || !latestQuery.data) return;
    setNewestVisibleMessageId(latestQuery.data.messages.at(-1)?.uuid ?? null);
  }, [latestQuery.data, latestQuery.isSuccess, setNewestVisibleMessageId]);

  React.useLayoutEffect(() => {
    if (pendingAnchor.current || !pinnedToLatest) return;
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.scrollTop = scroller.scrollHeight;
  }, [contactId, newestId, pinnedToLatest]);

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

  return (
    <div data-inbox-chat-body className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        ref={scrollerRef}
        data-inbox-scroll="chat"
        tabIndex={0}
        aria-label="Лента переписки"
        className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [overflow-anchor:none] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring scrollbar-thin"
        onScroll={onScroll}
      >
        <div ref={contentRef} className="flex flex-col gap-4 px-3 py-4 md:px-5">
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
                return (
                  <div key={message.uuid} className={cn(index > 0 && (continuesGroup ? "mt-1" : "mt-3"))}>
                    <MessageBubble
                      message={message}
                      continuesGroup={continuesGroup}
                      patients={patients}
                      canWrite={canWrite}
                      canRetry={canWrite && botConnected}
                      onRetry={retry}
                      onTag={tag}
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
          contactId={contactId}
          canWrite={canWrite}
          botConnected={botConnected}
          botUnavailable={botUnavailable}
        />
      ) : null}
    </div>
  );
}
