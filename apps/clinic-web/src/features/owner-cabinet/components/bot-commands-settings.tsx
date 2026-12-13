"use client";

import { useMapEditor } from "./bot-map-workspace";
import { linkedButton } from "./bot-map-model";
import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@vetdietderm/api-contract";
import { useAuth } from "@/features/authentication/auth-provider";
import { apiRequest, apiUpload } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { Input } from "@/shared/ui/input";
import { CommandFileList, type CommandFile } from "./command-file-list";
import { CommandKeyboardEditor, invalidButton, type KeyboardFocus } from "./command-keyboard-editor";
import { CommandReplyEditor, newReplyDocument } from "./command-reply-editor";
import { CommandSimulator } from "./command-simulator";

type Command = components["schemas"]["BotCommand"];
type CommandSet = components["schemas"]["BotCommandsRead"];
type CommandDraft = Command & { editorKey: string };
const path = "/clinic-bot/commands";
const maxCommands = 100;
const commandFilters = [
  { value: "all", label: "Все", matches: () => true },
  { value: "enabled", label: "Включённые", matches: (cmd: Command) => cmd.enabled !== false },
  { value: "disabled", label: "Выключенные", matches: (cmd: Command) => cmd.enabled === false },
  { value: "menu", label: "В меню", matches: (cmd: Command) => cmd.enabled !== false && cmd.show_in_menu !== false },
  { value: "hidden", label: "Скрытые", matches: (cmd: Command) => cmd.show_in_menu === false },
];

export function BotCommandsSettings() {
  const { user } = useAuth();
  const clinic = user?.organization?.org_id;
  const role = user?.organization?.org_role;
  if (!clinic) return null;
  return <CommandEditor key={clinic} clinic={clinic} editable={role === "owner" || role === "admin"} />;
}

