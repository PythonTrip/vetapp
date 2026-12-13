"use client";

import { useEffect, useState } from "react";
import { Bot, Flag, Network, Plus, X, Maximize2, Minimize2, ListTree, MessageCircleReply, Plug, SquareMenu } from "lucide-react";
import { BotMap } from "@/features/owner-cabinet/components/bot-map";
import { MapContext, useMapWorkspace } from "@/features/owner-cabinet/components/bot-map-workspace";
import { buildNodes, type Node } from "@/features/owner-cabinet/components/bot-map-model";
import { useAuth } from "@/features/authentication/auth-provider";
import { BotCommandsSettings } from "@/features/owner-cabinet/components/bot-commands-settings";
import { ClinicBotSettings } from "@/features/owner-cabinet/components/clinic-bot-settings";
import { GuidedIntakeSettings } from "@/features/owner-cabinet/components/guided-intake-settings";
import { UnknownCommandSettings } from "@/features/owner-cabinet/components/unknown-command-settings";
import { Button } from "@/shared/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";

const sections = [
  { id: "scenario", label: "Сценарий", icon: ListTree, Content: GuidedIntakeSettings },
  { id: "commands", label: "Команды", icon: SquareMenu, Content: BotCommandsSettings },
  { id: "fallback", label: "Автоответ", icon: MessageCircleReply, Content: UnknownCommandSettings },
  { id: "connection", label: "Подключение", icon: Plug, Content: ClinicBotSettings },
];

export default function BotBuilderPage() {
  const { user } = useAuth();
  const clinic = user?.organization?.org_id;
  return clinic ? <BotWorkspace key={clinic} clinic={clinic} /> : null;
}

type Section = (typeof sections)[number]["id"] | "map";

