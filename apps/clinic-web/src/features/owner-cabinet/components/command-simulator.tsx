import { useEffect, useId, useState } from "react";
import type { components } from "@vetdietderm/api-contract";
import { apiRequest } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { ReplyPreview, type ReplyDocument } from "./command-reply-editor";

type Preview = components["schemas"]["CommandReplyPreview"];
type SavedCommand = components["schemas"]["BotCommand"];
type SimulatorCommand = SavedCommand & { editorKey: string };
type CommandButton = NonNullable<SavedCommand["buttons"]>[number];
type Location = { editorKey: string; name: string };

const clinicAcknowledgement = "Запрос передан клинике. Сотрудник ответит в этом чате.";
const missingTarget = "Этот раздел больше недоступен.";

function plainReply(document: ReplyDocument) {
  return document.blocks.map(block => block.text).join("\n");
}

function isFormatted(document: ReplyDocument) {
  return document.blocks.some(block => block.quote || block.marks.length > 0);
}

function sameDocument(left: ReplyDocument, right: ReplyDocument) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function buttonRows(buttons: CommandButton[]) {
  const grouped = new Map<number, CommandButton[]>();
  for (const button of buttons) {
    const row = grouped.get(button.row);
    if (row) row.push(button);
    else grouped.set(button.row, [button]);
  }
  return [...grouped.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([row, items]) => ({
      row,
      items: [...items].sort((left, right) => left.order - right.order),
    }));
}

function isPreview(value: unknown): value is Preview {
  if (typeof value !== "object" || value === null) return false;
  const item = value as { reply_text?: unknown; parse_mode?: unknown };
  return typeof item.reply_text === "string" && (item.parse_mode === "HTML" || item.parse_mode === null);
}

export function CommandSimulator({ commands, savedCommands, initialKey }: {
  initialKey?: string;
  commands: SimulatorCommand[];
  savedCommands: SavedCommand[];
}) {
  const titleId = useId();
  const [location, setLocation] = useState<Location | null>({ editorKey: initialKey ?? "start", name: initialKey ?? "start" });
  const [notice, setNotice] = useState<string | null>(null);
  const [remote, setRemote] = useState<{ key: string; result: Preview } | null>(null);
  const [remoteError, setRemoteError] = useState("");
  const command = location
    ? commands.find(item => item.editorKey === location.editorKey)
      ?? commands.find(item => item.name.toLowerCase() === location.name.toLowerCase())
    : undefined;
  const savedCommand = command ? savedCommands.find(item => item.name === command.editorKey) : undefined;
  const unchanged = command !== undefined && savedCommand !== undefined
    && sameDocument(savedCommand.reply_document, command.reply_document);
  const formatted = command ? isFormatted(command.reply_document) : false;
  const draftText = command ? plainReply(command.reply_document) : "";
  const needsRemote = command !== undefined && !unchanged && formatted && draftText.trim().length > 0;
  const previewKey = needsRemote ? JSON.stringify(command.reply_document) : "";

  useEffect(() => {
    if (!previewKey) return;
    const document = JSON.parse(previewKey) as ReplyDocument;
    let cancelled = false;
    setRemote(null);
    setRemoteError("");
    apiRequest<Preview>("/clinic-bot/commands/preview", { method: "POST", body: document })
      .then(result => {
        if (cancelled) return;
        if (isPreview(result)) setRemote({ key: previewKey, result });
        else setRemoteError("Не удалось показать ответ");
      })
      .catch(cause => {
        if (!cancelled) setRemoteError(apiErrorMessage(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [previewKey]);

  function openCommand(name: string) {
    setNotice(null);
    const key = name.trim().toLowerCase();
    const target = key ? commands.find(item => item.name.toLowerCase() === key) : undefined;
    setLocation(target ? { editorKey: target.editorKey, name: target.name } : null);
  }

  function press(button: CommandButton) {
    if (button.action === "contact_clinic") {
      setNotice(clinicAcknowledgement);
      return;
    }
    if (button.action === "url") {
      setNotice(button.url);
      return;
    }
    openCommand(button.command_name);
  }

  const localPreview: Preview | null = !command ? null : unchanged
    ? { reply_text: savedCommand.reply_text, parse_mode: formatted ? "HTML" : null }
    : { reply_text: draftText, parse_mode: null };
  const remotePreview = remote?.key === previewKey ? remote.result : null;

  return (
    <section role="region" aria-labelledby={titleId} className="space-y-3 rounded-xl bg-primary/[0.07] p-4 text-sm wrap-anywhere">
      <h2 id={titleId} className="text-base font-medium">Проверка команд</h2>
      {command && localPreview ? <>
        <select aria-label="Команда для проверки" value={command.editorKey}
          className="h-10 w-full rounded-md border bg-card px-2 text-sm font-medium focus-visible:outline-ring"
          onChange={event => {
            const target = commands.find(item => item.editorKey === event.target.value);
            if (!target) return;
            setNotice(null);
            setLocation({ editorKey: target.editorKey, name: target.name });
          }}>
          {commands.map((item, index) => <option key={item.editorKey} value={item.editorKey}>
            {item.name ? "/" + item.name : "Новая команда " + (index + 1)}
          </option>)}
        </select>
        {needsRemote
          ? remotePreview
            ? <ReplyPreview {...remotePreview} />
            : remoteError
              ? <p role="alert">{remoteError}</p>
              : <p>Загрузка предпросмотра…</p>
          : <ReplyPreview {...localPreview} />}
        {(command.files ?? []).length > 0 && <ol aria-label="Вложения" className="grid gap-1">
          {(command.files ?? []).map(file => <li key={file.id} className="break-all">{file.file_name}</li>)}
        </ol>}
        <div className="grid gap-2">
          {buttonRows(command.buttons ?? []).map(({ row, items }) => (
            <div key={row} className="flex flex-wrap gap-2">
              {items.map((button, index) => (
                <Button key={button.id ?? `${row}-${button.order}-${index}`} type="button" variant="outline" className="h-auto max-w-full whitespace-normal wrap-anywhere"
                  onClick={() => press(button)}>
                  {button.label}
                </Button>
              ))}
            </div>
          ))}
        </div>
        {notice && <p role="status" className="break-all rounded-md border bg-muted/40 p-3">{notice}</p>}
      </> : <>
        <p>{missingTarget}</p>
        <Button type="button" variant="outline" onClick={() => openCommand("start")}>/start</Button>
      </>}
    </section>
  );
}
