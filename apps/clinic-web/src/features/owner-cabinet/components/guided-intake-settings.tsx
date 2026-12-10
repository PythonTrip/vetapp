"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@vetdietderm/api-contract";
import { useAuth } from "@/features/authentication/auth-provider";
import { ApiError, apiRequest } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { Input } from "@/shared/ui/input";
import { IntakePreview } from "./intake-preview";

type Schema = components["schemas"];
type Flow = Schema["IntakeFlow"];
type Step = Schema["IntakeStep"];
const path = "/clinic-bot/intake";
const actions = { message: "Показать сообщение", choice: "Предложить выбор", question: "Задать вопрос", handoff: "Передать сотруднику" };
const selectClass = "block w-full rounded-md border bg-background p-2";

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
  const [mobilePreview, showPreview] = useState(false);
  const [generation, resetPreview] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(false);
  const data = query.data;
  const draft = local?.flow ?? data?.draft;
  const entry = data?.entry_details[draft?.entry ?? ""];
  const selectedKey = draft?.steps[selected] ? selected : draft?.first || "";
  const step = draft?.steps[selectedKey];
  const options = step?.options ?? [];
  function change(flow: Flow) {
    setLocal({ flow, revision: local?.revision ?? data!.revision });
    setNotice("");
    resetPreview(n => n + 1);
  }
  function edit(patch: Partial<Step>) {
    if (draft && step) change({ ...draft, steps: { ...draft.steps, [selectedKey]: { ...step, ...patch } } });
  }
  function report(error: unknown) {
    setNotice(apiErrorMessage(error));
    if (!(error instanceof ApiError)) return;
    const detail = error.details;
    if (detail && typeof detail === "object" && "field" in detail && typeof detail.field === "string") {
      if ("step" in detail && typeof detail.step === "string" && detail.step) select(detail.step);
      showPreview(false);
      const id = "intake-" + detail.field;
      requestAnimationFrame(() => document.getElementById(id)?.focus());
    }
    if (error.status === 409) setConflict(true);
  }
  async function save(publish: boolean) {
    if (!draft || !data) return;
    setBusy(true);
    try {
      const saved = await apiRequest<Schema["IntakeRead"]>(path + (publish ? "/publish" : ""), {
        method: publish ? "POST" : "PUT", body: { draft, revision: local?.revision ?? data.revision },
      });
      await client.cancelQueries({queryKey});
      client.setQueryData(queryKey, saved);
      setLocal(undefined);
      setNotice(publish ? "Сценарий опубликован." : "Черновик сохранён.");
      setConflict(false);
    } catch (error) { report(error); }
    finally { setBusy(false); }
  }
  function target(id: string, value: string | undefined, update: (v: string) => void) {
    return <select className={selectClass} id={"intake-" + id} value={value ?? ""} onChange={e => update(e.target.value)}>
      <option value="">Выберите шаг</option>
      {Object.entries(draft?.steps ?? {}).map(([key, s]) => <option key={key} value={key}>{s.name || "Шаг без названия"}</option>)}
    </select>;
  }
  return <Card><CardHeader><CardTitle>Сценарий обращения</CardTitle></CardHeader><CardContent className="space-y-4">
    {query.isPending && <p role="status">Загрузка сценария…</p>}
    {query.isError && <div role="alert">Не удалось загрузить сценарий. <Button variant="outline" onClick={() => void query.refetch()}>Повторить</Button></div>}
    {data && !draft && <div className="space-y-2"><p>У клиники пока нет сценария обращения.</p>
      <Button variant="outline" onClick={() => { change(data.template); select(data.template.first); }}>Передать обращение сотруднику</Button></div>}
    {draft && data && <>
      <p>{data.published === data.revision && !local ? "Опубликован" : "Черновик"}
        {data.published != null && " · Рабочая версия " + data.published}</p>
      <Button className="lg:hidden" variant="outline" onClick={() => showPreview(!mobilePreview)}>
        {mobilePreview ? "Вернуться к шагу" : "Открыть предпросмотр"}
      </Button>
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <div className={(mobilePreview ? "hidden lg:block " : "") + "space-y-3"}>
          <fieldset disabled={!editable || busy} className="space-y-3">
            <label>Вход в сценарий<select id="intake-entry" className={selectClass} value={draft.entry || ""}
              onChange={e => change({ ...draft, entry: e.target.value })}><option value="">Выберите команду или кнопку</option>
              {Object.entries(data.entry_details).map(([key, info]) => <option key={key} value={key}>{info.label}</option>)}</select></label>
            <label>Первый шаг{target("first", draft.first, first => change({ ...draft, first }))}</label>
          </fieldset>
          <div aria-label="Шаги" className="flex flex-wrap gap-2">{Object.entries(draft.steps).map(([key, s]) =>
            <Button key={key} variant={key === selectedKey ? "default" : "outline"} aria-pressed={key === selectedKey}
              onClick={() => select(key)}>{s.name || "Шаг без названия"}</Button>)}</div>
          {editable && <Button variant="outline" disabled={busy || Object.keys(draft.steps).length >= 40} onClick={() => {
            const key = "s" + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
            change({ ...draft, steps: { ...draft.steps, [key]: { name: "Новый шаг", action: "message", text: "" } } });
            select(key);
          }}>Добавить шаг</Button>}
          {step && <fieldset disabled={!editable || busy} className="space-y-3 rounded-lg border p-3">
            <legend className="px-1 font-medium">{step.name || "Шаг без названия"}</legend>
            <label>Название шага<Input id="intake-name" value={step.name} maxLength={80} onChange={e => edit({ name: e.target.value })}/></label>
            <label>Действие<select className={selectClass} value={step.action} onChange={e => edit({action:e.target.value as Step["action"]})}>
              {Object.entries(actions).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
            <label>Текст шага<textarea className={selectClass} id="intake-text" maxLength={4096} value={step.text}
              onChange={e => edit({ text: e.target.value })}/></label>
            {(step.action === "choice" || step.action === "question") && <label>Подпись ответа<Input id="intake-label"
              maxLength={80} value={step.label ?? ""} onChange={e => edit({label:e.target.value})}/></label>}
            {["question", "message"].includes(step.action) && <label>Следующий шаг{target("target", step.target, target => edit({target}))}</label>}
            {step.action === "choice" && <div className="space-y-3">{options.map((option, i) => {
              function update(patch: Partial<typeof option>) { edit({ options: options.map((o, j) => i === j ? {...o, ...patch} : o) }); }
              return <div key={i} className="space-y-2 border-t pt-2"><label>Вариант {i + 1}<Input id={"intake-option-" + i} maxLength={80}
                value={option.text} onChange={e => update({text:e.target.value})}/></label>
                <label>Шаг после выбора{target("target-" + i, option.target, target => update({target}))}</label>
                {editable && <Button variant="outline" onClick={() => edit({options: options.filter((_, j) => j !== i)})}>Удалить вариант {i + 1}</Button>}</div>;
            })}{editable && <Button id="intake-options" variant="outline" disabled={options.length >= 12}
              onClick={() => edit({options:[...options, {text:"", target:""}]})}>Добавить вариант</Button>}</div>}
          </fieldset>}
          {entry && <p>После публикации {entry.label} запустит опрос. Текущий ответ: {entry.replaces}</p>}
          {entry?.conflict && <p role="alert">Вход {entry.label} использует действующий сценарий.</p>}
          {editable && <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={() => void save(false)}>Сохранить черновик</Button>
            <Button disabled={busy || !!entry?.conflict} onClick={() => void save(true)}>Опубликовать</Button></div>}
        </div>
        <div className={mobilePreview ? "" : "hidden lg:block"}><IntakePreview key={`${local?.revision ?? data.revision}:${generation}`} draft={draft} onError={report}/></div>
      </div>
    </>}
    <p role="status">{notice}</p>
    {conflict && <Button variant="outline" onClick={async () => {
      const response = await query.refetch();
      if (response.isSuccess) { setLocal(undefined); setConflict(false); setNotice(""); resetPreview(n => n + 1); }
    }}>Загрузить сохранённый сценарий</Button>}
  </CardContent></Card>;
}

