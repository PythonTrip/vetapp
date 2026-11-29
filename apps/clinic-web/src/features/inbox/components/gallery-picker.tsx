import * as React from "react";
import { Images } from "lucide-react";
import type { AttachmentRecord } from "@/features/encounters/api";
import { useAttachmentsQuery } from "@/features/encounters/hooks";
import type { PatientRecord } from "@/features/patients/api";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

function GalleryFiles({ patientId, selected, choose }: {
  patientId: string;
  selected: readonly string[];
  choose: (item: AttachmentRecord) => void;
}) {
  const files = useAttachmentsQuery(patientId);
  if (files.isPending) return <p role="status">Загрузка галереи…</p>;
  if (files.isError) return <p role="alert">{apiErrorMessage(files.error)}</p>;
  if (!files.data.length) return <p>В галерее пока нет файлов</p>;
  return files.data.map((item) => (
    <Button key={item.uuid} type="button" variant="ghost" size="sm" className="w-full justify-start"
      disabled={selected.includes(item.uuid)} onClick={() => choose(item)}>
      <span className="truncate">{item.caption || (item.content_type === "application/pdf" ? "Документ PDF" : "Фото")}</span>
      <time className="ml-auto text-xs text-muted-foreground">{new Date(item.created_at).toLocaleDateString("ru-RU")}</time>
    </Button>
  ));
}

export function GalleryPicker({ patients, disabled, selected, choose }: {
  patients: PatientRecord[];
  disabled: boolean;
  selected: readonly string[];
  choose: (item: AttachmentRecord) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [patient, setPatient] = React.useState("");
  const active = patients.find((row) => row.uuid === patient) ?? patients[0];
  if (!active) return null;
  return (
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="size-10 text-muted-foreground"
          aria-label="Прикрепить из галереи" title="Прикрепить из галереи" disabled={disabled}><Images /></Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="max-h-72 max-w-[90vw] space-y-2 overflow-auto p-3 text-sm">
        {patients.length > 1 ? (
          <select aria-label="Галерея пациента" className="w-full rounded border p-1" value={active.uuid} onChange={(event) => setPatient(event.target.value)}>
            {patients.map((row) => <option key={row.uuid} value={row.uuid}>{row.name}</option>)}
          </select>
        ) : <p className="font-medium">Галерея · {active.name}</p>}
        {open && <GalleryFiles patientId={active.uuid} selected={selected} choose={(item) => { choose(item); setOpen(false); }} />}
      </PopoverContent>
    </Popover>
  );
}
