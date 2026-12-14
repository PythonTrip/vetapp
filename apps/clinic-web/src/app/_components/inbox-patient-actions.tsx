"use client";

import { InboxCreateClientForm } from "@/app/_components/inbox-create-client-form";
import * as React from "react";
import { CalendarPlus, Stethoscope } from "lucide-react";
import { AppointmentEditor } from "@/features/appointments/components/appointment-editor";
import { ComplaintDraftDialog } from "@/features/inbox/components/complaint-draft-dialog";
import type { PatientRecord } from "@/features/patients/api";
import { Button } from "@/shared/ui/button";
import { InboxWorkspace } from "@/features/inbox/workspace";

export function InboxPatientActions({ patient }: { patient: PatientRecord }) {
  const [action, setAction] = React.useState<"encounter" | "appointment" | null>(null);
  return (
    <>
      <Button type="button" size="icon" variant="ghost" className="size-8" title="Создать приём"
        aria-label={`Создать приём для пациента ${patient.name}`} onClick={() => setAction("encounter")}><Stethoscope /></Button>
      <Button type="button" size="icon" variant="ghost" className="size-8" title="Запланировать визит"
        aria-label={`Запланировать визит для пациента ${patient.name}`} onClick={() => setAction("appointment")}><CalendarPlus /></Button>
      {action === "encounter" && <ComplaintDraftDialog patients={[patient]} taggedPatient={patient.uuid} onClose={() => setAction(null)} />}
      {action === "appointment" && <AppointmentEditor initialPatient={patient.uuid} onClose={() => setAction(null)} />}
    </>
  );
}

export function ClinicInbox() {
  return <InboxWorkspace CreateClientForm={InboxCreateClientForm} PatientActions={InboxPatientActions} BookingEditor={AppointmentEditor} />;
}
