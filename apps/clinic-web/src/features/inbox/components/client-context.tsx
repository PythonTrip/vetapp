"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/features/authentication/auth-provider";
import { inboxApi, type ContactLinkEvent, type ContactRecord } from "@/features/inbox/api";
import { useInbox } from "@/features/inbox/inbox-context";
import { clientsApi, patientsApi, type ClientRecord } from "@/features/patients/api";
import { useClientsQuery } from "@/features/patients/hooks";
import { apiErrorMessage } from "@/shared/api/error-message";
import { retryUnlessClientError } from "@/shared/api/query";
import { useDebouncedValue } from "@/shared/hooks/use-debounced-value";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";

const controlClass = "h-11 min-h-11";

function canWriteRole(role: string | undefined): boolean {
  return role === "owner" || role === "admin" || role === "member";
}

function canManageBot(role: string | undefined): boolean {
  return role === "owner" || role === "admin";
}

function linkEventLine(event: ContactLinkEvent): string {
  if (event.new_client_uuid === null) return "Связь снята";
  if (event.previous_client_uuid === null) return "Привязан клиент";
  return "Клиент изменён";
}

function formatEventTime(value: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function ReadOnlyField({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="space-y-1">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="text-sm text-foreground">{value ?? ""}</p>
    </div>
  );
}

function ContactIdentity({ contact, canWrite }: { contact: ContactRecord; canWrite: boolean }) {
  const queryClient = useQueryClient();
  const [draftName, setDraftName] = React.useState<string | null>(null);
  const [nameError, setNameError] = React.useState<string | null>(null);
  const localName = draftName ?? contact.local_name;
  const save = useMutation({
    mutationFn: (name: string) => inboxApi.updateLocalName(contact.uuid, name),
    onSuccess: async (next) => {
      setDraftName(null);
      setNameError(null);
      queryClient.setQueryData(["inbox", "contact", contact.uuid], next);
      await queryClient.invalidateQueries({ queryKey: ["inbox", "contact", contact.uuid] });
    },
  });

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = localName.trim();
    if (!name) {
      setNameError("Введите имя");
      return;
    }
    setNameError(null);
    save.mutate(name);
  }

  return (
    <section className="space-y-3 border-b border-border pb-6" aria-label="Контакт">
      <h3 className="text-sm font-semibold text-foreground">Контакт</h3>
      {canWrite ? (
        <form className="space-y-2" onSubmit={onSubmit}>
          <Label htmlFor="contact-local-name">Локальное имя</Label>
          <Input
            id="contact-local-name"
            className={controlClass}
            value={localName}
            onChange={(event) => {
              setDraftName(event.target.value);
              setNameError(null);
            }}
          />
          <Button type="submit" className={controlClass} disabled={save.isPending}>Сохранить</Button>
          {nameError ? <p role="alert" className="text-sm text-destructive">{nameError}</p> : null}
          {save.isError ? <p role="alert" className="text-sm text-destructive">{apiErrorMessage(save.error)}</p> : null}
        </form>
      ) : (
        <ReadOnlyField label="Локальное имя" value={contact.local_name} />
      )}
      <ReadOnlyField label="Имя профиля" value={contact.profile_name} />
      <ReadOnlyField label="Имя пользователя" value={contact.username} />
    </section>
  );
}

