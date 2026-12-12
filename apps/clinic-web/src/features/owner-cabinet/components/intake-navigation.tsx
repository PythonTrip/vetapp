import { useId, useState } from "react";
import type { components } from "@vetdietderm/api-contract";
import { ArrowRight, CircleAlert, GitBranch, List, Network, Plus, Search } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { incomingReferences } from "./intake-references";

type Flow = components["schemas"]["IntakeFlow"];
type Step = components["schemas"]["IntakeStep"];
export const stepTypes = { message: "Сообщение", choice: "Выбор", question: "Вопрос", handoff: "Передача сотруднику" };
const maxSteps = 40;

export function stepTextExcerpt(text: string) {
  const normalized = text.trim().replace(/\s+/g, " ");
  return normalized.length > 40 ? normalized.slice(0, 39) + "…" : normalized;
}

export function intakeStepLabels(steps: Flow["steps"]) {
  const namedSteps = Object.entries(steps).map(([id, step]) => ({
    id, step, name: step.name.trim() || "Шаг без названия",
  }));
  const described = namedSteps.map(({ id, step, name }) => {
    const duplicateName = namedSteps.some(other => other.id !== id && other.name === name);
    if (!duplicateName) return { id, label: name };
    const label = [name, stepTypes[step.action], stepTextExcerpt(step.text)].filter(Boolean).join(" · ");
    return { id, label };
  });
  return new Map(described.map(({ id, label }) => {
    const matching = described.filter(other => other.label === label);
    const position = matching.findIndex(other => other.id === id) + 1;
    return [id, matching.length > 1 ? `${label} (${position})` : label];
  }));
}

export function destinations(step: Step) {
  if (step.action === "handoff") return [];
  if (step.action === "choice") return step.options ?? [];
  return [{ text: "Далее", target: step.target ?? "" }];
}

function issue(step: Step, flow: Flow) {
  if (!step.name.trim() || !step.text.trim()) return "Заполните название и текст";
  if (["choice", "question"].includes(step.action) && !step.label?.trim()) return "Укажите подпись ответа";
  if (step.action === "choice" && !step.options?.length) return "Добавьте варианты ответа";
  const outputs = destinations(step);
  if (outputs.some(o => !o.text.trim() || !flow.steps[o.target ?? ""])) return "Проверьте варианты и переходы";
  if (new Set(outputs.map(o => o.text.trim())).size !== outputs.length) return "Названия вариантов повторяются";
  return "";
}

