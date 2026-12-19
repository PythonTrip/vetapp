"use client";

import { useState } from "react";
import {
  ArrowDown, ArrowRight, ArrowUp, CircleHelp, ClipboardList, CornerDownRight,
  List, MessageSquare, Paperclip, Pencil, Plus, Trash2, Type, UserRound, X,
} from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import { CommandFileList } from "./command-file-list";
import { CommandReplyEditor } from "./command-reply-editor";
import { plain, type Command, type Draft, type Key, type Snapshot } from "./dialogue";
import type { ScenarioStep } from "./scenario-model";

const stepTypes = {
  message: { icon: MessageSquare, title: "Сообщение", description: "Текст, файл и кнопки действий" },
  question: { icon: CircleHelp, title: "Вопрос", description: "Свободный ответ или выбор кнопкой" },
  form: { icon: ClipboardList, title: "Анкета", description: "Набор вопросов из библиотеки" },
  handoff: { icon: UserRound, title: "Передать сотруднику", description: "Проверка и отправка собранных ответов" },
  jump: { icon: CornerDownRight, title: "Перейти к команде", description: "Продолжить разговор в другом сценарии" },
};

const selectClass = "h-9 min-w-0 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs focus-visible:outline-ring disabled:opacity-50";
const noteClass = "rounded-lg bg-muted/70 p-3 text-sm text-muted-foreground";

function textDocument(text: string): Command["reply_document"] {
  return { version: 1, blocks: text.split("\n").map(line => ({ text: line, marks: [], quote: false })) };
}

function isPlainMessage(step: ScenarioStep) {
  return step.type === "message" && !step.fileIds.length && !step.buttons.length &&
    step.document.blocks.every(block => !block.marks?.length && !block.quote);
}

function isPlacementValid(steps: ScenarioStep[]) {
  return steps.every((step, index) => {
    const remaining = steps.length - index - 1;
    if (step.type === "jump") return remaining === 0;
    if (step.type === "message" && step.buttons.length) {
      return step.buttons.some(button => button.action === "command" && button.command_name === "@next") ? remaining > 0 : remaining === 0;
    }
    if (step.type === "handoff") return remaining === 0 || (remaining === 1 && isPlainMessage(steps[index + 1]));
    return true;
  });
}

function CommandOptions({ draft, name, selected }: { draft: Draft; name: string; selected: string }) {
  const commands = draft.commands.filter(command => command.name !== name && command.enabled !== false);
  return <>
    <option value="">Выберите команду</option>
    {selected && !commands.some(command => command.name === selected) &&
      <option value={selected}>/{selected} · Недоступная команда</option>}
    {commands.map(command => <option key={command.name} value={command.name}>/{command.name} · {command.menu_label}</option>)}
  </>;
}

