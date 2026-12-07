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

export function CommandKeyboardEditor({
  buttons, commandNames, editable, onChange,
}: {
  buttons: CommandButton[];
  commandNames: string[];
  editable: boolean;
  onChange: (buttons: CommandButton[]) => void;
}) {
  function replace(index: number, button: CommandButton) {
    onChange(buttons.map((item, i) => i === index ? button : item));
  }

  function addButton() {
    let row = 0;
    while (buttons.filter(button => button.row === row).length >= 3) row++;
    const order = Math.max(-1, ...buttons.filter(button => button.row === row).map(button => button.order)) + 1;
    onChange([...buttons, { label: "", row, order, action: "command", command_name: "start" }]);
  }

  if (!editable && !buttons.length) return null;
  return (
    <fieldset disabled={!editable} className="min-w-0 space-y-2">
      <legend className="text-sm font-medium">Кнопки ответа</legend>
      {buttons.map((button, index) => (
        <fieldset key={button.id ?? index} className="grid min-w-0 gap-2 rounded-md border px-3 pb-3 sm:grid-cols-2">
          <legend className="px-1 text-sm">Кнопка {index + 1}</legend>
          <label className="grid gap-1 text-sm">Текст кнопки
            <Input required value={button.label} onChange={e => replace(index, { ...button, label: e.target.value })} />
          </label>
          <label className="grid gap-1 text-sm">Действие
            <select className={selectClass} value={button.action}
              onChange={e => replace(index, withAction(button, e.target.value))}>
              <option value="command">{actions.command}</option>
              <option value="url">{actions.url}</option>
              <option value="contact_clinic">{actions.contact_clinic}</option>
            </select>
          </label>
          {button.action === "command" && <label className="grid gap-1 text-sm sm:col-span-2">Команда
            <select required className={selectClass} value={button.command_name}
              onChange={e => replace(index, { ...button, command_name: e.target.value })}>
              <option value="">Выберите команду</option>
              {button.command_name && !commandNames.includes(button.command_name) &&
                <option value={button.command_name}>/{button.command_name} (команда отсутствует)</option>}
              {commandNames.map(name => <option key={name} value={name}>/{name}</option>)}
            </select>
          </label>}
          {button.action === "url" && <label className="grid gap-1 text-sm sm:col-span-2">HTTPS-ссылка
            <Input required type="url" value={button.url} onChange={e => replace(index, { ...button, url: e.target.value })} />
          </label>}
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
        </fieldset>
      ))}
      {editable && <Button type="button" variant="outline" disabled={buttons.length >= 15}
        onClick={addButton}>Добавить кнопку</Button>}
    </fieldset>
  );
}
