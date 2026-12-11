"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { inboxApi } from "@/features/inbox/api";
import type { CreateClientFormProps } from "@/features/inbox/components/client-context";
import { clientsApi, patientsApi } from "@/features/patients/api";
import { ClientContactFields, PatientFormFields } from "@/features/patients/components/form-fields";
import { clientFormToPayload, emptyClientForm, emptyPatientForm, formToPatientPayload, type ClientFormValues, type PatientFormValues } from "@/features/patients/form";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";

function patientDraftStarted(values: PatientFormValues): boolean {
  const baseline = emptyPatientForm();
  return (Object.keys(baseline) as (keyof PatientFormValues)[]).some((key) => values[key] !== baseline[key]);
}

export function InboxCreateClientForm({ contact, onClose, refreshContact }: CreateClientFormProps) {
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
