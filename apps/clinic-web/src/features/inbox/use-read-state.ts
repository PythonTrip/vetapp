"use client";

import { useEffect, useRef } from "react";
import { inboxApi } from "@/features/inbox/api";
import { NARROW_SHELL_QUERY, useInbox } from "@/features/inbox/inbox-context";

export function useReadState() {
  const { contactId, panel, pinnedToLatest, newestVisibleMessageId } = useInbox();
  const lastMark = useRef<{ contactId: string; messageId: string } | null>(null);

  useEffect(() => {
    if (lastMark.current?.contactId !== contactId) lastMark.current = null;
    if (!contactId || !pinnedToLatest || !newestVisibleMessageId) return;

    const narrowShell = window.matchMedia?.(NARROW_SHELL_QUERY);
    const markVisibleMessage = () => {
      if (document.hidden || (narrowShell?.matches && panel !== "chat")) return;
      if (lastMark.current?.messageId === newestVisibleMessageId) return;
      const mark = { contactId, messageId: newestVisibleMessageId };
      lastMark.current = mark;
      void inboxApi.markConversationRead(mark.contactId, mark.messageId).catch(() => {
        if (lastMark.current === mark) lastMark.current = null;
      });
    };

    markVisibleMessage();
    document.addEventListener("visibilitychange", markVisibleMessage);
    narrowShell?.addEventListener("change", markVisibleMessage);
    return () => {
      document.removeEventListener("visibilitychange", markVisibleMessage);
      narrowShell?.removeEventListener("change", markVisibleMessage);
    };
  }, [contactId, panel, pinnedToLatest, newestVisibleMessageId]);
}
