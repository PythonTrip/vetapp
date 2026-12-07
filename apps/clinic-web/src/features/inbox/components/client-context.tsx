"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Ellipsis, Images, Loader2, Send, Settings, Link2, PawPrint, Pencil } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/features/authentication/auth-provider";
import { inboxApi, type ContactLinkEvent, type ContactRecord } from "@/features/inbox/api";
import { BotStatus, useInboxBot } from "@/features/inbox/components/bot-status";
import { inboxConversationsQueryKey, useInbox, useInboxContact } from "@/features/inbox/inbox-context";
import { clientsApi, patientsApi, type ClientRecord, type PatientRecord } from "@/features/patients/api";
import { ClientContactFields, PatientFormFields } from "@/features/patients/components/form-fields";
import { clientFormToPayload, emptyClientForm, emptyPatientForm, formToPatientPayload, type ClientFormValues, type PatientFormValues } from "@/features/patients/form";
import { useClientsQuery } from "@/features/patients/hooks";
import { apiErrorMessage } from "@/shared/api/error-message";
import { retryUnlessClientError } from "@/shared/api/query";
import { useDebouncedValue } from "@/shared/hooks/use-debounced-value";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

const sectionClass = "space-y-1.5";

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

function ContactIdentity({ contact, canWrite }: { contact: ContactRecord; canWrite: boolean }) {
  const queryClient = useQueryClient();
  const [draftName, setDraftName] = React.useState<string | null>(null);
  const [nameError, setNameError] = React.useState<string | null>(null);
  const editButton = React.useRef<HTMLButtonElement>(null);
  const nameInput = React.useRef<HTMLInputElement>(null);
  const wasEditing = React.useRef(false);
  const localName = draftName ?? contact.local_name;
  const editing = canWrite && draftName !== null;
  const save = useMutation({
    mutationFn: (name: string) => inboxApi.updateLocalName(contact.uuid, name),
    onSuccess: async (next) => {
      setDraftName(null);
      setNameError(null);
      queryClient.setQueryData(["inbox", "contact", contact.uuid], next);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["inbox", "contact", contact.uuid] }),
        queryClient.invalidateQueries({ queryKey: inboxConversationsQueryKey }),
      ]);
    },
  });

  React.useLayoutEffect(() => {
    if (editing) nameInput.current?.focus();
    else if (wasEditing.current) editButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  function cancelEdit() {
    if (save.isPending) return;
    save.reset();
    setNameError(null);
    setDraftName(null);
  }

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
    <section className={sectionClass} aria-label="Контакт">
      <div className="flex items-center gap-2.5">
        <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold">
          {Array.from(contact.local_name.trim())[0]?.toLocaleUpperCase() || "?"}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-base font-semibold leading-5">{contact.local_name}</h3>
          <p className="break-all text-xs text-muted-foreground">{contact.username ? `@${contact.username}` : "Telegram"}</p>
        </div>
        {canWrite && !editing ? (
          <Button ref={editButton} type="button" variant="ghost" size="icon" className="size-9 shrink-0" aria-label="Изменить локальное имя" title="Изменить локальное имя" onClick={() => setDraftName(contact.local_name)}>
            <Pencil />
          </Button>
        ) : null}
      </div>
      {contact.profile_name && contact.profile_name !== contact.local_name ? (
        <p className="text-xs text-muted-foreground wrap-anywhere">Имя профиля · {contact.profile_name}</p>
      ) : null}
      {editing ? (
        <form className="space-y-2" onSubmit={onSubmit} onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            cancelEdit();
          }
        }}>
          <Label htmlFor="contact-local-name">Локальное имя</Label>
          <Input
            id="contact-local-name"
            ref={nameInput}
            disabled={save.isPending}
            value={localName}
            onChange={(event) => {
              setDraftName(event.target.value);
              setNameError(null);
            }}
          />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={save.isPending}>Сохранить</Button>
            <Button type="button" size="sm" variant="ghost" disabled={save.isPending} onClick={cancelEdit}>Отмена</Button>
          </div>
          {nameError ? <p role="alert" className="text-sm text-destructive">{nameError}</p> : null}
          {save.isError ? <p role="alert" className="text-sm text-destructive">{apiErrorMessage(save.error)}</p> : null}
        </form>
      ) : null}
    </section>
  );
}

function useContactRefresh(contactId: string) {
  const queryClient = useQueryClient();
  return React.useCallback(async (next: ContactRecord) => {
    queryClient.setQueryData(["inbox", "contact", contactId], next);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["inbox", "contact", contactId] }),
      queryClient.invalidateQueries({ queryKey: ["inbox", "link-events", contactId] }),
      queryClient.invalidateQueries({ queryKey: ["inbox", "patients"] }),
      queryClient.invalidateQueries({ queryKey: ["clients"] }),
      queryClient.invalidateQueries({ queryKey: ["client"] }),
      queryClient.invalidateQueries({ queryKey: ["patients"] }),
      queryClient.invalidateQueries({ queryKey: inboxConversationsQueryKey }),
    ]);
  }, [contactId, queryClient]);
}

