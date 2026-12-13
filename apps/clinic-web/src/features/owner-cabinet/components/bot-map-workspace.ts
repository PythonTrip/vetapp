import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";
import type { Editors, MapCommand, Point } from "./bot-map-model";

type Actions = {
  commands: { select: (key: string) => void; add: () => void; connect: (key: string, slot: number, target: string) => void };
  fallback: { connect: (slot: number, target: string) => void };
  scenario: { launch: (entry: string) => void; select: (key: string) => void; add: () => void; connect: (key: string, slot: number, target: string) => void };
};
type Workspace = {
  actions: Readonly<Partial<Actions>>;
  register: <K extends keyof Actions>(key: K, handlers: Actions[K]) => () => void;
  publish: <K extends keyof Editors>(key: K, value: Editors[K]) => void;
  savedCommands: (commands: MapCommand[]) => void;
};
export const MapContext = createContext<Workspace | null>(null);

type Positions = Record<string, Point>;
function readLayout(key: string): Positions {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
    return Object.fromEntries(Object.entries<Point>(saved).filter(([, p]) => Number.isFinite(p?.x) && Number.isFinite(p?.y)));
  } catch { return {}; }
}

// Read from the original layout so swapping names cannot overwrite another block.
export function savedLayout(previous: Positions, commands: MapCommand[]): Positions {
  const next = Object.fromEntries(Object.entries(previous).filter(([id]) => !/^(cmd|typed):/.test(id)));
  for (const { editorKey, name } of commands) {
    for (const prefix of ["cmd:", "typed:"]) {
      const point = previous[prefix + editorKey];
      if (point) next[prefix + name.toLowerCase()] = point;
    }
  }
  return next;
}

export function useMapWorkspace(clinic: string) {
  const storage = "bot-map:v1:" + clinic;
  const [positions, setPositions] = useState(() => readLayout(storage));
  useEffect(() => {
    try { localStorage.setItem(storage, JSON.stringify(positions)); } catch { /* Session-only layout. */ }
  }, [storage, positions]);
  const [editors, setEditors] = useState<Partial<Editors>>({});
  const [bridge] = useState<Workspace>(() => {
    const actions: Partial<Actions> = {};
    return {
      actions,
      register(key, handlers) {
        actions[key] = handlers;
        return () => { delete actions[key]; };
      },
      publish: (key, value) => setEditors(previous => ({ ...previous, [key]: value })),
      savedCommands: commands => setPositions(previous => savedLayout(previous, commands)),
    };
  });
  return { editors, bridge, positions, setPositions };
}

export function useMapEditor<K extends keyof Editors>(key: K, snapshot: Editors[K], actions: () => Actions[K]) {
  const workspace = useContext(MapContext);
  useLayoutEffect(() => { workspace?.publish(key, snapshot); }, [workspace, key, snapshot]);
  useLayoutEffect(() => workspace?.register(key, actions()), [workspace, key, actions]);
  return workspace;
}
