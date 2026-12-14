"use client";

import { useCallback } from "react";
import { PatientsWorkspace as PatientWorkspace } from "@/features/patients/components/patients-workspace";
import type { RenderPatientTab } from "@/features/patients/components/patient-detail";
import { RegistrationQueue } from "@/features/owner-cabinet/components/registration-queue";
import { VisitRequestQueue } from "@/features/owner-cabinet/components/visit-request-queue";
import { EncounterPanel, ClinicalOverview } from "@/features/encounters/components/encounter-panel";
import { DermatologyGallery } from "./dermatology-gallery";
import { PatientNutrition } from "@/features/nutrition/components/patient-nutrition";

export function PatientsWorkspace({ initialAttachmentId, ...props }: {
  initialPatientId?: string;
  initialTab?: string;
  initialAttachmentId?: string;
}) {
  const renderTab = useCallback<RenderPatientTab>((tab, patient) => {
    switch (tab) {
      case "card": return <ClinicalOverview patient={patient} />;
      case "encounters": return <EncounterPanel patient={patient} />;
      case "gallery": return <DermatologyGallery
        patientId={patient.uuid}
        clientId={patient.client.uuid}
        targetAttachmentId={patient.uuid === props.initialPatientId ? initialAttachmentId : undefined}
      />;
      case "nutrition": return <PatientNutrition patient={patient} />;
    }
  }, [initialAttachmentId, props.initialPatientId]);
  return <PatientWorkspace {...props} renderTab={renderTab} queue={<><RegistrationQueue /><VisitRequestQueue /></>} />;
}
