"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@vetdietderm/api-contract";
import { useAuth } from "@/features/authentication/auth-provider";
import { apiRequest } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { Input } from "@/shared/ui/input";
import { CommandKeyboardEditor } from "./command-keyboard-editor";
import { CommandReplyEditor, newReplyDocument } from "./command-reply-editor";

type Command = components["schemas"]["BotCommand"];
type CommandSet = components["schemas"]["BotCommandsRead"];
const path = "/clinic-bot/commands";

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
  const [draft, setDraft] = useState<Command[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const commands = (editable && draft) || query.data?.commands || [];
  const commandNames = [...new Set(commands.map(cmd => cmd.name.toLowerCase()).filter(Boolean))];

  function change(next: Command[]) {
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

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!editable || busy) return;
    setBusy(true);
    setFeedback("");
    try {
      const drafts = commands.map(({ name, menu_label, reply_document, enabled, buttons }) => ({
        name, menu_label, reply_document, enabled, buttons,
      }));
      const saved = await apiRequest<CommandSet>(path, { method: "PUT", body: { commands: drafts } });
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, saved);
      setDraft(null);
      setFeedback("Команды сохранены");
    } catch (cause) {
      setFeedback(apiErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Команды бота</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        {query.isPending && <p role="status">Загрузка команд…</p>}
        {query.isError && <div role="alert">{apiErrorMessage(query.error)} <Button variant="outline" onClick={() => void query.refetch()}>Повторить загрузку</Button></div>}
        {query.data && <form onSubmit={save} className="space-y-4">
          {commands.map((cmd, index) => (
            <fieldset key={index} disabled={busy} className="grid gap-2 rounded-md border p-3">
              <legend>{index < 2 ? "/" + cmd.name : "Своя команда " + (index - 1)}</legend>
              {index >= 2 && <label>Имя команды
                <Input required readOnly={!editable} value={cmd.name} pattern="[A-Za-z0-9_]{1,32}" maxLength={32}
                  onChange={e => edit(index, { name: e.target.value })} />
              </label>}
              <label>Название в меню
                <Input required readOnly={!editable} value={cmd.menu_label}
                  onChange={e => edit(index, { menu_label: e.target.value })} />
              </label>
              <CommandReplyEditor document={cmd.reply_document} editable={editable} savedText={cmd.reply_text}
                onChange={reply_document => edit(index, { reply_document })} />
              <CommandKeyboardEditor buttons={cmd.buttons ?? []} commandNames={commandNames} editable={editable}
                onChange={buttons => edit(index, { buttons })} />
              {editable && index >= 2 && <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" disabled={index === 2} onClick={() => move(index, -1)}>Выше</Button>
                <Button type="button" variant="outline" disabled={index === commands.length - 1} onClick={() => move(index, 1)}>Ниже</Button>
                <Button type="button" variant="outline" onClick={() => change(commands.filter((_, i) => i !== index))}>Удалить</Button>
              </div>}
            </fieldset>
          ))}
          {editable && <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={busy || commands.length >= 12}
              onClick={() => change([...commands, {
                name: "", menu_label: "", reply_text: "", reply_document: newReplyDocument(),
              }])}>Добавить команду</Button>
            <Button disabled={busy}>{busy ? "Сохранение…" : "Сохранить команды"}</Button>
          </div>}
        </form>}
        {feedback && <p role="status">{feedback}</p>}
        {query.data?.command_menu_status === "failed" && <p role="alert">Меню Telegram не обновлено</p>}
      </CardContent>
    </Card>
  );
}
