import { Bold, Italic, Link, List, ListOrdered, Quote, Underline } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { components } from "@vetdietderm/api-contract";
import { apiRequest } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";

export type ReplyDocument = components["schemas"]["ReplyDocument"];
type Paragraph = components["schemas"]["ReplyParagraph"];
type Mark = Paragraph["marks"][number];
type Preview = components["schemas"]["CommandReplyPreview"];
type Range = Pick<Mark, "start" | "end">;
type LinkDraft = Range & { href: string; block: Paragraph };

const newParagraph = (): Paragraph => ({ text: "", quote: false, marks: [] });
export const newReplyDocument = (): ReplyDocument => ({ version: 1, blocks: [newParagraph()] });

const styles = [
  { type: "bold", label: "Жирный", Icon: Bold },
  { type: "italic", label: "Курсив", Icon: Italic },
  { type: "underline", label: "Подчёркнутый", Icon: Underline },
] as const;

function changeText(block: Paragraph, text: string, caret: number): Paragraph {
  const original = Array.from(block.text);
  const before = Array.from(block.text.replace(/\r\n?/g, "\n"));
  const after = Array.from(text);
  const normalizedOffset = (offset: number) =>
    Array.from(original.slice(0, offset).join("").replace(/\r\n?/g, "\n")).length;
  const editEnd = Array.from(text.slice(0, caret)).length;
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > 0 && newEnd > editEnd && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  let start = 0;
  while (start < oldEnd && start < newEnd && before[start] === after[start]) start++;
  const delta = newEnd - oldEnd;
  const marks = block.marks.flatMap(mark => {
    const left = normalizedOffset(mark.start);
    const right = normalizedOffset(mark.end);
    if (right <= start) return [{ ...mark, start: left, end: right }];
    if (left >= oldEnd) return [{ ...mark, start: left + delta, end: right + delta }];
    if (left < start && right > oldEnd) return [{ ...mark, start: left, end: right + delta }];
    if (left < start) return [{ ...mark, start: left, end: start }];
    if (right > oldEnd) return [{ ...mark, start: newEnd, end: right + delta }];
    return [];
  });
  return { ...block, text, marks };
}

function applyMark(block: Paragraph, range: Range, mark?: Mark, onlyType?: Mark["type"]): Paragraph {
  const { start, end } = range;
  const marks = block.marks.flatMap(previous => {
    if (previous.end <= start || previous.start >= end || (onlyType && previous.type !== onlyType)) return [previous];
    return [
      ...(previous.start < start ? [{ ...previous, end: start }] : []),
      ...(previous.end > end ? [{ ...previous, start: end }] : []),
    ];
  });
  if (mark) marks.push(mark);
  return { ...block, marks: marks.sort((left, right) => left.start - right.start) };
}

export function ReplyPreview({ reply_text, parse_mode }: Preview) {
  const style = "whitespace-pre-wrap break-words [&_a]:text-primary [&_a]:underline [&_blockquote]:border-s-2 [&_blockquote]:ps-3";
  // HTML comes from the server's Telegram renderer, which escapes all user content.
  return parse_mode === "HTML"
    ? <div className={style} dangerouslySetInnerHTML={{ __html: reply_text }} />
    : <div className={style}>{reply_text}</div>;
}