function ClientBinding({ contact, canWrite }: { contact: ContactRecord; canWrite: boolean }) {
  const queryClient = useQueryClient();
  const [picking, setPicking] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [actionError, setActionError] = React.useState<unknown>(null);
  const debounced = useDebouncedValue(query, 250);
  const clients = useClientsQuery(debounced, picking);
  const linked = contact.client_uuid !== null;
  const clientQuery = useQuery({
    queryKey: ["client", contact.client_uuid],
    queryFn: () => clientsApi.get(contact.client_uuid ?? ""),
    enabled: linked,
    retry: retryUnlessClientError,
  });
  const refresh = React.useCallback(async (next: ContactRecord) => {
    setActionError(null);
    setPicking(false);
    setQuery("");
    queryClient.setQueryData(["inbox", "contact", contact.uuid], next);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["inbox", "contact", contact.uuid] }),
      queryClient.invalidateQueries({ queryKey: ["inbox", "link-events", contact.uuid] }),
      queryClient.invalidateQueries({ queryKey: ["inbox", "patients"] }),
      queryClient.invalidateQueries({ queryKey: ["clients"] }),
      queryClient.invalidateQueries({ queryKey: ["client"] }),
    ]);
  }, [contact.uuid, queryClient]);
  const link = useMutation({
    mutationFn: (clientUuid: string | null) => inboxApi.setClient(contact.uuid, clientUuid),
    onSuccess: (next) => { void refresh(next); },
    onError: (error) => setActionError(error),
  });
  const create = useMutation({
    mutationFn: () => inboxApi.createClient(contact.uuid),
    onSuccess: (next) => { void refresh(next); },
    onError: (error) => setActionError(error),
  });
  const pending = link.isPending || create.isPending;

  return (
    <section className="space-y-3 border-b border-border pb-6" aria-label="Клиент">
      <h3 className="text-sm font-semibold text-foreground">Клиент</h3>
      {linked ? (
        <>
          {clientQuery.isPending ? <p role="status" className="text-sm text-muted-foreground">Загрузка клиента…</p> : null}
          {clientQuery.data?.name ? <p className="text-sm font-medium text-foreground">{clientQuery.data.name}</p> : null}
          <p className="text-sm text-foreground">Клиент привязан</p>
          {clientQuery.isError ? <p role="alert" className="text-sm text-destructive">{apiErrorMessage(clientQuery.error)}</p> : null}
        </>
      ) : (
        <p className="text-sm text-foreground">Клиент не привязан</p>
      )}
      {canWrite && linked ? (
        <div className="flex flex-col gap-2">
          <Button type="button" variant="outline" className={controlClass} disabled={pending} onClick={() => setPicking(true)}>
            Сменить клиента
          </Button>
          <Button type="button" variant="outline" className={controlClass} disabled={pending} onClick={() => link.mutate(null)}>
            Снять связь
          </Button>
        </div>
      ) : null}
      {canWrite && !linked ? (
        <div className="flex flex-col gap-2">
          <Button type="button" variant="outline" className={controlClass} disabled={pending} onClick={() => setPicking(true)}>
            Привязать клиента
          </Button>
          <Button type="button" className={controlClass} disabled={pending} onClick={() => create.mutate()}>
            Создать клиента
          </Button>
        </div>
      ) : null}
      {picking ? (
        <ClientSearch
          clients={clients.data}
          fetching={clients.isFetching}
          error={clients.isError ? clients.error : null}
          query={query}
          pending={pending}
          onQuery={setQuery}
          onChoose={(client) => link.mutate(client.uuid)}
        />
      ) : null}
      {actionError ? <p role="alert" className="text-sm text-destructive">{apiErrorMessage(actionError)}</p> : null}
    </section>
  );
}

function ClientSearch({
  clients,
  fetching,
  error,
  query,
  pending,
  onQuery,
  onChoose,
}: {
  clients: ClientRecord[] | undefined;
  fetching: boolean;
  error: unknown;
  query: string;
  pending: boolean;
  onQuery: (value: string) => void;
  onChoose: (client: ClientRecord) => void;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor="inbox-client-search">Поиск клиента</Label>
      <Input
        id="inbox-client-search"
        className={controlClass}
        value={query}
        placeholder="Имя, телефон или email"
        onChange={(event) => onQuery(event.target.value)}
      />
      {fetching ? <p role="status" className="text-sm text-muted-foreground">Поиск…</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{apiErrorMessage(error)}</p> : null}
      {!fetching && !error && clients?.length === 0 ? (
        <p className="text-sm text-muted-foreground">Клиенты не найдены.</p>
      ) : null}
      <div className="flex flex-col gap-2">
        {clients?.map((client) => (
          <Button
            key={client.uuid}
            type="button"
            variant="secondary"
            className={cn(controlClass, "justify-start")}
            disabled={pending}
            onClick={() => onChoose(client)}
          >
            {client.name}
          </Button>
        ))}
      </div>
    </div>
  );
}

