"use client";

import * as React from "react";
import { ArrowLeft, MessageSquare, PanelRight, X } from "lucide-react";
import { ContactAvatar } from "./components/contact-avatar";
import { ChatPanel } from "@/features/inbox/components/chat-panel";
import { ConversationList } from "@/features/inbox/components/conversation-list";
import { ClientContext, type ClientContextSlots } from "@/features/inbox/components/client-context";
import { InboxProvider, isNarrowClinicShell, useInbox, useInboxContact, useInboxConversations } from "@/features/inbox/inbox-context";
import { useReadState } from "@/features/inbox/use-read-state";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";

export function InboxWorkspaceLayout(slots: ClientContextSlots) {
  useReadState();
  const {
    contactId,
    panel,
    contextOpen,
    setPanel,
    setContextOpen,
  } = useInbox();
  const workspaceRef = React.useRef<HTMLDivElement>(null);
  const [layout, setLayout] = React.useState({ narrow: false, compact: false });
  const contextDefaulted = React.useRef(false);
  const contextButton = React.useRef<HTMLButtonElement>(null);
  const closeButton = React.useRef<HTMLButtonElement>(null);
  const backButton = React.useRef<HTMLButtonElement>(null);
  const previousPanel = React.useRef(panel);
  const { data: contact } = useInboxContact();
  const { data: conversations } = useInboxConversations();
  const showList = panel === "list";
  const showChat = panel === "chat";
  const showContext = panel === "context";
  React.useLayoutEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    const measure = () => {
      const width = workspace.getBoundingClientRect().width;
      const compact = width > 0 && width < 960;
      const narrow = isNarrowClinicShell();
      setLayout((current) => current.narrow === narrow && current.compact === compact ? current : { narrow, compact });
      if (!contextDefaulted.current) {
        contextDefaulted.current = true;
        if (compact) setContextOpen(false);
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [setContextOpen]);
  const overlayOpen = Boolean(contactId && layout.compact && !layout.narrow && contextOpen);

  React.useLayoutEffect(() => {
    const previous = previousPanel.current;
    previousPanel.current = panel;
    if (previous === panel || !isNarrowClinicShell()) return;
    if (panel === "context") closeButton.current?.focus();
    if (panel === "chat") {
      if (previous === "context") contextButton.current?.focus();
      else backButton.current?.focus();
    }
    if (panel === "list") {
      const row = workspaceRef.current?.querySelector<HTMLElement>('[data-inbox-slot="list"] button[aria-current="true"]');
      const search = workspaceRef.current?.querySelector<HTMLElement>('[data-inbox-slot="list"] input[type="search"]');
      (row ?? search)?.focus();
    }
  }, [panel]);

  function closeContext() {
    if (isNarrowClinicShell()) setPanel("chat");
    else {
      setContextOpen(false);
      requestAnimationFrame(() => contextButton.current?.focus());
    }
  }

  function toggleContext() {
    if (isNarrowClinicShell()) {
      setPanel("context");
      return;
    }
    if (contextOpen) closeContext();
    else {
      setContextOpen(true);
      requestAnimationFrame(() => closeButton.current?.focus());
    }
  }

  return (
    <div
      data-inbox-workspace
      data-inbox-panel={panel}
      data-context-open={contextOpen ? "true" : "false"}
      data-contact-id={contactId ?? ""}
      ref={workspaceRef}
      className="@container/inbox flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <section
          aria-label="Список диалогов"
          data-inbox-slot="list"
          inert={overlayOpen}
          className={cn(
            "hidden min-h-0 min-w-0 flex-col overflow-hidden border-border bg-card md:flex md:w-60 md:shrink-0 md:border-r lg:w-72 xl:w-[19.5rem]",
            showList && "max-md:flex max-md:w-full",
          )}
        >
          <div data-inbox-slot-body="list" className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <ConversationList />
          </div>
        </section>

        <section
          aria-label="Переписка"
          data-inbox-slot="chat"
          inert={overlayOpen}
          className={cn(
            "hidden min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background md:flex",
            showChat && "max-md:flex",
          )}
        >
          {contactId === null ? (
            <div data-inbox-scroll="chat" className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
              {conversations?.length ? (
                <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 p-6 text-center">
                  <MessageSquare aria-hidden="true" className="size-6 text-muted-foreground" />
                  <h2 className="text-sm font-medium text-foreground">Выберите переписку</h2>
                </div>
              ) : null}
            </div>
          ) : (
            <ChatPanel key={contactId} BookingEditor={slots.BookingEditor} conversation={conversations?.find((row) => row.contact_uuid === contactId)} renderHeader={(selectionButton) => (
              <header className="flex min-h-16 shrink-0 items-center gap-2 border-b bg-card px-2 py-1.5 md:px-4">
                <Button ref={backButton} type="button" variant="ghost" size="icon" aria-label="К списку" className="size-11 shrink-0 md:hidden" onClick={() => setPanel("list")}>
                  <ArrowLeft />
                </Button>
                <ContactAvatar name={contact?.local_name ?? ""} />
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-base font-semibold leading-5">{contact?.local_name ?? "Переписка"}</h2>
                  <p className="truncate text-xs leading-4 text-muted-foreground">
                    {contact?.username ? `Telegram · @${contact.username}` : "Telegram"}
                  </p>
                </div>
                {selectionButton}
                <Button
                  ref={contextButton}
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-9 shrink-0 any-pointer-coarse:size-11 md:data-[open=true]:bg-accent"
                  aria-label="Показать или скрыть контекст клиента"
                  aria-expanded={layout.narrow ? showContext : contextOpen}
                  data-open={contextOpen}
                  aria-controls="inbox-client-context"
                  title="Контекст клиента"
                  onClick={toggleContext}
                >
                  <PanelRight />
                </Button>
              </header>
            )} />
          )}
        </section>

        <aside
          id="inbox-client-context"
          aria-label="Контекст клиента"
          data-inbox-slot="context"
          data-open={contextOpen ? "true" : "false"}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.defaultPrevented) closeContext();
          }}
          className={cn(
            "hidden min-h-0 min-w-0 flex-col overflow-hidden border-l border-border bg-card",
            showContext && "max-md:flex max-md:w-full",
            contactId && contextOpen && "md:flex",
          )}
        >
          <header className="flex min-h-16 shrink-0 items-center justify-between gap-2 border-b py-1.5 ps-4 pe-2">
            <h2 className="text-sm font-semibold text-foreground">Контекст клиента</h2>
            <Button ref={closeButton} type="button" variant="ghost" size="icon" aria-label="Закрыть" title="Закрыть контекст" className="size-11" onClick={closeContext}>
              <X />
            </Button>
          </header>
          <div data-inbox-slot-body="context" data-inbox-scroll="context" className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain scrollbar-thin">
            {contactId ? <ClientContext key={contactId} {...slots} /> : null}
          </div>
        </aside>
      </div>
    </div>
  );
}

export function InboxWorkspace(slots: ClientContextSlots) {
  return (
    <InboxProvider>
      <InboxWorkspaceLayout {...slots} />
    </InboxProvider>
  );
}
