import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import { CommandFileList, type CommandFile } from "./command-file-list";
import { CommandReplyEditor, newReplyDocument } from "./command-reply-editor";
import {
  builtin,
  callback,
  fallback,
  kinds,
  mode,
  plain,
  rename,
  type Draft,
  type Key,
  type Command,
  type Step,
} from "./dialogue";
import { Plus, Trash2 } from "lucide-react";

type Change = (fn: (draft: Draft, source: Command, step: Step) => void) => void;
export function Properties({
  d,
  c,
  id,
  change,
  files,
  upload,
  editable,
  busy,
  deleteEntry,
  open,
  move,
}: {
  d: Draft;
  c: Command;
  id: string;
  change: Change;
  files: CommandFile[];
  upload: (file: File) => void;
  editable: boolean;
  busy: boolean;
  deleteEntry: () => void;
  move: (offset: number) => void;
  open: (id: string) => void;
}) {
  const name = c.name,
    unknown = name === fallback,
    f = d.flow,
    s = f.steps[id];
  const local = Object.entries(f.steps).filter(([, v]) => v.owner === name);
  const intro = f.introductions.includes(name);
  const isEntry = id === "@",
    isReply = id === "#";
  const position = d.commands.findIndex((cmd) => cmd.name === name);
  const stepOptions = local.map(([k, v]) => (
    <option key={k} value={k}>
      {v.name}
    </option>
  ));
  const commands = d.commands.map((cmd) => (
    <option key={cmd.name} value={"/" + cmd.name}>
      /{cmd.name}
    </option>
  ));
  function target(value: string | undefined, set: (v: string) => void, external = true) {
    return (
      <select aria-label="Куда перейти" value={value ?? ""} onChange={(e) => set(e.target.value)}>
        <option value="">Выберите шаг</option>
        {stepOptions}
        {external && <optgroup label="Диалоги">{commands}</optgroup>}
      </select>
    );
  }
  function message() {
    const doc = isReply
      ? c.reply_document
      : (s.document ?? { ...newReplyDocument(), blocks: [{ text: s.text, quote: false, marks: [] }] });
    const ids = (isReply ? c : s).file_ids ?? [];
    return (
      <>
        <CommandReplyEditor
          document={doc}
          editable={editable}
          savedText={plain(doc)}
          onChange={(value) =>
            change((_, src, step) => {
              if (isReply) src.reply_document = value;
              else {
                step.document = value;
                step.text = plain(value);
              }
            })
          }
        />
        <CommandFileList
          files={ids.flatMap((k) => files.filter((v) => v.id === k))}
          editable={editable}
          uploading={busy}
          onUpload={upload}
          onChange={(items) =>
            change((_, src, step) => {
              (isReply ? src : step).file_ids = items.map((v) => v.id);
            })
          }
        />
      </>
    );
  }
  function buttons() {
    const list = c.buttons ?? [];
    function update(i: number, next?: Key, dest?: string) {
      change((draft, src) => {
        const key = callback(list[i], name);
        delete draft.flow.routes[key];
        if (dest !== undefined) draft.flow.routes[key] = dest;
        src.buttons!.splice(i, 1, ...(next ? [next] : []));
      });
    }
    return (
      <div className="grid gap-3">
        <h3 className="font-semibold">Кнопки сообщения</h3>
        {list.map((b, i) => {
          const route = f.routes[callback(b, name)];
          const fields = { id: b.id, row: b.row, order: b.order, label: b.label };
          return (
            <div key={b.id ?? i} className="grid gap-2 border-t pt-3">
              <div className="flex gap-1">
                <Input
                  aria-label="Текст кнопки"
                  maxLength={64}
                  placeholder="Текст кнопки"
                  value={b.label}
                  onChange={(e) => update(i, { ...b, label: e.target.value }, route)}
                />
                <Button variant="ghost" size="icon" aria-label="Удалить кнопку" onClick={() => update(i)}>
                  <Trash2 />
                </Button>
              </div>
              <select
                aria-label="Действие кнопки"
                value={route !== undefined ? "step" : b.action}
                onChange={(e) => {
                  const a = e.target.value;
                  if (a === "url") update(i, { ...fields, action: a, url: "https://" });
                  else if (a === "command") update(i, { ...fields, action: a, command_name: "start" });
                  else update(i, { ...fields, action: "contact_clinic" }, a === "step" ? "" : undefined);
                }}
              >
                <option value="command">Открыть диалог</option>
                <option value="step">К шагу</option>
                <option value="url">Ссылка</option>
                <option value="contact_clinic">Написать в клинику</option>
              </select>
              {route !== undefined ? (
                target(route, (v) => update(i, b, v), false)
              ) : b.action === "url" ? (
                <Input
                  value={b.url}
                  aria-label="Адрес ссылки"
                  onChange={(e) => update(i, { ...b, url: e.target.value })}
                />
              ) : (
                b.action === "command" && (
                  <select
                    aria-label="Диалог"
                    value={"/" + b.command_name}
                    onChange={(e) => update(i, { ...b, command_name: e.target.value.slice(1) })}
                  >
                    {commands}
                  </select>
                )
              )}
              <select
                aria-label="Ряд кнопки"
                value={b.row}
                onChange={(e) => {
                  const row = Number(e.target.value);
                  update(
                    i,
                    {
                      ...b,
                      row,
                      order: Math.max(-1, ...list.filter((v) => v.row === row).map((v) => v.order)) + 1,
                    },
                    route,
                  );
                }}
              >
                {[...new Set(list.map((v) => v.row)), Math.max(...list.map((v) => v.row)) + 1]
                  .sort((a, b) => a - b)
                  .map((r, j) => (
                    <option key={r} value={r} disabled={list.filter((v) => v.row === r).length >= 3}>
                      Ряд {j + 1}
                    </option>
                  ))}
              </select>
            </div>
          );
        })}
        <Button
          size="sm"
          variant="outline"
          disabled={list.length >= 15}
          onClick={() =>
            change((_, src) => {
              (src.buttons ??= []).push({
                id: crypto.randomUUID(),
                label: "",
                action: "command",
                command_name: "start",
                row: Math.max(-1, ...list.map((b) => b.row)) + 1,
                order: 0,
              });
            })
          }
        >
          <Plus />
          Кнопка
        </Button>
      </div>
    );
  }
  return (
    <fieldset
      disabled={!editable || busy}
      className="grid min-w-0 gap-4 p-4 [&_label]:grid [&_label]:gap-1.5 [&_select]:h-9 [&_select]:w-full [&_select]:min-w-0 [&_select]:rounded-md [&_select]:border [&_select]:bg-background [&_select]:px-2 [&_input[type=checkbox]]:accent-primary"
    >
      {isEntry ? (
        <>
          {!unknown && (
            <>
              <label>
                Команда
                <Input
                  key={name}
                  disabled={builtin(name)}
                  maxLength={32}
                  defaultValue={name}
                  onBlur={(e) => {
                    const v = e.target.value.trim().toLowerCase().replace(/^\//, "");
                    if (v !== name) {
                      if (!/^[a-z0-9_]+$/.test(v) || d.commands.some((cmd) => cmd.name === v)) {
                        e.target.value = name;
                        window.alert("Введите уникальное имя из латинских букв, цифр и _");
                        return;
                      }
                      change((draft) => rename(draft, name, v));
                    }
                  }}
                />
              </label>
              <label>
                Название в меню
                <Input
                  maxLength={256}
                  value={c.menu_label}
                  onChange={(e) =>
                    change((_, src) => {
                      src.menu_label = e.target.value;
                    })
                  }
                />
              </label>
              <label className="grid-cols-[auto_1fr]">
                <input
                  type="checkbox"
                  checked={c.show_in_menu !== false}
                  onChange={(e) =>
                    change((_, src) => {
                      src.show_in_menu = e.target.checked;
                    })
                  }
                />
                Показывать в меню Telegram
              </label>
            </>
          )}
          <label className="grid-cols-[auto_1fr]">
            <input
              type="checkbox"
              disabled={builtin(name)}
              checked={!!c.enabled}
              onChange={(e) =>
                change((_, src) => {
                  src.enabled = e.target.checked;
                })
              }
            />
            {unknown ? "Отвечать на неизвестные команды" : "Команда активна"}
          </label>
          {!unknown && (
            <>
              <label>
                При запуске
                <select
                  value={mode(d, name)}
                  onChange={(e) =>
                    change((draft) => {
                      const flow = draft.flow;
                      flow.introductions = flow.introductions.filter((n) => n !== name);
                      if (e.target.value === "Сообщение") delete flow.routes[name];
                      else {
                        flow.routes[name] ??= local[0]?.[0] ?? "";
                        if (e.target.value !== "Диалог") flow.introductions.push(name);
                      }
                    })
                  }
                >
                  <option>Сообщение</option>
                  <option>Диалог</option>
                  <option>Сообщение → диалог</option>
                </select>
              </label>
              {Object.hasOwn(f.routes, name) && (
                <label>
                  Первый шаг
                  {target(
                    f.routes[name],
                    (v) =>
                      change((draft) => {
                        draft.flow.routes[name] = v;
                      }),
                    false,
                  )}
                </label>
              )}
            </>
          )}
          {mode(d, name) !== "Диалог" && (
            <Button variant="outline" onClick={() => open("#")}>
              Изменить сообщение
            </Button>
          )}
          {!unknown && (
            <div className="flex items-center gap-1">
              <span className="mr-auto text-xs text-muted-foreground">Порядок в меню</span>
              <Button variant="outline" size="sm" disabled={position === 0} onClick={() => move(-1)}>
                Выше
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={position === d.commands.length - 1}
                onClick={() => move(1)}
              >
                Ниже
              </Button>
            </div>
          )}
          {!unknown && !builtin(name) && (
            <Button variant="ghost" className="text-destructive" onClick={deleteEntry}>
              Удалить диалог
            </Button>
          )}
        </>
      ) : isReply ? (
        <>
          {message()}
          {buttons()}
          {intro && (
            <label>
              После сообщения
              {target(
                f.routes[name],
                (v) =>
                  change((draft) => {
                    draft.flow.routes[name] = v;
                  }),
                false,
              )}
            </label>
          )}
        </>
      ) : (
        s && (
          <>
            <label>
              Название шага
              <Input
                maxLength={80}
                value={s.name}
                onChange={(e) =>
                  change((_, __, step) => {
                    step.name = e.target.value;
                  })
                }
              />
            </label>
            {s.action === "message"
              ? message()
              : s.action !== "transition" && (
                  <label>
                    {s.action === "handoff" ? "Проверка перед отправкой" : "Текст сообщения"}
                    <Textarea
                      rows={5}
                      maxLength={4096}
                      value={s.text}
                      onChange={(e) =>
                        change((_, __, step) => {
                          step.text = e.target.value;
                        })
                      }
                    />
                  </label>
                )}
            {s.action === "handoff" && (
              <p className="text-muted-foreground">
                Клиент проверит ответы и сможет их исправить. После подтверждения обращение появится в
                «Сообщениях».
              </p>
            )}
            {["question", "choice"].includes(s.action) && (
              <label>
                Подпись ответа
                <Input
                  maxLength={80}
                  value={s.label ?? ""}
                  onChange={(e) =>
                    change((_, __, step) => {
                      step.label = e.target.value;
                    })
                  }
                />
              </label>
            )}
            {["message", "choice"].includes(s.action) && (
              <>
                {s.options?.map((o, i) => (
                  <div key={i} className="grid gap-2 border-t pt-3">
                    <div className="flex gap-1">
                      <Input
                        aria-label={"Вариант " + (i + 1)}
                        maxLength={80}
                        value={o.text}
                        onChange={(e) =>
                          change((_, __, step) => {
                            step.options![i].text = e.target.value;
                          })
                        }
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label="Удалить вариант"
                        onClick={() =>
                          change((_, __, step) => {
                            step.options!.splice(i, 1);
                          })
                        }
                      >
                        <Trash2 />
                      </Button>
                    </div>
                    {o.target?.startsWith("https://") ? (
                      <Input
                        value={o.target}
                        onChange={(e) =>
                          change((_, __, step) => {
                            step.options![i].target = e.target.value;
                          })
                        }
                      />
                    ) : (
                      target(o.target, (v) =>
                        change((_, __, step) => {
                          step.options![i].target = v;
                        }),
                      )
                    )}
                    {s.action === "message" && (
                      <button
                        onClick={() =>
                          change((_, __, step) => {
                            step.options![i].target = o.target?.startsWith("https://") ? "" : "https://";
                          })
                        }
                      >
                        {o.target?.startsWith("https://") ? "К шагу" : "Указать ссылку"}
                      </button>
                    )}
                  </div>
                ))}
                <Button
                  variant="outline"
                  disabled={(s.options?.length ?? 0) >= 12}
                  onClick={() =>
                    change((_, __, step) => {
                      (step.options ??= []).push({ text: "", target: step.target ?? "" });
                      step.target = "";
                    })
                  }
                >
                  <Plus />
                  {s.action === "choice" ? "Вариант ответа" : "Кнопка"}
                </Button>
              </>
            )}
            {!["handoff", "end", "choice"].includes(s.action) && !s.options?.length && (
              <label>
                {kinds[s.action]} →
                {target(s.target, (v) =>
                  change((_, __, step) => {
                    step.target = v;
                  }),
                )}
              </label>
            )}
          </>
        )
      )}
    </fieldset>
  );
}