function ParagraphEditor({ block, label, canRemove, onChange, onRemove }: {
  block: Paragraph;
  label: string;
  canRemove: boolean;
  onChange: (value: Paragraph) => void;
  onRemove: () => void;
}) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const linkInputId = useId();
  const [linkDraft, setLink] = useState<LinkDraft | null>(null);
  const link = linkDraft?.block === block ? linkDraft : null;

  function selection(): Range | null {
    const field = textarea.current;
    if (!field || field.selectionStart === field.selectionEnd) {
      field?.focus();
      return null;
    }
    // The DOM uses UTF-16 offsets and normalizes CRLF. The API uses Unicode code points.
    const offsets = [0];
    for (const character of block.text.match(/\r\n|[\s\S]/gu) ?? []) {
      offsets.push(offsets[offsets.length - 1] + Array.from(character).length);
    }
    return {
      start: offsets[Array.from(field.value.slice(0, field.selectionStart)).length],
      end: offsets[Array.from(field.value.slice(0, field.selectionEnd)).length],
    };
  }

  function toggleStyle(type: (typeof styles)[number]["type"]) {
    const range = selection();
    if (!range) return;
    const hasStyle = block.marks.some(mark => mark.type === type && mark.start <= range.start && mark.end >= range.end);
    onChange(applyMark(block, range, hasStyle ? undefined : { ...range, type }));
    textarea.current?.focus();
  }

  function insertListMarker(marker: "• " | "1. ") {
    const previous = block.text.match(/^(?:• |\d+\. )/)?.[0] ?? "";
    if (previous === marker) return;
    const stripped = applyMark(block, { start: 0, end: previous.length }).marks;
    const shift = marker.length - previous.length;
    onChange({
      ...block,
      text: marker + block.text.slice(previous.length),
      marks: stripped.map(mark => ({ ...mark, start: mark.start + shift, end: mark.end + shift })),
    });
    textarea.current?.focus();
  }

  function editLink() {
    const range = selection();
    if (!range) return;
    const existing = block.marks.find(mark => mark.type === "link" && mark.start <= range.start && mark.end >= range.end);
    setLink({ ...range, block, href: existing?.type === "link" ? existing.href : "" });
  }

  function closeLink(apply: boolean) {
    if (link && apply) {
      const { start, end, href } = link;
      onChange(href
        ? applyMark(block, { start, end }, { start, end, type: "link", href })
        : applyMark(block, { start, end }, undefined, "link"));
    }
    setLink(null);
    textarea.current?.focus();
  }

  return (
    <div className="grid gap-2">
      <div role="group" aria-label={`Форматирование: ${label}`} className="flex flex-wrap items-center gap-1">
        {styles.map(({ type, label: action, Icon }) =>
          <Button key={type} type="button" variant="ghost" size="icon" title={action} aria-label={action}
            disabled={link !== null} onClick={() => toggleStyle(type)}><Icon /></Button>
        )}
        <Button type="button" variant={block.quote ? "secondary" : "ghost"} size="icon" title="Цитата"
          aria-label="Цитата" aria-pressed={block.quote} disabled={link !== null}
          onClick={() => onChange({ ...block, quote: !block.quote })}><Quote /></Button>
        <Button type="button" variant="ghost" size="icon" title="Ссылка" aria-label="Ссылка"
          aria-expanded={link !== null} disabled={link !== null} onClick={editLink}><Link /></Button>
        <Button type="button" variant="ghost" size="icon" title="Маркированный список"
          aria-label="Маркированный список" disabled={link !== null} onClick={() => insertListMarker("• ")}><List /></Button>
        <Button type="button" variant="ghost" size="icon" title="Нумерованный список"
          aria-label="Нумерованный список" disabled={link !== null} onClick={() => insertListMarker("1. ")}><ListOrdered /></Button>
      </div>
      {link && <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={linkInputId}>Адрес ссылки</label>
        <Input id={linkInputId} autoFocus placeholder="https://" value={link.href} className="min-w-40 flex-1"
          onChange={event => setLink({ ...link, href: event.target.value })}
          onKeyDown={event => {
            if (event.key === "Enter" || event.key === "Escape") {
              event.preventDefault();
              closeLink(event.key === "Enter");
            }
          }} />
        <Button type="button" size="sm" variant="outline" onClick={() => closeLink(true)}>
          {link.href ? "Применить" : "Убрать ссылку"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => closeLink(false)}>Отмена</Button>
      </div>}
      <Textarea ref={textarea} aria-label={label} value={block.text} readOnly={link !== null}
        className={block.quote ? "border-s-4" : undefined}
        onChange={event => onChange(changeText(block, event.target.value, event.target.selectionEnd))} />
      {canRemove && <Button type="button" className="justify-self-start" variant="ghost" size="sm"
        onClick={onRemove}>Удалить абзац</Button>}
    </div>
  );
}

export function CommandReplyEditor({ document, editable, savedText, onChange }: {
  document: ReplyDocument;
  editable: boolean;
  savedText: string;
  onChange: (value: ReplyDocument) => void;
}) {
  const [pending, setPending] = useState(false);
  const [preview, setPreview] = useState<{ document: ReplyDocument; result: Preview }>();
  const [error, setError] = useState<{ document: ReplyDocument; message: string }>();

  async function showPreview() {
    setPending(true);
    setError(undefined);
    setPreview(undefined);
    try {
      const result = await apiRequest<Preview>("/clinic-bot/commands/preview", { method: "POST", body: document });
      setPreview({ document, result });
    } catch (cause) {
      setError({ document, message: apiErrorMessage(cause) });
    } finally {
      setPending(false);
    }
  }

  if (!editable) {
    const formatted = document.blocks.some(block => block.quote || block.marks.length > 0);
    return <div aria-label="Ответ бота" role="group">
      <ReplyPreview reply_text={savedText} parse_mode={formatted ? "HTML" : null} />
    </div>;
  }

  return (
    <div className="grid gap-2">
      <p>Ответ бота</p>
      <p className="text-sm text-muted-foreground">Выделите текст, чтобы изменить начертание или добавить ссылку.</p>
      {document.blocks.map((block, index) =>
        <ParagraphEditor key={index} block={block} canRemove={document.blocks.length > 1}
          label={index === 0 ? "Ответ бота" : `Абзац ${index + 1}`}
          onChange={value => onChange({ ...document, blocks: document.blocks.map((item, i) => i === index ? value : item) })}
          onRemove={() => onChange({ ...document, blocks: document.blocks.filter((_, i) => i !== index) })} />
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm"
          onClick={() => onChange({ ...document, blocks: [...document.blocks, newParagraph()] })}>Добавить абзац</Button>
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => void showPreview()}>
          {pending ? "Загрузка предпросмотра…" : "Предпросмотр"}
        </Button>
      </div>
      {error?.document === document && <p role="alert">{error.message}</p>}
      {preview?.document === document && <div role="status" className="rounded-md border bg-muted/40 p-3">
        <ReplyPreview {...preview.result} />
      </div>}
    </div>
  );
}
