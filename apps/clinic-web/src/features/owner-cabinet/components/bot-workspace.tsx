import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, RotateCcw, Send } from "lucide-react";
import { apiRequest, apiUpload } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Switch } from "@/shared/ui/switch";
import { Textarea } from "@/shared/ui/textarea";
import { BotDashboard, type Tab } from "./bot-dashboard";
import { formEditor, formKey, formUsers, newCommand, removeCommand, type EditorState } from "./bot-plugins";
import { Simulator } from "./dialogue-simulator";
import { builtin, fallback, normalize, problems, rename, sync, type Draft, type Snapshot } from "./dialogue";
import { readScenario, saveForm, writeScenario } from "./scenario-model";
import { ScenarioSteps } from "./scenario-steps";

const path = "/clinic-bot/builder";
type Props = { clinic: string; editable: boolean; notifications?: React.ReactNode };

export function BotWorkspace(props: Props) {
  const query = useQuery({
    queryKey: ["builder", props.clinic], queryFn: () => apiRequest<Snapshot>(path),
    refetchOnWindowFocus: false,
  });
  if (!query.data) return <div className="p-6" role="status">
    {query.isError ? <>{apiErrorMessage(query.error)} <Button variant="outline" onClick={() => query.refetch()}>Повторить</Button></> : "Загружаем команды…"}
  </div>;
  return <Workspace {...props} initial={query.data} />;
}

function compileEditor(draft: Draft, editor: EditorState, occupied: string[]): Draft {
  const { original, name, title, steps } = editor;
  if (editor.formId) {
    return saveForm(draft, editor.formId, {
      title: title.trim(),
      questions: steps.flatMap(step => step.type === "question" ? [{ text: step.text, options: step.options }] : []),
    });
  }
  const next = structuredClone(draft);
  if (editor.templateForm && steps.some(step => step.type === "form" && step.formId === editor.templateForm?.id)) {
    const { id, form } = editor.templateForm;
    if (!Object.hasOwn(next.flow.forms ?? {}, id)) next.flow.forms = { ...next.flow.forms, [id]: form };
  }
  if (editor.complex) {
    for (const [id, value] of Object.entries(editor.stepTexts ?? {})) {
      const step = next.flow.steps[id];
      if (!value.trim() && !step.file_ids?.length) throw Error("Заполните текст шага.");
      step.text = value;
    }
    return next;
  }
  if (original === fallback) {
    next.fallback.enabled = editor.enabled;
    return sync(writeScenario(next, fallback, steps));
  }
  if (!/^[a-z0-9_]{1,32}$/.test(name)) throw Error("Введите имя команды латиницей, используя цифры и подчёркивание.");
  if (!title.trim() || title.length > 256) throw Error("Введите название команды.");
  if (name !== original && (occupied.includes(name) || Object.hasOwn(next.flow.routes, name) || next.commands.some(c => c.name === name))) {
    throw Error("Это имя уже используется.");
  }
  if (original && original !== name) rename(next, original, name);
  let command = next.commands.find(c => c.name === name);
  if (!command) {
    if (next.commands.length >= 100) throw Error("Достигнут лимит команд.");
    command = { name, menu_label: title, reply_document: { version: 1, blocks: [] } };
    next.commands.push(command);
  }
  Object.assign(command, { menu_label: title.trim(), enabled: editor.enabled, show_in_menu: editor.visible });
  return sync(writeScenario(next, name, steps));
}