type Navigation = {
  flow: Flow;
  selected: string;
  openStep: (key: string) => void;
  openDestination: (source: string, target: string, linkId: string) => void;
};
export function ScenarioMap({ flow, selected, openStep, openDestination }: Navigation) {
  const marker = useId();
  const depth = new Map<string, number>();
  const queue = [flow.first];
  depth.set(flow.first, 0);
  for (const id of queue) {
    if (!flow.steps[id]) continue;
    for (const { target } of destinations(flow.steps[id])) {
      if (!target || !flow.steps[target] || depth.has(target)) continue;
      depth.set(target, depth.get(id)! + 1);
      queue.push(target);
    }
  }
  const bottom = new Map<number, number>();
  const nodes = Object.entries(flow.steps).map(([id, step]) => {
    const column = depth.get(id) ?? 0;
    const y = bottom.get(column) ?? 22;
    const height = 60 + destinations(step).length * 28;
    bottom.set(column, y + height + 30);
    return { id, step, x: 22 + column * 238, y, height };
  });
  const byId = new Map(nodes.map(n => [n.id, n]));
  const width = Math.max(240, ...nodes.map(n => n.x + 234));
  const height = Math.max(180, ...bottom.values());
  return <div aria-label="Карта сценария" tabIndex={0} className="min-h-0 flex-1 overflow-auto bg-background">
    <div className="relative" style={{ width, height }}>
      <svg aria-hidden="true" className="absolute inset-0 text-muted-foreground" width={width} height={height}>
        <defs><marker id={marker} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6" fill="currentColor" /></marker></defs>
        {nodes.flatMap(n => destinations(n.step).map((o, i) => {
          const dest = byId.get(o.target ?? ""); if (!dest) return null;
          const x = n.x + 188, y = n.y + 60 + i * 28 + 14, end = dest.y + 27;
          const route = dest.x > x ? `M ${x} ${y} C ${x + 32} ${y}, ${dest.x - 32} ${end}, ${dest.x - 2} ${end}` :
            `M ${x} ${y} h 14 V ${n.y - 10} H ${dest.x - 12} V ${end} H ${dest.x - 2}`;
          return <path key={n.id + i} d={route} fill="none" stroke="currentColor" strokeWidth="1.5" markerEnd={`url(#${marker})`} className={n.id === selected ? "text-primary" : "opacity-60"} />;
        }))}
      </svg>
      {nodes.map(n => <div key={n.id} className={'absolute w-[188px] overflow-hidden rounded-md border bg-card ' + (n.id === selected ? 'border-primary' : 'border-border')} style={{ left: n.x, top: n.y }}>
        <button type="button" aria-pressed={n.id === selected} onClick={() => openStep(n.id)} className="block h-[59px] w-full px-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
          <small className="block text-xs text-muted-foreground">{n.id === flow.first ? 'Начало · ' : ''}{stepTypes[n.step.action]}</small><strong className="block truncate text-sm">{n.step.name || 'Без названия'}</strong></button>
        {destinations(n.step).map((o, i) => {
          const linkId = `intake-map-route-${n.id}-${i}`;
          return <button id={linkId} key={i} type="button" disabled={!flow.steps[o.target ?? ""]}
            onClick={() => openDestination(n.id, o.target!, linkId)}
            title={o.text + ' → ' + (flow.steps[o.target ?? ""]?.name ?? 'Выберите шаг')}
            className="block h-7 w-full truncate border-t px-3 text-left text-xs hover:bg-accent focus-visible:outline-ring">
            {o.text || 'Вариант'} → {flow.steps[o.target ?? ""]?.name ?? 'Выберите шаг'}
          </button>;
        })}
      </div>)}
    </div></div>;
}
export function IntakeNavigation({ flow, selected, openStep, openDestination, openSource, stepLabels, onAdd, map, setMap }: Navigation & {
  stepLabels: ReadonlyMap<string, string>;
  openSource: (source: string, field: string) => void;
  onAdd?: () => void;
  map: boolean;
  setMap: (v: boolean) => void;
}) {
  const [search, setSearch] = useState("");
  const steps = Object.entries(flow.steps);
  const query = search.trim().toLocaleLowerCase();
  const visible = steps.filter(([, s]) => (s.name + " " + s.text).toLocaleLowerCase().includes(query));
  return <>
    <header className="flex items-center justify-between gap-1 border-b px-3 py-2"><h2 className="text-sm font-semibold">Шаги диалога</h2><div className="flex">
      <Button variant={map ? "ghost" : "secondary"} size="icon" title="Список" aria-label="Список" aria-pressed={!map} onClick={() => setMap(false)}><List /></Button>
      <Button variant={map ? "secondary" : "ghost"} size="icon" title="Карта" aria-label="Карта" aria-pressed={map} onClick={() => setMap(true)}><Network /></Button></div></header>
    <>
      <div className="relative m-3"><Search className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground" /><Input aria-label="Поиск шагов" className="pl-9" placeholder="Найти шаг" value={search} onChange={e => setSearch(e.target.value)} /></div>
      <nav aria-label="Шаги" className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 scrollbar-thin">{visible.map(([id, s]) => {
        const excerpt = stepTextExcerpt(s.text);
        const incoming = query ? incomingReferences(flow, id) : [];
        return <div key={id}>
        <button aria-current={id === selected ? "step" : undefined} onClick={() => openStep(id)} className="block w-full rounded-lg border-l-2 border-transparent px-3 py-2.5 text-left aria-[current=step]:border-primary hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-[current=step]:bg-accent aria-[current=step]:text-accent-foreground">
          <span className="block wrap-anywhere text-sm font-medium">{stepLabels.get(id)}</span><span className="text-xs text-muted-foreground">{id === flow.first ? 'Начало · ' : ''}{stepTypes[s.action]}</span>
          {query && excerpt && <span className="block wrap-anywhere text-xs text-muted-foreground">{excerpt}</span>}
          {issue(s, flow) && <span className="flex items-center gap-1 text-xs text-destructive"><CircleAlert className="size-3" />{issue(s, flow)}</span>}</button>
        {query && incoming.length > 0 && <ul aria-label={`Входящие связи · ${stepLabels.get(id)}`} className="ml-4 border-l pl-2">
          {incoming.map(reference => {
            const sourceId = reference.kind === "first" ? id : reference.source;
            const sourceName = reference.kind === "first" ? "Первый шаг" : stepLabels.get(reference.source) ?? reference.source;
            const answer = reference.kind === "target" ? "Далее" : reference.kind === "option" ? reference.text.trim() : "";
            const label = answer ? `${sourceName} · ${answer}` : sourceName;
            return <li key={reference.key} className="flex items-start gap-1.5 px-1 py-1.5 text-xs">
              <GitBranch aria-hidden="true" className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
              <button type="button" aria-label={label} onClick={() => openSource(sourceId, reference.field)}
                className="min-w-0 rounded-sm text-left font-medium wrap-anywhere text-primary underline underline-offset-2 hover:decoration-2 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring">
                {answer ? <>{sourceName}<span className="font-normal text-muted-foreground"> · {answer}</span></> : sourceName}
              </button>
            </li>;
          })}
        </ul>}
        {!query && id === selected && <ul className="ml-4 border-l pl-2">
          {destinations(s).map(({ text, target }, i) => {
            const label = target ? stepLabels.get(target) : undefined;
            const answer = text.trim() || `Вариант ${i + 1}`;
            const linkId = `intake-outline-route-${id}-${i}`;
            return <li key={i} className="flex items-start gap-1.5 px-1 py-1.5 text-xs">
              <GitBranch aria-hidden="true" className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
              <div className="min-w-0 wrap-anywhere">
                <span className="text-muted-foreground">{answer}</span>{" "}
                <ArrowRight aria-hidden="true" className="inline size-3 text-muted-foreground" />{" "}
                {target && label ? (
                  <button id={linkId} type="button" aria-label={`${answer} → ${label}`} onClick={() => openDestination(id, target, linkId)}
                    className="rounded-sm text-left font-medium text-primary underline underline-offset-2 hover:decoration-2 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring">
                    {label}
                  </button>
                ) : <span className="text-muted-foreground">Выберите шаг</span>}
              </div>
            </li>;
          })}
        </ul>}
      </div>;
      })}{!visible.length && <p className="p-2 text-sm text-muted-foreground">Шаги не найдены</p>}</nav></>
    <footer className="flex flex-wrap items-center justify-between gap-1 border-t p-2 text-xs text-muted-foreground">
      {onAdd && <Button variant="outline" className="w-full" disabled={steps.length >= maxSteps} aria-describedby="intake-step-limit" onClick={() => { setSearch(""); onAdd(); }}><Plus />Добавить шаг</Button>}
      <p id="intake-step-limit">{steps.length >= maxSteps ? `Достигнут лимит в ${maxSteps} шагов.` : `Шаги: ${steps.length} из ${maxSteps}`}</p>
    </footer></>;
}
