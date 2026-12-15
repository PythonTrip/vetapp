import { useState } from "react";
import { ArrowLeft, ExternalLink, Paperclip, RotateCcw, Send } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";
import { Simulator } from "./dialogue-simulator";
import { FormattedReply } from "./command-reply-editor";
import { callback, entries, fallback, mode, plain, type Draft, type Key, type Snapshot } from "./dialogue";

export function BotEditorPreview({ draft, name, files }: { draft: Draft; name: string; files: Snapshot["files"] }) {
  const [history, setHistory] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [test, setTest] = useState<{ name: string; route?: string; choice?: number }>();
  const active = history.at(-1) ?? name;
  const command = entries(draft).find(item => item.name === active);
  const first = draft.flow.steps[draft.flow.routes[active]];
  const intro = mode(draft, active) !== "Диалог";
  const text = command && (intro ? plain(command.reply_document) : first?.text);
  const buttons = intro ? [...(command?.buttons ?? [])].sort((a, b) => a.row - b.row || a.order - b.order) : [];
  function click(button: Key) {
    setNotice("");
    if (button.action !== "url" && Object.hasOwn(draft.flow.routes, callback(button, active))) {
      setTest({ name: active, route: draft.flow.routes[callback(button, active)] });
      return;
    }
    if (button.action === "contact_clinic") {
      setNotice("Запрос передан клинике. Сотрудник ответит в этом чате.");
      return;
    }
    if (button.action === "command") {
      const target = draft.commands.find(item => item.name === button.command_name);
      if (!target || target.enabled === false) {
        setNotice("Команда недоступна. Проверьте, что она включена.");
        return;
      }
      setHistory([...history, target.name]);
    }
  }
  return (
    <aside className="self-start overflow-hidden rounded-xl border bg-card lg:sticky lg:top-5" aria-label="Предпросмотр Telegram">
      <div className="flex items-center gap-3 border-b px-4 py-3">
        <div className="grid size-9 place-items-center rounded-full bg-sky-500 text-white"><Send className="size-4" /></div>
        <div className="flex-1">
          <h2 className="font-semibold">Предпросмотр Telegram</h2>
          <p className="text-xs text-muted-foreground">Чат владельца</p>
        </div>
        {!!history.length && <Button variant="ghost" size="icon" aria-label="Вернуться к предыдущему ответу" onClick={() => {setHistory(history.slice(0, -1)); setNotice("");}}><ArrowLeft /></Button>}
        <Button variant="ghost" size="icon" aria-label="Начать просмотр заново" onClick={() => {setHistory([]); setNotice("");}}><RotateCcw /></Button>
      </div>
      <div className="min-h-64 space-y-3 bg-sky-100/60 p-4 dark:bg-sky-950/40" aria-live="polite">
        <div className="ml-auto w-fit max-w-full wrap-anywhere rounded-xl rounded-br-sm bg-sky-700 px-3 py-2 text-sm text-white">{active === "~" ? "/команда" : active === fallback ? "/unknown" : "/" + active}</div>
        {command?.enabled === false && <p className="text-xs text-muted-foreground">Команда выключена</p>}
        <div className="w-fit max-w-[95%] space-y-2 rounded-xl rounded-bl-sm bg-card px-3 py-2 shadow-sm">
          {intro && command?.reply_document.blocks.some(block => block.quote || block.marks.length)
            ? <div className="text-sm wrap-anywhere"><FormattedReply document={command.reply_document} /></div>
            : (text || !(intro ? command?.file_ids : first?.file_ids)?.length) &&
              <p className="text-sm whitespace-pre-wrap wrap-anywhere">{text || (command ? "Здесь появится ответ команды" : "Команда недоступна")}</p>}
          {(intro ? command?.file_ids : first?.file_ids)?.map(id => (
            <div className="flex items-center gap-2 text-sm wrap-anywhere" key={id}><Paperclip className="size-4 shrink-0" />{files.find(file => file.id === id)?.file_name ?? "Файл"}</div>
          ))}
        </div>
        {[...new Set(buttons.map(button => button.row))].map(row => <div className="flex gap-1.5" key={row}>
          {buttons.filter(button => button.row === row).map((button, index) => {
            const classes = "flex min-w-0 flex-1 items-center justify-center gap-1 rounded-lg bg-sky-800 px-2 py-2 text-center text-xs text-white wrap-anywhere hover:bg-sky-900";
            return button.action === "url" && /^(https:\/\/)/i.test(button.url.trim()) ?
              <a className={classes} href={button.url} key={button.id ?? index} target="_blank" rel="noreferrer">{button.label}<ExternalLink className="size-3 shrink-0" /></a> :
              <button type="button" className={classes} key={button.id ?? index} onClick={() => button.action === "url" ? setNotice("Укажите корректную ссылку.") : click(button)}>{button.label || "Кнопка"}</button>;
          })}
        </div>)}
        {command?.plugin?.type === "questionnaire" && first && <>
          {intro && <div className="w-fit whitespace-pre-wrap rounded-xl bg-card px-3 py-2 text-sm">{first.text}</div>}
          {first.action === "choice" ? first.options?.map((option, index) =>
            <button type="button" key={index} disabled={active === "~" || command.enabled === false} onClick={() => setTest({ name: active, choice: index })}
              className="block w-full rounded-lg bg-sky-800 px-2 py-2 text-sm text-white">{option.text || "Вариант " + (index + 1)}</button>) :
            <p className="text-xs text-muted-foreground">Клиент отвечает текстом</p>}
        </>}
        {notice && <p className="rounded-xl rounded-bl-sm bg-card p-3 text-sm" role="status">{notice}</p>}
      </div>
      <div className="border-t p-3">
        <Button variant="outline" className="w-full" disabled={active === "~"} onClick={() => setTest({ name: active })}>Тестовый диалог</Button>
      </div>
      <Dialog open={!!test} onOpenChange={open => {if (!open) setTest(undefined);}}>
        <DialogContent className="gap-2">
          <DialogTitle>Тестовый диалог</DialogTitle>
          <DialogDescription>Проверьте сценарий от лица владельца питомца.</DialogDescription>
          {test && <div className="h-[min(56vh,30rem)] overflow-hidden rounded-lg border"><Simulator d={test.route ? { ...draft, flow: { ...draft.flow, routes: { ...draft.flow.routes, [test.name]: test.route }, introductions: draft.flow.introductions.filter(item => item !== test.name) } } : draft} files={files} start={test.name} initialChoice={test.choice} show={() => {}} /></div>}
        </DialogContent>
      </Dialog>
    </aside>
  );
}


