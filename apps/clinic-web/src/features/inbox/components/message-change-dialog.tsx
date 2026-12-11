"use client";

import * as React from "react";
import { inboxApi, type ConversationMessage } from "@/features/inbox/api";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/shared/ui/dialog";
import { Textarea } from "@/shared/ui/textarea";

export function MessageChangeDialog({ mode, message, onClose, onChanged }: {
  mode: "edit" | "delete";
  message: ConversationMessage;
  onClose: () => void;
  onChanged: (message: ConversationMessage) => void;
}) {
  const [body, setBody] = React.useState(message.body ?? "");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const deleting = mode === "delete";

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const updated = deleting ? await inboxApi.deleteMessage(message.uuid) : await inboxApi.editMessage(message.uuid, body);
      onChanged(updated);
      onClose();
    } catch (cause) {
      setError(apiErrorMessage(cause));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent>
        <DialogTitle>{deleting ? "Удалить сообщение у клиента?" : "Редактировать сообщение"}</DialogTitle>
        <DialogDescription>{deleting
          ? "Сообщение исчезнет из Telegram клиента после подтверждения Telegram."
          : "Клиент увидит исправление в исходном сообщении в Telegram."}</DialogDescription>
        <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          {!deleting && <Textarea aria-label={message.has_attachment ? "Подпись к файлу" : "Текст сообщения"}
            value={body} onChange={(event) => setBody(event.target.value)} disabled={busy}
            maxLength={message.has_attachment ? 1024 : 4096} />}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Отмена</Button>
            <Button type="submit" variant={deleting ? "destructive" : "default"}
              disabled={busy || (!deleting && !message.has_attachment && !body.trim())}>
              {deleting ? "Удалить у клиента" : "Сохранить"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