function LinkHistory({ contactId }: { contactId: string }) {
  const eventsQuery = useQuery({
    queryKey: ["inbox", "link-events", contactId],
    queryFn: () => inboxApi.linkEvents(contactId),
    retry: retryUnlessClientError,
  });
  const events = Array.isArray(eventsQuery.data) ? eventsQuery.data : [];
  const clientIds = [...new Set(events.flatMap((event) => event.new_client_uuid ? [event.new_client_uuid] : []))];
  const clientQueries = useQueries({
    queries: clientIds.map((id) => ({
      queryKey: ["client", id],
      queryFn: () => clientsApi.get(id),
      retry: retryUnlessClientError,
    })),
  });
  const names = new Map(clientIds.map((id, index) => [id, clientQueries[index]?.data?.name]));

  return (
    <section className="space-y-3 border-b border-border pb-6" aria-label="История связи">
      <h3 className="text-sm font-semibold text-foreground">История связи</h3>
      {eventsQuery.isPending ? <p role="status" className="text-sm text-muted-foreground">Загрузка истории…</p> : null}
      {eventsQuery.isError ? <p role="alert" className="text-sm text-destructive">{apiErrorMessage(eventsQuery.error)}</p> : null}
      <ul className="space-y-3">
        {events.map((event) => {
          const name = event.new_client_uuid ? names.get(event.new_client_uuid) : undefined;
          const line = name ? `${linkEventLine(event)} ${name}` : linkEventLine(event);
          return (
            <li key={event.uuid} className="space-y-1 text-sm text-foreground">
              <p>{event.actor_label}</p>
              <time dateTime={event.created_at}>{formatEventTime(event.created_at)}</time>
              <p>{line}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function PatientList({ clientUuid, canWrite }: { clientUuid: string | null; canWrite: boolean }) {
  const patientsQuery = useQuery({
    queryKey: ["inbox", "patients", clientUuid],
    queryFn: () => patientsApi.listByClient(clientUuid ?? ""),
    enabled: Boolean(clientUuid),
    retry: retryUnlessClientError,
  });
  if (!clientUuid) return null;
  const patients = patientsQuery.data ?? [];
  return (
    <section className="space-y-3 border-b border-border pb-6" aria-label="Пациенты">
      <h3 className="text-sm font-semibold text-foreground">Пациенты</h3>
      {patientsQuery.isPending ? <p role="status" className="text-sm text-muted-foreground">Загрузка пациентов…</p> : null}
      {patientsQuery.isError ? <p role="alert" className="text-sm text-destructive">{apiErrorMessage(patientsQuery.error)}</p> : null}
      {patientsQuery.isSuccess && patients.length === 0 ? (
        <p className="text-sm text-foreground">
          Сначала добавьте пациента в разделе «
          <Link href="/patients" className="inline-flex min-h-11 items-center font-medium text-foreground underline">
            Пациенты
          </Link>
          ».
        </p>
      ) : null}
      {patients.map((patient) => (
        <div key={patient.uuid} className="space-y-2">
          <p className="text-sm font-medium text-foreground">{patient.name}</p>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" className={controlClass}>
              <Link href={`/patients/${patient.uuid}`}>Карточка</Link>
            </Button>
            {canWrite ? (
              <Button asChild variant="outline" className={controlClass}>
                <Link href={`/schedule?patient=${patient.uuid}`}>Запись</Link>
              </Button>
            ) : null}
          </div>
        </div>
      ))}
    </section>
  );
}

function ChannelBlock({ role }: { role: string | undefined }) {
  const botQuery = useQuery({
    queryKey: ["inbox", "clinic-bot"],
    queryFn: () => inboxApi.clinicBot(),
    retry: retryUnlessClientError,
  });
  const connected = botQuery.isSuccess && botQuery.data.status === "connected";
  return (
    <section className="space-y-3" aria-label="Канал">
      <h3 className="text-sm font-semibold text-foreground">Канал</h3>
      {botQuery.isPending ? <p role="status" className="text-sm text-muted-foreground">Проверка бота…</p> : null}
      {connected ? <p className="text-sm text-foreground">Бот подключён</p> : null}
      {!botQuery.isPending && !connected ? (
        <div className="space-y-1 text-sm text-foreground">
          <p>Бот отключён</p>
          <p>Отправка сообщений недоступна</p>
        </div>
      ) : null}
      {role === "viewer" ? (
        <div className="space-y-1 text-sm text-foreground">
          <p>Только просмотр</p>
          <p>В вашей роли отправка сообщений недоступна</p>
        </div>
      ) : null}
      {canManageBot(role) ? (
        <Button asChild variant="outline" className={controlClass}>
          <Link href="/settings">Перейти в настройки</Link>
        </Button>
      ) : null}
    </section>
  );
}

export function ClientContext() {
  const { user } = useAuth();
  const { contactId } = useInbox();
  const role = user?.organization?.org_role;
  const contactQuery = useQuery({
    queryKey: ["inbox", "contact", contactId],
    queryFn: () => inboxApi.getContact(contactId ?? ""),
    enabled: Boolean(contactId),
    retry: retryUnlessClientError,
  });
  if (!contactId) return null;
  if (contactQuery.isPending) {
    return <p role="status" className="p-4 text-sm text-muted-foreground">Загрузка контекста…</p>;
  }
  if (contactQuery.isError || !contactQuery.data) {
    return <p role="alert" className="p-4 text-sm text-destructive">{apiErrorMessage(contactQuery.error)}</p>;
  }
  const contact = contactQuery.data;
  return (
    <div className="space-y-6 p-4">
      <ContactIdentity contact={contact} canWrite={canWriteRole(role)} />
      <ClientBinding contact={contact} canWrite={canWriteRole(role)} />
      <LinkHistory contactId={contact.uuid} />
      <PatientList clientUuid={contact.client_uuid} canWrite={canWriteRole(role)} />
      <ChannelBlock role={role} />
    </div>
  );
}
