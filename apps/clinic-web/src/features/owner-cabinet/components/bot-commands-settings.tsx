"use client";

import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@vetdietderm/api-contract";
import { useAuth } from "@/features/authentication/auth-provider";
import { apiRequest, apiUpload } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { Input } from "@/shared/ui/input";
import { CommandFileList, type CommandFile } from "./command-file-list";
import { CommandKeyboardEditor } from "./command-keyboard-editor";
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
  const nextDraftId = useRef(0);
  const [fileDraftId] = useState(() => crypto.randomUUID());
  const commands = (editable && draft) || (query.data?.commands ?? []).map(command => ({
    ...command, editorKey: command.name,
  }));
  const commandNames = [...new Set(commands.map(cmd => cmd.name.toLowerCase()).filter(Boolean))];
  const filterMatches = commandFilters.find(option => option.value === filter)?.matches;
  const searchText = search.trim().toLowerCase();
  const rows = commands.map((cmd, index) => ({ cmd, index })).filter(({ cmd }) =>
    (filterMatches?.(cmd) ?? true)
    && (`/${cmd.name.toLowerCase()}`.includes(searchText) || cmd.menu_label.toLowerCase().includes(searchText)),
  );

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
    change([...commands, {
      editorKey: `new:${nextDraftId.current++}`, name: "", menu_label: "", reply_text: "",
      reply_document: newReplyDocument(), enabled: true, show_in_menu: true,
    }]);
    setSearch("");
    setFilter("all");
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
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Команды бота</CardTitle>
        <p className="text-sm text-muted-foreground">Настройте меню Telegram и ответы на команды, например /start. Изменения вступят в силу после сохранения команд.</p>
      </CardHeader>
      <CardContent className="space-y-3">
        {query.isPending && <p role="status">Загрузка команд…</p>}
        {query.isError && <div role="alert">{apiErrorMessage(query.error)} <Button variant="outline" onClick={() => void query.refetch()}>Повторить загрузку</Button></div>}
        {query.data && <form onSubmit={event => { event.preventDefault(); void save(); }} className="space-y-4">
          {query.data.flow_running && <p>Часть команд может сначала отвечать по запущенному сценарию.</p>}
          <CommandSimulator commands={commands} savedCommands={query.data.commands} />
          <div className="flex flex-wrap gap-3">
            <label className="min-w-36 flex-1">Поиск команд
              <Input type="search" value={search} onChange={event => setSearch(event.target.value)} />
            </label>
            <label>Фильтр команд
              <select className="block h-9 rounded-md border bg-background px-2 text-sm"
                value={filter} onChange={event => setFilter(event.target.value)}>
                {commandFilters.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
          </div>
          {rows.length === 0 && <p role="status">Команды не найдены</p>}
          {rows.map(({ cmd, index }) => {
            const builtin = cmd.editorKey === "start" || cmd.editorKey === "help";
            return (
              <fieldset key={cmd.editorKey} disabled={busy || uploading !== null} className="grid min-w-0 gap-2 rounded-md border p-3">
                <legend>{cmd.name ? "/" + cmd.name : "Новая команда"}</legend>
                {!builtin && <label>Имя команды
                  <Input required readOnly={!editable} value={cmd.name} pattern="[A-Za-z0-9_]{1,32}" maxLength={32}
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
                <CommandKeyboardEditor buttons={cmd.buttons ?? []} commandNames={commandNames} editable={editable}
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
          {editable && <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={busy || uploading !== null || commands.length >= maxCommands}
              onClick={addCommand}>Добавить команду</Button>
            <Button disabled={busy || uploading !== null}>{busy ? "Сохранение…" : "Сохранить команды"}</Button>
          </div>}
        </form>}
        {feedback && <p role="status">{feedback}</p>}
        {query.data?.command_menu_status === "failed" && <p role="alert">Меню Telegram не обновлено</p>}
      </CardContent>
    </Card>
  );
}
