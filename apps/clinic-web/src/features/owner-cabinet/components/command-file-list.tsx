import type { components } from "@vetdietderm/api-contract";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";

export type CommandFile = components["schemas"]["CommandReplyFile"];

export function CommandFileList({ files, editable, uploading, onUpload, onChange }: {
  files: CommandFile[];
  editable: boolean;
  uploading: boolean;
  onUpload: (file: File) => void;
  onChange: (files: CommandFile[]) => void;
}) {
  function move(index: number, offset: number) {
    const next = [...files];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    onChange(next);
  }

  if (!editable && files.length === 0) return null;
  return (
    <div className="grid gap-2">
      <p>Файлы ответа</p>
      {files.length > 0 && <ol className="grid gap-1">
        {files.map((file, index) => (
          <li key={file.id} className="flex flex-wrap items-center gap-2 rounded-md border p-2">
            <span className="min-w-0 flex-1 break-all">{file.file_name}</span>
            {editable && <div className="flex flex-wrap gap-1">
              <Button type="button" variant="ghost" size="sm" disabled={index === 0}
                aria-label={`Выше: ${file.file_name}`} onClick={() => move(index, -1)}>Выше</Button>
              <Button type="button" variant="ghost" size="sm" disabled={index === files.length - 1}
                aria-label={`Ниже: ${file.file_name}`} onClick={() => move(index, 1)}>Ниже</Button>
              <Button type="button" variant="ghost" size="sm" aria-label={`Удалить: ${file.file_name}`}
                onClick={() => onChange(files.filter(item => item.id !== file.id))}>Удалить</Button>
            </div>}
          </li>
        ))}
      </ol>}
      {editable && <label className="grid gap-1 text-sm">
        Добавить файл
        <Input type="file" accept=".jpg,.jpeg,.png,.webp,.gif,.pdf,.doc,.docx,.xls,.xlsx,.txt,.csv,.mp4,.webm"
          disabled={files.length >= 5}
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) onUpload(file);
          }} />
        <span className="text-muted-foreground">
          {files.length >= 5 ? "К ответу можно прикрепить не более 5 файлов" : "До 5 файлов по 20 МБ"}
        </span>
      </label>}
      {uploading && <p role="status">Загрузка файла…</p>}
    </div>
  );
}
