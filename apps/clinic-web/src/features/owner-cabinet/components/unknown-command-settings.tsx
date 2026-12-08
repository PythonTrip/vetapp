"use client";

import { useId, useState } from "react";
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
import { CommandKeyboardEditor } from "./command-keyboard-editor";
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
            <div className="flex items-center gap-2">
              <Switch id={switchId} checked={reply.enabled === true} disabled={!editable}
                onCheckedChange={enabled => edit({ enabled })} />
              <Label htmlFor={switchId}>Включить автоматический ответ</Label>
            </div>
            <CommandReplyEditor document={reply.reply_document.blocks.length ? reply.reply_document : emptyDocument}
              editable={editable} savedText={reply.reply_text} onChange={reply_document => edit({ reply_document })} />
            <CommandKeyboardEditor buttons={reply.buttons ?? []} editable={editable}
              commandNames={commands.data?.commands.map(command => command.name) ?? []}
              onChange={buttons => edit({ buttons })} />
            <CommandFileList files={reply.files ?? []} editable={editable} uploading={uploading}
              onUpload={file => void upload(file)} onChange={files => edit({ files })} />
            {editable && <Button className="justify-self-start">{saving ? "Сохранение…" : "Сохранить ответ"}</Button>}
          </fieldset>
        </form>}
        {error && <p role="alert">{error}</p>}
        {saved && <p role="status">Ответ сохранён</p>}
      </CardContent>
    </Card>
  );
}
