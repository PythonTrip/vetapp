"use client";

import { useMapEditor } from "./bot-map-workspace";
import { linkedButton } from "./bot-map-model";
import { useMemo, useRef, useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@vetdietderm/api-contract";
import { useAuth } from "@/features/authentication/auth-provider";
import { apiRequest, apiUpload } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { Label } from "@/shared/ui/label";
import { Switch } from "@/shared/ui/switch";
import { CommandFileList, type CommandFile } from "./command-file-list";
import { CommandKeyboardEditor, invalidButton, type KeyboardFocus } from "./command-keyboard-editor";
import { CommandReplyEditor, newReplyDocument } from "./command-reply-editor";

type Reply = components["schemas"]["UnknownCommandReply"];
type CommandSet = components["schemas"]["BotCommandsRead"];
const path = "/clinic-bot/unknown-command";
const emptyDocument = newReplyDocument();

export function UnknownCommandSettings() {
  const { user } = useAuth();
  const clinic = user?.organization?.org_id;
  const role = user?.organization?.org_role;
  if (!clinic) return null;
  return <UnknownReplyEditor key={clinic} clinic={clinic} editable={role === "owner" || role === "admin"} />;
}

function UnknownReplyEditor({ clinic, editable }: { clinic: string; editable: boolean }) {
  const queryClient = useQueryClient();
  const focusButton = useRef<KeyboardFocus>(null);
  const switchId = useId();
  const queryKey = ["clinic-bot-unknown-command", clinic];
  const query = useQuery({ queryKey, queryFn: () => apiRequest<Reply>(path) });
  const commands = useQuery({
    queryKey: ["clinic-bot-commands", clinic],
    queryFn: () => apiRequest<CommandSet>("/clinic-bot/commands"),
  });
  const [draft, setDraft] = useState<Reply | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [fileDraftId] = useState(() => crypto.randomUUID());
  const reply = (editable && draft) || query.data;

  const writable = editable && !saving && !uploading && !!reply;
  const snapshot = useMemo(() => ({ reply, dirty: !!draft, writable, error: query.isError }), [reply, draft, writable, query.isError]);
  const bridge = useMapEditor("fallback", snapshot, () => ({
    connect(slot, target) {
      if (!writable || !reply) return;
      requestAnimationFrame(() => focusButton.current?.(slot === -1 ? reply.buttons?.length ?? 0 : slot));
      if (slot === -1 && (reply.buttons?.length ?? 0) < 15) {
        edit({ buttons: [...(reply.buttons ?? []), linkedButton(reply.buttons ?? [], target)] });
        return;
      }
      if (reply.buttons?.[slot]?.action !== "command") return;
      edit({ buttons: reply.buttons.map((b, i) => i === slot && b.action === "command" ? { ...b, command_name: target } : b) });
    },
  }));

  function edit(patch: Partial<Reply>) {
    if (!reply) return;
    setDraft({ ...reply, ...patch });
    setError("");
    setSaved(false);
  }

  async function upload(file: File) {
    if (!reply || !editable || saving || uploading) return;
    const data = new FormData();
    data.append("file", file);
    data.append("draft_id", fileDraftId);
    setUploading(true);
    setError("");
    setSaved(false);
    try {
      const uploaded = await apiUpload<CommandFile>(`${path}/files`, data, "Не удалось загрузить файл");
      edit({ files: [...(reply.files ?? []), uploaded] });
    } catch (cause) {
      setError(apiErrorMessage(cause));
    } finally {
      setUploading(false);
    }
  }

  async function save() {
    if (!reply || !editable || saving || uploading) return;
    const invalid = invalidButton(reply.buttons ?? [], commands.data?.commands.map(cmd => cmd.name));
    if (bridge && invalid >= 0) {
      setError("Проверьте кнопку " + (invalid + 1));
      focusButton.current?.(invalid);
      return;
    }
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const { enabled, reply_document, buttons, files } = reply;
      const savedReply = await apiRequest<Reply>(path, {
        method: "PUT", body: {
          enabled, reply_document, buttons, file_ids: (files ?? []).map(file => file.id), draft_id: fileDraftId,
        },
      });
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, savedReply);
      void queryClient.invalidateQueries({ queryKey: ["guided-intake", clinic] });
      setDraft(null);
      setSaved(true);
    } catch (cause) {
      setDraft({ ...reply, enabled: query.data?.enabled ?? false });
      setError(apiErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Ответ на неизвестную команду</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        {query.isPending && <p role="status">Загрузка ответа…</p>}
        {query.isError && <div role="alert">
          {apiErrorMessage(query.error)} <Button variant="outline" onClick={() => void query.refetch()}>Повторить загрузку</Button>
        </div>}
        {reply && <form noValidate onSubmit={event => { event.preventDefault(); void save(); }}>
          <fieldset disabled={saving || uploading} className="grid min-w-0 gap-3">
            <p className="text-sm text-muted-foreground">Если клиент отправит неизвестную команду, например /info, бот покажет этот ответ. Обычные сообщения он не перехватывает.</p>
            <div className="flex items-center gap-3 rounded-lg bg-muted p-3">
              <Switch id={switchId} checked={reply.enabled === true} disabled={!editable}
                onCheckedChange={enabled => edit({ enabled })} />
              <Label htmlFor={switchId}>Включить автоматический ответ</Label>
            </div>
            <CommandReplyEditor document={reply.reply_document.blocks.length ? reply.reply_document : emptyDocument}
              editable={editable} savedText={reply.reply_text} onChange={reply_document => edit({ reply_document })} />
            <CommandKeyboardEditor focusButton={focusButton} buttons={reply.buttons ?? []} editable={editable}
              commandNames={commands.data?.commands.map(command => command.name) ?? []}
              onChange={buttons => edit({ buttons })} />
            <CommandFileList files={reply.files ?? []} editable={editable} uploading={uploading}
              onUpload={file => void upload(file)} onChange={files => edit({ files })} />
            {editable && <div className="sticky bottom-0 grid gap-2 bg-card py-2">
              {error && <p className="text-destructive" role="alert">{error}</p>}
              {saved && <p role="status">Ответ сохранён</p>}
              <Button>{saving ? "Сохранение…" : "Сохранить ответ"}</Button></div>}
          </fieldset>
        </form>}

      </CardContent>
    </Card>
  );
}
