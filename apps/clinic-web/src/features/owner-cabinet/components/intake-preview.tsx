import { useState } from "react";
import type { components } from "@vetdietderm/api-contract";
import { apiRequest } from "@/shared/api/client";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";

type Schema = components["schemas"];
export function IntakePreview({ draft, onError }: { draft: Schema["IntakeFlow"]; onError: (e: unknown) => void }) {
  const [events, setEvents] = useState<Schema["IntakeEvent"][]>([]);
  const [messages, setMessages] = useState<string[]>([]);
  const [result, setResult] = useState<Schema["PreviewOutput"]>();
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  async function send(event?: Schema["IntakeEvent"], caption?: string) {
    setBusy(true);
    const next = event ? [...events, event] : [];
    try {
      const response = await apiRequest<Schema["PreviewOutput"]>("/clinic-bot/intake/preview", {
        method: "POST", body: { draft, events: next, run_id: event ? result?.state.run_id : undefined },
      });
      setMessages([...(event ? messages : []), ...(event ? ["Клиент · " + (caption ?? event.value)] : []),
        ...(response.emitted ? ["Бот · " + response.prompt.text] : [])]);
      setResult(response);
      setEvents(next);
      setAnswer("");
    } catch (cause) { onError(cause); }
    finally { setBusy(false); }
  }
  return <section aria-label="Предпросмотр" className="space-y-3 rounded-lg border bg-muted/30 p-4">
    <h3 className="font-semibold">Предпросмотр</h3>
    <p className="text-sm text-muted-foreground">Пробный диалог виден только здесь.</p>
    <Button variant="outline" disabled={busy} onClick={() => void send()}>
      {result ? "Начать заново" : "Проверить как клиент"}
    </Button>
    <ol aria-live="polite" className="space-y-2">{messages.map((m, i) =>
      <li className="whitespace-pre-wrap break-words rounded bg-background p-2" key={i}>{m}</li>)}</ol>
    {result && <fieldset disabled={busy} className="space-y-3">
      <div className="flex flex-wrap gap-2">{result.prompt.buttons.map(b =>
        <Button key={b.value} variant="outline" onClick={() => void send({kind:"button", value:b.value}, b.text)}>{b.text}</Button>)}</div>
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
  </section>;
}

