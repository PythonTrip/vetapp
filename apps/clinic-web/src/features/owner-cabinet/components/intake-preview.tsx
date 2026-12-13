import { ArrowUpRight, Bot, Play, RotateCcw } from "lucide-react";
import { useLayoutEffect, useRef, useState, type Ref } from "react";
import { replaceEqualDeep } from "@tanstack/react-query";
import type { components } from "@vetdietderm/api-contract";
import { apiRequest } from "@/shared/api/client";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";

type Schema = components["schemas"];
type Turn = { text: string; source?: string };
type Recorded = { kind: Schema["IntakeEvent"]["kind"]; value: string; caption: string };

function acceptsClientMessage(draft: Schema["IntakeFlow"], state: Schema["IntakeState"]) {
  if ((state.status ?? "active") !== "active") return false;
  const stepId = state.path.at(-1)?.step;
  const step = stepId ? draft.steps[stepId] : undefined;
  if (!step || !stepId) return false;
  if (step.action === "question") return true;
  return step.action === "choice" && !state.hinted?.includes(stepId);
}

function fittingEvent(draft: Schema["IntakeFlow"], response: Schema["PreviewOutput"], recorded: Recorded) {
  if (recorded.kind === "button") {
    const isOption = recorded.value.startsWith("option-");
    const button = response.prompt.buttons.find(item =>
      item.text === recorded.caption &&
      (isOption ? item.value.startsWith("option-") : item.value === recorded.value)
    );
    return button ? { kind: "button" as const, value: button.value } : undefined;
  }
  if (!acceptsClientMessage(draft, response.state) || !recorded.value.trim()) return undefined;
  return { kind: "text" as const, value: recorded.value };
}

function requestPreview(flow: Schema["IntakeFlow"], events: Schema["IntakeEvent"][], runId?: string) {
  return apiRequest<Schema["PreviewOutput"]>("/clinic-bot/intake/preview", {
    method: "POST", body: { draft: flow, events, run_id: runId },
  });
}

