import { useState, type Ref } from "react";
import { replaceEqualDeep } from "@tanstack/react-query";
import type { components } from "@vetdietderm/api-contract";
import { apiRequest } from "@/shared/api/client";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";

type Schema = components["schemas"];
type Turn = { text: string; source?: string };
export function IntakePreview({ draft, headingRef, onError, onSource }: {
  draft: Schema["IntakeFlow"];
  headingRef: Ref<HTMLHeadingElement>;
  onError: (e: unknown) => void;
  onSource: (key: string) => void;
}) {
  const [events, setEvents] = useState<Schema["IntakeEvent"][]>([]);
  const [messages, setMessages] = useState<Turn[]>([]);
  const [result, setResult] = useState<Schema["PreviewOutput"]>();
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [snapshot, setSnapshot] = useState<Schema["IntakeFlow"]>();
  const [previous, setPrevious] = useState<Turn[][]>([]);
  const stale = !!snapshot && replaceEqualDeep(snapshot, draft) !== snapshot;
  async function send(event?: Schema["IntakeEvent"], caption?: string) {
    setBusy(true);
    const next = event ? [...events, event] : [];
    try {
      const response = await apiRequest<Schema["PreviewOutput"]>("/clinic-bot/intake/preview", {
        method: "POST", body: { draft: event ? snapshot : draft, events: next, run_id: event ? result?.state.run_id : undefined },
      });
      if (!event) {
        if (messages.length) setPrevious(runs => [...runs, messages]);
        setSnapshot(draft);
      }
      const turns: Turn[] = event ? [...messages, { text: "Клиент · " + (caption ?? event.value) }] : [];
      if (response.emitted) turns.push({ text: "Бот · " + response.prompt.text, source: response.state.path.at(-1)?.step });
      setMessages(turns);
      setResult(response);
      setEvents(next);
      setAnswer("");
    } catch (cause) { onError(cause); }
    finally { setBusy(false); }
  }
  function transcript(turns: Turn[]) {
    return turns.map((turn, i) => <li key={i} className={"w-fit max-w-[95%] whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-sm " + (turn.source ? "bg-muted" : "ml-auto bg-accent")}>
      {turn.text}{turn.source && draft.steps[turn.source] && <button className="mt-1 block text-left text-xs text-primary underline focus-visible:outline-ring" onClick={() => onSource(turn.source!)}>{draft.steps[turn.source].name || "Открыть шаг"} →</button>}</li>);
  }
  return <section aria-label="Предпросмотр" className="flex min-h-0 flex-1 flex-col">
    <header className="border-b px-4 py-3"><h2 ref={headingRef} tabIndex={-1} className="text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Симулятор</h2><p className="text-xs text-muted-foreground">Пробный диалог виден только здесь.</p></header>
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 scrollbar-thin">
      {previous.map((turns, i) => <details key={i} className="text-sm"><summary>Проверка {i + 1}</summary><ol className="space-y-2 py-2">{transcript(turns)}</ol></details>)}
      {stale && <p role="status" className="text-sm text-muted-foreground">Проверена предыдущая редакция. Начните новую проверку, чтобы проверить изменения.</p>}
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void send()}>
        {stale ? "Начать новую проверку" : result ? "Начать заново" : "Проверить как клиент"}
      </Button>
      <ol aria-live="polite" className="space-y-2">{transcript(messages)}</ol>
      {result && <fieldset disabled={busy || stale} className="space-y-3">
        <div className="flex flex-wrap gap-2">{result.prompt.buttons.map(b =>
          <Button key={b.value} variant="outline" onClick={() => void send({ kind: "button", value: b.value }, b.text)}>{b.text}</Button>)}</div>
        {result.state.status === "active" && <form className="space-y-2" onSubmit={e => {
          e.preventDefault();
          if (answer.trim()) void send({ kind: "text", value: answer });
        }}>
          <label>Сообщение клиента<Input maxLength={4096} value={answer} onChange={e => setAnswer(e.target.value)} /></label>
          <Button disabled={!answer.trim()}>Отправить сообщение</Button>
        </form>}
        {result.result && <section><h4 className="font-semibold">Итог для сотрудника</h4>
          <dl>{result.result.answers.map((answer, index) => <div key={index}><dt>{answer.label}</dt>
            <dd className="whitespace-pre-wrap break-words">{answer.value}</dd></div>)}</dl>
        </section>}
      </fieldset>}
    </div>
  </section>;
}