function MessageFields({ step, change, editable, final, afterHandoff, files, uploading, onUpload, draft, name, index }: {
  step: Extract<ScenarioStep, { type: "message" }>;
  change: (step: ScenarioStep) => void;
  editable: boolean;
  final: boolean;
  afterHandoff: boolean;
  files: Snapshot["files"];
  uploading: boolean;
  onUpload: (file: File) => void;
  draft: Draft;
  name: string;
  index: number;
}) {
  const hasFormatting = step.document.blocks.some(block => block.marks?.length || block.quote);
  const [formatting, setFormatting] = useState(false);
  const [showFiles, setShowFiles] = useState(false);
  const rich = hasFormatting || (formatting && !afterHandoff);
  const attachments = step.fileIds.flatMap(id => files.find(file => file.id === id) ?? []);

  function updateButtons(buttons: Key[]) {
    change({ ...step, buttons: buttons.map((button, order) => ({ ...button, order })) });
  }

  function changeButton(buttonIndex: number, button: Key) {
    updateButtons(step.buttons.map((value, i) => i === buttonIndex ? button : value));
  }

  return <>
    {rich ? <CommandReplyEditor document={step.document} editable={editable} savedText={plain(step.document)}
      onChange={document => change({ ...step, document })} /> :
      <Textarea rows={3} aria-label={`Сообщение ${index + 1}`} placeholder="Текст для клиента" disabled={!editable}
        value={plain(step.document)} onChange={event => change({ ...step, document: textDocument(event.target.value) })} />}
    {step.buttons.map((button, buttonIndex) => {
      const action = button.action === "command" ? button.command_name ?? "" : button.action;
      return <div key={button.id ?? buttonIndex} className="grid gap-2 rounded-lg border p-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] sm:items-center">
        <Input aria-label={`Текст кнопки ${buttonIndex + 1}`} placeholder="Текст кнопки" maxLength={64}
          disabled={!editable} value={button.label}
          onChange={event => changeButton(buttonIndex, { ...button, label: event.target.value })} />
        <ArrowRight aria-hidden className="hidden size-4 text-muted-foreground sm:block" />
        <select aria-label={`Действие кнопки ${buttonIndex + 1}`} className={selectClass} disabled={!editable}
          value={action} onChange={event => {
            const value = event.target.value;
            const base = { id: button.id, label: button.label, order: button.order, row: button.row };
            if (value === "contact_clinic") changeButton(buttonIndex, { ...base, action: "contact_clinic" });
            else if (value === "url") changeButton(buttonIndex, { ...base, action: "url", url: "" });
            else changeButton(buttonIndex, { ...base, action: "command", command_name: value });
          }}>
          <CommandOptions draft={draft} name={name} selected={button.action === "command" && button.command_name !== "@next" ? button.command_name : ""} />
          {name !== "?" && <option value="@next">Следующий шаг</option>}
          <option value="contact_clinic">Связаться с клиникой</option>
          <option value="url">Открыть ссылку</option>
        </select>
        {editable && <Button type="button" variant="ghost" size="icon" aria-label={`Удалить кнопку ${buttonIndex + 1}`}
          onClick={() => updateButtons(step.buttons.filter((_, i) => i !== buttonIndex))}><X /></Button>}
        {button.action === "url" && <Input className="sm:col-span-full" type="url" placeholder="https://"
          aria-label={`Ссылка кнопки ${buttonIndex + 1}`} disabled={!editable} value={button.url ?? ""}
          onChange={event => changeButton(buttonIndex, { ...button, url: event.target.value })} />}
      </div>;
    })}
    {(showFiles || step.fileIds.length > 0) && <CommandFileList files={attachments} editable={editable && !afterHandoff}
      uploading={uploading} onUpload={onUpload} onChange={values => {
        const missing = step.fileIds.filter(id => !files.some(file => file.id === id));
        change({ ...step, fileIds: [...values.map(file => file.id), ...missing] });
      }} />}
    {editable && !afterHandoff && <div className="flex flex-wrap gap-2">
      {step.buttons.length < (final && index === 0 ? 15 : 12) && <Button type="button" variant="outline" size="sm" onClick={() =>
        updateButtons([...step.buttons, {
          action: "command", command_name: final ? "" : "@next", label: "", order: step.buttons.length,
          row: Math.max(-1, ...step.buttons.map(button => button.row)) + 1,
        }])}><Plus />Добавить кнопку</Button>}
      {!showFiles && !step.fileIds.length && <Button type="button" variant="outline" size="sm"
        onClick={() => setShowFiles(true)}><Paperclip />Прикрепить файл</Button>}
      {!hasFormatting && <Button type="button" variant="ghost" size="sm" aria-pressed={formatting}
        onClick={() => setFormatting(!formatting)}><Type />Форматирование</Button>}
    </div>}
    {!final && index > 0 && !step.buttons.length && <p className="text-sm text-muted-foreground">Клиент нажмёт «Далее», чтобы продолжить сценарий.</p>}
  </>;
}