export function IntakePreview({ draft, selected, headingRef, onError, onSource }: {
  draft: Schema["IntakeFlow"];
  selected?: string;
  headingRef: Ref<HTMLHeadingElement>;
  onError: (e: unknown) => void;
  onSource: (key: string) => void;
}) {
  const chat = useRef<HTMLDivElement>(null);
  const [events, setEvents] = useState<Schema["IntakeEvent"][]>([]);
  const [recorded, setRecorded] = useState<Recorded[]>([]);
  const [messages, setMessages] = useState<Turn[]>([]);
  const [result, setResult] = useState<Schema["PreviewOutput"]>();
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [snapshot, setSnapshot] = useState<Schema["IntakeFlow"]>();
  const [previous, setPrevious] = useState<Turn[][]>([]);
  const step = draft.steps[selected ?? draft.first];
  const stale = !!snapshot && replaceEqualDeep(snapshot, draft) !== snapshot;
  useLayoutEffect(() => {
    if (chat.current) chat.current.scrollTop = stale || !messages.length ? 0 : chat.current.scrollHeight;
  }, [messages, stale, selected]);
  function showReply(response: Schema["PreviewOutput"], turns: Turn[]) {
    if (response.emitted) turns.push({ text: "Бот · " + response.prompt.text, source: response.state.path.at(-1)?.step });
  }
  async function send(event?: Schema["IntakeEvent"], caption?: string) {
    const flow = event ? snapshot : draft;
    if (!flow) return;
    setBusy(true);
    const next = event ? [...events, event] : [];
    const remembered = event ? [...recorded, { kind: event.kind, value: event.value, caption: caption ?? event.value }] : [];
    try {
      const response = await requestPreview(flow, next, event ? result?.state.run_id : undefined);
      if (!event && messages.length) setPrevious(runs => [...runs, messages]);
      const turns: Turn[] = event ? [...messages, { text: "Клиент · " + (caption ?? event.value) }] : [];
      showReply(response, turns);
      if (!event) setSnapshot(draft);
      setMessages(turns);
      setResult(response);
      setEvents(next);
      setRecorded(remembered);
      setAnswer("");
    } catch (cause) { onError(cause); }
    finally { setBusy(false); }
  }
  async function replay() {
    if (!recorded.length || !stale) return;
    setBusy(true);
    const prior = messages;
    const pending = recorded;
    const flow = draft;
    try {
      let response = await requestPreview(flow, []);
      const turns: Turn[] = [];
      showReply(response, turns);
      const applied: Schema["IntakeEvent"][] = [];
      const kept: Recorded[] = [];
      for (const item of pending) {
        const event = fittingEvent(flow, response, item);
        if (!event) break;
        applied.push(event);
        response = await requestPreview(flow, applied, response.state.run_id);
        turns.push({ text: "Клиент · " + item.caption });
        showReply(response, turns);
        kept.push({ kind: event.kind, value: event.value, caption: item.caption });
      }
      if (prior.length) setPrevious(runs => [...runs, prior]);
      setSnapshot(flow);
      setMessages(turns);
      setResult(response);
      setEvents(applied);
      setRecorded(kept);
      setAnswer("");
    } catch (cause) { onError(cause); }
    finally { setBusy(false); }
  }
  function transcript(turns: Turn[]) {
    return turns.map((turn, i) => <li key={i} className={"w-fit max-w-[95%] whitespace-pre-wrap wrap-anywhere rounded-xl px-3 py-2 text-sm shadow-sm " + (turn.source ? "rounded-bl-sm bg-card" : "ml-auto rounded-br-sm bg-primary text-primary-foreground")}>
      {turn.text}{turn.source && draft.steps[turn.source] && <button className="mt-1 block text-left text-xs text-primary underline focus-visible:outline-ring" onClick={() => onSource(turn.source!)}>{draft.steps[turn.source].name || "Открыть шаг"} →</button>}</li>);
  }
  return <section aria-label="Предпросмотр" className="flex min-h-0 flex-1 flex-col">
    <header className="flex items-center gap-3 border-b px-4 py-3"><span className="grid size-9 place-items-center rounded-full bg-primary text-primary-foreground"><Bot className="size-5" /></span><div><h2 ref={headingRef} tabIndex={-1} className="text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Пробный диалог</h2><p className="text-xs text-muted-foreground">Без отправки клиентам</p></div></header>
    <div ref={chat} className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-primary/[0.07] p-4 scrollbar-thin">
      {step && (!result || stale) && <div className="space-y-1.5">
        <p className="mb-3 text-center text-xs font-medium text-muted-foreground">Выбранный шаг</p>
        <div className="rounded-xl rounded-bl-sm bg-card p-3 text-sm whitespace-pre-wrap wrap-anywhere shadow-sm">
          {step.text.trim() || "Здесь появится текст сообщения"}
        </div>
        {step.action === "choice" && step.options?.map((option, index) =>
          <button key={index} type="button" aria-label={"Открыть переход по ответу «" + (option.text || `Вариант ${index + 1}`) + "»"}
            disabled={busy || !option.target || !draft.steps[option.target]}
            title={option.target && draft.steps[option.target] ? "Открыть шаг «" + draft.steps[option.target].name + "»" : "Выберите шаг в редакторе"}
            onClick={() => { if (option.target) onSource(option.target); }}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-card/80 px-2 py-2 text-center text-sm font-medium wrap-anywhere text-primary shadow-sm transition-colors enabled:hover:bg-card focus-visible:outline-ring disabled:opacity-60">
            {option.text || `Вариант ${index + 1}`}<ArrowUpRight aria-hidden className="size-3.5 shrink-0" />
          </button>)}
        {step.action === "question" && <p className="text-xs text-muted-foreground">Клиент напишет ответ в чате</p>}
      </div>}
      {previous.map((turns, i) => <details key={i} className="text-sm"><summary>Проверка {i + 1}</summary><ol className="space-y-2 py-2">{transcript(turns)}</ol></details>)}
      {stale && <p role="status" className="text-sm text-muted-foreground">Проверена предыдущая редакция. Начните новую проверку, чтобы проверить изменения.</p>}
      <ol aria-live="polite" className="space-y-2">{transcript(messages)}</ol>
    </div>
    <div className="max-h-[50%] shrink-0 space-y-3 overflow-y-auto border-t p-3 text-sm">
      {result && <fieldset disabled={busy || stale} className="space-y-3">
        <div className="flex flex-wrap gap-2">{result.prompt.buttons.map(b =>
          <Button key={b.value} className="h-auto w-full whitespace-normal wrap-anywhere" variant="outline" onClick={() => void send({ kind: "button", value: b.value }, b.text)}>{b.text}</Button>)}</div>
        {result.state.status === "active" && <form className="space-y-2" onSubmit={e => {
          e.preventDefault();
          if (answer.trim()) void send({ kind: "text", value: answer });
        }}>
          <label>Сообщение клиента<Input maxLength={4096} value={answer} onChange={e => setAnswer(e.target.value)} /></label>
          <Button disabled={!answer.trim()}>Отправить сообщение</Button>
        </form>}
        {result.result && <section><h4 className="font-semibold">Итог для сотрудника</h4>
          <dl>{result.result.answers.map((item, index) => <div key={index}><dt>{item.label}</dt>
            <dd className="whitespace-pre-wrap break-words">{item.value}</dd></div>)}</dl>
        </section>}
      </fieldset>}
      {!result && <p className="text-center text-xs text-muted-foreground">Проверка начнётся с первого шага.</p>}
      <Button className="w-full" variant={result ? "ghost" : "outline"} disabled={busy} onClick={() => void send()}>
        {result ? <RotateCcw /> : <Play />}
        {stale ? "Начать новую проверку" : result ? "Начать заново" : "Проверить как клиент"}
      </Button>
      {recorded.length > 0 && stale && <Button className="w-full" variant="outline" size="sm" disabled={busy} onClick={() => void replay()}>Повторить проверку</Button>}
    </div>
  </section>;
}
