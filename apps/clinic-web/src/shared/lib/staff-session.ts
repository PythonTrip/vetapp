// Temporary client state belongs to one staff member in one clinic. The session number
// changes with the owner, so that work started earlier can tell it is stale.
let sessionOwner: string | null = null;
let session = 0;
const sessionResetters = new Set<() => void>();
const sessionListeners = new Set<() => void>();

export function bindStaffSession(owner: string | null) {
  if (owner === sessionOwner) return;
  sessionOwner = owner;
  session += 1;
  for (const reset of sessionResetters) reset();
  for (const listener of sessionListeners) listener();
}

export function staffSession(): number {
  return session;
}

export function onStaffSessionReset(reset: () => void) {
  sessionResetters.add(reset);
}

export function subscribeStaffSession(listener: () => void) {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}