function BotWorkspace({ clinic }: { clinic: string }) {
  const [active, setActive] = useState<Section>("map");
  const [expanded, setExpanded] = useState(false);
  const [connected, setConnected] = useState(false);
  const { editors, bridge, positions, setPositions } = useMapWorkspace(clinic);
  const { commands, fallback, scenario } = editors;
  const nodes = buildNodes(editors);
  const dirty = !!(commands?.dirty || fallback?.dirty || scenario?.dirty);
  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const selected = active === "commands" ? "cmd:" + commands?.selected :
    active === "scenario" ? "step:" + scenario?.selected : active === "fallback" ? "fallback" : undefined;
  const toggleLabel = expanded ? "Вернуть навигацию" : "На весь экран";
  const tabs = [{ id: "map", label: "Карта", icon: Network }, ...sections] as const;

  function switchTo(section: Section) {
    if (section === "connection") setConnected(true);
    setActive(section);
  }
  function open(node: Node) {
    if (node.section !== "fallback") bridge.actions[node.section]?.select(node.key);
    switchTo(node.section);
    const panel = document.getElementById("bot-" + node.section);
    if (panel) panel.scrollTop = 0;
  }

  return <MapContext.Provider value={bridge}>
    <Tabs data-bot-workspace data-expanded={expanded} value={active} onValueChange={id => switchTo(id as Section)}
      className="@container min-h-0 flex-1 gap-0 overflow-hidden">
      <div className="flex shrink-0 items-center gap-1 border-b bg-card px-1 @xl:px-3 @4xl:gap-4">
        <div className="hidden items-center gap-2 text-sm font-semibold @4xl:flex">
          <Bot className="size-5 text-primary" />Telegram-бот
        </div>
        <TabsList aria-label="Telegram-бот" className="grid min-w-0 flex-1 grid-cols-[.8fr_1fr_1fr_1fr_1.35fr] gap-0 @xl:flex">
          {tabs.map(({ id, label, icon: Icon }) => {
            const editor = id === "map" || id === "connection" ? undefined : editors[id];
            return <TabsTrigger key={id} value={id} aria-label={label} title={label}
              className="relative min-w-0 flex-1 flex-col gap-1 px-0 py-2 text-[10px] data-[state=active]:text-primary @xl:flex-none @xl:flex-row @xl:gap-1.5 @xl:px-2 @xl:py-3 @xl:text-sm @3xl:px-3">
              <Icon aria-hidden /><span className="max-w-full truncate">{label}</span>
              {(editor?.dirty || editor?.error) && <span title={editor.error ? "Ошибка загрузки" : "Есть изменения"}
                className={"absolute top-1 right-1 size-1.5 rounded-full " + (editor.error ? "bg-destructive" : "bg-amber-500")} />}
            </TabsTrigger>;
          })}
        </TabsList>
        <Button variant="ghost" size="icon" title={toggleLabel} aria-label={toggleLabel}
          aria-pressed={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? <Minimize2 /> : <Maximize2 />}
        </Button>
      </div>
      <div className="relative flex min-h-0 flex-1">
        <div className={"min-w-0 flex-1 flex-col " + (active === "map" ? "flex" : "hidden @4xl:flex")}>
          <div className="@container/tools flex shrink-0 flex-wrap items-center gap-2 border-b bg-card px-3 py-2">
            <h1 className="mr-auto text-sm font-semibold">Карта бота</h1>
            {scenario?.flow && <label className="order-last flex w-full min-w-0 items-center gap-2 text-xs text-muted-foreground @xl/tools:order-none @xl/tools:w-auto">
              <Flag className="size-3.5 shrink-0 text-primary" />
              {scenario.published ? "Опубликован" : "Черновик"}
              <select aria-label="Запуск сценария на карте" className="h-8 min-w-0 flex-1 rounded-md border bg-card px-2 text-foreground @xl/tools:max-w-44"
                disabled={!scenario.writable} value={scenario.entry ? scenario.flow.entry : ""}
                onChange={e => { bridge.actions.scenario?.launch(e.target.value); switchTo("scenario"); }}>
                <option value="" disabled>Выберите вход</option>
                {Object.entries(scenario.entries ?? {}).map(([key, info]) =>
                  <option key={key} value={key} disabled={info.conflict}>{info.label}{info.conflict ? " · занят" : ""}</option>)}
              </select>
            </label>}
            {commands?.writable && <Button size="sm" variant="outline" disabled={commands.items.length >= 100}
              onClick={() => { switchTo("commands"); bridge.actions.commands?.add(); }}><Plus />Команда</Button>}
            {(scenario?.writable || (scenario?.editable && !scenario.flow && !scenario.error)) && <Button size="sm" variant="outline" disabled={!!scenario?.flow && Object.keys(scenario.flow.steps).length >= 40}
              onClick={() => { switchTo("scenario"); if (scenario?.flow) bridge.actions.scenario?.add(); }}>
              <Plus />{scenario?.flow ? "Шаг" : "Сценарий"}
            </Button>}
          </div>
          {sections.map(({ id, label }) => id !== "connection" && editors[id]?.error &&
            <button key={id} className="bg-destructive/10 p-2 text-sm text-destructive" onClick={() => switchTo(id)}>{label} · Ошибка загрузки. Открыть раздел</button>)}
          {!nodes.length && !commands?.error && !fallback?.error && <p role="status" className="px-4 py-2 text-sm text-muted-foreground">Загрузка карты…</p>}
          <BotMap nodes={nodes} positions={positions} onLayout={setPositions} first={scenario?.flow?.first} active={selected} open={open}
            canEdit={n => !!editors[n.section]?.writable}
            connect={({ source, slot }, target) => {
              if (source.section === "scenario") bridge.actions.scenario?.connect(source.key, slot, target.key);
              else {
                const cmd = commands?.items.find(c => c.editorKey === target.key);
                if (!cmd) return;
                if (source.section === "commands") bridge.actions.commands?.connect(source.key, slot, cmd.name.toLowerCase());
                else bridge.actions.fallback?.connect(slot, cmd.name.toLowerCase());
              }
              switchTo(source.section);
            }} />
        </div>
        <TabsContent value="map" className="sr-only">Выберите блок на карте для настройки</TabsContent>
        {sections.map(({ id, Content, label }) => (
          <TabsContent key={id} value={id} forceMount
            className="flex min-h-0 min-w-0 flex-col @4xl:border-l bg-card data-[state=inactive]:hidden @4xl:w-[min(48%,31rem)] @4xl:flex-none">
            <div className="flex items-center justify-between border-b px-4 py-1">
              <h2 className="text-sm font-semibold">{label}{id !== "connection" && editors[id]?.dirty && <span className="ml-2 text-xs font-normal text-muted-foreground">Не сохранено</span>}</h2>
              <Button size="icon" variant="ghost" aria-label="Вернуться на карту" title="Вернуться на карту" onClick={() => switchTo("map")}><X /></Button>
            </div>
            <div id={"bot-" + id} className="flex min-h-0 flex-1 flex-col overflow-y-auto text-sm [&>[data-slot=card]]:rounded-none [&>[data-slot=card]]:border-0">
              {(id !== "connection" || connected) && <Content />}
            </div>
          </TabsContent>
        ))}
      </div>
    </Tabs>
  </MapContext.Provider>;
}
