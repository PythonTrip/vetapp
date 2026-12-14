import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { List, Play, Plus, Save, X, Settings2, AlertCircle, Undo2, Redo2 } from "lucide-react";
import { apiRequest, apiUpload } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { newReplyDocument } from "./command-reply-editor";
import { DialogueGraph, type Port } from "./dialogue-graph";
import { Properties } from "./dialogue-properties";
import { Simulator } from "./dialogue-simulator";
import {
  callback,
  entries,
  fallback,
  kinds,
  mode,
  normalize,
  problems,
  sync,
  type Action,
  type Command,
  type Draft,
  type Snapshot,
  type Step,
} from "./dialogue";

const path = "/clinic-bot/builder";
type BuilderProps = { clinic: string; editable: boolean; onExit?: () => void };
export function DialogueBuilder({ clinic, editable, onExit }: BuilderProps) {
  const query = useQuery({
    queryKey: ["builder", clinic],
    queryFn: () => apiRequest<Snapshot>(path),
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  if (!query.data)
    return (
      <div className="p-4">
        {onExit && <Button variant="link" onClick={onExit}>← Telegram клиники</Button>}
        {query.isError ? (
          <Button onClick={() => query.refetch()}>Повторить загрузку</Button>
        ) : (
          "Загрузка диалогов…"
        )}
      </div>
    );
  return <Workspace clinic={clinic} initial={query.data} editable={editable} onExit={onExit} />;
}

function Workspace({ clinic, initial, editable, onExit }: BuilderProps & { initial: Snapshot }) {
  const client = useQueryClient();
  const [saved, setSaved] = useState(initial);
  const [d, setDraft] = useState(() => normalize(initial.draft));
  const [files, setFiles] = useState(initial.files);
  const [baseline, setBaseline] = useState(d);
  type Layout = Record<string, { x: number; y: number }>;
  const [layouts, setLayouts] = useState<Record<string, Layout>>({});
  type Frame = { layouts: typeof layouts; draft: Draft; index: number; selected: string };
  const [past, setPast] = useState<Frame[]>([]);
  const [future, setFuture] = useState<Frame[]>([]);
  const dirty = d !== baseline;
  function remember(): Frame {
    return { layouts, draft: d, index, selected };
  }
  function playback(undo: boolean) {
    const history = undo ? past : future;
    const frame = history.at(-1);
    if (!frame || !writable) return;
    if (undo) {
      setPast(history.slice(0, -1));
      setFuture([...future, remember()]);
    } else {
      setFuture(history.slice(0, -1));
      setPast([...past, remember()]);
    }
    setLayouts(frame.layouts);
    setDraft(frame.draft);
    setNotice("");
    setIndex(frame.index);
    setSelected(frame.selected);
    setPanel("graph");
  }
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(!!initial.stale);
  const [search, setSearch] = useState("");
  const [index, setIndex] = useState(0);
  const [selected, setSelected] = useState("@");
  const [panel, setPanel] = useState<"list" | "edit" | "graph">("graph");
  const [testing, setTesting] = useState("");
  const [focus, setFocus] = useState(0);
  const [uploadId] = useState(() => crypto.randomUUID());
  const all = entries(d);
  const c = all[index] ?? all[0];
  const name = c.name;
  const issues = problems(d, saved.occupied);
  const current = issues.filter((i) => i.name === name && i.id === selected);
  const writable = editable && !busy && !testing;
  const status = dirty
    ? "Не сохранено"
    : saved.revision && saved.revision !== saved.published
      ? "Черновик сохранён"
      : "Опубликовано";
  useEffect(() => {
    if (!dirty) return;
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  function open(id: string, idx = index, pane: "graph" | "edit" = "edit") {
    setIndex(idx);
    setSelected(id);
    setFocus((n) => n + 1);
    setPanel(pane);
  }
  function change(fn: (draft: Draft, source: Command, step: Step) => void) {
    if (!writable) return;
    const draft = structuredClone(d);
    const source = draft.commands[index] ?? draft.fallback;
    fn(draft, source as Command, draft.flow.steps[selected]);
    setPast([...past.slice(-99), remember()]);
    setFuture([]);
    setDraft(sync(draft));
    setNotice("");
  }
  function addEntry() {
    let n = d.commands.length + 1;
    while (all.some((v) => v.name === "dialog_" + n)) n++;
    change((draft) =>
      draft.commands.push({
        name: "dialog_" + n,
        menu_label: "Новый диалог",
        reply_document: newReplyDocument(),
        enabled: true,
        show_in_menu: true,
      }),
    );
    setSearch("");
    open("@", d.commands.length);
  }
  function deleteEntry() {
    if (!window.confirm("Удалить /" + name + " и все шаги диалога?")) return;
    change((draft) => {
      draft.commands.splice(index, 1);
      const f = draft.flow;
      delete f.routes[name];
      for (const b of c.buttons ?? []) delete f.routes[callback(b, name)];
      f.introductions = f.introductions.filter((v) => v !== name);
      for (const [k, s] of Object.entries(f.steps)) if (s.owner === name) delete f.steps[k];
    });
    open("@", 0, "graph");
  }
  function connect(draft: Draft, p: Port, to: string) {
    const f = draft.flow;
    if (p.id === "#" && p.slot < (c.buttons?.length ?? 0)) {
      f.routes[callback(c.buttons![p.slot], name)] = to;
    } else if (p.id === "@" || p.id === "#") {
      f.routes[name] = to;
      if (p.id === "#" && !f.introductions.includes(name)) f.introductions.push(name);
    } else {
      const step = f.steps[p.id];
      if (step.options?.length) step.options[p.slot].target = to;
      else step.target = to;
    }
  }
  function add(type: Action, port?: Port) {
    const id = "s" + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
    change((draft) => {
      draft.flow.steps[id] = {
        action: type,
        name: kinds[type],
        owner: name,
        text:
          type === "handoff"
            ? "Проверьте обращение перед отправкой."
            : type === "end"
              ? "Диалог завершён."
              : "",
        label: type === "choice" ? "Выбор" : type === "question" ? "Ответ" : "",
        options:
          type === "choice"
            ? [
                { text: "Да", target: "" },
                { text: "Нет", target: "" },
              ]
            : [],
      };
      if (port) {
        const src = draft.flow.steps[port.id];
        const button = port.id === "#" ? c.buttons?.[port.slot] : undefined;
        const previous = button
          ? draft.flow.routes[callback(button, name)]
          : src
            ? (src.options?.[port.slot]?.target ?? src.target)
            : draft.flow.routes[name];
        if (previous && !previous.startsWith("https:") && !["handoff", "end"].includes(type)) {
          if (type === "choice") draft.flow.steps[id].options![0].target = previous;
          else draft.flow.steps[id].target = previous;
        }
        connect(draft, port, id);
      } else if (name === fallback && !c.buttons?.length) {
        const b = {
          id: crypto.randomUUID(),
          label: "Продолжить",
          action: "contact_clinic" as const,
          row: 0,
          order: 0,
        };
        draft.fallback.buttons = [b];
        draft.flow.routes[callback(b, name)] = id;
      } else if (name !== fallback && !draft.flow.routes[name]) {
        const existing = Object.hasOwn(draft.flow.routes, name);
        draft.flow.routes[name] = id;
        if (!existing && (c.reply_document.blocks.some((b) => b.text.trim()) || c.file_ids?.length))
          draft.flow.introductions.push(name);
      }
    });
    open(id);
  }
  function duplicate(branch: boolean) {
    const root = newId();
    function newId() {
      return "s" + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
    }
    change(({ flow: { steps } }) => {
      const ids = new Map([[selected, root]]);
      // Register before traversing so loops and shared descendants stay intact.
      for (const [id] of ids) {
        if (!branch) break;
        const step = steps[id];
        for (const { target } of [step, ...(step.options ?? [])])
          if (target && Object.hasOwn(steps, target) && steps[target].owner === name && !ids.has(target))
            ids.set(target, newId());
      }
      for (const [id, next] of ids) {
        const copy = structuredClone(steps[id]);
        if (id === selected) copy.name = (copy.name.slice(0, 48) + " (копия)").trim();
        for (const out of [copy, ...(copy.options ?? [])])
          if (out.target) out.target = ids.get(out.target) ?? out.target;
        steps[next] = copy;
      }
    });
    open(root);
  }
  function remove(id: string) {
    if (!window.confirm("Удалить шаг и разорвать его связи?")) return;
    change(({ flow: f }) => {
      delete f.steps[id];
      for (const [k, to] of Object.entries(f.routes)) if (to === id) f.routes[k] = "";
      for (const s of Object.values(f.steps))
        for (const out of [s, ...(s.options ?? [])]) if (out.target === id) out.target = "";
    });
    open("@", index, "graph");
  }
  async function upload(file: File) {
    const body = new FormData();
    body.append("draft_id", uploadId);
    body.append("file", file);
    setBusy(true);
    try {
      const kind = name === fallback && selected === "#" ? "unknown-command" : "commands";
      const item = await apiUpload<Snapshot["files"][number]>(
        "/clinic-bot/" + kind + "/files",
        body,
        "Не удалось загрузить файл",
      );
      setFiles([...files, item]);
      change((_, src, s) => {
        ((selected === "#" ? src : s).file_ids ??= []).push(item.id);
      });
    } catch (e) {
      setNotice(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function restore() {
    if (
      !window.confirm(
        "Заменить локальные изменения опубликованной версией? Сохранённый черновик останется на сервере до сохранения.",
      )
    )
      return;
    setBusy(true);
    try {
      const result = await apiRequest<Snapshot>(path + "?published=true");
      setSaved(result);
      setDraft(normalize(result.draft));
      setFiles(result.files);
      setPast([]);
      setFuture([]);
      setConflict(false);
      setNotice("");
      open("@", 0, "graph");
    } catch (e) {
      setNotice(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function save(publish: boolean) {
    if (!writable) return;
    if (
      conflict &&
      !window.confirm(
        "Команды изменились после сохранения черновика. Использовать команды из этого черновика?",
      )
    )
      return;
    setBusy(true);
    setNotice("");
    try {
      const result = await apiRequest<Snapshot>(path, {
        method: "PUT",
        body: { revision: saved.revision, base: saved.base, draft: d, publish },
      });
      const next = normalize(result.draft);
      setSaved(result);
      setDraft(next);
      setBaseline(next);
      setFiles(result.files);
      setPast([]);
      setFuture([]);
      setConflict(false);
      client.setQueryData(["builder", clinic], result);
      if (publish) void client.invalidateQueries({ queryKey: ["clinic-bot-commands", clinic] });
    } catch (e) {
      setNotice(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const firstIssue = issues[0];
  return (
    <>
      <header className="flex flex-wrap items-center gap-2 border-b bg-card px-3 py-2">
        {onExit && <Button variant="link" disabled={busy} onClick={() => {
          if (!dirty || window.confirm("Выйти без сохранения изменений?")) onExit();
        }}>← Telegram клиники</Button>}
        <Button
          size="icon"
          variant="ghost"
          aria-label="Диалоги"
          className="@4xl:hidden"
          onClick={() => setPanel("list")}
        >
          <List />
        </Button>
        <span role="status" className="mr-auto flex items-center gap-2 text-xs text-muted-foreground">
          <span
            className={
              "size-2 rounded-full " +
              (dirty ? "bg-amber-500" : status === "Опубликовано" ? "bg-emerald-500" : "bg-sky-500")
            }
          />
          {busy ? "Подождите…" : status}
        </span>
        {editable && (
          <div className="flex">
            <Button
              size="icon"
              variant="ghost"
              aria-label="Отменить изменение"
              title="Отменить изменение"
              disabled={!writable || !past.length}
              onClick={() => playback(true)}
            >
              <Undo2 />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Повторить изменение"
              title="Повторить изменение"
              disabled={!writable || !future.length}
              onClick={() => playback(false)}
            >
              <Redo2 />
            </Button>
          </div>
        )}
        {firstIssue && (
          <button
            className="flex items-center gap-1 text-destructive"
            onClick={() => {
              setTesting("");
              open(
                firstIssue.id,
                all.findIndex((v) => v.name === firstIssue.name),
              );
            }}
          >
            <AlertCircle size={16} />
            Ошибки · {issues.length}
          </button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setTesting(testing ? "" : name);
            setPanel(testing ? "graph" : "edit");
          }}
        >
          <Play />
          {testing ? "Закрыть тест" : "Проверить"}
        </Button>
        {editable && (
          <>
            {(dirty || status !== "Опубликовано") && (
              <Button size="sm" variant="ghost" disabled={!writable} onClick={restore}>
                Вернуть опубликованное
              </Button>
            )}
            <Button size="sm" variant="outline" disabled={!writable || !dirty} onClick={() => save(false)}>
              <Save />
              Сохранить
            </Button>
            <Button
              size="sm"
              disabled={
                !writable || !!issues.length || (!dirty && status === "Опубликовано" && !saved.menu_error)
              }
              onClick={() => save(true)}
            >
              Опубликовать
            </Button>
          </>
        )}
        <Button
          size="icon"
          variant="ghost"
          aria-label="Свойства"
          className="@3xl:hidden"
          onClick={() => setPanel("edit")}
        >
          <Settings2 />
        </Button>
      </header>
      {conflict && (
        <p role="alert" className="px-4 py-2 text-destructive">
          После сохранения черновика команды изменились. Проверьте их перед публикацией.
        </p>
      )}
      {saved.occupied.includes(name) && (
        <p className="border-b bg-muted p-2">
          При вводе /{name} работает ранее запущенный сценарий. Здесь показан ответ команды после его
          остановки.
        </p>
      )}
      {(notice || saved.menu_error) && (
        <p role="alert" className="border-b bg-destructive/5 px-4 py-2 text-destructive">
          {notice || "Меню Telegram · " + saved.menu_error}
        </p>
      )}
      <div className="relative flex min-h-0 flex-1">
        <aside
          className={
            "z-10 flex-col border-r bg-card @4xl:static @4xl:flex @4xl:w-[19%] @4xl:min-w-48 @4xl:max-w-64 " +
            (panel === "list" ? "absolute inset-0 flex" : "hidden")
          }
        >
          <div className="flex items-center gap-1 px-3 py-2">
            <h2 className="mr-auto font-semibold">Диалоги</h2>
            {editable && (
              <Button
                aria-label="Новый диалог"
                title="Новый диалог"
                size="icon"
                variant="ghost"
                disabled={!writable || d.commands.length >= 100}
                onClick={addEntry}
              >
                <Plus />
              </Button>
            )}
            <Button
              size="icon"
              variant="ghost"
              className="@4xl:hidden"
              aria-label="Закрыть список"
              onClick={() => setPanel("graph")}
            >
              <X />
            </Button>
          </div>
          <div className="px-3 pb-2">
            <Input
              placeholder="Диалог или шаг"
              aria-label="Поиск диалога"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex-1 overflow-y-auto px-2">
            {search.trim() &&
              Object.entries(d.flow.steps)
                .filter(([, step]) =>
                  (step.name + " " + step.text).toLowerCase().includes(search.trim().toLowerCase()),
                )
                .map(([id, step]) => (
                  <button
                    key={id}
                    disabled={!!testing}
                    className="w-full rounded-md p-2 text-left hover:bg-muted"
                    onClick={() =>
                      open(
                        id,
                        all.findIndex((v) => v.name === step.owner),
                      )
                    }
                  >
                    <span className="block text-xs text-muted-foreground">
                      {step.owner === fallback ? "Автоответ" : "/" + step.owner}
                    </span>
                    {step.name}
                  </button>
                ))}
            {all.map(
              (v, i) =>
                ("/" + v.name + " " + v.menu_label).toLowerCase().includes(search.trim().toLowerCase()) && (
                  <button
                    key={i}
                    disabled={!!testing}
                    aria-current={i === index}
                    onClick={() => open("@", i, "graph")}
                    className={
                      "mb-1 block w-full rounded-lg px-3 py-3 text-left wrap-anywhere hover:bg-muted " +
                      (i === index ? "bg-primary/10 text-primary " : "") +
                      (v.name === fallback ? "mt-3 border-t" : "")
                    }
                  >
                    <span className="flex items-center gap-2 font-medium">
                      <span
                        aria-label={v.enabled ? "Активна" : "Выключена"}
                        className={
                          "size-2 shrink-0 rounded-full " +
                          (issues.some((x) => x.name === v.name)
                            ? "bg-destructive"
                            : v.enabled
                              ? "bg-emerald-500"
                              : "bg-muted-foreground/50")
                        }
                      />
                      {v.name === fallback ? "Автоответ" : "/" + v.name}
                    </span>
                    <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                      {v.menu_label || mode(d, v.name)}
                    </span>
                    {saved.occupied.includes(v.name) && (
                      <span className="text-xs text-amber-700">Вход занят сценарием</span>
                    )}
                  </button>
                ),
            )}
          </div>
        </aside>
        <DialogueGraph
          key={name}
          storage={"dialogue:v1:" + clinic + ":" + name}
          layout={layouts[name]}
          saveLayout={(before, after) => {
            if (!writable) return;
            setPast([...past.slice(-99), { ...remember(), layouts: { ...layouts, [name]: before } }]);
            setFuture([]);
            setLayouts({ ...layouts, [name]: after });
          }}
          highlight={(id) => {
            if (!testing) setSelected(id);
          }}

          d={d}
          c={c}
          selected={selected}
          focus={focus}
          issues={issues}
          writable={writable}
          playing={testing ? selected : undefined}
          select={(id) => {
            if (testing) return;
            if (id.startsWith("/")) {
              const destination = all.findIndex((item) => item.name === id.slice(1));
              if (destination >= 0) open("@", destination, "graph");
              return;
            }
            setSelected(id);
            setPanel("edit");
          }}
          connect={(p, id) => {
            change((draft) => connect(draft, p, id));
            open(id);
          }}
          add={add}
          remove={remove}
        />
        <aside
          className={
            "z-10 flex-col border-l bg-card @3xl:static @3xl:flex @3xl:w-[32%] @3xl:min-w-80 @3xl:max-w-96 " +
            (panel === "edit" ? "absolute inset-0 flex" : "hidden")
          }
        >
          {testing ? (
            <Simulator
              d={d}
              files={files}
              start={testing}
              show={(n, id) =>
                open(
                  id,
                  all.findIndex((v) => v.name === n),
                )
              }
              close={() => {
                setTesting("");
                setPanel("graph");
              }}
            />
          ) : (
            <>
              <div className="flex min-h-12 items-center justify-between border-b px-4">
                <h2 className="font-semibold">
                  {selected === "@"
                    ? name === fallback
                      ? "Автоответ"
                      : "Вход в диалог"
                    : selected === "#"
                      ? "Сообщение"
                      : kinds[d.flow.steps[selected]?.action]}
                </h2>
                <Button
                  size="icon"
                  variant="ghost"
                  className="@3xl:hidden"
                  aria-label="Закрыть свойства"
                  onClick={() => setPanel("graph")}
                >
                  <X />
                </Button>
              </div>
              <div className="flex-1 overflow-y-auto" key={index + selected}>
                {writable && Object.hasOwn(d.flow.steps, selected) && (
                  <div className="flex flex-wrap gap-1 px-3 pt-3">
                    <Button variant="outline" size="sm" onClick={() => duplicate(false)}>
                      Копировать блок
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => duplicate(true)}>
                      Копировать ветку
                    </Button>
                  </div>
                )}
                {current.map((e, i) => (
                  <p key={i} className="px-4 pt-2 text-destructive">
                    {e.text}
                  </p>
                ))}
                <Properties
                  d={d}
                  c={c}
                  id={selected}
                  change={change}
                  files={files}
                  upload={upload}
                  editable={editable}
                  busy={busy}
                  deleteEntry={deleteEntry}
                  open={open}
                  move={(offset) => {
                    change(({ commands }) => {
                      commands.splice(index + offset, 0, ...commands.splice(index, 1));
                    });
                    setIndex(index + offset);
                  }}
                />
              </div>
            </>
          )}
        </aside>
      </div>
    </>
  );
}
