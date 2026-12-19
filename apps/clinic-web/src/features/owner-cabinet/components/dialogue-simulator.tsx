import { useEffect, useRef, useState } from "react";
import type { components } from "@vetdietderm/api-contract";
import { RotateCcw, Send, X } from "lucide-react";
import { apiRequest } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { ReplyPreview } from "./command-reply-editor";
import { callback, entries, fallback, mode, type Draft, type Snapshot } from "./dialogue";

type Schema = components["schemas"];
type Event = Schema["IntakeEvent"];
type Line = {
  prompt?: boolean;
  text: string;
  mine?: boolean;
  html?: boolean;
  files?: string[];
  staff?: boolean;
  buttons?: { label: string; action: () => Promise<void> | void; row: number }[];
};
const ack = "Запрос передан клинике. Сотрудник ответит в этом чате.";

export function Simulator({
  d,
  files,
  start,
  initialChoice,
  show,
  close,
}: {
  d: Draft;
  files: Snapshot["files"];
  start: string;
  initialChoice?: number;
  show: (name: string, id: string) => void;
  close?: () => void;
}) {
  const [lines, setLines] = useState<Line[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const run = useRef<{ first: string; events: Event[] } | null>(null);
  const push = (line: Line) => {
    if (mounted.current) setLines((old) => [...old, line]);
  };
  const names = (ids?: string[]) => ids?.map((id) => files.find((f) => f.id === id)?.file_name ?? "Файл");
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest" });
  }, [lines]);
  async function act(fn: () => Promise<void> | void, label?: string) {
    setBusy(true);
    setError("");
    if (label) push({ text: label, mine: true });
    try {
      await fn();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function render(doc: Schema["ReplyDocument"]) {
    if (!doc.blocks.some((b) => b.text.trim())) return { text: "" };
    const res = await apiRequest<Schema["CommandReplyPreview"]>("/clinic-bot/commands/preview", {
      method: "POST",
      body: doc,
    });
    return { text: res.reply_text, html: res.parse_mode === "HTML" };
  }
  async function launch(name: string) {
    const c = entries(d).find((c) => c.name === name && c.enabled !== false) ?? entries(d).at(-1)!;
    if (c.enabled === false) {
      if (!run.current) setError("Команда недоступна, автоответ выключен.");
      return;
    }
    run.current = null;
    if (mode(d, c.name) !== "Диалог") {
      const content = await render(c.reply_document);
      if (!mounted.current) return;
      show(c.name, "#");
      push({
        ...content,
        files: names(c.file_ids),
        buttons: [...(c.buttons ?? [])]
          .sort((a, b) => a.row - b.row || a.order - b.order)
          .map((b) => ({
            label: b.label,
            row: b.row,
            action: () => {
              const route = d.flow.routes[callback(b, c.name)];
              if (route) return preview(route, []);
              if (b.action === "command") return launch(b.command_name);
              if (b.action === "url") return push({ text: b.url });
              run.current = null;
              push({ text: "Запрос клиента · " + b.label, staff: true });
              push({ text: ack });
            },
          })),
      });
    }
    if (Object.hasOwn(d.flow.routes, c.name)) await preview(d.flow.routes[c.name], []);
  }
  async function preview(first: string, events: Event[]) {
    const questionnaire = d.commands.some(c => c.plugin?.type === "questionnaire" && d.flow.routes[c.name] === first);
    const result = await apiRequest<Schema["PreviewOutput"]>("/clinic-bot/intake/preview", {
      method: "POST",
      body: { draft: { ...d.flow, first }, events, questionnaire },
    });
    if (!mounted.current || result.emitted === false) return;
    const { state, prompt } = result;
    if (state.destination) return launch(state.destination);
    const id = state.path.at(-1)!.step;
    const step = d.flow.steps[id];
    show(step.owner!, id);
    run.current = state.status === "active" || state.status === "review" ? { first, events } : null;
    if (result.result) {
      const summary = result.result.answers.map((a) => a.label + ": " + a.value);
      const reason = "Причина: " + (result.result.reason || "не указана");
      const includesForm = state.path.some(visit => d.flow.steps[visit.step]?.form_id);
      if (!questionnaire && (result.result.reason || !includesForm) && !summary.includes(reason)) summary.unshift(reason);
      push({ staff: true, text: "Требует ответа\n" + summary.join("\n") });
      push({ text: ack });
      return;
    }
    const message = step.action === "end" && state.status === "ended" || state.status === "active" && step.action === "message";
    push({
      prompt: true,
      ...(message && step.document ? await render(step.document) : { text: prompt.text }),
      files: message ? names(step.file_ids) : [],
      buttons: prompt.buttons.map((b, row) => ({
        row,
        label: b.text,
        action: () =>
          b.url ? push({ text: b.url }) : preview(first, [...events, { kind: "button", value: b.value }]),
      })),
    });
  }
  function restart() {
    run.current = null;
    setLines([]);
    setText("");
    void act(() => launch(start), start === fallback ? "/unknown" : "/" + start);
  }
  useEffect(() => {
    mounted.current = true;
    const timer = setTimeout(() => {
      const first = d.flow.routes[start];
      const option = d.flow.steps[first]?.options?.[initialChoice ?? -1];
      if (initialChoice === undefined || !option) return restart();
      push({ text: d.flow.steps[first].text, prompt: true });
      void act(() => preview(first, [{ kind: "button", value: "option-" + initialChoice }]), option.text);
    }, 0);
    return () => {
      clearTimeout(timer);
      mounted.current = false;
    };
    // The simulator is mounted with a frozen draft for this test session.
  }, []);
  const lastPrompt = lines.findLastIndex((line) => line.prompt);
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 border-b p-2">
        <strong className="mr-auto px-2">Тест диалога</strong>
        <Button size="icon" variant="ghost" disabled={busy} aria-label="Начать заново" onClick={restart}>
          <RotateCcw />
        </Button>
        {close && <Button size="icon" variant="ghost" onClick={close} aria-label="Закрыть тест">
          <X />
        </Button>}
      </div>
      <div className="flex-1 space-y-2 overflow-auto bg-teal-100/60 p-3 dark:bg-teal-950/50" role="log">
        <p className="text-center text-xs text-muted-foreground">Без отправки в Telegram и «Сообщения»</p>
        {lines.map((line, i) => (
          <div key={i} className={"max-w-[92%] wrap-anywhere " + (line.mine ? "ml-auto" : "")}>
            <div
              className={
                "rounded-xl px-3 py-2 shadow-sm " +
                (line.mine
                  ? "rounded-br-sm bg-primary text-primary-foreground"
                  : line.staff
                    ? "border border-primary bg-accent"
                    : "rounded-bl-sm bg-card")
              }
            >
              {line.files?.map((file) => (
                <div key={file}>📎 {file}</div>
              ))}
              <ReplyPreview reply_text={line.text} parse_mode={line.html ? "HTML" : null} />
            </div>
            {[...new Set(line.buttons?.map((b) => b.row))].map((row) => (
              <div className="mt-1 flex gap-1" key={row}>
                {line.buttons
                  ?.filter((b) => b.row === row)
                  .map((b, j) => (
                    <button
                      className="flex-1 rounded-lg bg-teal-800 px-2 py-2 text-white disabled:opacity-50"
                      disabled={busy || (!!line.prompt && (i !== lastPrompt || !run.current))}
                      key={j}
                      onClick={() => void act(b.action, b.label)}
                    >
                      {b.label}
                    </button>
                  ))}
              </div>
            ))}
          </div>
        ))}
        <div ref={end} />
      </div>
      {error && (
        <p role="alert" className="p-2 text-destructive">
          {error}
        </p>
      )}
      <form
        className="flex gap-1 p-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim() || busy) return;
          const value = text;
          setText("");
          void act(() => {
            if (/^\/[a-z0-9_]{1,32}$/i.test(value)) return launch(value.slice(1).toLowerCase());
            const active = run.current;
            if (active) return preview(active.first, [...active.events, { kind: "text", value }]);
          }, value);
        }}
      >
        <Input
          aria-label="Ответ клиента"
          placeholder="Ответ или /команда"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Button size="icon" disabled={busy} aria-label="Отправить">
          <Send />
        </Button>
      </form>
    </div>
  );
}
