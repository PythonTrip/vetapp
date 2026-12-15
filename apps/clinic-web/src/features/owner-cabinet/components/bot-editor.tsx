import { BotQuestionnaire } from "./bot-questionnaire";
import { clearSurvey, newSurvey, syncIntroduction, writeSurvey } from "./questionnaire";
import { useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { apiUpload } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import { BotEditorPreview } from "./bot-editor-preview";
import { addPlugin, plugins, pluginType, type PluginType } from "./bot-plugins";
import { visitFields, visitSettings } from "./clinical-scenarios";
import { CommandFileList, type CommandFile } from "./command-file-list";
import { CommandReplyEditor } from "./command-reply-editor";
import { builtin, callback, entries, fallback, mode, plain, rename, type Command, type Draft, type Key, type Snapshot } from "./dialogue";

type Props = {
  manual: boolean;
  draft: Draft;
  name: string;
  onChange: (draft: Draft, name: string) => void;
  clinic: string;
  editable: boolean;
  occupied: string[];
  files: Snapshot["files"];
  onFilesChange: (files: Snapshot["files"]) => void;
  busy: boolean;
  onUploading: (value: boolean) => void;
};

const selectClass = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs";
const customKinds = ["message", "questionnaire", "price", "contact"] as const;

export function BotEditor(props: Props) {
  const command = entries(props.draft).find(item => item.name === props.name);
  if (!command) return <p>Команда не найдена.</p>;
  return <Editor key={props.clinic + ":" + (props.manual ? "~" : props.name)} {...props} command={command} />;
}

function Editor({ manual, draft, name, command, onChange, editable, busy, occupied, files, onFilesChange, onUploading }: Props & { command: Command }) {
  const [error, setError] = useState("");
  const [candidate, setCandidate] = useState(manual ? "" : name);
  const uploading = useRef(false);
  const [uploadPending, setUploadPending] = useState(false);
  const writable = editable && !busy;
  const kind = pluginType(draft, name);
  const visit = kind === "visit";
  const visitText = visitSettings(draft);
  const canRename = !builtin(name) && name !== fallback && !visit && kind !== "legacy";
  const survey = kind === "questionnaire";
  const reply = survey || !visit && mode(draft, name) !== "Диалог";
  const buttons = command.buttons ?? [];
  const routed = (button: Key) => Object.hasOwn(draft.flow.routes, callback(button, name));
  const attachments = (command.file_ids ?? []).flatMap(id => {
    const file = files.find(item => item.id === id);
    return file ? [file] : [];
  });

  function update(patch: Partial<Command>, base = draft) {
    const next = structuredClone(base);
    const target = name === fallback ? next.fallback : next.commands.find(item => item.name === name)!;
    Object.assign(target, patch);
    if (survey && !patch.plugin) syncIntroduction(next, name);
    if ((kind === "welcome" || kind === "visit") && "name" in target && !target.plugin) {
      target.plugin = { type: kind, version: 1, settings: {} };
    }
    onChange(next, name);
  }

  function enterName(value: string) {
    const nextName = value.replace(/^\//, "").toLowerCase();
    setCandidate(nextName);
    if (!manual) return;
    const taken = (name !== nextName && (draft.commands.some(item => item.name === nextName) ||
      Object.hasOwn(draft.flow.routes, nextName))) || occupied.includes(nextName);
    const valid = /^[a-z0-9_]{1,32}$/.test(nextName) && !taken;
    setError(valid ? "" : taken ? "Это имя уже используется." : "Укажите имя из латинских букв, цифр или знаков подчёркивания.");
    const next = structuredClone(draft);
    rename(next, name, valid ? nextName : "~");
    onChange(next, valid ? nextName : "~");
  }

  function applyName(event: React.FormEvent) {
    event.preventDefault();
    if (manual) return;
    const nextName = candidate.trim().toLowerCase();
    if (nextName === name) return;
    if (!/^[a-z0-9_]{1,32}$/.test(nextName)) return setError("Введите до 32 латинских букв, цифр или знаков подчёркивания.");
    if (builtin(nextName) || occupied.includes(nextName) || entries(draft).some(item => item.name === nextName) ||
      Object.hasOwn(draft.flow.routes, nextName)) return setError("Это имя уже используется.");
    setError("");
    const next = structuredClone(draft);
    rename(next, name, nextName);
    onChange(next, nextName);
  }

  async function upload(file: File) {
    if (!writable || uploading.current) return;
    setError("");
    if (file.size > 20 * 1024 * 1024) return setError("Размер файла должен быть не больше 20 МБ.");
    const body = new FormData();
    body.append("file", file);
    uploading.current = true;
    setUploadPending(true);
    onUploading(true);
    try {
      const path = name === fallback ? "/clinic-bot/unknown-command/files" : "/clinic-bot/commands/files";
      const result = await apiUpload<CommandFile>(path, body, "Не удалось загрузить файл.");
      onFilesChange([...files, result]);
      update({ file_ids: [...(command.file_ids ?? []), result.id] });
    } catch (cause) {
      setError(apiErrorMessage(cause));
    } finally {
      uploading.current = false;
      setUploadPending(false);
      onUploading(false);
    }
  }

  function appendButton(base: Draft, details: Pick<Extract<Key, { action: "command" }>, "command_name"> & { label: string }) {
    const row = Math.max(-1, ...buttons.map(button => button.row)) + 1;
    update({ buttons: [...buttons, { id: crypto.randomUUID(), ...details, action: "command", row, order: 0 }] }, base);
  }

  function addShortcut(type: "visit" | "price" | "questionnaire", label: string, target?: string) {
    setError("");
    if (target) return appendButton(draft, { command_name: target, label });
    try {
      const created = addPlugin(draft, type, occupied);
      if (type === "questionnaire") created.draft.commands.at(-1)!.show_in_menu = false;
      appendButton(created.draft, { command_name: created.name, label });
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  function changeButton(index: number, button: Key) {
    update({ buttons: buttons.map((item, i) => i === index ? button : item) });
  }

  return <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(300px,0.63fr)]">
    <div className="min-w-0 space-y-5">
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      <Card className="gap-4">
        <CardHeader><CardTitle className="text-base">Настройки команды</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {name !== fallback && <>
            <form onSubmit={applyName} className="flex items-end gap-2">
              <label className="grid min-w-0 flex-1 gap-1 text-sm">Имя команды
                <div className="relative"><span aria-hidden className="absolute inset-y-0 left-3 flex items-center text-muted-foreground">/</span>
                  <Input aria-label="Имя команды" className="pl-6" maxLength={32} value={candidate} disabled={!writable || !canRename}
                    placeholder="например, feedback" onChange={event => enterName(event.target.value)} />
                </div>
              </label>
              {!manual && canRename && candidate.trim().toLowerCase() !== name && <Button variant="outline" type="submit" disabled={!writable}>Применить имя</Button>}
            </form>
            <label className="grid gap-1 text-sm">Название в меню Telegram
              <Input maxLength={256} value={command.menu_label} disabled={!writable} onChange={event => update({ menu_label: event.target.value })} />
            </label>
          </>}
          {name !== fallback && customKinds.some(type => type === kind) && !builtin(name) && <label className="grid gap-1 text-sm">Тип команды
            <select className={selectClass} value={kind} disabled={!writable} onChange={event => {
              const type = event.target.value as PluginType;
              if (type === "questionnaire") {
                if (occupied.includes(name)) return setError("Команда занята действующим сценарием.");
                onChange(writeSurvey(draft, name, newSurvey()), name);
                return;
              }
              const base = structuredClone(draft);
              if (survey) {
                if (!window.confirm("Сменить тип команды и удалить вопросы анкеты из черновика?")) return;
                clearSurvey(base, name);
              }
              const addContact = type === "contact" && buttons.length < 15 && !buttons.some(button => button.action === "contact_clinic");
              update({
                plugin: { type, version: 1, settings: {} },
                buttons: addContact ? [...buttons, {
                  id: crypto.randomUUID(), action: "contact_clinic", label: "Написать в клинику",
                  order: 0, row: Math.max(-1, ...buttons.map(button => button.row)) + 1,
                }] : buttons,
              }, base);
            }}>
              {customKinds.map(type => <option key={type} value={type}>{plugins[type].title}</option>)}
            </select>
          </label>}
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-primary" checked={command.enabled !== false}
              disabled={!writable || builtin(name)} onChange={event => update({ enabled: event.target.checked })} />
            {name === fallback ? "Отвечать на неизвестные команды" : "Команда включена"}
          </label>
          {name !== fallback && <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-primary" checked={command.show_in_menu !== false}
              disabled={!writable} onChange={event => update({ show_in_menu: event.target.checked })} /> Показывать в меню Telegram
          </label>}
        </CardContent>
      </Card>
      {kind === "legacy" && Object.hasOwn(draft.flow.routes, name) &&
        <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-primary" checked={reply} disabled={!writable} onChange={() => {
          const next = structuredClone(draft);
          next.flow.introductions = reply ? next.flow.introductions.filter(item => item !== name) : [...next.flow.introductions, name];
          onChange(next, name);
        }} />Отправлять сообщение и кнопки перед диалогом</label>}
      {survey && <BotQuestionnaire draft={draft} name={name} editable={writable} onChange={next => onChange(next, name)} />}
      {visit && <Card className="gap-4">
        <CardHeader><CardTitle className="text-base">Диалог записи</CardTitle><p className="text-sm text-muted-foreground">Время согласует сотрудник клиники.</p></CardHeader>
        <CardContent className="space-y-3">
          {visitFields.map(({ step, label }) => <label key={step} className="grid gap-1.5 text-sm">{label}
            <Textarea disabled={!writable} maxLength={4096} value={visitText[step]} onChange={event => {
              const next = structuredClone(draft);
              next.flow.steps[step].text = event.target.value;
              const target = next.commands.find(item => item.name === name)!;
              target.plugin ??= { type: "visit", version: 1, settings: {} };
              onChange(next, name);
            }} />
          </label>)}
        </CardContent>
      </Card>}
      {reply && <Card className="gap-4">
        <CardHeader><CardTitle className="text-base">{survey ? "Вступление к анкете (необязательно)" : kind === "price" ? "Стоимость услуг" : "Сообщение клиенту"}</CardTitle></CardHeader>
        <CardContent className="space-y-5">
          <CommandReplyEditor document={command.reply_document} editable={writable} savedText={plain(command.reply_document)}
            onChange={reply_document => update({ reply_document })} />
          <CommandFileList files={attachments} editable={writable} uploading={uploadPending}
            onUpload={file => void upload(file)} onChange={next => {
              const missing = (command.file_ids ?? []).filter(id => !files.some(file => file.id === id));
              update({ file_ids: [...next.map(file => file.id), ...missing] });
            }} />
        </CardContent>
      </Card>}
      {reply && <Card className="gap-4">
          <CardHeader>
            <CardTitle className="text-base">Кнопки под сообщением</CardTitle>
            <p className="text-sm text-muted-foreground">По нажатию бот может открыть другую команду, предложить анкету или передать запрос сотруднику.</p>
          </CardHeader>
        <CardContent className="space-y-3">
          {!survey && name !== fallback && <div className="flex flex-wrap gap-2">
            {([{ type: "visit", label: "Записаться на приём" }, { type: "price", label: "Прайс-лист" }, { type: "questionnaire", label: "Заполнить анкету" }] as const).map(({ type, label }) => {
              const target = draft.commands.find(item => item.name !== name && item.enabled !== false && pluginType(draft, item.name) === type);
              if (kind === type) return null;
              const linked = buttons.some(button => button.action === "command" && button.command_name === target?.name);
              return <Button key={type} variant="secondary" size="sm" disabled={!writable || linked || buttons.length >= 15 || target?.enabled === false}
                onClick={() => addShortcut(type, label, target?.name)}>
                {!linked && <Plus />} {linked ? label : target ? "Добавить «" + label + "»" : "Создать команду и кнопку «" + label + "»"}
              </Button>;
            })}
          </div>}
          {buttons.length === 0 && <p className="text-sm text-muted-foreground">Кнопок пока нет.</p>}
          {buttons.map((button, index) => <div key={button.id ?? index} className="space-y-2 rounded-lg border bg-muted/20 p-3">
            <div className="flex items-end gap-2">
              <label className="grid min-w-0 flex-1 gap-1 text-sm">Текст кнопки
                <Input disabled={!writable || routed(button)} maxLength={64} value={button.label}
                  onChange={event => changeButton(index, { ...button, label: event.target.value })} />
              </label>
              {writable && !routed(button) && <Button size="icon" variant="ghost" aria-label={"Удалить кнопку " + button.label}
                onClick={() => update({ buttons: buttons.filter((_, i) => i !== index) })}><Trash2 /></Button>}
            </div>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_5rem]">
              <label className="grid gap-1 text-sm">Действие
                <select className={selectClass} disabled={!writable || routed(button)} value={button.action} onChange={event => {
                  const base = { id: button.id, label: button.label, order: button.order, row: button.row };
                  const action = event.target.value;
                  if (action === "url") changeButton(index, { ...base, action, url: "" });
                  if (action === "command") changeButton(index, { ...base, action, command_name: "" });
                  if (action === "contact_clinic") changeButton(index, { ...base, action });
                }}>
                  <option value="command">Показать ответ команды</option>
                  <option value="url">Открыть ссылку</option>
                  <option value="contact_clinic">Связаться с клиникой</option>
                </select>
              </label>
              <label className="grid gap-1 text-sm">Ряд
                <select className={selectClass} disabled={!writable || routed(button)} value={button.row}
                  onChange={event => changeButton(index, { ...button, row: Number(event.target.value), order: index })}>
                  {Array.from({ length: Math.max(button.row + 1, 15) }, (_, i) => <option key={i} value={i}>{i + 1}</option>)}
                </select>
              </label>
            </div>
            {button.action === "url" && <label className="grid gap-1 text-sm">Ссылка
              <Input type="url" placeholder="https://" disabled={!writable || routed(button)} value={button.url}
                onChange={event => changeButton(index, { ...button, url: event.target.value })} />
            </label>}
            {button.action === "command" && <label className="grid gap-1 text-sm">Команда
              <select className={selectClass} disabled={!writable || routed(button)} value={button.command_name}
                onChange={event => changeButton(index, { ...button, command_name: event.target.value })}>
                <option value="">Выберите команду</option>
                {!!button.command_name && !draft.commands.some(item => item.name === button.command_name) &&
                  <option value={button.command_name}>/{button.command_name} · недоступна</option>}
                {draft.commands.filter(item => item.name !== "~").map(item => <option key={item.name} value={item.name} disabled={item.enabled === false}>
                  /{item.name}{item.enabled === false ? " · выключена" : ""}
                </option>)}
              </select>
            </label>}
            {button.action === "command" && !routed(button) && pluginType(draft, button.command_name) === "questionnaire" &&
              <details className="text-sm">
                <summary className="cursor-pointer py-2 font-medium text-primary">Настроить анкету /{button.command_name}</summary>
                <BotQuestionnaire draft={draft} name={button.command_name} editable={writable} onChange={next => onChange(next, name)} />
              </details>}
          </div>)}
          {writable && <Button size="sm" variant="outline" disabled={buttons.length >= 15}
            onClick={() => appendButton(draft, { command_name: "", label: "" })}><Plus />Добавить кнопку</Button>}
        </CardContent>
      </Card>}
      {kind === "legacy" && name !== fallback && Object.values(draft.flow.steps).some(step => step.owner === name) && <Card className="gap-4">
        <CardHeader><CardTitle className="text-base">Шаги действующего сценария</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {Object.entries(draft.flow.steps).filter(([, step]) => step.owner === name && step.action !== "transition")
            .map(([id, step]) => <label className="grid gap-1.5 text-sm" key={id}>{step.name}
              <Textarea disabled={!writable || !!step.document} maxLength={4096} value={step.text} onChange={event => {
                const next = structuredClone(draft);
                next.flow.steps[id].text = event.target.value;
                onChange(next, name);
              }} />
            </label>)}
        </CardContent>
      </Card>}

    </div>
    <BotEditorPreview draft={draft} files={files} name={name} />
  </div>;
}