function CommandEditor({ clinic, editable }: { clinic: string; editable: boolean }) {
  const queryClient = useQueryClient();
  const queryKey = ["clinic-bot-commands", clinic];
  const query = useQuery({ queryKey, queryFn: () => apiRequest<CommandSet>(path) });
  const [draft, setDraft] = useState<CommandDraft[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState<number | null>(null);
  const [feedback, setFeedback] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const focusButton = useRef<KeyboardFocus>(null);
  const [fileDraftId] = useState(() => crypto.randomUUID());
  const [selected, select] = useState("");
  const commands = useMemo(() => (editable && draft) || (query.data?.commands ?? []).map(command => ({
    ...command, editorKey: command.name,
  })), [editable, draft, query.data]);
  const commandNames = [...new Set(commands.map(cmd => cmd.name.toLowerCase()).filter(Boolean))];
  const filterMatches = commandFilters.find(option => option.value === filter)?.matches;
  const searchText = search.trim().toLowerCase();
  const allRows = commands.map((cmd, index) => ({ cmd, index }));
  const rows = allRows.filter(({ cmd }) =>
    (filterMatches?.(cmd) ?? true)
    && (`/${cmd.name.toLowerCase()}`.includes(searchText) || cmd.menu_label.toLowerCase().includes(searchText)),
  );

  const current = allRows.find(row => row.cmd.editorKey === selected) ?? allRows[0];
  const outsideFilter = current && !rows.includes(current);
  const currentKey = current?.cmd.editorKey;
  const writable = editable && !busy && uploading === null && !!query.data;
  const snapshot = useMemo(() => ({ items: commands, saved: query.data?.commands.map(c => c.name) ?? [], dirty: !!draft, selected: currentKey, writable, error: query.isError }), [commands, currentKey, writable, draft, query.isError, query.data]);

  function openCommand(key: string) {
    setSearch("");
    setFilter("all");
    select(key);
  }
  const bridge = useMapEditor("commands", snapshot, () => ({
    select: openCommand, add: addCommand,
    connect(key, slot, target) {
      const index = commands.findIndex(c => c.editorKey === key);
      const cmd = commands[index];
      if (!writable || !cmd) return;
      requestAnimationFrame(() => focusButton.current?.(slot === -1 ? cmd.buttons?.length ?? 0 : slot));
      if (slot === -1 && (cmd.buttons?.length ?? 0) < 15) {
        edit(index, { buttons: [...(cmd.buttons ?? []), linkedButton(cmd.buttons ?? [], target)] });
        openCommand(key);
        return;
      }
      if (cmd.buttons?.[slot]?.action !== "command") return;
      edit(index, { buttons: cmd.buttons.map((b, i) => i === slot && b.action === "command" ? { ...b, command_name: target } : b) });
      openCommand(key);
    },
  }));

  function change(next: CommandDraft[]) {
    setDraft(next);
    setFeedback("");
  }

  function edit(index: number, patch: Partial<Command>) {
    change(commands.map((cmd, i) => i === index ? { ...cmd, ...patch } : cmd));
  }

  function move(index: number, offset: number) {
    const next = [...commands];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    change(next);
  }

  function addCommand() {
    const editorKey = `new:${crypto.randomUUID()}`;
    change([...commands, {
      editorKey, name: "", menu_label: "", reply_text: "",
      reply_document: newReplyDocument(), enabled: true, show_in_menu: true,
    }]);
    openCommand(editorKey);
    requestAnimationFrame(() => document.getElementById(`command-name-${editorKey}`)?.focus());
  }

  function remove(index: number) {
    const target = commands[index].name.toLowerCase();
    const names = new Set(commands.filter((cmd, i) => i !== index && cmd.buttons?.some(button =>
      button.action === "command" && button.command_name.toLowerCase() === target,
    )).map(cmd => cmd.name.toLowerCase()));
    if (names.size) {
      const order = new Set([...(query.data?.commands ?? []).map(cmd => cmd.name), ...names]);
      const referrers = [...order].filter(name => names.has(name)).map(name => `/${name}`);
      setFeedback(`Команду нельзя удалить: на неё ссылаются ${referrers.join(", ")}`);
      return;
    }
    change(commands.filter((_, i) => i !== index));
  }

  async function upload(index: number, file: File) {
    if (!editable || busy || uploading !== null) return;
    const files = commands[index].files ?? [];
    const data = new FormData();
    data.append("file", file);
    data.append("draft_id", fileDraftId);
    setUploading(index);
    setFeedback("");
    try {
      const uploaded = await apiUpload<CommandFile>(`${path}/files`, data, "Не удалось загрузить файл");
      edit(index, { files: [...files, uploaded] });
    } catch (cause) {
      setFeedback(apiErrorMessage(cause));
    } finally {
      setUploading(null);
    }
  }

  async function save(duplicateCommand?: string) {
    if (!editable || busy || uploading !== null) return;
    if (bridge) {
      const seen = new Set<string>();
      for (const cmd of commands) {
        const name = cmd.name.toLowerCase();
        const invalid = invalidButton(cmd.buttons ?? [], commandNames);
        const reason = !/^[a-z0-9_]{1,32}$/.test(name) ? "Проверьте имя команды"
          : seen.has(name) ? "Имя команды повторяется"
          : cmd.show_in_menu !== false && !cmd.menu_label.trim() ? "Укажите название в меню"
          : !cmd.files?.length && !cmd.reply_document.blocks.some(block => block.text.trim()) ? "Добавьте текст или файл"
          : invalid >= 0 ? "Проверьте кнопку " + (invalid + 1) : "";
        if (reason) {
          openCommand(cmd.editorKey);
          setFeedback((name ? "/" + name : "Новая команда") + " · " + reason);
          requestAnimationFrame(() => {
            if (invalid >= 0) focusButton.current?.(invalid);
            else document.getElementById("bot-commands")?.scrollTo?.(0, 0);
          });
          return;
        }
        seen.add(name);
      }
    }
    setBusy(true);
    setFeedback("");
    try {
      const drafts = commands.map(({ name, menu_label, reply_document, enabled, show_in_menu, buttons, files }) => ({
        name, menu_label, reply_document, enabled, show_in_menu, buttons, file_ids: (files ?? []).map(file => file.id),
      }));
      const body = { commands: drafts, draft_id: fileDraftId, ...(duplicateCommand !== undefined && { duplicate_command: duplicateCommand }) };
      const saved = await apiRequest<CommandSet>(path, { method: "PUT", body });
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, saved);
      void queryClient.invalidateQueries({ queryKey: ["guided-intake", clinic] });
      bridge?.savedCommands(commands);
      if (current) select(current.cmd.name.toLowerCase());
      setDraft(null);
      if (duplicateCommand !== undefined) {
        setSearch("");
        setFilter("all");
      }
      setFeedback(duplicateCommand === undefined ? "Команды сохранены" : "Копия команды сохранена");
    } catch (cause) {
      setFeedback(apiErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="@container/commands">
      {!bridge && <CardHeader>
        <CardTitle className="text-base">Команды бота</CardTitle>
        <p className="text-sm text-muted-foreground">Изменения в меню Telegram и ответах бота вступят в силу после сохранения.</p>
      </CardHeader>}
      <CardContent className="space-y-3">
        {query.isPending && <p role="status">Загрузка команд…</p>}
        {query.isError && <div role="alert">{apiErrorMessage(query.error)} <Button variant="outline" onClick={() => void query.refetch()}>Повторить загрузку</Button></div>}
        {query.data && <form onSubmit={event => { event.preventDefault(); void save(); }} className="space-y-4">
          {query.data.flow_running && <p>Часть команд может сначала отвечать по запущенному сценарию.</p>}
          <div className="grid items-start gap-6 @3xl/commands:grid-cols-[minmax(0,1fr)_16rem]">
            <div className="min-w-0 space-y-4">
            <details open={bridge ? undefined : true}>
              <summary className="cursor-pointer text-sm text-muted-foreground">Поиск и фильтры{search || filter !== "all" ? " · активны" : ""}</summary>
            <div className="mt-2 flex flex-wrap items-end gap-3 text-sm font-medium">
              <label className="min-w-36 flex-1">Поиск команд
                <Input type="search" placeholder="Название или команда" value={search} onChange={event => setSearch(event.target.value)} />
              </label>
              <label>Фильтр команд
                <select className="block h-10 rounded-md border bg-background px-2 text-sm"
                  value={filter} onChange={event => setFilter(event.target.value)}>
                  {commandFilters.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
            </div>
            </details>
            {rows.length === 0 && <p role="status">Команды не найдены</p>}
            {bridge && current && <label className="grid gap-1 text-sm font-medium">Команда для редактирования
              <select className="h-10 w-full rounded-md border bg-card px-2" value={currentKey}
                onChange={e => select(e.target.value)}>
                {outsideFilter && <option value={currentKey}>{current.cmd.name ? "/" + current.cmd.name : "Новая команда"} · вне фильтра</option>}
                {rows.map(({ cmd, index }) => <option key={cmd.editorKey} value={cmd.editorKey}>
                  {cmd.name ? "/" + cmd.name : "Новая команда " + (index + 1)} {cmd.menu_label}
                </option>)}
              </select>
            </label>}
            {(bridge && current ? [current] : rows).map(({ cmd, index }) => {
              const builtin = cmd.editorKey === "start" || cmd.editorKey === "help";
              return (
                <fieldset key={cmd.editorKey} disabled={busy || uploading !== null} className="grid min-w-0 gap-4 border-t py-3 text-sm [&_label]:font-medium">
                  <legend className={bridge ? "sr-only" : "pr-3 text-base font-semibold text-primary"}>{cmd.name ? "/" + cmd.name : "Новая команда"}</legend>
                  {!builtin && <label>Имя команды
                    <Input id={`command-name-${cmd.editorKey}`} required readOnly={!editable} value={cmd.name} pattern="[A-Za-z0-9_]{1,32}" maxLength={32}
                      onChange={e => edit(index, { name: e.target.value })} />
                  </label>}
                  <label>Название в меню
                    <Input required={cmd.show_in_menu !== false} readOnly={!editable} maxLength={256} value={cmd.menu_label}
                      onChange={e => edit(index, { menu_label: e.target.value })} />
                  </label>
                  <div className="flex flex-wrap gap-x-4 gap-y-2">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={cmd.enabled !== false} disabled={!editable || builtin}
                        onChange={event => edit(index, { enabled: event.target.checked })} />
                      Команда включена
                    </label>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={cmd.show_in_menu !== false} disabled={!editable}
                        onChange={event => edit(index, { show_in_menu: event.target.checked })} />
                      Показывать в меню Telegram
                    </label>
                  </div>
                  <CommandReplyEditor document={cmd.reply_document} editable={editable} savedText={cmd.reply_text}
                    onChange={reply_document => edit(index, { reply_document })} />
                  <CommandKeyboardEditor focusButton={bridge ? focusButton : undefined} buttons={cmd.buttons ?? []} commandNames={commandNames} editable={editable}
                    onChange={buttons => edit(index, { buttons })} />
                  <CommandFileList files={cmd.files ?? []} editable={editable} uploading={uploading === index}
                    onUpload={file => void upload(index, file)} onChange={files => edit(index, { files })} />
                  {editable && <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" disabled={index === 0} onClick={() => move(index, -1)}>Выше</Button>
                    <Button type="button" variant="outline" disabled={index === commands.length - 1} onClick={() => move(index, 1)}>Ниже</Button>
                    <Button type="button" variant="outline" disabled={!cmd.name || commands.length >= maxCommands}
                      onClick={event => {
                        if (event.currentTarget.form?.reportValidity()) void save(cmd.name);
                      }}>{draft ? "Дублировать и сохранить" : "Дублировать"}</Button>
                    {!builtin && <Button type="button" variant="outline" onClick={() => remove(index)}>Удалить</Button>}
                  </div>}
                </fieldset>
              );
            })}
            </div>
            <div className="min-w-0 @3xl/commands:sticky @3xl/commands:top-4 @3xl/commands:col-start-2 @3xl/commands:max-h-[65dvh] @3xl/commands:overflow-y-auto">
              <CommandSimulator key={bridge ? currentKey : "all"} initialKey={bridge ? currentKey : undefined}
                commands={commands} savedCommands={query.data.commands} />
            </div>
          </div>
          {editable && <div className="sticky bottom-0 z-10 [&_button]:text-xs flex flex-wrap justify-end gap-2 border-t bg-card py-3 [&_button]:px-2">
            {feedback && <p role="status" className="w-full text-sm wrap-anywhere">{feedback}</p>}
            <Button type="button" variant="outline" aria-label="Добавить команду" disabled={busy || uploading !== null || commands.length >= maxCommands}
              onClick={addCommand}>{bridge ? "+ Команда" : "Добавить команду"}</Button>
            <Button disabled={busy || uploading !== null}>{busy ? "Сохранение…" : "Сохранить команды"}</Button>
          </div>}
        </form>}

        {query.data?.command_menu_status === "failed" && <p role="alert">Меню Telegram не обновлено</p>}
      </CardContent>
    </Card>
  );
}
