"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { ApiError } from "@/shared/api/client";
import { retryUnlessClientError } from "@/shared/api/query";
import { onStaffSessionReset } from "@/shared/lib/staff-session";
import { inboxApi } from "@/features/inbox/api";

export const INBOX_REFRESH_MS = 10_000;

export const NARROW_SHELL_QUERY = "(max-width: 767px)";
const CONTACT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const inboxConversationsQueryKey = ["inbox", "conversations"] as const;
const inboxStaffQueryKey = ["inbox", "staff"] as const;

export function inboxMessagesQueryKey(contactId: string | null) {
  return ["inbox", "messages", contactId] as const;
}

export type InboxPanel = "list" | "chat" | "context";

export type PreparedGalleryFile = {
  name: string;
  contentType: string;
  source: "gallery";
  id: string;
  /** Added while a reply was awaiting delivery, so it is not part of that reply. */
  afterSend?: boolean;
};

type PreparedSummaryFile = Omit<PreparedGalleryFile, "source"> & { source: "visit-summary" };

export type InboxDraft = {
  text: string;
  file: File | null;
  preparedFiles: readonly (PreparedGalleryFile | PreparedSummaryFile)[];
  replyTo?: { id: string; label: string; preview: string };
  pendingReplyIds?: readonly string[];
  noteText?: string;
};

const draftStore: { drafts: Record<string, InboxDraft> } = { drafts: {} };
const draftListeners = new Set<() => void>();

function publishDrafts() {
  for (const listener of draftListeners) listener();
}

export function setInboxDraft(contactId: string, draft: InboxDraft) {
  draftStore.drafts = { ...draftStore.drafts, [contactId]: draft };
  publishDrafts();
}

export function clearInboxDrafts() {
  draftStore.drafts = {};
  publishDrafts();
}

export function inboxDraftFor(contactId: string): InboxDraft | undefined {
  return draftStore.drafts[contactId];
}

onStaffSessionReset(clearInboxDrafts);

function useInboxDraftStore() {
  const [drafts, setDrafts] = React.useState(draftStore.drafts);
  React.useEffect(() => {
    const listener = () => setDrafts(draftStore.drafts);
    draftListeners.add(listener);
    listener();
    return () => {
      draftListeners.delete(listener);
    };
  }, []);
  return drafts;
}

export type InboxState = {
  contactId: string | null;
  targetMessageId: string | null;
  panel: InboxPanel;
  contextOpen: boolean;
  pinnedToLatest: boolean;
  newestVisibleMessageId: string | null;
  drafts: Readonly<Record<string, InboxDraft>>;
  setContactId: (contactId: string | null) => void;
  setPanel: (panel: InboxPanel) => void;
  setContextOpen: (open: boolean) => void;
  setPinnedToLatest: (pinned: boolean) => void;
  setNewestVisibleMessageId: (messageId: string | null) => void;
  setDraft: (contactId: string, draft: InboxDraft) => void;
};

const InboxContext = React.createContext<InboxState | null>(null);

export function isNarrowClinicShell(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(NARROW_SHELL_QUERY).matches;
}

function refetchOpenInbox(queryClient: ReturnType<typeof useQueryClient>) {
  const tasks = [
    queryClient.refetchQueries({ queryKey: inboxConversationsQueryKey, type: "active" }),
    queryClient.refetchQueries({ queryKey: ["inbox", "messages"], type: "active" }),
  ];
  for (const task of tasks) void task.catch(() => undefined);
}

function useInboxRefresh() {
  const queryClient = useQueryClient();
  React.useEffect(() => {
    let timer: number | undefined;
    const stop = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    };
    const start = () => {
      stop();
      if (document.hidden) return;
      timer = window.setInterval(() => {
        if (!document.hidden) refetchOpenInbox(queryClient);
      }, INBOX_REFRESH_MS);
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
        return;
      }
      refetchOpenInbox(queryClient);
      start();
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [queryClient]);
}

function useContactSelection(
  contactParam: string | null,
  setContactId: (contactId: string | null) => void,
  setPanel: (panel: InboxPanel) => void,
) {
  React.useEffect(() => {
    const requested = contactParam?.trim() ?? "";
    if (!requested) return;
    if (!CONTACT_UUID.test(requested)) {
      setContactId(null);
      return;
    }
    let cancelled = false;
    void inboxApi.getContact(requested).then(
      (contact) => {
        if (cancelled) return;
        setContactId(contact.uuid);
        if (isNarrowClinicShell()) setPanel("chat");
      },
      (error: unknown) => {
        if (cancelled) return;
        if (error instanceof ApiError && (error.status === 404 || error.status === 422)) setContactId(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [contactParam, setContactId, setPanel]);
}

export function InboxProvider({ children }: { children: React.ReactNode }) {
  const params = useSearchParams();
  const contactParam = params.get("contact")?.trim().toLowerCase() ?? null;
  const messageParam = params.get("message")?.trim().toLowerCase() ?? "";
  const [contactId, setContactIdState] = React.useState<string | null>(null);
  const targetMessageId = contactId === contactParam && CONTACT_UUID.test(messageParam) ? messageParam : null;
  const contactIdRef = React.useRef<string | null>(null);
  const [panel, setPanel] = React.useState<InboxPanel>("list");
  const [contextOpen, setContextOpen] = React.useState(true);
  const [pinnedToLatest, setPinnedToLatest] = React.useState(true);
  const [newestVisibleMessageId, setNewestVisibleMessageId] = React.useState<string | null>(null);
  const drafts = useInboxDraftStore();
  const setDraft = React.useCallback((id: string, draft: InboxDraft) => {
    setInboxDraft(id, draft);
  }, []);
  const setContactId = React.useCallback((nextId: string | null) => {
    if (contactIdRef.current !== nextId) {
      contactIdRef.current = nextId;
      setPinnedToLatest(true);
      setNewestVisibleMessageId(null);
    }
    setContactIdState(nextId);
  }, [setContactIdState]);
  useInboxRefresh();
  useContactSelection(contactParam, setContactId, setPanel);
  const value = React.useMemo<InboxState>(() => ({
    contactId,
    targetMessageId,
    panel,
    contextOpen,
    pinnedToLatest,
    newestVisibleMessageId,
    drafts,
    setContactId,
    setPanel,
    setContextOpen,
    setPinnedToLatest,
    setNewestVisibleMessageId,
    setDraft,
  }), [contactId, targetMessageId, contextOpen, drafts, newestVisibleMessageId, panel, pinnedToLatest, setContactId, setDraft]);
  return <InboxContext.Provider value={value}>{children}</InboxContext.Provider>;
}

export function useInbox(): InboxState {
  const value = React.useContext(InboxContext);
  if (!value) throw new Error("useInbox must be used within InboxProvider");
  return value;
}

export function useInboxStaff(enabled: boolean) {
  return useQuery({
    queryKey: inboxStaffQueryKey,
    queryFn: inboxApi.staff,
    enabled,
    retry: retryUnlessClientError,
    staleTime: INBOX_REFRESH_MS,
    refetchInterval: enabled ? 60_000 : false,
  });
}

export function useInboxConversations(refetchInterval?: number) {
  return useQuery({
    queryKey: inboxConversationsQueryKey,
    queryFn: () => inboxApi.listConversations(),
    refetchInterval,
    retry: retryUnlessClientError,
  });
}

export function useInboxContact() {
  const { contactId } = useInbox();
  return useQuery({
    queryKey: ["inbox", "contact", contactId],
    queryFn: () => inboxApi.getContact(contactId ?? ""),
    enabled: Boolean(contactId),
    retry: retryUnlessClientError,
  });
}