function patientDraftStarted(values: PatientFormValues): boolean {
  const baseline = emptyPatientForm();
  return (Object.keys(baseline) as (keyof PatientFormValues)[]).some((key) => values[key] !== baseline[key]);
}

function CreateFromContactForm({ contact, onClose }: { contact: ContactRecord; onClose: () => void }) {
  const refreshContact = useContactRefresh(contact.uuid);
  const [clientValues, setClientValues] = React.useState<ClientFormValues>(() => ({
    ...emptyClientForm(),
    name: contact.local_name,
  }));
  const [patientValues, setPatientValues] = React.useState<PatientFormValues>(emptyPatientForm);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const createdClientId = React.useRef<string | null>(null);
  const patientSaved = React.useRef(false);

  React.useEffect(() => {
    document.getElementById("inbox-new-client-client-name")?.focus();
  }, []);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    let clientPayload: ReturnType<typeof clientFormToPayload>;
    try {
      clientPayload = clientFormToPayload(clientValues);
    } catch (cause) {
      setError(apiErrorMessage(cause));
      return;
    }
    const startPatient = patientDraftStarted(patientValues);
    let patientPayload: ReturnType<typeof formToPatientPayload> | null = null;
    if (startPatient) {
      try {
        patientPayload = formToPatientPayload(patientValues);
      } catch (cause) {
        setError(apiErrorMessage(cause));
        return;
      }
    }
    setPending(true);
    try {
      let clientUuid = createdClientId.current;
      if (!clientUuid) {
        const created = await clientsApi.create(clientPayload);
        clientUuid = created.uuid;
        createdClientId.current = clientUuid;
      }
      let linkedContact = contact;
      if (contact.client_uuid !== clientUuid) {
        linkedContact = await inboxApi.setClient(contact.uuid, clientUuid);
        await refreshContact(linkedContact);
      }
      if (patientPayload && !patientSaved.current) {
        await patientsApi.create({ client_uuid: clientUuid, ...patientPayload });
        patientSaved.current = true;
        await refreshContact(linkedContact.client_uuid === clientUuid ? linkedContact : { ...linkedContact, client_uuid: clientUuid });
      }
      toast.success(patientPayload ? "Пациент сохранён" : "Владелец сохранён");
      onClose();
    } catch (cause) {
      setError(apiErrorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      aria-label="Новый клиент"
      data-inbox-create-client=""
      className="space-y-5"
      onSubmit={(event) => { void onSubmit(event); }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !pending) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="space-y-1">
        <h3 className="text-base font-semibold">Новый клиент</h3>
        <p className="text-sm text-muted-foreground">Те же поля, что при создании в «Пациентах». Владелец заполнен из контакта.</p>
      </div>
      <section className="space-y-3" aria-label="Владелец">
        <h4 className="text-sm font-semibold">Владелец</h4>
        <ClientContactFields
          stacked
          idPrefix="inbox-new-client"
          name={clientValues.name}
          email={clientValues.email}
          phone={clientValues.phone}
          disabled={pending}
          onChange={(patch) => setClientValues((current) => ({ ...current, ...patch }))}
        />
      </section>
      <section className="space-y-3" aria-label="Пациент">
        <div className="space-y-1">
          <h4 className="text-sm font-semibold">Пациент</h4>
          <p className="text-xs text-muted-foreground">Кличка нужна, только если создаёте пациента сейчас.</p>
        </div>
        <PatientFormFields
          stacked
          requireName={false}
          idPrefix="inbox-new-patient"
          values={patientValues}
          disabled={pending}
          onChange={(patch) => setPatientValues((current) => ({ ...current, ...patch }))}
        />
      </section>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={pending} onClick={onClose}>Отмена</Button>
        <Button type="submit" disabled={pending}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          Сохранить
        </Button>
      </div>
    </form>
  );
}

function ClientBinding({ contact, canWrite, onCreate }: { contact: ContactRecord; canWrite: boolean; onCreate: () => void }) {
  const refreshContact = useContactRefresh(contact.uuid);
  const [picking, setPicking] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [actionError, setActionError] = React.useState<unknown>(null);
  const [actionsOpen, setActionsOpen] = React.useState(false);
  const bindingButton = React.useRef<HTMLButtonElement>(null);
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
    await refreshContact(next);
  }, [refreshContact]);
  const link = useMutation({
    mutationFn: (clientUuid: string | null) => inboxApi.setClient(contact.uuid, clientUuid),
    onSuccess: (next) => { void refresh(next); },
    onError: (error) => setActionError(error),
  });
  const pending = link.isPending;

  return (
    <section className={sectionClass} aria-label="Клиент">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">Клиент</h3>
        {canWrite && linked ? (
          <Popover open={actionsOpen} onOpenChange={setActionsOpen}>
            <PopoverTrigger asChild>
              <Button ref={bindingButton} type="button" variant="ghost" size="icon" className="size-9" aria-label="Действия с клиентом" title="Действия с клиентом">
                <Ellipsis />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" aria-label="Действия с клиентом" className="w-44 p-1.5 shadow-sm" onCloseAutoFocus={(event) => {
              if (picking) event.preventDefault();
            }}>
              <Button type="button" variant="ghost" size="sm" className="min-h-9 w-full justify-start" disabled={pending} onClick={() => {
                setActionsOpen(false);
                setPicking(true);
              }}>
                Сменить клиента
              </Button>
              <Button type="button" variant="ghost" size="sm" className="min-h-9 w-full justify-start text-destructive hover:text-destructive" disabled={pending} onClick={() => {
                setActionsOpen(false);
                link.mutate(null);
              }}>
                Снять связь
              </Button>
            </PopoverContent>
          </Popover>
        ) : null}
      </div>
      {linked ? (
        <>
          {clientQuery.isPending ? <p role="status" className="text-sm text-muted-foreground">Загрузка клиента…</p> : null}
          <p className="flex items-center gap-1.5 text-sm font-medium wrap-anywhere">
            <Link2 aria-hidden="true" className="size-3.5 text-primary" /><span className={clientQuery.data?.name ? "sr-only" : undefined}>Клиент привязан</span>{clientQuery.data?.name}
          </p>
          {clientQuery.isError ? <p role="alert" className="text-sm text-destructive">{apiErrorMessage(clientQuery.error)}</p> : null}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">Клиент не привязан</p>
      )}
      {canWrite && !linked ? (
        <div className="flex flex-wrap gap-2">
          <Button ref={bindingButton} type="button" variant="secondary" size="sm" disabled={pending} onClick={() => setPicking(true)}>
            Привязать клиента
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={onCreate}>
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
          onCancel={() => {
            setPicking(false);
            setQuery("");
            bindingButton.current?.focus();
          }}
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
  onCancel,
}: {
  clients: ClientRecord[] | undefined;
  fetching: boolean;
  error: unknown;
  query: string;
  pending: boolean;
  onQuery: (value: string) => void;
  onChoose: (client: ClientRecord) => void;
  onCancel: () => void;
}) {
  const searchInput = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => searchInput.current?.focus(), []);
  return (
    <div className="space-y-2" onKeyDown={(event) => {
      if (event.key === "Escape" && !pending) {
        event.preventDefault();
        onCancel();
      }
    }}>
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor="inbox-client-search">Поиск клиента</Label>
        <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={onCancel}>Отмена</Button>
      </div>
      <Input
        id="inbox-client-search"
        ref={searchInput}
        value={query}
        placeholder="Имя, телефон или email"
        onChange={(event) => onQuery(event.target.value)}
      />
      {fetching ? <p role="status" className="text-sm text-muted-foreground">Поиск…</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{apiErrorMessage(error)}</p> : null}
      {!fetching && !error && clients?.length === 0 ? (
        <p className="text-sm text-muted-foreground">Клиенты не найдены.</p>
      ) : null}
      <div className="flex max-h-48 flex-col overflow-y-auto">
        {clients?.map((client) => (
          <Button
            key={client.uuid}
            type="button"
            variant="ghost"
            size="sm"
            className="h-auto min-h-9 justify-start whitespace-normal text-left"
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
    <details className="group">
      <summary className="flex min-h-9 cursor-pointer list-none items-center justify-between gap-2 rounded-md text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        История привязок
        <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground group-open:rotate-180" />
      </summary>
      {eventsQuery.isPending ? <p role="status" className="text-sm text-muted-foreground">Загрузка истории…</p> : null}
      {eventsQuery.isError ? <p role="alert" className="text-sm text-destructive">{apiErrorMessage(eventsQuery.error)}</p> : null}
      {eventsQuery.isSuccess && events.length === 0 ? <p className="text-xs text-muted-foreground">Привязки ещё не менялись</p> : null}
      <ul className="space-y-2">
        {events.map((event) => {
          const name = event.new_client_uuid ? names.get(event.new_client_uuid) : undefined;
          const line = name ? `${linkEventLine(event)} ${name}` : linkEventLine(event);
          return (
            <li key={event.uuid} className="text-xs wrap-anywhere">
              <p className="font-medium">{line}</p>
              <p className="text-muted-foreground">
                {event.actor_label} · <time dateTime={event.created_at}>{formatEventTime(event.created_at)}</time>
              </p>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

export type PatientActionsSlot = { PatientActions?: React.ComponentType<{ patient: PatientRecord }> };

function PatientList({ clientUuid, canWrite, PatientActions }: PatientActionsSlot & { clientUuid: string | null; canWrite: boolean }) {
  const patientsQuery = useQuery({
    queryKey: ["inbox", "patients", clientUuid],
    queryFn: () => patientsApi.listByClient(clientUuid ?? ""),
    enabled: Boolean(clientUuid),
    retry: retryUnlessClientError,
  });
  if (!clientUuid) return null;
  const patients = patientsQuery.data ?? [];
  return (
    <section className={sectionClass} aria-label="Пациенты">
      <h3 className="text-sm font-semibold text-foreground">
        Пациенты{patientsQuery.isSuccess ? <span className="font-normal text-muted-foreground"> · {patients.length}</span> : null}
      </h3>
      {patientsQuery.isPending ? <p role="status" className="text-sm text-muted-foreground">Загрузка пациентов…</p> : null}
      {patientsQuery.isError ? <p role="alert" className="text-sm text-destructive">{apiErrorMessage(patientsQuery.error)}</p> : null}
      {patientsQuery.isSuccess && patients.length === 0 ? (
        <p className="text-sm text-foreground">
          Сначала добавьте пациента в разделе «
          <Link href="/patients" className="font-medium text-foreground underline underline-offset-2">
            Пациенты
          </Link>
          ».
        </p>
      ) : null}
      {patients.length > 0 ? (
        <ul className="space-y-1.5">
          {patients.map((patient) => (
            <li key={patient.uuid} className="flex min-h-10 items-center gap-1 text-muted-foreground">
              <Link href={`/patients/${patient.uuid}`} className="mr-auto flex min-w-0 items-center gap-2 text-sm font-medium text-foreground hover:text-primary">
                <PawPrint className="size-4 shrink-0 text-primary" />
                <span className="truncate">{patient.name}</span>
              </Link>
              {canWrite && PatientActions && <PatientActions patient={patient} />}
              <Button asChild variant="ghost" size="icon" className="size-8">
                <Link href={`/patients/${patient.uuid}?tab=gallery`} aria-label="Галерея пациента" title="Галерея пациента"><Images /></Link>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function ChannelBlock({ role }: { role: string | undefined }) {
  const bot = useInboxBot();
  return (
    <section className="space-y-1.5" aria-label="Канал">
      <h3 className="text-sm font-medium text-muted-foreground">Канал связи</h3>
      <div className="flex items-center gap-2.5">
        <Send className="size-5 text-sky-600" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Telegram</p>
          <BotStatus bot={bot} showConnected />
        </div>
        {canManageBot(role) && (
          <Button asChild variant="ghost" size="icon" className="size-9 text-muted-foreground">
            <Link href="/settings" aria-label="Перейти в настройки" title="Перейти в настройки"><Settings /></Link>
          </Button>
        )}
      </div>
      {role === "viewer" ? (
        <div className="space-y-1 text-xs text-muted-foreground">
          <p>Только просмотр</p>
          <p>В вашей роли отправка сообщений недоступна</p>
        </div>
      ) : null}
    </section>
  );
}

export function ClientContext({ PatientActions }: PatientActionsSlot) {
  const { user } = useAuth();
  const { contactId } = useInbox();
  const role = user?.organization?.org_role;
  const contactQuery = useInboxContact();
  const [creating, setCreating] = React.useState(false);
  if (!contactId) return null;
  if (contactQuery.isPending) {
    return <p role="status" className="p-4 text-sm text-muted-foreground">Загрузка контекста…</p>;
  }
  if (contactQuery.isError || !contactQuery.data) {
    return <p role="alert" className="p-4 text-sm text-destructive">{apiErrorMessage(contactQuery.error)}</p>;
  }
  const contact = contactQuery.data;
  const canWrite = canWriteRole(role);
  if (creating && canWrite) {
    return (
      <div className="p-4">
        <CreateFromContactForm contact={contact} onClose={() => setCreating(false)} />
      </div>
    );
  }
  return (
    <div className="space-y-5 p-4">
      <ContactIdentity contact={contact} canWrite={canWrite} />
      <ClientBinding contact={contact} canWrite={canWrite} onCreate={() => setCreating(true)} />
      <PatientList PatientActions={PatientActions} clientUuid={contact.client_uuid} canWrite={canWriteRole(role)} />
      <LinkHistory contactId={contact.uuid} />
      <ChannelBlock role={role} />
    </div>
  );
}