function QuestionFields({ step, index, editable, change }: {
  step: Extract<ScenarioStep, { type: "question" }>;
  index: number;
  editable: boolean;
  change: (step: ScenarioStep) => void;
}) {
  const choosing = step.options.length > 0;
  function options(values: string[]) {
    change({ ...step, options: values });
  }

  return <>
    <Textarea rows={2} aria-label={`Вопрос ${index + 1}`} placeholder="Что спросить у клиента?" disabled={!editable}
      value={step.text} onChange={event => change({ ...step, text: event.target.value })} />
    <div className="flex flex-wrap gap-2" role="group" aria-label="Тип ответа">
      <Button type="button" variant={choosing ? "outline" : "default"} size="sm" disabled={!editable}
        aria-pressed={!choosing} onClick={() => options([])}><Type />Свободный текст</Button>
      <Button type="button" variant={choosing ? "default" : "outline"} size="sm" disabled={!editable}
        aria-pressed={choosing} onClick={() => { if (!choosing) options(["Да", "Нет"]); }}><List />Выбор кнопкой</Button>
    </div>
    {step.options.map((option, i) => <div key={i} className="flex gap-2">
      <Input aria-label={`Вариант ${i + 1}`} placeholder="Текст варианта" maxLength={64} value={option}
        disabled={!editable} onChange={event => options(step.options.map((value, j) => i === j ? event.target.value : value))} />
      {editable && step.options.length > 2 && <Button type="button" variant="ghost" size="icon"
        aria-label={`Удалить вариант ${i + 1}`} onClick={() => options(step.options.filter((_, j) => i !== j))}><X /></Button>}
    </div>)}
    {editable && choosing && step.options.length < 12 && <Button className="justify-self-start" type="button" variant="ghost"
      size="sm" onClick={() => options([...step.options, ""])}><Plus />Добавить вариант</Button>}
  </>;
}

