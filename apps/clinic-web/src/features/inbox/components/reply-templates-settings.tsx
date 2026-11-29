"use client";

import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/features/authentication/auth-provider";
import {
  replyTemplatesApi,
  replyTemplatesQueryKey,
  type ReplyTemplate,
  type ReplyTemplateFields,
} from "@/features/inbox/reply-templates-api";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";

type Editor = ReplyTemplateFields & { id?: string };

export function ReplyTemplatesSettings() {
  const { user } = useAuth();
  const organization = user?.organization;
  if (!organization?.org_id || (organization.org_role !== "owner" && organization.org_role !== "admin")) {
    return null;
  }
  return <ReplyTemplateEditor key={organization.org_id} clinicId={organization.org_id} />;
}

function ReplyTemplateEditor({ clinicId }: { clinicId: string }) {
  const queryClient = useQueryClient();
  const queryKey = replyTemplatesQueryKey(clinicId);
  const templates = useQuery({ queryKey, queryFn: replyTemplatesApi.list });
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function openEditor(next: Editor | null) {
    setEditor(next);
    setError(null);
  }

  async function changeList(operation: () => Promise<(rows: ReplyTemplate[]) => ReplyTemplate[]>) {
    setBusy(true);
    setError(null);
    try {
      const applyChange = await operation();
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<ReplyTemplate[]>(queryKey, (rows = []) => applyChange(rows));
      void queryClient.invalidateQueries({ queryKey });
      setEditor(null);
    } catch (cause) {
      setError(apiErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || busy) return;
    const { id, ...fields } = editor;
    void changeList(async () => {
      const saved = id ? await replyTemplatesApi.update(id, fields) : await replyTemplatesApi.create(fields);
      return (rows) => id ? rows.map((row) => row.uuid === id ? saved : row) : [...rows, saved];
    });
  }

  function remove(template: ReplyTemplate) {
    if (busy || !window.confirm(`Удалить шаблон «${template.title}»?`)) return;
    void changeList(async () => {
      await replyTemplatesApi.delete(template.uuid);
      return (rows) => rows.filter((row) => row.uuid !== template.uuid);
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Шаблоны ответов</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {templates.isPending && <p role="status" className="text-sm text-muted-foreground">Загрузка шаблонов…</p>}
        {templates.isError && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <p role="alert">{apiErrorMessage(templates.error)}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void templates.refetch()}>
              Повторить загрузку
            </Button>
          </div>
        )}
        {templates.data && (
          templates.data.length ? (
            <ul className="divide-y">
              {templates.data.map((template) => (
                <li key={template.uuid} className="flex flex-wrap items-start justify-between gap-2 py-3">
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-medium wrap-anywhere">{template.title}</p>
                    <p className="line-clamp-2 whitespace-pre-wrap text-muted-foreground wrap-anywhere">{template.body}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" size="sm" disabled={busy}
                      aria-label={`Изменить шаблон «${template.title}»`}
                      onClick={() => openEditor({ id: template.uuid, title: template.title, body: template.body })}>
                      Изменить
                    </Button>
                    <Button type="button" variant="ghost" size="sm" disabled={busy}
                      aria-label={`Удалить шаблон «${template.title}»`} onClick={() => remove(template)}>
                      Удалить
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">Шаблонов пока нет</p>
        )}
        {editor ? (
          <form onSubmit={save}>
            <fieldset disabled={busy} className="grid gap-3 rounded-md border p-3">
              <legend className="px-1 text-sm font-medium">{editor.id ? "Изменить шаблон" : "Новый шаблон"}</legend>
              <label className="grid gap-1.5 text-sm">
                Название
                <Input value={editor.title} onChange={(event) => setEditor({ ...editor, title: event.target.value })} />
              </label>
              <label className="grid gap-1.5 text-sm">
                Текст ответа
                <Textarea rows={4} value={editor.body}
                  onChange={(event) => setEditor({ ...editor, body: event.target.value })} />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button type="submit">{busy ? "Сохранение…" : "Сохранить шаблон"}</Button>
                <Button type="button" variant="outline" onClick={() => openEditor(null)}>Отмена</Button>
              </div>
            </fieldset>
          </form>
        ) : templates.data && (
          <Button type="button" variant="outline" disabled={busy} onClick={() => openEditor({ title: "", body: "" })}>
            Добавить шаблон
          </Button>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </CardContent>
    </Card>
  );
}
