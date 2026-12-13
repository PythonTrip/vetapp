import { BotMap } from "./bot-map";
import { destinations, scenarioNodes, stepTypes } from "./bot-map-model";
export { destinations, stepTypes } from "./bot-map-model";
import { useState } from "react";
import type { components } from "@vetdietderm/api-contract";
import { MessageSquare, ListChecks, MessageCircleQuestion, Headphones, ArrowRight, CircleAlert, GitBranch, List, Network, Plus, Search } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { incomingReferences } from "./intake-references";

type Flow = components["schemas"]["IntakeFlow"];
type Step = components["schemas"]["IntakeStep"];
const icons = { message: MessageSquare, choice: ListChecks, question: MessageCircleQuestion, handoff: Headphones };
const tones = {
  message: "bg-sky-500/12 text-sky-800 dark:text-sky-300",
  choice: "bg-violet-500/12 text-violet-800 dark:text-violet-300",
  question: "bg-amber-500/15 text-amber-900 dark:text-amber-300",
  handoff: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300",
};

export function StepIcon({ action }: { action: Step["action"] }) {
  const Icon = icons[action];
  return <span className={"grid size-8 shrink-0 place-items-center rounded-lg " + tones[action]}>
    <Icon aria-hidden className="size-4" />
  </span>;
}

export const maxSteps = 40;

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
  return <BotMap nodes={scenarioNodes(flow)} first={flow.first} active={"step:" + selected}
    open={node => openStep(node.key)} openDestination={openDestination} />;
}

export function IntakeNavigation({ showMap = true, flow, selected, openStep, openDestination, openSource, stepLabels, onAdd, map, setMap }: Navigation & {
  stepLabels: ReadonlyMap<string, string>;
  openSource: (source: string, field: string) => void;
  onAdd?: () => void;
  showMap?: boolean;
  map: boolean;
  setMap: (v: boolean) => void;
}) {
  const [search, setSearch] = useState("");
  const steps = Object.entries(flow.steps);
  const query = search.trim().toLocaleLowerCase();
  const visible = steps.filter(([, s]) => (s.name + " " + s.text).toLocaleLowerCase().includes(query));
  return <>
    <header className="flex items-center justify-between gap-1 border-b px-3 py-2"><h2 className="text-sm font-semibold">Шаги диалога</h2>{showMap && <div className="flex rounded-lg bg-muted p-0.5 [&_button]:size-8 [&_button[aria-pressed=true]]:bg-card [&_button[aria-pressed=true]]:shadow-sm">
      <Button variant={map ? "ghost" : "secondary"} size="icon" title="Список" aria-label="Список" aria-pressed={!map} onClick={() => setMap(false)}><List /></Button>
      <Button variant={map ? "secondary" : "ghost"} size="icon" title="Карта" aria-label="Карта" aria-pressed={map} onClick={() => setMap(true)}><Network /></Button></div>}</header>
    <>
      <div className="relative m-3"><Search className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground" /><Input aria-label="Поиск шагов" className="pl-9" placeholder="Найти шаг" value={search} onChange={e => setSearch(e.target.value)} /></div>
      <nav aria-label="Шаги" className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 scrollbar-thin">{visible.map(([id, s]) => {
        const excerpt = stepTextExcerpt(s.text);
        const incoming = query ? incomingReferences(flow, id) : [];
        return <div key={id}>
        <button aria-current={id === selected ? "step" : undefined} onClick={() => openStep(id)} className="flex w-full items-start gap-2.5 rounded-lg border border-transparent px-2 py-2.5 text-left transition-colors aria-[current=step]:border-primary/25 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-[current=step]:bg-primary/10 aria-[current=step]:text-accent-foreground">
          <StepIcon action={s.action} /><span className="min-w-0 leading-4"><span className="block wrap-anywhere text-sm font-medium">{stepLabels.get(id)}</span><span className="text-xs text-muted-foreground">{id === flow.first ? 'Начало · ' : ''}{stepTypes[s.action]}</span>
          {query && excerpt && <span className="block wrap-anywhere text-xs text-muted-foreground">{excerpt}</span>}
          {issue(s, flow) && <span className="flex items-center gap-1 text-xs text-destructive"><CircleAlert className="size-3" />{issue(s, flow)}</span>}</span></button>
        {query && incoming.length > 0 && <ul aria-label={`Входящие связи · ${stepLabels.get(id)}`} className="mb-2 ml-6 border-l pl-2">
          {incoming.map(reference => {
            const sourceId = reference.kind === "first" ? id : reference.source;
            const sourceName = reference.kind === "first" ? "Первый шаг" : stepLabels.get(reference.source) ?? reference.source;
            const answer = reference.kind === "target" ? "Далее" : reference.kind === "option" ? reference.text.trim() : "";
            const label = answer ? `${sourceName} · ${answer}` : sourceName;
            return <li key={reference.key} className="flex items-start gap-1.5 px-1 py-1.5 text-xs">
              <GitBranch aria-hidden="true" className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
              <button type="button" aria-label={label} onClick={() => openSource(sourceId, reference.field)}
                className="min-w-0 rounded-sm text-left font-medium wrap-anywhere text-primary hover:underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring">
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
      {onAdd && <Button variant="outline" className="w-full border-primary/30 text-primary" disabled={steps.length >= maxSteps} aria-describedby="intake-step-limit" onClick={() => { setSearch(""); onAdd(); }}><Plus />Добавить шаг</Button>}
      <p id="intake-step-limit" className="mx-auto py-1 tabular-nums">{steps.length >= maxSteps ? `Достигнут лимит в ${maxSteps} шагов.` : `Шаги: ${steps.length} из ${maxSteps}`}</p>
    </footer></>;
}
