import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, RotateCcw } from "lucide-react";
import { apiRequest } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";
import { BotDashboard } from "./bot-dashboard";
import { BotEditor } from "./bot-editor";
import { addPlugin, plugins, pluginType, removeCommand, type PluginType } from "./bot-plugins";
import { fallback, normalize, problems, sync, type Draft, type Snapshot } from "./dialogue";

const path = "/clinic-bot/builder";
type Props = { clinic: string; editable: boolean; notifications?: React.ReactNode };
type Tab = "commands" | "plugins" | "settings";

export function BotWorkspace(props: Props) {
  const query = useQuery({
    queryKey: ["builder", props.clinic], queryFn: () => apiRequest<Snapshot>(path),
    refetchOnWindowFocus: false, gcTime: 0,
  });
  if (!query.data) return <div className="p-6" role="status">
    {query.isError ? <>{apiErrorMessage(query.error)} <Button variant="outline" onClick={() => query.refetch()}>Повторить</Button></> : "Загружаем команды…"}
  </div>;
  return <Workspace {...props} initial={query.data} />;
}

function Workspace({ initial, clinic, editable, notifications }: Props & { initial: Snapshot }) {
  const client = useQueryClient();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(() => normalize(initial.draft));
  const [files, setFiles] = useState(initial.files);
  const [tab, setTab] = useState<Tab>("commands");
  const [name, setName] = useState("");
  const [choosing, setChoosing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const busy = pending || uploading;
  const writable = editable && !busy;
  const unpublished = saved.revision !== (saved.published ?? 0);
  const issue = problems(draft, saved.occupied)[0];

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function edit(next: string) {
    setName(next);
    setNotice("");
    setError("");
  }
  function change(next: Draft, selected = name) {
    if (!editable || pending) return;
    setDraft(sync({ ...next, flow: { ...next.flow } }));
    setDirty(true);
    edit(selected);
  }
  function add(type?: PluginType) {
    if (!writable) return;
    if (!type) return setChoosing(true);
    setChoosing(false);
    try {
      const result = addPlugin(draft, type, saved.occupied);
      if (result.draft === draft) edit(result.name);
      else change(result.draft, result.name);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }
  function remove(target: string) {
    if (!writable) return;
    try {
      const next = removeCommand(draft, target);
      if (window.confirm("Удалить /" + target + " из черновика?")) change(next);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }
  async function persist(action: "restore" | "save" | "publish") {
    if (!writable) return;
    const publish = action === "publish";
    const restore = action === "restore";
    if (restore && !window.confirm("Заменить локальные изменения опубликованной версией? Чтобы заменить и серверный черновик, сохраните изменения.")) return;
    if (!restore && saved.stale && !window.confirm("С момента создания черновика команды изменились. Заменить их настройками черновика?")) return;
    setPending(true);
    setNotice("");
    setError("");
    try {
      const result = restore ? await apiRequest<Snapshot>(path + "?published=true") :
        await apiRequest<Snapshot>(path, {
          method: "PUT", body: { revision: saved.revision, base: saved.base, draft, publish },
        });
      setSaved(result);
      setDraft(normalize(result.draft));
      setFiles(result.files);
      setDirty(restore);
      if (restore) setName("");
      else client.setQueryData(["builder", clinic], result);
      if (publish) void client.invalidateQueries({ queryKey: ["clinic-bot-commands", clinic] });
      setNotice(restore ? "Загружена опубликованная версия" : publish ? "Изменения опубликованы" : "Черновик сохранён");
    } catch (cause) {
      setError(apiErrorMessage(cause));
    } finally {
      setPending(false);
    }
  }
  const kind = name && pluginType(draft, name);
  const title = name === fallback ? "Неизвестная команда" : kind === "legacy" ? "Диалог" : kind ? plugins[kind].title : "Telegram-бот";
  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-4 py-6 sm:px-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          {name && <Button variant="outline" size="icon" aria-label="Назад к списку" disabled={busy} onClick={() => edit("")}><ArrowLeft /></Button>}
          <div>
            <h1 className="workspace-title">{title}</h1>
            <p className="text-sm text-muted-foreground" role="status">{notice || (dirty ? "Есть несохранённые изменения" : unpublished ? "Черновик не опубликован" : "Опубликовано")}</p>
          </div>
        </div>
        {editable && <div className="flex flex-wrap items-center gap-2">
          {(dirty || unpublished || saved.stale) && <Button size="icon" variant="ghost" disabled={busy} title="Вернуть опубликованное" aria-label="Вернуть опубликованное" onClick={() => persist("restore")}><RotateCcw /></Button>}
          <Button variant="outline" disabled={busy || !dirty} onClick={() => persist("save")}>Сохранить черновик</Button>
          <Button disabled={busy || !!issue || !(dirty || unpublished || saved.menu_error)} onClick={() => persist("publish")}>Опубликовать</Button>
        </div>}
      </header>
      {saved.stale && <p role="alert">После сохранения черновика команды изменились. Сверьте их перед публикацией.</p>}
      {saved.menu_error && <p role="alert">Меню Telegram не обновилось. {saved.menu_error}</p>}
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      {issue && <div role="alert" className="text-sm text-destructive">
        <Button variant="link" className="text-inherit" disabled={busy} onClick={() => edit(issue.name)}>
          {issue.name === fallback ? "Неизвестная команда" : "/" + issue.name} · {issue.text}
        </Button>
      </div>}
      {name ? <BotEditor draft={draft} name={name} onChange={change} clinic={clinic} editable={editable && !pending} occupied={saved.occupied}
        files={files} onFilesChange={setFiles} busy={busy} onUploading={setUploading} /> :
        <BotDashboard draft={draft} editable={writable} notifications={notifications} tab={tab} onTab={setTab} onEdit={edit} onAdd={add} onDelete={remove} onChange={change} />}
      <Dialog open={choosing} onOpenChange={setChoosing}>
        <DialogContent>
          <DialogTitle>Добавить команду</DialogTitle>
          <DialogDescription>Выберите, что бот сделает по команде клиента.</DialogDescription>
          <div className="divide-y">
            {(Object.keys(plugins) as PluginType[]).map(type => {
              const plugin = plugins[type];
              const existing = (type === "visit" || type === "welcome") && draft.commands.find(c => pluginType(draft, c.name) === type);
              return <button key={type} className="flex w-full items-center gap-4 rounded-md p-3 text-left hover:bg-muted" onClick={() => add(type)}>
                <span className="flex-1"><span className="block font-medium">{plugin.title}</span>
                  <span className="text-sm text-muted-foreground">{existing ? "Настроить /" + existing.name : plugin.description}</span>
                </span><ChevronRight className="size-4 text-muted-foreground" />
              </button>;
            })}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
