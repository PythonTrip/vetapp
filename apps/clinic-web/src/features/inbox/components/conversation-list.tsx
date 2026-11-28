"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { inboxApi, inboxUnreadCountQueryKey, type InboxConversation } from "@/features/inbox/api";
import { inboxConversationsQueryKey, isNarrowClinicShell, useInbox } from "@/features/inbox/inbox-context";
import { unreadDialogLabel } from "@/features/inbox/plural";
import { apiErrorMessage } from "@/shared/api/error-message";
import { retryUnlessClientError } from "@/shared/api/query";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";

const DAY_MS = 24 * 60 * 60 * 1000;
const SEARCH_LABEL = "Имя, клиент или Telegram";

const FILTERS = [
  { id: "all", label: "Все" },
  { id: "unread", label: "Непрочитанные" },
  { id: "unlinked", label: "Не привязаны" },
] as const;

type InboxListFilter = (typeof FILTERS)[number]["id"];

function startOfLocalDay(day: Date): number {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
}

export function formatConversationTime(value: string, now = new Date()): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const dayDiff = Math.round((startOfLocalDay(now) - startOfLocalDay(date)) / DAY_MS);
  if (dayDiff === 0) {
    return new Intl.DateTimeFormat("ru-RU", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(date);
  }
  if (dayDiff === 1) return "Вчера";
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "numeric",
    year: "numeric",
  }).format(date);
}

function matchesSearch(row: InboxConversation, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [row.local_name, row.profile_name, row.username, row.client_name].some(
    (value) => value?.toLowerCase().includes(needle),
  );
}

function matchesFilter(row: InboxConversation, filter: InboxListFilter): boolean {
  if (filter === "unread") return row.unread;
  if (filter === "unlinked") return row.client_uuid === null;
  return true;
}

function ConversationRow({ row }: { row: InboxConversation }) {
  const { contactId, setContactId, setPanel } = useInbox();
  const selected = contactId === row.contact_uuid;
  const time = row.latest_at ? formatConversationTime(row.latest_at) : null;
  function openConversation() {
    setContactId(row.contact_uuid);
    if (isNarrowClinicShell()) setPanel("chat");
  }

  return (
    <button
      type="button"
      data-contact-id={row.contact_uuid}
      aria-current={selected ? "true" : undefined}
      onClick={openConversation}
      className={cn(
        "flex w-full flex-col gap-1 border-b border-border px-3 py-3 text-left",
        selected && "bg-muted",
      )}
    >
      <span className="flex items-baseline justify-between gap-3">
        <span className={cn("min-w-0 truncate text-sm", row.unread ? "font-semibold" : "font-medium")}>
          {row.local_name}
        </span>
        {time ? <time className="shrink-0 text-xs text-muted-foreground" dateTime={row.latest_at ?? undefined}>{time}</time> : null}
      </span>
      {row.preview ? <span className="truncate text-sm text-muted-foreground">{row.preview}</span> : null}
      {row.unread ? <span className="text-xs font-medium text-foreground">Непрочитано</span> : null}
      <span className="truncate text-xs text-muted-foreground">
        {row.client_uuid === null ? "Не привязан" : (
          <>
            {row.patient_names.length > 0 ? <span>{row.patient_names.join(", ")}</span> : null}
            {row.patient_names.length > 0 ? " " : null}
            <span>Связан</span>
          </>
        )}
      </span>
    </button>
  );
}

export function ConversationList() {
  const [search, setSearch] = React.useState("");
  const [filter, setFilter] = React.useState<InboxListFilter>("all");
  const conversations = useQuery({
    queryKey: inboxConversationsQueryKey,
    queryFn: () => inboxApi.listConversations(),
    retry: retryUnlessClientError,
  });
  const unread = useQuery({
    queryKey: inboxUnreadCountQueryKey,
    queryFn: () => inboxApi.unreadCount(),
    retry: retryUnlessClientError,
  });
  const rows = conversations.data ?? [];
  const visible = rows.filter((row) => matchesSearch(row, search) && matchesFilter(row, filter));
  const listFailed = conversations.isError && conversations.data === undefined;
  const count = unread.data?.count;

  function retry() {
    void conversations.refetch();
    void unread.refetch();
  }

  let body: React.ReactNode;
  if (conversations.isPending) {
    body = <p className="p-4 text-sm text-muted-foreground">Загрузка диалогов…</p>;
  } else if (listFailed) {
    body = (
      <div className="space-y-2 p-4">
        <p role="alert" className="text-sm text-destructive">{apiErrorMessage(conversations.error)}</p>
        <Button type="button" variant="outline" className="h-11 min-h-11" onClick={retry}>Повторить</Button>
      </div>
    );
  } else if (rows.length === 0) {
    body = (
      <div className="space-y-1 p-4 text-sm">
        <p className="font-medium text-foreground">Пока нет сообщений</p>
        <p className="text-muted-foreground">Переписка появится после первого сообщения боту клиники.</p>
      </div>
    );
  } else if (visible.length === 0) {
    body = <p className="p-4 text-sm text-foreground">Диалоги не найдены</p>;
  } else {
    body = (
      <div>
        {visible.map((row) => <ConversationRow key={row.conversation_uuid} row={row} />)}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-3 border-b border-border p-3">
        {typeof count === "number" ? (
          <h2 className="text-sm font-semibold text-foreground">{unreadDialogLabel(count)}</h2>
        ) : null}
        {unread.isError && !listFailed ? (
          <div className="space-y-2">
            <p role="alert" className="text-sm text-destructive">{apiErrorMessage(unread.error)}</p>
            <Button type="button" variant="outline" className="h-11 min-h-11" onClick={retry}>Повторить</Button>
          </div>
        ) : null}
        <Input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={SEARCH_LABEL}
          aria-label={SEARCH_LABEL}
          className="h-11 min-h-11"
        />
        <div role="group" aria-label="Фильтр диалогов" className="flex flex-wrap gap-2">
          {FILTERS.map((item) => (
            <Button
              key={item.id}
              type="button"
              variant={filter === item.id ? "default" : "outline"}
              aria-pressed={filter === item.id}
              className="h-11 min-h-11"
              onClick={() => setFilter(item.id)}
            >
              {item.label}
            </Button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{body}</div>
    </div>
  );
}
