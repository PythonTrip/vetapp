import * as React from "react";
import { onStaffSessionReset } from "@/shared/lib/staff-session";

// Unsaved clinical text lives in memory only and is dropped with the staff session.
// One visit has one draft and one save lock, whichever way it was opened. The key is
// `visit:<id>`, or the empty slot that will become it: `appointment:<id>`, `new:<patientId>`.

/** The visit as the server held it when the draft's edits started. */
export type ServerVersion<Form = unknown> = { form: Form; updatedAt: string };

export type EncounterDraft<Form = unknown> = {
  form: Form;
  /** JSON of the form as it was last loaded or sent. */
  persisted: string;
  server: ServerVersion<Form> | null;
  encounterId: string;
  appointmentId: string;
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

/** Three-way merge by form field; null when both sides changed the same field differently. */
export function mergeForms<Form extends object>(base: Form, ours: Form, theirs: Form): Form | null {
  const merged = { ...ours };
  for (const key of Object.keys(theirs) as (keyof Form)[]) {
    const [was, mine, now] = [base, ours, theirs].map((form) => JSON.stringify(form[key]));
    if (mine === was) merged[key] = theirs[key];
    else if (now !== was && now !== mine) return null;
  }
  return merged;
}

export type SaveResult<Form = unknown> = { from: string } & (
  | { encounterId: string; persisted: string; server: ServerVersion<Form> }
  | { error: string; conflict: boolean }
  /** The draft was checked against the server before saving; `merged` when the server had moved on. */
  | { merged: { form: Form; server: ServerVersion<Form> } | null }
);

// A save can outlive its screen, so every mounted screen hears what it found and did.
const saveListeners = new Set<(result: SaveResult) => boolean>();

export function onEncounterSaveSettled<Form>(listener: (result: SaveResult<Form>) => boolean) {
  const stored = listener as (result: SaveResult) => boolean;
  saveListeners.add(stored);
  return () => {
    saveListeners.delete(stored);
  };
}

/** True when a mounted screen is showing the saved context. */
export function settleEncounterSave(result: SaveResult) {
  return [...saveListeners].map((listener) => listener(result)).some(Boolean);
}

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
