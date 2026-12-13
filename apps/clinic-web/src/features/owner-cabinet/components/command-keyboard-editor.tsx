import { useContext, useImperativeHandle, useRef, useState, type Ref } from "react";
import { ArrowLeft, ArrowRight, Plus, Trash2 } from "lucide-react";
import { MapContext } from "./bot-map-workspace";
import { linkedButton } from "./bot-map-model";
import type { components } from "@vetdietderm/api-contract";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";

type CommandButton = NonNullable<components["schemas"]["BotCommandWrite"]["buttons"]>[number];

const actions = {
  command: "Открыть команду",
  url: "Открыть ссылку",
  contact_clinic: "Написать в клинику",
} satisfies Record<CommandButton["action"], string>;

const selectClass = "block h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

function withAction(button: CommandButton, action: string): CommandButton {
  if (action === button.action) return button;
  const { id, label, row, order } = button;
  const fields = { id, label, row, order };
  if (action === "command") return { ...fields, action, command_name: "" };
  if (action === "url") return { ...fields, action, url: "" };
  return { ...fields, action: "contact_clinic" };
}

export function invalidButton(buttons: CommandButton[], names?: string[]) {
  return buttons.findIndex(button => !button.label || (button.action === "command"
    ? !button.command_name || (names && !names.includes(button.command_name.toLowerCase()))
    : button.action === "url" && !/^https:\/\//i.test(button.url)));
}

export type KeyboardFocus = (index: number) => void;

export function CommandKeyboardEditor({
  buttons, commandNames, editable, onChange, focusButton,
}: {
  focusButton?: Ref<KeyboardFocus>;
  buttons: CommandButton[];
  commandNames: string[];
  editable: boolean;
  onChange: (buttons: CommandButton[]) => void;
}) {
  const compact = !!useContext(MapContext);
  const [selected, select] = useState(0);
  const activeInput = useRef<HTMLInputElement>(null);
  useImperativeHandle(focusButton, () => index => {
    select(index);
    requestAnimationFrame(() => activeInput.current?.focus());
  });
  const current = Math.min(selected, buttons.length - 1);
  const rows = [...new Set(buttons.map(b => b.row))].sort((a, b) => a - b).map(row =>
    buttons.map((button, index) => ({ button, index })).filter(item => item.button.row === row)
      .sort((a, b) => a.button.order - b.button.order));
  const line = rows.findIndex(row => row.some(item => item.index === current));
  const column = rows[line]?.findIndex(item => item.index === current) ?? -1;

  function move(row: number, position?: number) {
    const grid = rows.map(group => group.map(item => item.index));
    grid[line].splice(column, 1);
    grid[row] ??= [];
    grid[row].splice(position ?? grid[row].length, 0, current);
    const next = [...buttons];
    grid.filter(group => group.length).forEach((group, row) => group.forEach((index, order) => {
      next[index] = { ...next[index], row, order };
    }));
    onChange(next);
  }
  function replace(index: number, button: CommandButton) {
    onChange(buttons.map((item, i) => i === index ? button : item));
  }

  function addButton() {
    select(buttons.length);
    onChange([...buttons, { ...linkedButton(buttons, "start"), label: "" }]);
  }

  if (!editable && !buttons.length) return null;
  return (
    <fieldset disabled={!editable && !compact} className="@container/keys min-w-0 space-y-2">
      <legend className="text-sm font-medium">Кнопки ответа</legend>
      {compact && rows.map((group, i) => <div key={i} className="flex gap-1.5">
        {group.map(({ button, index }) => <button key={index} type="button" aria-pressed={index === current}
          className="min-h-10 min-w-0 flex-1 truncate rounded-md border bg-muted px-2 text-sm hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary/10"
          onClick={() => select(index)}>{button.label || "Кнопка " + (index + 1)}</button>)}
      </div>)}
      {buttons.map((button, index) => !compact || index === current ? (
        <fieldset key={button.id ?? index} disabled={!editable} className="grid min-w-0 gap-2 rounded-md border px-3 pb-3 @sm/keys:grid-cols-2">
          <legend className="px-1 text-sm">Кнопка {index + 1}</legend>
          <label className="grid gap-1 text-sm">Текст кнопки
            <Input ref={compact ? activeInput : undefined} required maxLength={64} value={button.label} onChange={e => replace(index, { ...button, label: e.target.value })} />
          </label>
          <label className="grid gap-1 text-sm">Действие
            <select className={selectClass} value={button.action}
              onChange={e => replace(index, withAction(button, e.target.value))}>
              <option value="command">{actions.command}</option>
              <option value="url">{actions.url}</option>
              <option value="contact_clinic">{actions.contact_clinic}</option>
            </select>
          </label>
          {button.action === "command" && <label className="grid gap-1 text-sm @sm/keys:col-span-2">Команда
            <select required className={selectClass} value={button.command_name}
              onChange={e => replace(index, { ...button, command_name: e.target.value })}>
              <option value="">Выберите команду</option>
              {button.command_name && !commandNames.includes(button.command_name) &&
                <option value={button.command_name}>/{button.command_name} (команда отсутствует)</option>}
              {commandNames.map(name => <option key={name} value={name}>/{name}</option>)}
            </select>
          </label>}
          {button.action === "url" && <label className="grid gap-1 text-sm @sm/keys:col-span-2">HTTPS-ссылка
            <Input required type="url" value={button.url} onChange={e => replace(index, { ...button, url: e.target.value })} />
          </label>}
          {compact ? editable && <div className="flex items-center gap-1 @sm/keys:col-span-2">
            <Button type="button" size="icon" variant="ghost" aria-label="Сдвинуть влево" disabled={column < 1} onClick={() => move(line, column - 1)}><ArrowLeft /></Button>
            <Button type="button" size="icon" variant="ghost" aria-label="Сдвинуть вправо" disabled={column === rows[line].length - 1} onClick={() => move(line, column + 1)}><ArrowRight /></Button>
            <select className={selectClass + " min-w-0"} aria-label="Переместить в ряд" value={line}
              onChange={e => move(Number(e.target.value))}>
              {rows.map((group, i) => <option key={i} value={i} disabled={i !== line && group.length >= 3}>Ряд {i + 1}</option>)}
              {rows[line].length > 1 && <option value={rows.length}>Новый ряд</option>}
            </select>
            <Button type="button" variant="ghost" size="icon" aria-label="Удалить кнопку" onClick={() => onChange(buttons.filter((_, i) => i !== index))}><Trash2 /></Button>
          </div> : <>
          <label className="grid gap-1 text-sm">Ряд
            <Input required type="number" min={1} value={Number.isNaN(button.row) ? "" : button.row + 1}
              onChange={e => replace(index, { ...button, row: e.target.valueAsNumber - 1 })} />
          </label>
          <label className="grid gap-1 text-sm">Порядок в ряду
            <Input required type="number" min={1} value={Number.isNaN(button.order) ? "" : button.order + 1}
              onChange={e => replace(index, { ...button, order: e.target.valueAsNumber - 1 })} />
          </label>
          {editable && <Button type="button" variant="outline" className="justify-self-start"
            onClick={() => onChange(buttons.filter((_, i) => i !== index))}>Удалить кнопку</Button>}
          </>}
        </fieldset>
      ) : null)}
      {editable && <Button type="button" variant="outline" disabled={buttons.length >= 15}
        onClick={addButton}><Plus />Добавить кнопку</Button>}
    </fieldset>
  );
}
