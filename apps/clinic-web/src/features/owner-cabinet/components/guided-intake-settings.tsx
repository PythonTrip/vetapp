"use client";

import { useRef, useState } from "react";
import { replaceEqualDeep, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@vetdietderm/api-contract";
import { useAuth } from "@/features/authentication/auth-provider";
import { ApiError, apiRequest } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { ArrowLeft, PanelLeft, PanelRight, Redo2, Trash2, Undo2 } from "lucide-react";
import { Textarea } from "@/shared/ui/textarea";
import { IntakeNavigation, intakeStepLabels, ScenarioMap, stepTypes } from "./intake-navigation";
import { Input } from "@/shared/ui/input";
import { IntakePreview } from "./intake-preview";
import { IntakeStepRemoval } from "./intake-step-removal";

type Schema = components["schemas"];
type Flow = Schema["IntakeFlow"];
type Step = Schema["IntakeStep"];
type HistoryEntry = { flow: Flow; selected: string };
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
const selectClass = "block h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-ring aria-invalid:border-destructive";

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
  const [map, setMap] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(true);
  const [past, setPast] = useState<HistoryEntry[]>([]);
  const [future, setFuture] = useState<HistoryEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [fieldError, setFieldError] = useState<FieldError>();
  const [reloadNeeded, setReloadNeeded] = useState(false);
  const [occupiedEntry, setOccupiedEntry] = useState<string>();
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
  function change(flow: Flow) {
    if (draft) setPast(items => [...items.slice(-99), { flow: draft, selected: selectedKey }]);
    setFuture([]);
    setLocal({ flow, revision: local?.revision ?? data!.revision });
    setNotice("");
    setFieldError(undefined);
  }
  function edit(patch: Partial<Step>) {
    if (draft && step) change({ ...draft, steps: { ...draft.steps, [selectedKey]: { ...step, ...patch } } });
  }
  function focusEditor(stepKey: string, field = "heading") {
    select(stepKey);
    setMap(false);
    setPanel("edit");
    requestAnimationFrame(() => {
      const fieldElement = document.getElementById("intake-" + field);
      const available = fieldElement && !fieldElement.matches(":disabled");
      (available ? fieldElement : document.getElementById("intake-heading"))?.focus();
    });
  }
  function report(error: unknown) {
    const message = apiErrorMessage(error);
    const detail = error instanceof ApiError ? error.details : undefined;
    if (error instanceof ApiError && error.status === 409 && detail && typeof detail === "object" && "code" in detail) {
      if (detail.code === "stale_revision") {
        setReloadNeeded(true);
      } else if (detail.code === "occupied_entry") {
        setOccupiedEntry(draft?.entry);
        setFieldError({ field: "entry", message });
        setNotice("");
        focusEditor(selectedKey, "entry");
        return;
      }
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
  async function adoptServerDraft(saved: Schema["IntakeRead"]) {
    await client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, saved);
    setLocal(undefined);
    setPast([]);
    setFuture([]);
    setFieldError(undefined);
    setReloadNeeded(false);
    setOccupiedEntry(undefined);
  }
  async function save(publish: boolean) {
    if (!editable || busy || !draft || !data) return;
    setBusy(true);
    try {
      const saved = await apiRequest<Schema["IntakeRead"]>(path + (publish ? "/publish" : ""), {
        method: publish ? "POST" : "PUT", body: { draft, revision: local?.revision ?? data.revision },
      });
      await adoptServerDraft(saved);
      setNotice(publish ? "Сценарий опубликован." : "Черновик сохранён.");
    } catch (error) { report(error); }
    finally { setBusy(false); }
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
  function target(id: string, value: string | undefined, update: (v: string) => void) {
    return <select className={selectClass} id={"intake-" + id} value={value ?? ""} {...fieldAttributes(id)} onChange={e => update(e.target.value)}>
      <option value="">Выберите шаг</option>
      {Array.from(stepLabels, ([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>;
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
  function openPreview() {
    setPanel("test");
    showPreview(true);
    requestAnimationFrame(() => previewHeading.current?.focus());
  }
  function history(redo: boolean) {
    if (!draft || !data) return;
    const stack = redo ? future : past;
    const previous = stack.at(-1);
    if (!previous) return;
    const current = { flow: draft, selected: selectedKey };
    if (redo) { setFuture(stack.slice(0, -1)); setPast([...past, current]); }
    else { setPast(stack.slice(0, -1)); setFuture([...future, current]); }
    setNotice("");
    setFieldError(undefined);
    select(previous.selected);
    setLocal({ flow: previous.flow, revision: local?.revision ?? data.revision });
  }
  const isDirty = !!local && replaceEqualDeep(data?.draft, local.flow) !== data?.draft;
  const scrollPanel = "min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain scrollbar-thin";
  return <section data-bot-workspace className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-card px-3 py-2 md:px-4">
      <div><h1 className="text-base font-semibold">Сценарий обращения</h1>{data && <p className="text-xs text-muted-foreground">
        {isDirty ? "Есть несохранённые изменения"
          : !draft ? "Черновик ещё не создан"
          : data.published === data.revision ? "Опубликован" : "Черновик · " + data.revision}
        {" / "}{data.published == null ? "Рабочей версии пока нет" : "Рабочая версия " + data.published}
      </p>}</div>
      {draft && <div className="flex flex-wrap items-center gap-1">
        <Button className="hidden @3xl:inline-flex" variant="ghost" size="icon" title="Структура" aria-label="Структура" aria-expanded={outlineOpen} aria-controls="intake-structure" onClick={() => setOutlineOpen(!outlineOpen)}><PanelLeft /></Button>
        <Button className="hidden @3xl:inline-flex" variant="ghost" size="icon" title="Симулятор" aria-label="Симулятор" aria-expanded={previewOpen} aria-controls="intake-preview" onClick={() => showPreview(!previewOpen)}><PanelRight /></Button>
        {editable && <><Button variant="ghost" size="icon" aria-label="Отменить изменение" title="Отменить изменение" disabled={busy || !past.length} onClick={() => history(false)}><Undo2 /></Button>
          <Button variant="ghost" size="icon" aria-label="Повторить изменение" title="Повторить изменение" disabled={busy || !future.length} onClick={() => history(true)}><Redo2 /></Button></>}
        <Button variant="ghost" size="sm" aria-controls="intake-preview" onClick={openPreview}>Проверить</Button>
        {editable && <>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void save(false)}>Сохранить черновик</Button>
          <Dialog>
            <DialogTrigger asChild><Button size="sm" disabled={busy || entryOccupied}>Опубликовать</Button></DialogTrigger>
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
                  Новые обращения по выбранному входу пойдут по опубликованному сценарию. Начатые диалоги продолжатся на закреплённой версии.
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
    {draft && <div role="group" aria-label="Области сценария" className="flex shrink-0 flex-wrap gap-1 border-b bg-card px-3 py-1 @3xl:hidden">
      {panels.map(({ id, label, controls }) => <Button key={id}
        variant={panel === id ? "secondary" : "ghost"} size="sm"
        aria-pressed={panel === id} aria-controls={controls} onClick={() => switchPanel(id)}>{label}</Button>)}
    </div>}
    {returnHop && <div className="shrink-0 border-b bg-card px-3 py-1">
      <Button variant="ghost" size="sm" className="h-auto max-w-full whitespace-normal wrap-anywhere text-left"
        onClick={returnToSource}><ArrowLeft />К исходному шагу «{stepLabels.get(returnHop.source)}»</Button>
    </div>}
    {query.isPending && <p className="p-4" role="status">Загрузка сценария…</p>}
    {query.isError && <div className="p-4" role="alert">Не удалось загрузить сценарий. <Button variant="outline" onClick={() => void query.refetch()}>Повторить</Button></div>}
    {data && !draft && <div className="space-y-3 p-4"><p>У клиники пока нет сценария обращения.</p>
      {editable && <Button variant="outline" onClick={() => { change(data.template); openStep(data.template.first); }}>Создать черновик из шаблона</Button>}</div>}
    {draft && data && <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside id="intake-structure" aria-label="Структура сценария" className={(panel === "steps" ? "flex " : "hidden ") + (outlineOpen ? "@3xl:flex " : "@3xl:hidden ") + "min-h-0 w-full flex-col border-r bg-sidebar @3xl:w-52 @5xl:w-64"}>
        <IntakeNavigation map={map} setMap={v => { setMap(v); setPanel("edit") }} flow={draft} selected={selectedKey} openStep={openStep} openDestination={openDestination} openSource={focusEditor} stepLabels={stepLabels} onAdd={editable && !busy ? () => {
          const key = "s" + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
          const newStep: Step = { name: "Новый шаг", action: "message", text: "", label: "", target: "", options: [] };
          change({ ...draft, steps: { ...draft.steps, [key]: newStep } }); openStep(key);
        } : undefined} />
      </aside>
      <div ref={editorPanel} id="intake-editor" className={(panel === "edit" ? "block " : "hidden ") + scrollPanel + " @3xl:block"}>
        {map ? <div className="flex h-full flex-col"><header className="flex items-center justify-between border-b bg-card px-4 py-2"><h2 className="text-sm font-semibold">Карта сценария</h2><Button variant="ghost" size="sm" onClick={() => setMap(false)}>К редактору</Button></header><ScenarioMap flow={draft} selected={selectedKey} openStep={openStep}
          openDestination={(source, target, linkId) => openDestination(source, target, linkId, true)} /></div> :
          <div className="mx-auto max-w-3xl space-y-5 text-sm [&_label]:block [&_label]:space-y-1 p-4 @5xl:p-6">
            <fieldset disabled={!editable || busy} className="grid min-w-0 gap-3 border-b pb-4 sm:grid-cols-2">
              <div>
                <label>Вход в сценарий<select id="intake-entry" className={selectClass} value={draft.entry || ""} {...fieldAttributes("entry")}
                  onChange={e => { setOccupiedEntry(undefined); change({ ...draft, entry: e.target.value }); }}><option value="">Выберите команду или кнопку</option>
                  {Object.entries(data.entry_details).map(([key, info]) => <option key={key} value={key}>{info.label}</option>)}</select></label>
                {fieldMessage("entry")}
              </div>
              <div><label>Первый шаг{target("first", draft.first, first => change({ ...draft, first }))}</label>{fieldMessage("first")}</div>
            </fieldset>
            {step && <fieldset disabled={!editable || busy} className="min-w-0 space-y-3">
              <div><p className="text-xs text-muted-foreground">{stepTypes[step.action]}</p>
                <h2 id="intake-heading" tabIndex={-1} className="rounded-sm wrap-anywhere text-xl font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">{step.name || "Шаг без названия"}</h2></div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div><label>Название шага<Input id="intake-name" value={step.name} maxLength={80} {...fieldAttributes("name")} onChange={e => edit({ name: e.target.value })} /></label>{fieldMessage("name")}</div>
                <label>Действие<select className={selectClass} value={step.action} onChange={e => edit({ action: e.target.value as Step["action"] })}>
                  {Object.entries(actions).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
              </div><div><label>Текст шага<Textarea rows={4} id="intake-text" maxLength={4096} value={step.text} {...fieldAttributes("text")}
                onChange={e => edit({ text: e.target.value })} /></label>{fieldMessage("text")}</div>
              {(step.action === "choice" || step.action === "question") && <div><label>Подпись ответа<Input id="intake-label"
                maxLength={80} value={step.label ?? ""} {...fieldAttributes("label")} onChange={e => edit({ label: e.target.value })} /></label>{fieldMessage("label")}</div>}
              {["question", "message"].includes(step.action) && <div><label>Следующий шаг{target("target", step.target, target => edit({ target }))}</label>{fieldMessage("target")}</div>}
              {step.action === "choice" && <div className="space-y-3">{options.map((option, i) => {
                function update(patch: Partial<typeof option>) { edit({ options: options.map((o, j) => i === j ? { ...o, ...patch } : o) }); }
                return <div key={i} className="grid items-start gap-2 border-t pt-3 sm:grid-cols-[1fr_1fr_auto]">
                  <div><label>Вариант {i + 1}<Input id={"intake-option-" + i} maxLength={80}
                    value={option.text} {...fieldAttributes("option-" + i)} onChange={e => update({ text: e.target.value })} /></label>{fieldMessage("option-" + i)}</div>
                  <div><label>Шаг после выбора{target("target-" + i, option.target, target => update({ target }))}</label>{fieldMessage("target-" + i)}</div>
                  {editable && <Button aria-label={"Удалить вариант " + (i + 1)} size="icon" variant="ghost" className="sm:mt-6" onClick={() => edit({ options: options.filter((_, j) => j !== i) })}><Trash2 /></Button>}</div>;
              })}{editable && <div className="flex flex-wrap items-center gap-2">
                <Button id="intake-options" variant="outline" disabled={options.length >= maxOptions} {...fieldAttributes("options", "intake-option-limit")}
                  onClick={() => edit({ options: [...options, { text: "", target: "" }] })}>Добавить вариант</Button>
                <p id="intake-option-limit" className="text-xs text-muted-foreground">
                  {options.length >= maxOptions ? `Достигнут лимит в ${maxOptions} вариантов.` : `Варианты: ${options.length} из ${maxOptions}`}
                </p>
                {fieldMessage("options")}
              </div>}</div>}
              {editable && <div className="pt-3"><IntakeStepRemoval key={selectedKey} flow={draft} selected={selectedKey} stepLabels={stepLabels}
                onInspect={focusEditor} onRemove={next => { change(next); openStep(next.first); }} /></div>}
            </fieldset>}
            {entry && <p>После публикации {entry.label} запустит опрос. Текущий ответ: {entry.replaces}</p>}
            {entryOccupied && !hasFieldError("entry") && <p role="alert">Вход {entry?.label} использует действующий сценарий.</p>}
          </div>}
      </div>
    <aside id="intake-preview" aria-label="Тестирование" className={(panel === "test" ? "flex " : "hidden ") + (previewOpen ? "@3xl:flex " : "@3xl:hidden ") + "min-h-0 w-full min-w-0 flex-col border-l bg-card @3xl:w-64 @5xl:w-80"}>
        <IntakePreview headingRef={previewHeading} draft={draft} onError={report} onSource={openStep} />
      </aside>
    </div>}
    <p aria-live="assertive" aria-atomic="true" className="sr-only">{fieldError?.message}</p>
    <p className="shrink-0 bg-muted px-4 py-2 text-sm empty:hidden" role="status">{notice}</p>
    {reloadNeeded && <div className="flex shrink-0 flex-wrap items-center gap-2 border-t bg-card px-3 py-2">
      <p className="text-sm">Загрузка сохранённого сценария заменит локальные правки.</p>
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
  </section>;
}
