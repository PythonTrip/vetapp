import { useRef, useState } from "react";
import type { components } from "@vetdietderm/api-contract";
import { Trash2 } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { destinations } from "./intake-navigation";

type Flow = components["schemas"]["IntakeFlow"];
type IncomingReference =
  | { key: "first"; kind: "first"; field: "first" }
  | { key: string; kind: "target"; field: "target"; source: string }
  | { key: string; kind: "option"; field: string; source: string; index: number; text: string };

function incomingReferences(flow: Flow, removed: string) {
  const references: IncomingReference[] = [];
  if (flow.first === removed) references.push({ key: "first", kind: "first", field: "first" });
  for (const [source, step] of Object.entries(flow.steps)) {
    // Outgoing transitions from the removed step disappear with it, including self-links.
    if (source === removed) continue;
    if (step.action === "choice") {
      (step.options ?? []).forEach((option, index) => {
        if (option.target === removed) {
          references.push({ key: `${source}:option-${index}`, kind: "option", field: `target-${index}`, source, index, text: option.text });
        }
      });
    } else if (step.action !== "handoff" && step.target === removed) {
      references.push({ key: `${source}:target`, kind: "target", field: "target", source });
    }
  }
  return references;
}

function removeStep(flow: Flow, removed: string, references: IncomingReference[], replacements: Record<string, string>): Flow {
  const steps = { ...flow.steps };
  let first = flow.first;
  for (const reference of references) {
    const replacement = replacements[reference.key];
    if (reference.kind === "first") {
      first = replacement;
    } else {
      const step = steps[reference.source];
      steps[reference.source] = reference.kind === "target" ? { ...step, target: replacement } : {
        ...step,
        options: step.options?.map((option, index) => index === reference.index ? { ...option, target: replacement } : option),
      };
    }
  }
  delete steps[removed];
  return { ...flow, first, steps };
}

function traverse(edges: ReadonlyMap<string, string[]>, roots: string[]) {
  const visited = new Set<string>();
  const pending = [...roots];
  for (const key of pending) {
    const next = edges.get(key);
    if (!next || visited.has(key)) continue;
    visited.add(key);
    pending.push(...next);
  }
  return visited;
}

function reachableDeadEnds(flow: Flow) {
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>(Object.keys(flow.steps).map(key => [key, []]));
  const handoffs: string[] = [];
  for (const [key, step] of Object.entries(flow.steps)) {
    if (step.action === "handoff") handoffs.push(key);
    const targets: string[] = [];
    for (const { target } of destinations(step)) {
      if (!target || !incoming.has(target)) continue;
      targets.push(target);
      incoming.get(target)?.push(key);
    }
    outgoing.set(key, targets);
  }
  const reachesHandoff = traverse(incoming, handoffs);
  return new Set([...traverse(outgoing, [flow.first])].filter(key => !reachesHandoff.has(key)));
}

function newlyBlockedStep(before: Flow, after: Flow) {
  const previousDeadEnds = reachableDeadEnds(before);
  return [...reachableDeadEnds(after)].find(key => !previousDeadEnds.has(key));
}

export function IntakeStepRemoval({ flow, selected, stepLabels, onInspect, onRemove }: {
  flow: Flow;
  selected: string;
  stepLabels: ReadonlyMap<string, string>;
  onInspect: (step: string, field: string) => void;
  onRemove: (next: Flow) => void;
}) {
  const [replacements, setReplacements] = useState<Record<string, string>>({});
  const afterClose = useRef<() => void>(undefined);
  const references = incomingReferences(flow, selected);
  const available = Array.from(stepLabels).filter(([key]) => key !== selected);

  if (!references.length) {
    return <Button variant="ghost" size="sm" onClick={() => onRemove(removeStep(flow, selected, [], {}))}><Trash2 />Удалить шаг</Button>;
  }
  const allAssigned = references.every(reference => available.some(([key]) => key === replacements[reference.key]));
  const candidate = allAssigned ? removeStep(flow, selected, references, replacements) : undefined;
  const blockedStep = candidate ? newlyBlockedStep(flow, candidate) : undefined;
  const accepted = blockedStep === undefined ? candidate : undefined;
  return <Dialog onOpenChange={open => { if (open) setReplacements({}); }}>
    <DialogTrigger asChild><Button variant="ghost" size="sm"><Trash2 />Удалить шаг</Button></DialogTrigger>
    <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto p-4 sm:p-6"
      onCloseAutoFocus={event => {
        const action = afterClose.current;
        afterClose.current = undefined;
        if (!action) return;
        event.preventDefault();
        action();
      }}>
      <DialogHeader className="pr-0">
        <DialogTitle className="wrap-anywhere">Удалить шаг «{stepLabels.get(selected)}»</DialogTitle>
        <DialogDescription>
          {available.length ? "Переназначьте все связи с этим шагом перед удалением." : "Сначала добавьте другой шаг, чтобы назначить его первым."}
        </DialogDescription>
      </DialogHeader>
      <ul className="divide-y border-y">
        {references.map(reference => {
          const source = reference.kind === "first" ? selected : reference.source;
          const label = reference.kind === "first" ? "Первый шаг" : reference.kind === "target"
            ? `«${stepLabels.get(source)}» · следующий шаг`
            : `«${stepLabels.get(source)}» · вариант ${reference.index + 1}${reference.text.trim() ? ` «${reference.text}»` : ""}`;
          return <li key={reference.key} className="space-y-2 py-3">
            <label className="block space-y-1 text-sm wrap-anywhere">
              {label}
              <select className="block h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-ring"
                value={replacements[reference.key] ?? ""} disabled={!available.length}
                onChange={e => setReplacements({ ...replacements, [reference.key]: e.target.value })}>
                <option value="">Выберите новый шаг</option>
                {available.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
              </select>
            </label>
            <DialogClose asChild>
              <Button variant="ghost" size="sm" className="h-auto px-0 py-1 text-primary" aria-label={`Открыть настройку · ${label}`}
                onClick={() => { afterClose.current = () => onInspect(source, reference.field); }}>Открыть настройку</Button>
            </DialogClose>
          </li>;
        })}
      </ul>
      {blockedStep && <p role="alert" className="text-sm wrap-anywhere text-destructive">
        Из шага «{stepLabels.get(blockedStep)}» больше нельзя дойти до передачи сотруднику. Выберите другие назначения.
      </p>}
      <DialogFooter>
        <DialogClose asChild><Button variant="outline">Отмена</Button></DialogClose>
        <DialogClose asChild>
          <Button variant="destructive" className="whitespace-normal" disabled={!accepted}
            onClick={() => { if (accepted) afterClose.current = () => onRemove(accepted); }}>Переназначить и удалить</Button>
        </DialogClose>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
