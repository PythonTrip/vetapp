import * as React from "react";
import { onStaffSessionReset } from "@/shared/lib/staff-session";

// Unsaved clinical text lives in memory only and is dropped with the staff session.
export type EncounterDraft<Form = unknown> = {
  form: Form;
  /** JSON of the form as the server last accepted it. */
  persisted: string;
  encounterId: string;
  patientId: string;
  /** Patient and appointment, for the notice about a failed save. */
  label: string;
  saving: boolean;
  conflict: boolean;
  error: string | null;
};

let drafts: Readonly<Record<string, EncounterDraft>> = {};
const listeners = new Set<() => void>();

function publish(next: typeof drafts) {
  drafts = next;
  for (const listener of listeners) listener();
}

export function encounterDraft<Form>(scope: string): EncounterDraft<Form> | undefined {
  return drafts[scope] as EncounterDraft<Form> | undefined;
}

export function putEncounterDraft(scope: string, draft: EncounterDraft) {
  publish({ ...drafts, [scope]: draft });
}

export function removeEncounterDraft(scope: string) {
  if (!(scope in drafts)) return;
  const next = { ...drafts };
  delete next[scope];
  publish(next);
}

export function clearEncounterDrafts() {
  publish({});
}

onStaffSessionReset(clearEncounterDrafts);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const snapshot = () => drafts;

export function useEncounterDrafts() {
  return React.useSyncExternalStore(subscribe, snapshot, snapshot);
}
