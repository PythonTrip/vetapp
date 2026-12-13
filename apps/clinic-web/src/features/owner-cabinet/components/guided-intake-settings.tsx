"use client";

import { useMapEditor } from "./bot-map-workspace";
import { useMemo, useLayoutEffect, useRef, useState } from "react";
import { replaceEqualDeep, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@vetdietderm/api-contract";
import { useAuth } from "@/features/authentication/auth-provider";
import { ApiError, apiRequest } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { ArrowLeft, ChevronDown, Flag, Pencil, Plus, Send, PanelLeft, PanelRight, Redo2, Trash2, Undo2 } from "lucide-react";
import { Textarea } from "@/shared/ui/textarea";
import { destinations, IntakeNavigation, intakeStepLabels, maxSteps, ScenarioMap, StepIcon } from "./intake-navigation";
import { Input } from "@/shared/ui/input";
import { IntakePreview } from "./intake-preview";
import { diffIntakeRevision, listIntakeDifferences, applyIntakeEdits, type IntakeCopy, type RevisionConflict } from "./intake-revision-diff";
import { IntakeStepRemoval } from "./intake-step-removal";

type Schema = components["schemas"];
type Flow = Schema["IntakeFlow"];
type Step = Schema["IntakeStep"];
type HistoryEntry = { flow: Flow; selected: string };
const historyLimit = 100;

function isTextControl(target: EventTarget | null) {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
}

function flowsDiffer(left: Flow, right: Flow) {
  return replaceEqualDeep(left, right) !== left;
}

function remember(items: HistoryEntry[], entry: HistoryEntry) {
  return [...items, entry].slice(-historyLimit);
}
const intakeBaselines = new Map<string, { flow: Flow; revision: number }>();

export function clearIntakeRevisionBaseline(clinic: string) {
  intakeBaselines.delete(clinic);
}

function revisionConflictCode(error: unknown) {
  if (!(error instanceof ApiError) || error.status !== 409) return;
  const detail = error.details;
  if (!detail || typeof detail !== "object" || !("code" in detail)) return;
  return detail.code === "stale_revision" || detail.code === "occupied_entry" ? detail.code : undefined;
}
type ComparisonSession = {
  kind: "merge";
  comparedRevision: number;
  baseline: Flow;
  local: Flow;
  server: Flow;
  resolved?: Flow;
  conflicts: RevisionConflict[];
  choices: Record<string, "local" | "server">;
} | {
  kind: "manual";
  comparedRevision: number;
  server: Flow | null;
};
type FieldError = { step?: string; field: string; message: string };
type ReturnHop = { source: string; linkId: string; fromMap: boolean; editorScroll: number };
const panels = [
  { id: "steps", label: "Шаги", controls: "intake-structure" },
  { id: "edit", label: "Редактор", controls: "intake-editor" },
  { id: "test", label: "Проверка", controls: "intake-preview" },
] as const;
const maxOptions = 12;
const path = "/clinic-bot/intake";
const actions = { message: "Показать сообщение", choice: "Предложить выбор", question: "Задать вопрос", handoff: "Передать сотруднику" };
const actionHints = {
  message: "Бот отправит текст и сразу перейдёт к следующему шагу.",
  choice: "Клиент выберет одну из кнопок. Для каждой укажите, что произойдёт дальше.",
  question: "Бот дождётся сообщения клиента и добавит ответ к обращению.",
  handoff: "Бот отправит заключительное сообщение и передаст обращение сотруднику.",
};
const selectClass = "block h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-ring aria-invalid:border-destructive";

function StepSelect({ labels, value, onSelect, ...attributes }: {
  id: string;
  labels: ReadonlyMap<string, string>;
  value?: string;
  onSelect: (key: string) => void;
}) {
  return (
    <select className={selectClass} value={value ?? ""} {...attributes} onChange={event => onSelect(event.target.value)}>
      <option value="">Выберите шаг</option>
      {Array.from(labels, ([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
  );
}

export function GuidedIntakeSettings() {
  const { user } = useAuth();
  const org = user?.organization;
  if (!org?.org_id) return null;
  return <ScenarioSettings key={org.org_id} clinic={org.org_id} editable={["owner", "admin"].includes(org.org_role)} />;
}

function ScenarioSettings({ clinic, editable }: { clinic: string; editable: boolean }) {
  const client = useQueryClient();
  const queryKey = ["guided-intake", clinic];
  const query = useQuery({ queryKey, queryFn: () => apiRequest<Schema["IntakeRead"]>(path) });
  const [local, setLocal] = useState<{ flow: Flow; revision: number }>();
  const [selected, select] = useState("");
  const [panel, setPanel] = useState<(typeof panels)[number]["id"]>("edit");
  const [previewOpen, showPreview] = useState(true);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const editorPanel = useRef<HTMLDivElement>(null);
  const editorScroll = useRef(0);
  const publishOnClose = useRef(false);
  const reloadOnClose = useRef(false);
  const [launchOpen, setLaunchOpen] = useState(false);
  const [map, setMap] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(true);
  const [past, setPast] = useState<HistoryEntry[]>([]);
  const [future, setFuture] = useState<HistoryEntry[]>([]);
  const committed = useRef<HistoryEntry | null>(null);
  const [textFocused, setTextFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [fieldError, setFieldError] = useState<FieldError>();
  const [occupiedEntry, setOccupiedEntry] = useState<string>();
  const [comparison, setComparison] = useState<ComparisonSession>();
  const [reloadNeeded, setReloadNeeded] = useState(false);
  const [returnHop, setReturnHop] = useState<ReturnHop>();
  const data = query.data;
  const draft = local?.flow ?? data?.draft;
  const stepLabels = intakeStepLabels(draft?.steps ?? {});
  const entry = data?.entry_details[draft?.entry ?? ""];
  const entryOccupied = !!entry?.conflict || (occupiedEntry !== undefined && occupiedEntry === draft?.entry);
  const selectedKey = draft?.steps[selected] ? selected
    : draft?.steps[draft.first] ? draft.first : Object.keys(draft?.steps ?? {})[0] ?? "";
  const step = draft?.steps[selectedKey];
  const options = step?.options ?? [];
  useLayoutEffect(() => {
    if (local || !draft || !data) return;
    const base = committed.current;
    if (!base || flowsDiffer(base.flow, draft)) committed.current = { flow: structuredClone(draft), selected: selectedKey };
    else if (base.selected !== selectedKey) committed.current = { flow: base.flow, selected: selectedKey };
    const stored = intakeBaselines.get(clinic);
    if (!stored || stored.revision !== data.revision || flowsDiffer(stored.flow, draft)) {
      intakeBaselines.set(clinic, { flow: structuredClone(draft), revision: data.revision });
    }
  }, [clinic, data, draft, local, selectedKey]);
  const unresolved = comparison?.kind === "merge" && comparison.conflicts.some(conflict => !comparison.choices[conflict.id]);
  const chosenDeletion = comparison?.kind === "merge" && comparison.conflicts.some(conflict => {
    const choice = comparison.choices[conflict.id];
    return conflict.kind === "step" && choice && !conflict[choice];
  });
  const incompleteLinks = !!chosenDeletion && !unresolved && !!draft && (!draft.steps[draft.first]
    || Object.values(draft.steps).some(step => destinations(step).some(link => !draft.steps[link.target ?? ""])));
  function flushPendingText() {
    if (!draft) return;
    const base = committed.current;
    if (!base) {
      committed.current = { flow: structuredClone(draft), selected: selectedKey };
      return;
    }
    if (flowsDiffer(base.flow, draft)) {
      setPast(items => remember(items, { flow: structuredClone(base.flow), selected: base.selected }));
      setFuture([]);
      committed.current = { flow: structuredClone(draft), selected: selectedKey };
      return;
    }
    if (base.selected !== selectedKey) committed.current = { flow: base.flow, selected: selectedKey };
  }
  function commit(flow: Flow, nextSelected?: string) {
    if (draft) flushPendingText();
    const selectedAfter = nextSelected ?? selectedKey;
    if (draft) {
      setPast(items => remember(items, { flow: structuredClone(draft), selected: selectedKey }));
      setFuture([]);
    }
    committed.current = { flow: structuredClone(flow), selected: selectedAfter };
    setLocal({ flow, revision: local?.revision ?? data!.revision });
    setNotice("");
    setFieldError(undefined);
    if (nextSelected !== undefined) select(nextSelected);
  }
  function editText(flow: Flow) {
    const base = committed.current;
    if (base && draft && !flowsDiffer(base.flow, draft) && base.selected !== selectedKey) {
      committed.current = { flow: base.flow, selected: selectedKey };
    }
    setLocal({ flow, revision: local?.revision ?? data!.revision });
    setNotice("");
    setFieldError(undefined);
  }
  function withStep(patch: Partial<Step>) {
    if (!draft || !step) return;
    return { ...draft, steps: { ...draft.steps, [selectedKey]: { ...step, ...patch } } };
  }
  function focusEditor(stepKey: string, field = "heading") {
    select(stepKey);
    if (field === "first" || field === "entry") setLaunchOpen(true);
    setMap(false);
    setPanel("edit");
    requestAnimationFrame(() => {
      if (field === "heading" && editorPanel.current) editorPanel.current.scrollTop = 0;
      const fieldElement = document.getElementById("intake-" + field);
      const available = fieldElement && !fieldElement.matches(":disabled");
      (available ? fieldElement : document.getElementById("intake-heading"))?.focus();
    });
  }
  function report(error: unknown) {
    const message = apiErrorMessage(error);
    const detail = error instanceof ApiError ? error.details : undefined;
    if (revisionConflictCode(error) === "occupied_entry") {
      setOccupiedEntry(draft?.entry);
      setFieldError({ field: "entry", message });
      setNotice("");
      focusEditor(selectedKey, "entry");
      return;
    }
    if (detail && typeof detail === "object" && "field" in detail && typeof detail.field === "string") {
      const stepKey = "step" in detail && typeof detail.step === "string" && detail.step ? detail.step : undefined;
      setFieldError({ step: stepKey, field: detail.field, message });
      setNotice("");
      focusEditor(stepKey ?? selectedKey, detail.field);
      return;
    }
    setFieldError(undefined);
    setNotice(message);
  }
  function applyResolved(flow: Flow) {
    setPast([]);
    setFuture([]);
    const selectedAfter = flow.steps[selectedKey] ? selectedKey : flow.steps[flow.first] ? flow.first : Object.keys(flow.steps)[0] ?? "";
    committed.current = { flow: structuredClone(flow), selected: selectedAfter };
    setLocal({ flow, revision: local?.revision ?? data!.revision });
    setFieldError(undefined);
    if (!flow.steps[selected]) select(selectedAfter);
  }
  function beginComparison(latest: Schema["IntakeRead"]) {
    if (!draft) return;
    const stored = intakeBaselines.get(clinic);
    const previous = comparison?.kind === "merge" ? comparison : undefined;
    const baseline = previous?.baseline ?? stored?.flow;
    if (!baseline || !latest.draft) {
      setComparison({ kind: "manual", comparedRevision: latest.revision, server: latest.draft ? structuredClone(latest.draft) : null });
      return;
    }
    const current = previous?.resolved
      ? applyIntakeEdits(previous.resolved, draft, previous.local)
      : previous?.local ?? structuredClone(draft);
    const server = structuredClone(latest.draft);
    const plan = diffIntakeRevision(baseline, current, server);
    const resolved = plan.merged({}) ?? undefined;
    setComparison({
      kind: "merge", comparedRevision: latest.revision, baseline, local: current, server, resolved,
      conflicts: plan.conflicts, choices: {},
    });
    if (resolved && (previous || flowsDiffer(baseline, server) || flowsDiffer(draft, resolved))) applyResolved(resolved);
  }
  function chooseConflict(id: string, side: "local" | "server") {
    if (busy || !draft || comparison?.kind !== "merge" || comparison.choices[id] === side) return;
    const choices = { ...comparison.choices, [id]: side };
    const merged = diffIntakeRevision(comparison.baseline, comparison.local, comparison.server).merged(choices);
    setComparison({ ...comparison, choices, resolved: merged ?? undefined });
    if (!merged) return;
    applyResolved(comparison.resolved ? applyIntakeEdits(comparison.resolved, draft, merged, true) : merged);
    setNotice("Итог показан в редакторе. Сохраните черновик или опубликуйте отдельно.");
  }
  function copyServerField(copy: IntakeCopy) {
    if (busy || !draft || copy.blocked) return;
    commit(copy.applyServer(draft));
    setNotice("Поле скопировано в черновик. Остальные поля не изменены.");
  }
  async function adoptServerDraft(saved: Schema["IntakeRead"]) {
    await client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, saved);
    void client.invalidateQueries({ queryKey: ["clinic-bot-commands", clinic] });
    setLocal(undefined);
    setPast([]);
    setFuture([]);
    committed.current = saved.draft
      ? { flow: structuredClone(saved.draft), selected: saved.draft.steps[saved.draft.first] ? saved.draft.first : Object.keys(saved.draft.steps)[0] ?? "" }
      : null;
    if (saved.draft) intakeBaselines.set(clinic, { flow: structuredClone(saved.draft), revision: saved.revision });
    else intakeBaselines.delete(clinic);
    setComparison(undefined);
    setReloadNeeded(false);
    setFieldError(undefined);
    setOccupiedEntry(undefined);
  }
  async function reloadDraft() {
    if (busy) return;
    setBusy(true);
    try {
      const latest = await apiRequest<Schema["IntakeRead"]>(path);
      await adoptServerDraft(latest);
      setReturnHop(undefined);
      setNotice("Сохранённый сценарий загружен.");
      if (latest.draft) focusEditor(latest.draft.first);
    } catch (error) { setNotice(apiErrorMessage(error)); }
    finally { setBusy(false); }
  }
  async function save(publish: boolean) {
    if (!editable || busy || !draft || !data) return;
    if (unresolved) {
      setNotice("Выберите результат каждой конфликтной правки. Черновик не сохраняется, пока выбор не сделан.");
      return;
    }
    if (incompleteLinks) return;
    setBusy(true);
    try {
      let revision = local?.revision ?? data.revision;
      if (comparison) {
        const latest = await apiRequest<Schema["IntakeRead"]>(path);
        if (latest.revision !== comparison.comparedRevision) {
          beginComparison(latest);
          setNotice("На сервере более новая ревизия. Сравнение обновлено, запись не выполнена.");
          return;
        }
        revision = latest.revision;
      }
      const saved = await apiRequest<Schema["IntakeRead"]>(path + (publish ? "/publish" : ""), {
        method: publish ? "POST" : "PUT", body: { draft, revision },
      });
      await adoptServerDraft(saved);
      setNotice(publish ? "Сценарий опубликован." : "Черновик сохранён.");
    } catch (error) {
      if (revisionConflictCode(error) === "stale_revision") {
        setReloadNeeded(true);
        try {
          beginComparison(await apiRequest<Schema["IntakeRead"]>(path));
          setNotice("Черновик изменён в другой вкладке. Сравните правки, затем сохраните или опубликуйте отдельно.");
        } catch (loadError) { setNotice(apiErrorMessage(loadError)); }
      } else report(error);
    }
    finally { setBusy(false); }
  }
  function hasFieldError(field: string) {
    return fieldError?.field === field && (!fieldError.step || fieldError.step === selectedKey);
  }
  function fieldAttributes(field: string, description?: string) {
    const invalid = hasFieldError(field);
    return {
      "aria-invalid": invalid || undefined,
      "aria-describedby": invalid ? [description, `intake-${field}-error`].filter(Boolean).join(" ") : description,
    };
  }
  function fieldMessage(field: string) {
    return hasFieldError(field) && <span id={`intake-${field}-error`} className="block text-xs text-destructive">{fieldError?.message}</span>;
  }
  function targetProps(field: string) {
    return { id: "intake-" + field, labels: stepLabels, ...fieldAttributes(field) };
  }
  function openStep(key: string) {
    setReturnHop(undefined);
    focusEditor(key);
  }
  function rememberEditorScroll() {
    const editor = editorPanel.current;
    if (editor?.getClientRects().length && !map) editorScroll.current = editor.scrollTop;
  }
  function restoreEditorScroll() {
    const editor = editorPanel.current;
    if (editor) editor.scrollTop = editorScroll.current;
  }
  function switchPanel(next: typeof panel) {
    rememberEditorScroll();
    setPanel(next);
    if (next === "edit") requestAnimationFrame(restoreEditorScroll);
  }
  function openDestination(source: string, destination: string, linkId: string, fromMap = false) {
    rememberEditorScroll();
    setReturnHop({ source, linkId, fromMap, editorScroll: editorScroll.current });
    focusEditor(destination);
  }
  function returnToSource() {
    if (!returnHop) return;
    const { source, linkId, fromMap, editorScroll: originalScroll } = returnHop;
    setReturnHop(undefined);
    select(source);
    setMap(fromMap);
    setPanel(fromMap ? "edit" : "steps");
    if (!fromMap) setOutlineOpen(true);
    editorScroll.current = originalScroll;
    requestAnimationFrame(() => {
      const link = document.getElementById(linkId);
      if (link?.getClientRects().length && !link.matches(":disabled")) {
        link.focus();
        if (!fromMap) restoreEditorScroll();
      } else {
        focusEditor(source);
        requestAnimationFrame(restoreEditorScroll);
      }
    });
  }
  function addStep(link?: "target" | number) {
    if (!draft || stepLabels.size >= maxSteps) return;
    const key = "s" + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
    const next = link === undefined ? draft : withStep(link === "target"
      ? { target: key }
      : { options: options.map((option, i) => i === link ? { ...option, target: key } : option) });
    if (!next) return;
    // Inserting between two steps must keep the rest of the route reachable.
    const target = link === undefined ? "" : link === "target" ? step?.target : options[link]?.target;
    const newStep: Step = { name: "Новый шаг", action: "message", text: "", label: "", target: target ?? "", options: [] };
    commit({ ...next, steps: { ...next.steps, [key]: newStep } }, key);
    openStep(key);
  }

  function createDestination(link: "target" | number) {
    if (!editable) return null;
    const title = link === "target" ? "Создать следующий шаг" : "Создать шаг для варианта " + (link + 1);
    return <Button variant="outline" size="icon" className="size-10" aria-label={title}
      title={stepLabels.size >= maxSteps ? "Достигнут лимит шагов" : title}
      disabled={stepLabels.size >= maxSteps} onClick={() => addStep(link)}><Plus /></Button>;
  }

  function history(redo: boolean) {
    if (busy || unresolved || !draft || !data || isTextControl(document.activeElement)) return;
    const previous = (redo ? future : past).at(-1);
    if (!previous) return;
    const current = { flow: structuredClone(draft), selected: selectedKey };
    if (redo) {
      setFuture(items => items.slice(0, -1));
      setPast(items => remember(items, current));
    } else {
      setPast(items => items.slice(0, -1));
      setFuture(items => remember(items, current));
    }
    const restored = { flow: structuredClone(previous.flow), selected: previous.selected };
    committed.current = restored;
    setNotice("");
    setFieldError(undefined);
    select(restored.selected);
    setLocal({ flow: restored.flow, revision: local?.revision ?? data.revision });
  }
  const isDirty = !!local && replaceEqualDeep(data?.draft, local.flow) !== data?.draft;
  const writable = editable && !busy && !unresolved && !!draft;
  const entryLabel = entryOccupied ? undefined : entry?.label;
  const snapshot = useMemo(() => ({ flow: draft, selected: selectedKey, dirty: isDirty, writable, editable, entry: entryLabel, entries: data?.entry_details,
      published: !isDirty && data?.published != null && data.published === data.revision, error: query.isError }), [draft, selectedKey, isDirty, writable, editable, entryLabel, query.isError, data]);
  const bridge = useMapEditor("scenario", snapshot, () => ({
    launch(entryKey) {
      if (!draft || !writable || !data?.entry_details[entryKey] || data.entry_details[entryKey].conflict) return;
      setOccupiedEntry(undefined);
      commit({ ...draft, entry: entryKey }, draft.first);
      focusEditor(draft.first, "entry");
    },
    select: openStep,
    add: () => addStep(),
    connect(key, slot, target) {
      const source = draft?.steps[key];
      if (!writable || !source || !draft?.steps[target] || source.action === "handoff") return;
      const patch = source.action === "choice"
        ? { options: source.options?.map((option, i) => i === slot ? { ...option, target } : option) }
        : { target };
      commit({ ...draft, steps: { ...draft.steps, [key]: { ...source, ...patch } } }, key);
      openStep(key);
    },
  }));
  const scrollPanel = "min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain scrollbar-thin";
  return <section data-bot-workspace className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
    onFocusCapture={event => { if (isTextControl(event.target)) setTextFocused(true); }}
    onBlurCapture={event => {
      if (!isTextControl(event.target)) return;
      if (!isTextControl(event.relatedTarget)) setTextFocused(false);
      flushPendingText();
    }}>
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-card px-3 py-2 @3xl:px-5 @3xl:py-2.5">
      <div><h1 className="sr-only text-base font-semibold @xl:not-sr-only">Сценарий обращения</h1>{data && <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className={isDirty ? "size-2 rounded-full bg-amber-500" : "size-2 rounded-full bg-primary"} />
        {isDirty ? "Есть несохранённые изменения"
          : !draft ? "Черновик ещё не создан"
          : data.published === data.revision ? "Опубликован" : "Черновик · " + data.revision}
        {" · "}{data.published == null ? "Рабочей версии пока нет" : "Рабочая версия " + data.published}
      </p>}</div>
      {draft && <div className="flex w-full flex-wrap items-center justify-between gap-1 @3xl:w-auto @3xl:justify-start">
        <Button className="hidden @[68rem]:inline-flex" variant="ghost" size="icon" title="Структура" aria-label="Структура" aria-expanded={outlineOpen} aria-controls="intake-structure" onClick={() => setOutlineOpen(!outlineOpen)}><PanelLeft /></Button>
        <Button className="hidden @[68rem]:inline-flex" variant="ghost" size="icon" title="Пробный диалог" aria-label="Пробный диалог" aria-expanded={previewOpen} aria-controls="intake-preview" onClick={() => { showPreview(!previewOpen); if (!previewOpen) requestAnimationFrame(() => previewHeading.current?.focus()); }}><PanelRight /></Button>
        {editable && <><Button variant="ghost" size="icon" aria-label="Отменить изменение" title="Отменить изменение" disabled={busy || unresolved || textFocused || !past.length} onClick={() => history(false)}><Undo2 /></Button>
          <Button variant="ghost" size="icon" aria-label="Повторить изменение" title="Повторить изменение" disabled={busy || unresolved || textFocused || !future.length} onClick={() => history(true)}><Redo2 /></Button></>}
        {editable && <>
          <Button size="sm" className="px-2 @sm:px-3" variant="outline" disabled={busy || incompleteLinks} onClick={() => void save(false)} aria-label="Сохранить черновик"><span className="@md:hidden">Сохранить</span><span className="hidden @md:inline">Сохранить черновик</span></Button>
          <Dialog>
            <DialogTrigger asChild><Button size="sm" disabled={busy || entryOccupied || incompleteLinks}><Send className="hidden @xl:block" />Опубликовать</Button></DialogTrigger>
            <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto p-4 sm:p-6"
              onCloseAutoFocus={() => {
                if (!publishOnClose.current) return;
                publishOnClose.current = false;
                // Finish closing the dialog before a server validation error can focus the editor.
                void save(true);
              }}>
              <DialogHeader className="pr-0">
                <DialogTitle>Публикация сценария</DialogTitle>
                <DialogDescription>
                  Клиенты увидят новый сценарий при следующем обращении. Уже начатые диалоги продолжатся по прежнему сценарию.
                </DialogDescription>
              </DialogHeader>
              <dl className="space-y-3 border-y py-3 text-sm">
                <div>
                  <dt className="text-muted-foreground">Вход в сценарий</dt>
                  <dd className="wrap-anywhere font-medium">{entry?.label ?? "Выберите доступную команду или кнопку в редакторе."}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Заменяемый ответ</dt>
                  <dd className="whitespace-pre-wrap wrap-anywhere">{entry ? entry.replaces || "У этого входа нет ответа." : "Появится после выбора входа."}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Текущая рабочая версия</dt>
                  <dd>{data?.published == null ? "Первичная публикация. Рабочей версии пока нет." : `Ревизия ${data.published}`}</dd>
                </div>
              </dl>
              <DialogFooter>
                <DialogClose asChild><Button variant="outline">Отмена</Button></DialogClose>
                <DialogClose asChild>
                  <Button className="whitespace-normal" disabled={!entry || entryOccupied}
                    onClick={() => { publishOnClose.current = true; }}>Подтвердить публикацию</Button>
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>}</div>}
    </header>
    {draft && <div role="group" aria-label="Области сценария" className="grid shrink-0 grid-cols-3 gap-1 border-b bg-muted/60 px-2 py-1 [&_button[aria-pressed=true]]:bg-card [&_button[aria-pressed=true]]:shadow-sm @3xl:grid-cols-2 @[68rem]:hidden">
      {panels.map(({ id, label, controls }) => <Button key={id} className={id === "steps" ? "@3xl:hidden" : ""}
        variant={panel === id ? "secondary" : "ghost"} size="sm"
        aria-pressed={panel === id} aria-controls={controls} onClick={() => switchPanel(id)}>{label}</Button>)}
    </div>}
    {returnHop && <div className="shrink-0 border-b bg-card px-3 py-1">
      <Button variant="ghost" size="sm" className="h-auto max-w-full whitespace-normal wrap-anywhere text-left"
        onClick={returnToSource}><ArrowLeft />К исходному шагу «{stepLabels.get(returnHop.source)}»</Button>
    </div>}
    {query.isPending && <p className="p-4" role="status">Загрузка сценария…</p>}
    {query.isError && <div className="p-4" role="alert">Не удалось загрузить сценарий. <Button variant="outline" onClick={() => void query.refetch()}>Повторить</Button></div>}
    {data && !draft && <div className="mx-auto my-auto w-full max-w-lg space-y-5 overflow-y-auto p-6">
      <h2 className="text-xl font-semibold">Как бот примет обращение</h2>
      <p className="text-sm text-muted-foreground">{editable ? "Начните с готовых вопросов. Измените текст, пройдите диалог как клиент и опубликуйте, когда всё будет готово." : "Создать сценарий может администратор или владелец клиники."}</p>
      <ol className="divide-y border-y">{Object.entries(data.template.steps).map(([key, item]) => <li key={key} className="flex items-center gap-3 py-3"><StepIcon action={item.action} /><div className="text-sm"><strong>{item.name}</strong><p className="text-muted-foreground">{item.text}</p></div></li>)}</ol>
      {editable && <Button onClick={() => {
        if (!intakeBaselines.has(clinic)) intakeBaselines.set(clinic, { flow: structuredClone(data.template), revision: data.revision });
        commit(data.template); openStep(data.template.first);
      }}>Создать черновик из шаблона</Button>}</div>}
    {draft && data && <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside id="intake-structure" aria-label="Структура сценария" className={(panel === "steps" ? "flex " : "hidden ") + (outlineOpen ? "@[68rem]:flex " : "@[68rem]:hidden ") + "min-h-0 w-full flex-col border-r bg-card @3xl:flex @3xl:w-60 @[76rem]:w-68"}>
        <IntakeNavigation showMap={!bridge} map={map} setMap={v => { setMap(v); setPanel("edit") }} flow={draft} selected={selectedKey} openStep={openStep} openDestination={openDestination} openSource={focusEditor} stepLabels={stepLabels} onAdd={editable && !busy && !unresolved ? () => addStep() : undefined} />
      </aside>
      <div ref={editorPanel} id="intake-editor" className={(panel === "edit" ? "block " : "hidden ") + (panel === "steps" ? "@3xl:block " : "") + scrollPanel + " @container/form bg-card @[68rem]:block"}>
        {map ? <div className="flex h-full flex-col"><header className="flex items-center justify-between border-b bg-card px-4 py-2"><h2 className="text-sm font-semibold">Карта сценария</h2><Button variant="ghost" size="sm" onClick={() => setMap(false)}>К редактору</Button></header><ScenarioMap flow={draft} selected={selectedKey} openStep={openStep}
          openDestination={(source, target, linkId) => openDestination(source, target, linkId, true)} /></div> :
          <div className="mx-auto max-w-3xl space-y-5 p-4 text-sm [&_label]:block [&_label]:space-y-1.5 [&_label]:font-medium @lg/form:p-6">
            <details className="group/entry rounded-lg bg-muted/60 px-3"
              open={launchOpen || !entry || entryOccupied || hasFieldError("entry") || hasFieldError("first")}
              onToggle={event => setLaunchOpen(event.currentTarget.open)}>
              <summary className="flex cursor-pointer list-none items-center gap-2 py-3 text-xs font-semibold wrap-anywhere focus-visible:outline-ring">
                <Flag className="size-4 shrink-0 text-primary" />Начало диалога
                <span className="min-w-0 flex-1 font-normal text-muted-foreground">{entry?.label || "Выберите команду"} → {stepLabels.get(draft.first)}</span>
                <ChevronDown className="size-4 shrink-0 transition-transform group-open/entry:rotate-180" />
              </summary>
              <fieldset disabled={!editable || busy || unresolved} className="grid min-w-0 gap-3 border-t py-4 @lg/form:grid-cols-2">
                <div>
                  <label>Вход в сценарий<select id="intake-entry" className={selectClass} value={draft.entry || ""} {...fieldAttributes("entry")}
                    onChange={e => { setOccupiedEntry(undefined); commit({ ...draft, entry: e.target.value }); }}><option value="">Выберите команду или кнопку</option>
                    {Object.entries(data.entry_details).map(([key, info]) => <option key={key} value={key}>{info.label}</option>)}</select></label>
                  {fieldMessage("entry")}
                </div>
                <div><label>Первый шаг<StepSelect {...targetProps("first")} value={draft.first} onSelect={first => commit({ ...draft, first })} /></label>{fieldMessage("first")}</div>
              </fieldset>
              {entry && <p className="pb-3 text-sm wrap-anywhere text-muted-foreground">После публикации {entry.label} запустит опрос. Текущий ответ: {entry.replaces}</p>}
              {entryOccupied && !hasFieldError("entry") && <p className="pb-3 text-destructive" role="alert">Вход {entry?.label} использует действующий сценарий.</p>}
            </details>
            {step && <fieldset disabled={!editable || busy || unresolved} className="min-w-0 space-y-4">
              <div className="flex items-center gap-2">
                <StepIcon action={step.action} />
                <h2 id="intake-heading" tabIndex={-1} aria-label={step.name || "Шаг без названия"}
                  className="relative min-w-0 flex-1 rounded-md focus-visible:outline-2 focus-visible:outline-ring">
                  <Input id="intake-name" aria-label="Название шага" placeholder="Название шага"
                    className="truncate border-transparent bg-transparent pl-2 pr-9 text-xl font-semibold hover:bg-muted focus:bg-muted md:text-xl dark:bg-transparent"
                    value={step.name} maxLength={80} {...fieldAttributes("name", "name-help")}
                    onChange={e => { const next = withStep({ name: e.target.value }); if (next) editText(next); }} />
                  {editable && <Pencil aria-hidden className="pointer-events-none absolute right-3 top-3 size-4 text-muted-foreground" />}
                </h2>
              </div>
              {fieldMessage("name")}
              <p id="name-help" className="sr-only">Название видно только сотрудникам</p>
              <div className="grid items-center gap-2 @lg/form:grid-cols-[14rem_1fr] @lg/form:gap-4">
                <label>Действие<select aria-describedby="action-help" className={selectClass} value={step.action} onChange={e => { const next = withStep({ action: e.target.value as Step["action"] }); if (next) commit(next); }}>
                  {Object.entries(actions).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
                <p id="action-help" className="text-xs leading-relaxed text-muted-foreground @lg/form:pt-5">{actionHints[step.action]}</p>
              </div>
              <div><label>Текст шага<Textarea placeholder="Введите сообщение для клиента" className="min-h-24 resize-y leading-relaxed" rows={4} id="intake-text" maxLength={4096} value={step.text} {...fieldAttributes("text")}
                onChange={e => { const next = withStep({ text: e.target.value }); if (next) editText(next); }} /></label>{fieldMessage("text")}</div>
              {(step.action === "choice" || step.action === "question") && <div><label>Подпись ответа<Input id="intake-label" placeholder="Например, кличка питомца"
                maxLength={80} value={step.label ?? ""} {...fieldAttributes("label", "label-help")} onChange={e => { const next = withStep({ label: e.target.value }); if (next) editText(next); }} /></label>{fieldMessage("label")}<p id="label-help" className="mt-1 text-xs text-muted-foreground">Сотрудник увидит эту подпись в обращении.</p></div>}
              {["question", "message"].includes(step.action) && <div className="flex flex-wrap items-end gap-2"><label className="min-w-0 flex-1">Следующий шаг<StepSelect {...targetProps("target")} value={step.target} onSelect={target => { const next = withStep({ target }); if (next) commit(next); }} /></label>{createDestination("target")}{fieldMessage("target")}</div>}
              {step.action === "choice" && <div className="space-y-3">{options.map((option, i) => {
                function update(patch: Partial<typeof option>) {
                  const next = withStep({ options: options.map((item, index) => i === index ? { ...item, ...patch } : item) });
                  if (!next) return;
                  if ("text" in patch) editText(next);
                  else commit(next);
                }
                return <div key={i} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 border-t pt-3 @xl/form:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                  <div><label>Вариант {i + 1}<Input id={"intake-option-" + i} maxLength={80}
                    value={option.text} {...fieldAttributes("option-" + i)} onChange={e => update({ text: e.target.value })} /></label>{fieldMessage("option-" + i)}</div>
                  <div className="col-span-full flex flex-wrap items-end gap-2 @xl/form:col-span-1"><label className="min-w-0 flex-1">Шаг после выбора<StepSelect {...targetProps("target-" + i)} value={option.target} onSelect={target => update({ target })} /></label>{createDestination(i)}{fieldMessage("target-" + i)}</div>
                  {editable && <Button aria-label={"Удалить вариант " + (i + 1)} size="icon" variant="ghost" className="col-start-2 row-start-1 mt-6 @xl/form:col-start-3" onClick={() => { const next = withStep({ options: options.filter((_, index) => index !== i) }); if (next) commit(next); }}><Trash2 /></Button>}</div>;
              })}{editable && <div className="flex flex-wrap items-center gap-2">
                <Button id="intake-options" variant="outline" disabled={options.length >= maxOptions} {...fieldAttributes("options", "intake-option-limit")}
                  onClick={() => { const next = withStep({ options: [...options, { text: "", target: "" }] }); if (next) commit(next); }}>Добавить вариант</Button>
                <p id="intake-option-limit" className="text-xs text-muted-foreground">
                  {options.length >= maxOptions ? `Достигнут лимит в ${maxOptions} вариантов.` : `Варианты: ${options.length} из ${maxOptions}`}
                </p>
                {fieldMessage("options")}
              </div>}</div>}
              {editable && <div className="border-t pt-3 text-muted-foreground [&_button:hover]:text-destructive"><IntakeStepRemoval key={selectedKey} flow={draft} selected={selectedKey} stepLabels={stepLabels}
                onInspect={focusEditor} onRemove={next => { commit(next, next.first); openStep(next.first); }} /></div>}
            </fieldset>}

          </div>}
      </div>
    <aside id="intake-preview" aria-label="Тестирование" className={(panel === "test" ? "flex " : "hidden ") + (previewOpen ? "@[68rem]:flex " : "@[68rem]:hidden ") + "min-h-0 w-full min-w-0 flex-col border-l bg-card @[68rem]:w-72 @[76rem]:w-80"}>
        <IntakePreview selected={selectedKey} headingRef={previewHeading} draft={draft} onError={report} onSource={openStep} />
      </aside>
    </div>}
    <p aria-live="assertive" aria-atomic="true" className="sr-only">{fieldError?.message}</p>
    {comparison && draft && <RevisionComparison session={comparison} draft={draft} busy={busy} incompleteLinks={incompleteLinks} onChoose={chooseConflict} onCopy={copyServerField} />}
    {reloadNeeded && editable && <div className="shrink-0 border-t bg-card px-3 py-2">
      <Dialog>
        <DialogTrigger asChild><Button variant="outline" size="sm" disabled={busy}>Загрузить сохранённый сценарий</Button></DialogTrigger>
        <DialogContent showCloseButton={false} onCloseAutoFocus={() => {
          if (!reloadOnClose.current) return;
          reloadOnClose.current = false;
          void reloadDraft();
        }}>
          <DialogHeader className="pr-0">
            <DialogTitle>Загрузить сохранённый сценарий?</DialogTitle>
            <DialogDescription>Несохранённые правки в этой вкладке будут заменены сохранённой версией.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Отмена</Button></DialogClose>
            <DialogClose asChild><Button className="whitespace-normal" onClick={() => { reloadOnClose.current = true; }}>Загрузить и заменить правки</Button></DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>}
    <p className="shrink-0 bg-muted px-4 py-2 text-sm empty:hidden" role="status">{notice}</p>
  </section>;
}

const conflictFields = { name: "название", action: "действие", text: "текст", label: "подпись ответа", target: "следующий шаг" };

function comparisonLabels(primary: Flow, extras: Flow[]) {
  const steps: Flow["steps"] = {};
  for (const flow of extras) {
    for (const [id, step] of Object.entries(flow.steps)) if (!steps[id]) steps[id] = step;
  }
  for (const [id, step] of Object.entries(primary.steps)) steps[id] = step;
  return intakeStepLabels(steps);
}

function formatField(field: string, value: string) {
  if (!value) return "Пусто";
  return field === "action" && value in actions ? actions[value as Step["action"]] : value;
}

function formatStep(step: Step | null) {
  if (!step) return "Шаг удалён";
  const options = (step.options ?? []).map((option, index) => `вариант ${index + 1}: ${option.text || "пусто"} → ${option.target || "не выбран"}`);
  return [step.name, actions[step.action], step.text, step.label, step.target, ...options].filter(Boolean).join(" · ");
}

function formatOption(option: { text: string; target: string } | null) {
  return option ? `${option.text || "пусто"} → ${option.target || "не выбран"}` : "Вариант удалён";
}

function conflictTitle(conflict: RevisionConflict | IntakeCopy, labels: ReadonlyMap<string, string>) {
  if (conflict.kind === "field" && conflict.field === "entry") return "Вход в сценарий";
  if (conflict.kind === "field" && conflict.field === "first") return "Первый шаг";
  const stepName = labels.get(conflict.stepId ?? "") ?? conflict.stepId ?? "Шаг";
  if (conflict.kind === "step") return `Шаг «${stepName}»`;
  if (conflict.kind === "option") return `Шаг «${stepName}»: вариант ${conflict.index + 1}`;
  const suffix = conflict.index === undefined
    ? conflictFields[conflict.field as keyof typeof conflictFields]
    : `вариант ${conflict.index + 1}, ${conflict.field === "text" ? "текст" : "переход"}`;
  return `Шаг «${stepName}»: ${suffix}`;
}

function conflictSides(conflict: RevisionConflict | IntakeCopy) {
  if (conflict.kind === "step") return { local: formatStep(conflict.local), server: formatStep(conflict.server) };
  if (conflict.kind === "option") return { local: formatOption(conflict.local), server: formatOption(conflict.server) };
  return { local: formatField(conflict.field, conflict.local), server: formatField(conflict.field, conflict.server) };
}

function RevisionComparison({ session, draft, busy, incompleteLinks, onChoose, onCopy }: {
  session: ComparisonSession;
  draft: Flow;
  busy: boolean;
  incompleteLinks: boolean;
  onChoose: (id: string, side: "local" | "server") => void;
  onCopy: (copy: IntakeCopy) => void;
}) {
  const labels = session.kind === "merge"
    ? comparisonLabels(session.local, [session.baseline, session.server])
    : comparisonLabels(draft, session.server ? [session.server] : []);
  const copies = session.kind === "manual" && session.server ? listIntakeDifferences(draft, session.server) : [];
  const resolved = session.kind === "merge" && session.conflicts.every(conflict => session.choices[conflict.id]);
  return <section aria-label="Разбор конфликта" className="max-h-72 shrink-0 space-y-3 overflow-y-auto border-t bg-card px-3 py-3 text-sm">
    <h2 className="font-semibold">Разбор конфликта</h2>
    <p>Локальный черновик сохранён. Сравнение с ревизией {session.comparedRevision}. Сохранение и публикация остаются отдельными действиями.</p>
    {session.kind === "manual" ? <>
      <p>Исходный снимок ревизии не найден. Автоматического объединения нет. Скопируйте нужные поля в свой черновик. Пока поле не скопировано, оно не меняется.</p>
      {!session.server && <p>На сервере нет черновика.</p>}
      {session.server && !copies.length && <p>Сравниваемые поля совпадают. Ни одно поле не перезаписано.</p>}
      {copies.map(copy => {
        const title = conflictTitle(copy, labels);
        const sides = conflictSides(copy);
        return <div key={copy.id} className="space-y-1 border-t pt-2">
          <h3 className="font-medium">{title}</h3>
          <p className="whitespace-pre-wrap wrap-anywhere">Ваша версия: {sides.local}</p>
          <p className="whitespace-pre-wrap wrap-anywhere">Сохранённая версия: {sides.server}</p>
          <Button type="button" variant="outline" size="sm" className="h-auto whitespace-normal" disabled={busy || copy.blocked} onClick={() => onCopy(copy)}>Скопировать в черновик · {title}</Button>
          {copy.blocked && <p>Сначала скопируйте предыдущие варианты ответа.</p>}
        </div>;
      })}
    </> : <>
      {!session.conflicts.length && <p>Пересечений нет. Обе правки уже в редакторе. Сохраните черновик или опубликуйте отдельно.</p>}
      {!!session.conflicts.length && !resolved && <p>Выберите результат каждой конфликтной правки. Черновик не сохраняется, пока выбор не сделан.</p>}
      {resolved && <p>{incompleteLinks
        ? "После удаления шага назначьте в редакторе первый шаг и все переходы без назначения. Затем сохраните черновик или опубликуйте."
        : "Итог показан в редакторе. Проверьте его, затем отдельно сохраните черновик или опубликуйте."}</p>}
      {session.conflicts.map(conflict => {
        const title = conflictTitle(conflict, labels);
        const sides = conflictSides(conflict);
        return <fieldset key={conflict.id} disabled={busy} className="space-y-1 border-t pt-2">
          <legend className="font-medium">{title}</legend>
          <p className="whitespace-pre-wrap wrap-anywhere">Ваша версия: {sides.local}</p>
          <p className="whitespace-pre-wrap wrap-anywhere">Сохранённая версия: {sides.server}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant={session.choices[conflict.id] === "local" ? "secondary" : "outline"} size="sm" className="h-auto whitespace-normal" aria-pressed={session.choices[conflict.id] === "local"} onClick={() => onChoose(conflict.id, "local")}>Оставить свою · {title}</Button>
            <Button type="button" variant={session.choices[conflict.id] === "server" ? "secondary" : "outline"} size="sm" className="h-auto whitespace-normal" aria-pressed={session.choices[conflict.id] === "server"} onClick={() => onChoose(conflict.id, "server")}>Взять сохранённую · {title}</Button>
          </div>
        </fieldset>;
      })}
    </>}
  </section>;
}