export function ScenarioSteps({ draft, name, steps, onChange, editable, formOnly, onForm, files, onUpload, uploading }: {
  draft: Draft;
  name: string;
  steps: ScenarioStep[];
  onChange: (steps: ScenarioStep[]) => void;
  editable: boolean;
  formOnly: boolean;
  onForm: (index: number, id?: string) => void;
  files: Snapshot["files"];
  onUpload: (index: number, file: File) => void;
  uploading: boolean;
}) {
  const [picker, setPicker] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const forms = draft.flow.forms ?? {};
  const handoff = steps.findIndex(step => step.type === "handoff");
  const terminal = steps.findIndex(step => step.type === "handoff" || step.type === "jump" ||
    (step.type === "message" && step.buttons.length > 0 && !step.buttons.some(button => button.action === "command" && button.command_name === "@next")));
  const terminalType = steps[terminal]?.type;
  const canFinishHandoff = terminalType === "handoff" && terminal === steps.length - 1;

  function moved(index: number, direction: number) {
    const next = [...steps];
    const destination = index + direction;
    [next[index], next[destination]] = [next[destination], next[index]];
    return next;
  }

  function add(type: ScenarioStep["type"], afterHandoff = false) {
    const templates = {
      message: { type: "message", document: textDocument(""), fileIds: [], buttons: [] },
      question: { type: "question", text: "", options: [] },
      form: { type: "form", formId: Object.keys(forms)[0] ?? "" },
      handoff: { type: "handoff", text: "Проверьте ответы перед отправкой в клинику." },
      jump: { type: "jump", target: "" },
    } satisfies Record<ScenarioStep["type"], ScenarioStep>;
    const index = terminal < 0 || afterHandoff ? steps.length : terminal;
    onChange([...steps.slice(0, index), templates[type], ...steps.slice(index)]);
    setPicker(false);
    setAnnouncement(index < steps.length ? "Шаг добавлен перед завершающим действием." : `Добавлен шаг ${index + 1}.`);
  }

  return <section className="grid min-w-0 gap-4">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="font-semibold">{formOnly ? "Вопросы" : "Сценарий"}</h2>
      <span className="text-sm text-muted-foreground">{formOnly ? "Ответы клиента" : "По порядку сверху вниз"}</span>
    </div>
    {steps.map((step, index) => {
      const title = stepTypes[step.type].title;
      const change = (value: ScenarioStep) => onChange(steps.map((item, i) => i === index ? value : item));
      const form = step.type === "form" ? forms[step.formId] : undefined;
      const disabled = !editable || uploading;
      return <section key={`${index}-${step.type}`} className="relative grid min-w-0 gap-3 rounded-xl border bg-card p-4 shadow-xs [&+&]:before:absolute [&+&]:before:-top-[17px] [&+&]:before:left-[31px] [&+&]:before:h-4 [&+&]:before:border-l [&+&]:before:border-primary/25">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="grid size-8 place-items-center rounded-lg bg-primary/10 text-sm font-semibold text-primary">{index + 1}</span>
            <h3 className="text-sm font-semibold">{title}</h3>
          </div>
          {editable && <div className="flex gap-1">
            {index > 0 && <Button type="button" variant="ghost" size="icon" aria-label={`Переместить шаг ${index + 1} выше`}
              disabled={disabled || !isPlacementValid(moved(index, -1))}
              onClick={() => onChange(moved(index, -1))}><ArrowUp /></Button>}
            {index < steps.length - 1 && <Button type="button" variant="ghost" size="icon" aria-label={`Переместить шаг ${index + 1} ниже`}
              disabled={disabled || !isPlacementValid(moved(index, 1))}
              onClick={() => onChange(moved(index, 1))}><ArrowDown /></Button>}
            <Button type="button" variant="ghost" size="icon" className="text-destructive" aria-label={`Удалить шаг ${index + 1}`}
              disabled={disabled} onClick={() => onChange(steps.filter((_, i) => i !== index))}><Trash2 /></Button>
          </div>}
        </div>
        {step.type === "message" && <MessageFields {...{ step, change, files, uploading, draft, name, index }}
          editable={!disabled} final={index === steps.length - 1}
          afterHandoff={handoff >= 0 && index > handoff} onUpload={file => onUpload(index, file)} />}
        {step.type === "question" && <QuestionFields {...{ step, index, change }} editable={!disabled} />}
        {step.type === "form" && <>
          <select className={selectClass} aria-label="Анкета" disabled={disabled} value={step.formId}
            onChange={event => change({ ...step, formId: event.target.value })}>
            <option value="">Выберите анкету</option>
            {step.formId && !form && <option value={step.formId}>Недоступная анкета</option>}
            {Object.entries(forms).map(([id, value]) => <option key={id} value={id}>{value.title}</option>)}
          </select>
          <div className="flex flex-wrap gap-2">
            {form && <Button type="button" variant="ghost" size="sm" disabled={uploading}
              onClick={() => onForm(index, step.formId)}><Pencil />
              {editable ? `Изменить вопросы (${form.questions.length})` : `Посмотреть вопросы (${form.questions.length})`}
            </Button>}
            {editable && <Button type="button" variant="outline" size="sm" disabled={uploading}
              onClick={() => onForm(index)}><Plus />Создать анкету</Button>}
          </div>
          {form && <p className="text-sm text-muted-foreground">Общая анкета. Изменения будут видны во всех командах, которые её используют.</p>}
        </>}
        {step.type === "jump" && <select className={selectClass} aria-label="Перейти к команде" disabled={disabled}
          value={step.target} onChange={event => change({ ...step, target: event.target.value })}>
          <CommandOptions draft={draft} name={name} selected={step.target} />
        </select>}
        {step.type === "handoff" && <p className={noteClass}>Клиент проверит ответы и подтвердит отправку. Сотрудник получит их в разделе «Сообщения».</p>}
      </section>;
    })}
    {editable && name !== "?" && <Button type="button" variant="outline" className="w-full border-dashed text-primary" disabled={uploading || (formOnly && steps.length >= 399)}
      onClick={() => formOnly ? add("question") : setPicker(true)}><Plus />{formOnly ? "Добавить вопрос" : "Добавить шаг"}</Button>}
    <span className="sr-only" role="status">{announcement}</span>
    <Dialog open={picker && editable} onOpenChange={setPicker}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Добавить шаг</DialogTitle>
          <DialogDescription>Выберите, что бот сделает на этом шаге.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          {(Object.keys(stepTypes) as ScenarioStep["type"][]).map(type => {
            const { icon: Icon, title, description } = stepTypes[type];
            return <Button key={type} type="button" variant="outline" className="h-auto justify-start gap-3 p-3 text-left whitespace-normal"
              disabled={terminal >= 0 && (type === "jump" || type === "handoff")} onClick={() => add(type)}>
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Icon /></span>
              <span>{title}<span className="block text-sm font-normal text-muted-foreground">{description}</span></span>
            </Button>;
          })}
          {canFinishHandoff && <Button type="button" variant="outline" className="h-auto justify-start gap-3 p-3 text-left whitespace-normal"
            onClick={() => add("message", true)}><MessageSquare />
            <span>Сообщение после отправки<span className="block text-sm font-normal text-muted-foreground">Простой текст после передачи ответов сотруднику</span></span>
          </Button>}
        </div>
      </DialogContent>
    </Dialog>
  </section>;
}