function Workspace({ initial, clinic, editable, notifications }: Props & { initial: Snapshot }) {
  const client = useQueryClient();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(() => normalize(initial.draft));
  const [files, setFiles] = useState(initial.files);
  const [tab, setTab] = useState<Tab>("commands");
  const [editor, setEditor] = useState<EditorState>();
  const [parent, setParent] = useState<{ editor: EditorState; index: number; changed: boolean }>();
  const [changed, setChanged] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const busy = pending || uploading;
  const writable = editable && !busy;
  const unpublished = saved.revision !== (saved.published ?? 0);

  useEffect(() => {
    if (!dirty && !changed && !parent?.changed) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, changed, parent]);

  function show(next?: EditorState, modified = false) {
    setEditor(next);
    setChanged(modified);
    setError("");
    setNotice("");
  }
  function edit(name: string) {
    const command = draft.commands.find(c => c.name === name);
    const steps = readScenario(draft, name);
    const stepTexts = steps === null ? Object.fromEntries(Object.entries(draft.flow.steps)
      .filter(([, step]) => step.owner === name && step.action !== "transition" && !step.document)
      .map(([id, step]) => [id, step.text])) : undefined;
    show({ original: name, name, title: command?.menu_label ?? "Ответ на неизвестную команду",
      enabled: name === fallback ? !!draft.fallback.enabled : command?.enabled !== false,
      visible: command?.show_in_menu !== false, steps: steps ?? [], complex: steps === null, stepTexts });
  }
  function editForm(id = formKey()) {
    const template = editor?.templateForm;
    const form = draft.flow.forms?.[id] ?? (template?.id === id ? template.form : undefined);
    show(formEditor(id, form && { title: form.title, questions: form.questions.map(q => ({ text: q.text, options: q.options ?? [] })) }));
  }
  function update(patch: Partial<EditorState>) {
    setEditor(current => current && { ...current, ...patch });
    setChanged(true);
    setError("");
  }
  function close() {
    if (changed && !window.confirm("Выйти без сохранения изменений?")) return;
    const previous = parent;
    setParent(undefined);
    show(previous?.editor, previous?.changed);
  }
  function change(next: Draft) {
    setDraft(next);
    setDirty(true);
    setError("");
    setNotice("");
  }
  async function saveEditor() {
    if (!editor || !writable) return;
    try {
      const next = compileEditor(draft, editor, saved.occupied);
      if (!await persist("save", next)) return;
      if (parent && editor.formId) {
        const steps = parent.editor.steps.map((step, i) => i === parent.index ? { type: "form" as const, formId: editor.formId! } : step);
        show({ ...parent.editor, steps }, true);
        setParent(undefined);
      } else {
        show();
        setNotice("Черновик сохранён");
      }
    } catch (cause) {
      setError(apiErrorMessage(cause));
    }
  }
  async function upload(index: number, file: File) {
    if (!editor || !writable) return;
    setError("");
    setUploading(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const scope = editor.original === fallback ? "unknown-command" : "commands";
      const item = await apiUpload<Snapshot["files"][number]>("/clinic-bot/" + scope + "/files", body, "Не удалось загрузить файл.");
      setFiles(previous => [...previous, item]);
      update({ steps: editor.steps.map((step, i) => i === index && step.type === "message" ? { ...step, fileIds: [...step.fileIds, item.id] } : step) });
    } catch (cause) {
      setError(apiErrorMessage(cause));
    } finally {
      setUploading(false);
    }
  }
  async function persist(action: "restore" | "save" | "publish", configuration = draft) {
    if (!writable) return false;
    const publish = action === "publish";
    const restore = action === "restore";
    if (restore && !window.confirm("Загрузить опубликованную версию вместо текущих изменений?")) return false;
    if (!restore && saved.stale && !window.confirm("Команды изменились после создания черновика. Применить содержимое черновика?")) return false;
    setPending(true);
    setNotice("");
    setError("");
    try {
      const result = restore ? await apiRequest<Snapshot>(path + "?published=true") :
        await apiRequest<Snapshot>(path, { method: "PUT", body: { revision: saved.revision, base: saved.base, draft: configuration, publish } });
      setSaved(result);
      setDraft(normalize(result.draft));
      setFiles(result.files);
      setDirty(restore);
      if (!restore) client.setQueryData(["builder", clinic], result);
      if (publish) void client.invalidateQueries({ queryKey: ["clinic-bot-commands", clinic] });
      setNotice(restore ? "Загружена опубликованная версия" : publish ? "Изменения опубликованы" : "Черновик сохранён");
      return true;
    } catch (cause) {
      setError(apiErrorMessage(cause));
      return false;
    } finally {
      setPending(false);
    }
  }

  const issue = editor ? undefined : problems(draft, saved.occupied)[0];
  const template = editor?.templateForm;
  const editorDraft = template && !Object.hasOwn(draft.flow.forms ?? {}, template.id)
    ? { ...draft, flow: { ...draft.flow, forms: { ...draft.flow.forms, [template.id]: template.form } } } : draft;
  const title = !editor ? "Telegram-бот" : editor.formId ? "Анкета" : editor.original === fallback ? editor.title :
    editor.original ? "/" + editor.original : "Новая команда";
  return <div className="mx-auto w-full max-w-7xl space-y-6 px-4 py-6 sm:px-8">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        {editor && <Button variant="outline" size="icon" aria-label="Назад" disabled={busy} onClick={close}><ArrowLeft /></Button>}
        <div><h1 className="workspace-title">{title}</h1>
          <p className="text-sm text-muted-foreground" role="status">{notice || (changed || dirty ? "Есть несохранённые изменения" : unpublished ? "Черновик не опубликован" : "Опубликовано")}</p></div>
      </div>
      {editable && (editor ? (!editor.complex || !!Object.keys(editor.stepTexts ?? {}).length) &&
        <Button disabled={busy || (editor.complex && !changed)} onClick={saveEditor}>{parent ? "Сохранить и вернуться" : "Сохранить в черновик"}</Button> :
        <div className="flex flex-wrap items-center gap-2">
          {(dirty || unpublished || saved.stale) && <Button size="icon" variant="ghost" disabled={busy} title="Вернуть опубликованное" aria-label="Вернуть опубликованное" onClick={() => persist("restore")}><RotateCcw /></Button>}
          <Button variant="outline" disabled={busy || !dirty} onClick={() => persist("save")}>Сохранить черновик</Button>
          <Button disabled={busy || !!issue || !(dirty || unpublished || saved.menu_error)} onClick={() => persist("publish")}>Опубликовать</Button>
        </div>)}
    </header>
    {saved.stale && <p role="alert">Сверьте черновик с текущими командами перед публикацией.</p>}
    {saved.menu_error && <p role="alert">Меню Telegram не обновилось. {saved.menu_error}</p>}
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    {issue && <div role="alert"><Button variant="link" disabled={busy} onClick={() => edit(issue.name)}>
      {issue.name === fallback ? "Неизвестная команда" : "/" + issue.name} · {issue.text}
    </Button></div>}
    {editor ? <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.55fr)_minmax(300px,1fr)]">
      <div className="min-w-0 space-y-5">
        {editor.complex ? <section className="space-y-4 rounded-xl border bg-card p-4">
          <p className="text-sm">В этом сценарии можно изменить тексты шагов и проверить действующие переходы в предпросмотре.</p>
          {Object.entries(editor.stepTexts ?? {}).map(([id, value]) => <label key={id} className="grid gap-1.5 text-sm">
            {draft.flow.steps[id].name}
            <Textarea disabled={!writable} maxLength={4096} value={value}
              onChange={event => update({ stepTexts: { ...editor.stepTexts, [id]: event.target.value } })} />
          </label>)}
        </section> :
          <>
            <section className="space-y-4 rounded-xl border bg-card p-4">
              {editor.original !== fallback && <div className={editor.formId ? "" : "grid gap-3 sm:grid-cols-[1fr_1.6fr]"}>
                {!editor.formId && <label className="grid gap-1.5 text-sm">Имя команды
                  <Input value={editor.name} maxLength={32} placeholder="например, visit" disabled={!writable || builtin(editor.original ?? "")}
                    onChange={event => update({ name: event.target.value.replace(/^\//, "").toLowerCase() })} /></label>}
                <label className="grid gap-1.5 text-sm">{editor.formId ? "Название анкеты" : "Название в меню Telegram"}
                  <Input value={editor.title} maxLength={editor.formId ? 80 : 256} disabled={!writable} onChange={event => update({ title: event.target.value })} /></label>
              </div>}
              {editor.formId ? <p className="text-sm text-muted-foreground">{formUsers(draft, editor.formId).join(", ") || "Анкету можно добавить в несколько команд."}</p> :
                <div className="flex flex-wrap gap-4">
                  <label className="flex items-center gap-2 text-sm"><Switch checked={editor.enabled} disabled={!writable || builtin(editor.original ?? "")}
                    onCheckedChange={enabled => update({ enabled })} />{editor.original === fallback ? "Отвечать на неизвестные команды" : "Команда включена"}</label>
                  {editor.original !== fallback && <label className="flex items-center gap-2 text-sm"><Switch checked={editor.visible} disabled={!writable}
                    onCheckedChange={visible => update({ visible })} />Показывать в меню Telegram</label>}
                </div>}
            </section>
            <ScenarioSteps key={editor.formId ?? editor.original ?? "new"} draft={editorDraft} name={editor.original ?? editor.name} steps={editor.steps}
              onChange={steps => update({ steps })} editable={writable} formOnly={!!editor.formId}
              onForm={(index, id) => { setParent({ editor, index, changed }); editForm(id); }}
              files={files} onUpload={upload} uploading={uploading} />
          </>}
      </div>
      <Preview key={editor.formId ?? editor.original ?? "new"} draft={draft} editor={editor} files={files} occupied={saved.occupied} />
    </div> :
      <BotDashboard draft={draft} editable={writable} notifications={notifications} tab={tab} onTab={setTab}
        onEdit={edit} onAdd={type => show(newCommand(draft, saved.occupied, type), !!type)} onForm={editForm}
        onDeleteForm={id => {
          if (formUsers(draft, id).length || !window.confirm("Удалить анкету из черновика?")) return;
          const next = structuredClone(draft);
          delete next.flow.forms?.[id];
          change(next);
        }}
        onDelete={name => {
          try {
            const next = removeCommand(draft, name);
            if (window.confirm("Удалить /" + name + " из черновика?")) change(next);
          } catch (cause) { setError(apiErrorMessage(cause)); }
        }} onChange={change} />}
  </div>;
}

function Preview({ editor, draft, files, occupied }: { editor: EditorState; draft: Draft; files: Snapshot["files"]; occupied: string[] }) {
  const [test, setTest] = useState<{ draft: Draft; start: string; key: number }>();
  const [error, setError] = useState("");
  function start() {
    try {
      let candidate = editor;
      let source = draft;
      if (editor.formId) {
        source = compileEditor(draft, editor, occupied);
        const name = "preview_" + crypto.randomUUID().slice(0, 8);
        candidate = { ...editor, name, title: editor.title, formId: undefined, enabled: true,
          steps: [{ type: "form", formId: editor.formId }, { type: "handoff", text: "Проверьте ответы перед отправкой." }] };
      } else if (!editor.name) {
        candidate = { ...editor, name: "preview_" + crypto.randomUUID().slice(0, 8) };
      }
      if (!candidate.title) candidate = { ...candidate, title: "Тестовая команда" };
      const compiled = compileEditor(source, { ...candidate, enabled: true }, occupied);
      setTest(previous => ({ draft: compiled, start: candidate.name, key: (previous?.key ?? 0) + 1 }));
      setError("");
    } catch (cause) {
      setError(apiErrorMessage(cause));
    }
  }
  return <aside className="overflow-hidden rounded-xl border bg-card lg:sticky lg:top-4">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
      <div className="flex items-center gap-2"><Send className="size-4 text-primary" /><h2 className="font-semibold">Предпросмотр Telegram</h2></div>
      <Button variant="outline" onClick={start}>{test ? "Запустить заново" : "Запустить диалог"}</Button>
    </div>
    {error && <p className="p-4 text-sm text-destructive" role="alert">{error}</p>}
    {test ? <div className="h-[min(65vh,34rem)] min-h-72"><Simulator key={test.key} d={test.draft} files={files} start={test.start} show={() => {}} /></div> :
      <div className="min-h-52 space-y-3 bg-teal-50 p-5 dark:bg-teal-950/50">
        {editor.name && <p className="ml-auto w-fit rounded-xl bg-primary px-3 py-2 text-sm text-primary-foreground">{editor.name === fallback ? "/unknown" : "/" + editor.name}</p>}
        <p className="w-fit whitespace-pre-wrap rounded-xl bg-card px-3 py-2 text-sm">{editor.steps[0]?.type === "message"
          ? editor.steps[0].document.blocks.map(block => block.text).join("\n") || "Здесь появится ответ бота."
          : "Запустите диалог, чтобы пройти сценарий от лица клиента."}</p>
      </div>}
  </aside>;
}
