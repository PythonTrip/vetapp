"use client";

import * as React from "react";
import { ArrowLeft, PanelRight, X } from "lucide-react";
import { ChatPanel } from "@/features/inbox/components/chat-panel";
import { ConversationList } from "@/features/inbox/components/conversation-list";
import { ClientContext } from "@/features/inbox/components/client-context";
import { InboxProvider, isNarrowClinicShell, useInbox, type InboxPanel } from "@/features/inbox/inbox-context";
import { useReadState } from "@/features/inbox/use-read-state";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";

function openPanel(setPanel: (panel: InboxPanel) => void, panel: InboxPanel) {
  return () => setPanel(panel);
}

export function InboxWorkspaceLayout() {
  useReadState();
  const {
    contactId,
    panel,
    contextOpen,
    setPanel,
    setContextOpen,
  } = useInbox();
  const workspaceRef = React.useRef<HTMLDivElement>(null);
  const contextDefaulted = React.useRef(false);
  const showList = panel === "list";
  const showChat = panel === "chat";
  const showContext = panel === "context";
  React.useLayoutEffect(() => {
    if (contextDefaulted.current) return;
    contextDefaulted.current = true;
    const width = workspaceRef.current?.getBoundingClientRect().width ?? 0;
    if (width > 0 && width < 960) setContextOpen(false);
  }, [setContextOpen]);

  function toggleContext() {
    if (isNarrowClinicShell()) {
      setPanel("context");
      return;
    }
    setContextOpen(!contextOpen);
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
      <h1 className="sr-only">Сообщения</h1>
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <section
          aria-label="Список диалогов"
          data-inbox-slot="list"
          className={cn(
            "hidden min-h-0 min-w-0 flex-col overflow-hidden border-border bg-card md:flex md:w-80 md:shrink-0 md:border-r",
            showList && "max-md:flex",
          )}
        >
          <div className="flex shrink-0 gap-2 border-b p-3 md:hidden">
            <Button type="button" variant="secondary" className="h-11 min-h-11 flex-1" onClick={openPanel(setPanel, "chat")}>
              Переписка
            </Button>
            <Button type="button" variant="secondary" className="h-11 min-h-11 flex-1" onClick={openPanel(setPanel, "context")}>
              Контекст
            </Button>
          </div>
          <div data-inbox-slot-body="list" className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <ConversationList />
          </div>
        </section>

        <section
          aria-label="Переписка"
          data-inbox-slot="chat"
          className={cn(
            "hidden min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background md:flex",
            showChat && "max-md:flex",
          )}
        >
          <header className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
            <Button type="button" variant="ghost" className="h-11 min-h-11 px-3 md:hidden" onClick={openPanel(setPanel, "list")}>
              <ArrowLeft />
              К списку
            </Button>
            <div className="min-w-0 flex-1" />
            <Button
              type="button"
              variant="ghost"
              className="size-11 min-h-11 min-w-11"
              aria-label="Показать или скрыть контекст клиента"
              aria-expanded={contextOpen}
              aria-controls="inbox-client-context"
              onClick={toggleContext}
            >
              <PanelRight />
            </Button>
          </header>
          {contactId === null ? (
            <div data-inbox-scroll="chat" className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
              <div className="flex h-full min-h-40 items-center justify-center p-6 text-center">
                <h2 className="text-lg font-semibold text-foreground">Выберите переписку</h2>
              </div>
            </div>
          ) : (
            <ChatPanel key={contactId} />
          )}
        </section>

        <aside
          id="inbox-client-context"
          aria-label="Контекст клиента"
          data-inbox-slot="context"
          data-open={contextOpen ? "true" : "false"}
          className={cn(
            "hidden min-h-0 min-w-0 flex-col overflow-hidden border-l border-border bg-card",
            showContext && "max-md:flex max-md:w-full",
            contextOpen && "md:flex",
          )}
        >
          <header className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2">
            <h2 className="text-lg font-semibold text-foreground">Контекст клиента</h2>
            <Button type="button" variant="ghost" className="h-11 min-h-11 px-3 md:hidden" onClick={openPanel(setPanel, "list")}>
              <ArrowLeft />
              К списку
            </Button>
            <Button type="button" variant="ghost" className="hidden h-11 min-h-11 px-3 md:inline-flex" onClick={() => setContextOpen(false)}>
              <X />
              Закрыть
            </Button>
          </header>
          <div data-inbox-slot-body="context" className="min-h-0 flex-1 overflow-y-auto">
            {contactId ? <ClientContext key={contactId} /> : null}
          </div>
        </aside>
      </div>
    </div>
  );
}

export function InboxWorkspace() {
  return (
    <InboxProvider>
      <InboxWorkspaceLayout />
    </InboxProvider>
  );
}
