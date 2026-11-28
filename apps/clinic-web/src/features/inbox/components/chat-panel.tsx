"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/features/authentication/auth-provider";
import { inboxApi, type ConversationMessage } from "@/features/inbox/api";
import { Composer } from "@/features/inbox/components/composer";
import { MessageBubble } from "@/features/inbox/components/message-bubble";
import { inboxMessagesQueryKey, useInbox } from "@/features/inbox/inbox-context";
import { patientsApi } from "@/features/patients/api";
import { ApiError } from "@/shared/api/client";
import { retryUnlessClientError } from "@/shared/api/query";
import { Button } from "@/shared/ui/button";

function compareMessages(left: ConversationMessage, right: ConversationMessage): number {
  if (left.occurred_at < right.occurred_at) return -1;
  if (left.occurred_at > right.occurred_at) return 1;
  if (left.uuid < right.uuid) return -1;
  if (left.uuid > right.uuid) return 1;
  return 0;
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

function dayLabel(value: string): string {
  return new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" }).format(new Date(value));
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
  const pendingAnchor = React.useRef<{ id: string; offset: number; version: number } | null>(null);
  const [historyVersion, setHistoryVersion] = React.useState(0);
  const [earlierMessages, setEarlierMessages] = React.useState<ConversationMessage[]>([]);
  const [hasEarlierOverride, setHasEarlierOverride] = React.useState<boolean | null>(null);
  const [loadingEarlier, setLoadingEarlier] = React.useState(false);
  const [earlierError, setEarlierError] = React.useState<string | null>(null);
  const canWrite = canWriteRole(user?.organization?.org_role);
  const contactQuery = useQuery({
    queryKey: ["inbox", "contact", contactId],
    queryFn: () => inboxApi.getContact(contactId ?? ""),
    enabled: Boolean(contactId),
    retry: retryUnlessClientError,
  });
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
  const latestMessages = latestQuery.data?.messages ?? [];
  const ordered = mergeMessages(earlierMessages, latestMessages).sort(compareMessages);
  const newestId = latestMessages.at(-1)?.uuid ?? null;
  const hasEarlier = hasEarlierOverride ?? Boolean(latestQuery.data?.has_earlier);
  const botConnected = botQuery.data?.status === "connected";
  const botUnavailable = botQuery.isError || (botQuery.isSuccess && !botConnected);
  const patients = patientsQuery.data ?? [];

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
    if (!scroller) return;
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    setPinnedToLatest(distance <= 8);
  }

  async function loadEarlier() {
    const scroller = scrollerRef.current;
    const oldest = ordered[0];
    if (!contactId || !scroller || !oldest || loadingEarlier) return;
    const anchor = messageAtTop(scroller);
    if (anchor) pendingAnchor.current = { ...anchor, version: historyVersion };
    setEarlierError(null);
    setLoadingEarlier(true);
    try {
      const page = await inboxApi.messagePage(contactId, { before: oldest.uuid, limit: 50 });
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

  async function retry(messageId: string) {
    const updated = await inboxApi.retryMessage(messageId);
    setEarlierMessages((current) => current.map((message) => message.uuid === updated.uuid ? updated : message));
    if (contactId) await queryClient.invalidateQueries({ queryKey: inboxMessagesQueryKey(contactId) });
  }

  async function tag(messageId: string, patientUuid: string | null) {
    const updated = await inboxApi.updateMessagePatient(messageId, patientUuid);
    setEarlierMessages((current) => current.map((message) => message.uuid === updated.uuid ? updated : message));
    if (contactId) await queryClient.invalidateQueries({ queryKey: inboxMessagesQueryKey(contactId) });
  }

  const groups: { day: string; label: string; messages: ConversationMessage[] }[] = [];
  for (const message of ordered) {
    const day = localDayKey(message.occurred_at);
    const last = groups.at(-1);
    if (!last || last.day !== day) groups.push({ day, label: dayLabel(message.occurred_at), messages: [message] });
    else last.messages.push(message);
  }

  return (
    <div data-inbox-chat-body className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        ref={scrollerRef}
        data-inbox-scroll="chat"
        className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [overflow-anchor:none]"
        onScroll={onScroll}
      >
        <div className="flex flex-col gap-4 p-3">
          {hasEarlier ? (
            <Button
              type="button"
              variant="secondary"
              className="h-11 min-h-11 self-center"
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
            <section key={group.day} className="flex flex-col gap-3">
              <h3 className="text-center text-xs font-medium text-muted-foreground">{group.label}</h3>
              {group.messages.map((message) => (
                <MessageBubble
                  key={message.uuid}
                  message={message}
                  patients={patients}
                  canWrite={canWrite}
                  canRetry={canWrite && botConnected}
                  onRetry={retry}
                  onTag={tag}
                />
              ))}
            </section>
          ))}
        </div>
      </div>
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
