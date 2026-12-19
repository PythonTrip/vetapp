"use client";

import {
  ArrowDown, ArrowUp, ChevronRight, CircleHelp, ClipboardCheck, ClipboardList, Hand, List,
  Plus, Puzzle, Settings2, Stethoscope, Trash2, UserRound,
} from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Switch } from "@/shared/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";

import { plugins, formUsers, type PluginType } from "./bot-plugins";
import { ClinicBotSettings } from "./clinic-bot-settings";
import { builtin, fallback, type Draft } from "./dialogue";

const tabs = {
  commands: { label: "Команды", icon: List },
  plugins: { label: "Плагины", icon: Puzzle },
  forms: { label: "Анкеты", icon: ClipboardList },
  settings: { label: "Настройки", icon: Settings2 },
} as const;

const catalog = {
  welcome: Hand,
  price: ClipboardList,
  visit: Stethoscope,
  questionnaire: ClipboardCheck,

  contact: UserRound,
};

export type Tab = keyof typeof tabs;
type Props = {
  notifications?: React.ReactNode;
  draft: Draft;
  editable: boolean;
  tab: Tab;
  onTab: (tab: Tab) => void;
  onEdit: (name: string) => void;
  onAdd: (type?: PluginType) => void;
  onForm: (id?: string) => void;
  onDeleteForm: (id: string) => void;
  onDelete: (name: string) => void;
  onChange: (draft: Draft) => void;
};

