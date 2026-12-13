"use client";

import * as React from "react";
import { Search } from "lucide-react";
import { useInboxBot } from "./bot-status";
import { ContactAvatar } from "./contact-avatar";
import { useQuery } from "@tanstack/react-query";
import { TelegramNotifications } from "./telegram-notifications";
import { inboxApi, requestStatuses, inboxUnreadCountQueryKey, type InboxConversation } from "@/features/inbox/api";
import { isNarrowClinicShell, useInbox, useInboxConversations, useInboxStaff } from "@/features/inbox/inbox-context";
import { unreadDialogLabel } from "@/features/inbox/plural";
import { apiErrorMessage } from "@/shared/api/error-message";
import { retryUnlessClientError } from "@/shared/api/query";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";

const DAY_MS = 24 * 60 * 60 * 1000;
const SEARCH_LABEL = "Имя, клиент или Telegram";

const FILTERS = [
  { id: "all", label: "Все" },
  { id: "unread", label: "Непрочитанные" },
  { id: "unlinked", label: "Не привязаны" },
  { id: "pending", label: "Требует ответа" },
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
  if (filter === "pending") return row.requires_reply === true;
  return true;
}

function ConversationRow({ row }: { row: InboxConversation }) {
  const { contactId, setContactId, setPanel } = useInbox();
  const staff = useInboxStaff(Boolean(row.assignee_user_id));
  const assignee = staff.data?.find((member) => member.user_id === row.assignee_user_id);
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
        "flex w-full items-center gap-2.5 rounded-lg border border-transparent px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        selected ? "bg-accent text-foreground" : "hover:bg-muted/70",
      )}
    >
      <ContactAvatar name={row.local_name} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-baseline justify-between gap-3">
          <span className={cn("flex min-w-0 items-center gap-2 text-sm", row.unread ? "font-semibold" : "font-medium")}>
            {row.unread ? <span className="size-1.5 shrink-0 rounded-full bg-primary"><span className="sr-only">Непрочитано</span></span> : null}
            <span className="truncate">
              {row.local_name}
            </span>
          </span>
          {time ? <time className="shrink-0 text-xs text-muted-foreground" dateTime={row.latest_at ?? undefined}>{time}</time> : null}
        </span>
        {row.status && <span className="text-xs text-muted-foreground">{requestStatuses[row.status]}</span>}
        {row.requires_reply && <span className="text-xs font-semibold text-primary">Требует ответа</span>}
        {row.assignee_user_id !== undefined && <span className="truncate text-xs text-muted-foreground">
          {assignee?.label ?? (row.assignee_user_id && !staff.isSuccess ? "" : "Без ответственного")}
        </span>}
        {row.preview ? <span className="truncate text-xs text-muted-foreground">{row.preview}</span> : null}
        <span className="truncate text-xs text-muted-foreground">
          {row.client_uuid === null ? "Не привязан" : (
            <>
              <span>{row.client_name ?? "Связан"}</span>
              {row.patient_names.length > 0 && <span> · {row.patient_names.join(", ")}</span>}
            </>
          )}
        </span>
      </span>
    </button>
  );
}

export function ConversationList() {
  const [search, setSearch] = React.useState("");
  const [filter, setFilter] = React.useState<InboxListFilter>("all");
  const [status, setStatus] = React.useState("");
  const [assignee, setAssignee] = React.useState("");
  const conversations = useInboxConversations();
  const staff = useInboxStaff(Boolean(conversations.data?.some((row) => row.assignee_user_id)));
  const bot = useInboxBot();
  const { contactId } = useInbox();
  const unread = useQuery({
    queryKey: inboxUnreadCountQueryKey,
    queryFn: () => inboxApi.unreadCount(),
    retry: retryUnlessClientError,
  });
  const rows = conversations.data ?? [];
  const visible = rows.filter((row) => matchesSearch(row, search) && matchesFilter(row, filter)
    && (!status || row.status === status) && (!assignee || (row.assignee_user_id ?? "none") === assignee));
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
      <div className="space-y-1 p-2">
        {visible.map((row) => <ConversationRow key={row.conversation_uuid} row={row} />)}
      </div>
    );
  }

  return (
    <Tabs value={filter} onValueChange={(value) => setFilter(value as InboxListFilter)} className="min-h-0 flex-1 gap-0">
      <div className="shrink-0 space-y-3 border-b border-border px-4 pt-5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <h1 className="workspace-title">Сообщения</h1>
          <TelegramNotifications />
          {typeof count === "number" && count > 0 ? (
            <p className="text-xs text-muted-foreground">{unreadDialogLabel(count)}</p>
          ) : null}
        </div>
        {(unread.isError || conversations.isError) && !listFailed ? (
          <div className="space-y-2">
            <p role="alert" className="text-sm text-destructive">{apiErrorMessage(conversations.error ?? unread.error)}</p>
            <Button type="button" variant="outline" className="h-11 min-h-11" onClick={retry}>Повторить</Button>
          </div>
        ) : null}
        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={SEARCH_LABEL}
            aria-label={SEARCH_LABEL}
            className="pl-9"
          />
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <select aria-label="Фильтр по статусу" className="min-w-0 rounded-md border bg-background p-1.5" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Все статусы</option>
            {Object.entries(requestStatuses).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
          <select aria-label="Фильтр по ответственному" className="min-w-0 rounded-md border bg-background p-1.5" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
            <option value="">Все сотрудники</option>
            <option value="none">Без ответственного</option>
            {staff.data?.map((member) => <option key={member.user_id} value={member.user_id}>{member.label}</option>)}
          </select>
        </div>
        <TabsList aria-label="Фильтр диалогов" className="w-full gap-0.5 overflow-x-auto">
          {FILTERS.map((item) => (
            <TabsTrigger
              key={item.id}
              value={item.id}
              className="px-1.5 text-xs"
            >
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {FILTERS.map((item) => (
        <TabsContent
          key={item.id}
          value={item.id}
          data-inbox-scroll={filter === item.id ? "list" : undefined}
          className="min-h-0 animate-none! overflow-y-auto overscroll-y-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring scrollbar-thin"
        >
          {filter === item.id ? body : null}
        </TabsContent>
      ))}
      {!contactId && bot.connected && (
        <p className="mt-auto flex shrink-0 items-center gap-2 border-t px-4 py-3 text-xs text-muted-foreground">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />Telegram подключён
        </p>
      )}
    </Tabs>
  );
}