export function BotDashboard({ draft, editable, notifications, tab, onTab, onEdit, onAdd, onForm, onDeleteForm, onDelete, onChange }: Props) {
  function move(index: number, direction: -1 | 1) {
    const commands = [...draft.commands];
    const destination = index + direction;
    [commands[index], commands[destination]] = [commands[destination], commands[index]];
    onChange({ ...draft, commands });
  }

  function toggle(name: string, enabled: boolean) {
    if (name === fallback) {
      onChange({ ...draft, fallback: { ...draft.fallback, enabled } });
    } else {
      onChange({
        ...draft,
        commands: draft.commands.map((command) => command.name === name ? { ...command, enabled } : command),
      });
    }
  }

  return (
    <Tabs value={tab} onValueChange={(value) => onTab(value as Tab)} className="gap-6">
      <div className="overflow-x-auto border-b">
        <TabsList aria-label="Управление Telegram-ботом">
          {(Object.keys(tabs) as Tab[]).map((key) => {
            const { icon: Icon, label } = tabs[key];
            return <TabsTrigger key={key} value={key}><Icon aria-hidden="true" />{label}</TabsTrigger>;
          })}
        </TabsList>
      </div>

      <TabsContent value="commands" className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Команды бота</h2>
            <p className="text-sm text-muted-foreground">Порядок команд определяет их порядок в меню Telegram.</p>
          </div>
          {editable && <Button onClick={() => onAdd()}><Plus />Добавить команду</Button>}
        </div>

        {draft.commands.length === 0 ? (
          <p className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
            Команд пока нет. Готовые сценарии доступны во вкладке «Плагины».
          </p>
        ) : (
          <ul className="divide-y overflow-hidden rounded-xl border bg-card">
            {draft.commands.map((command, index) => {
              const { name } = command;


              const fixed = builtin(name);
              return (
                <li key={name} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                  <button type="button" onClick={() => onEdit(name)}
                    className="flex min-w-40 flex-1 items-center gap-3 rounded-md text-left focus-visible:outline-2 focus-visible:outline-ring">
                    <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                      <List aria-hidden="true" className="size-5" />
                    </span>
                    <span className="min-w-0">
                      <span className="block break-words text-sm font-semibold">{command.menu_label || "/" + name}</span>
                      <span className="block break-words text-xs text-muted-foreground">
                        <code>/{name}</code>
                        {command.show_in_menu === false && " · Скрыта из меню"}
                      </span>
                    </span>
                    <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                  <div className="ml-auto flex items-center gap-1">
                    <Button type="button" size="icon" variant="ghost" aria-label={`Поднять /${name}`}
                      disabled={!editable || index === 0} onClick={() => move(index, -1)}><ArrowUp /></Button>
                    <Button type="button" size="icon" variant="ghost" aria-label={`Опустить /${name}`}
                      disabled={!editable || index === draft.commands.length - 1} onClick={() => move(index, 1)}><ArrowDown /></Button>
                    <Switch aria-label={`Активность /${name}`} checked={command.enabled !== false}
                      disabled={!editable || fixed} onCheckedChange={(enabled) => toggle(name, enabled)} />
                    <Button type="button" size="icon" variant="ghost" aria-label={`Удалить /${name}`}
                      disabled={!editable || fixed} className="ml-1 text-destructive"
                      onClick={() => onDelete(name)}><Trash2 /></Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-4 rounded-xl border bg-card p-4">
          <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
            <CircleHelp aria-hidden="true" className="size-5" />
          </span>
          <div className="min-w-36 flex-1">
            <h3 className="text-sm font-semibold">Ответ на неизвестную команду</h3>
            <p className="text-sm text-muted-foreground">Бот отправляет этот ответ, когда не узнаёт команду.</p>
          </div>
          <Switch aria-label="Отвечать на неизвестные команды" checked={!!draft.fallback.enabled}
            disabled={!editable} onCheckedChange={(enabled) => toggle(fallback, enabled)} />
          <Button variant="outline" onClick={() => onEdit(fallback)}>Открыть<ChevronRight /></Button>
        </div>
      </TabsContent>

      <TabsContent value="plugins" className="space-y-4">
        <div><h2 className="text-lg font-semibold">Плагины</h2>
          <p className="text-sm text-muted-foreground">Выберите готовый сценарий и настройте его под клинику. Существующие команды сохранятся.</p></div>
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {(Object.keys(plugins) as PluginType[]).map(type => {
            const Icon = catalog[type];
            const plugin = plugins[type];
            return <li key={type} className="flex flex-col items-start gap-3 rounded-xl border bg-card p-5">
              <span className="grid size-10 place-items-center rounded-lg bg-primary/10 text-primary"><Icon className="size-5" /></span>
              <h3 className="font-semibold">{plugin.title}</h3>
              <p className="flex-1 text-sm text-muted-foreground">{plugin.description}</p>
              <Button variant="outline" aria-label={`Использовать плагин «${plugin.title}»`} disabled={!editable} onClick={() => onAdd(type)}><Plus />Использовать</Button>
            </li>;
          })}
        </ul>
      </TabsContent>

      <TabsContent value="forms" className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div><h2 className="text-lg font-semibold">Анкеты</h2>
            <p className="text-sm text-muted-foreground">После публикации вопросы обновятся во всех связанных командах.</p></div>
          {editable && <Button onClick={() => onForm()}><Plus />Создать анкету</Button>}
        </div>
        <div className="divide-y rounded-xl border bg-card">
          {!Object.keys(draft.flow.forms ?? {}).length && <p className="p-5 text-sm text-muted-foreground">Создайте анкету, чтобы использовать одни и те же вопросы в нескольких сценариях.</p>}
          {Object.entries(draft.flow.forms ?? {}).map(([id, form]) => {
            const used = formUsers(draft, id);
            return <div key={id} className="flex items-center gap-3 p-4">
              <button className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={() => onForm(id)}>
                <ClipboardList className="size-5 text-primary" />
                <span className="flex-1 break-words"><strong>{form.title}</strong><span className="block text-sm text-muted-foreground">{form.questions.length} вопр. · {used.join(", ") || "Не используется"}</span></span>
                <ChevronRight className="size-4" />
              </button>
              {editable && !used.length && <Button size="icon" variant="ghost" aria-label={"Удалить анкету " + form.title} onClick={() => onDeleteForm(id)}><Trash2 /></Button>}
            </div>;
          })}
        </div>
      </TabsContent>
      <TabsContent value="settings" className="grid items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Подключение бота</h2>
          <ClinicBotSettings />
        </section>
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Уведомления</h2>
          <div className="space-y-4 rounded-xl border bg-card p-5">
            <p className="text-sm text-muted-foreground">Выберите события, о которых хотите получать личные уведомления в Telegram.</p>
            {notifications}
          </div>
        </section>
      </TabsContent>
    </Tabs>
  );
}
