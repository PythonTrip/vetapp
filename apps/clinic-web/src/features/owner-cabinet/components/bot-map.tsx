"use client";

import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { ArrowRight, CircleAlert, GripHorizontal, Link2, LocateFixed, MessageCircleReply, Minus, Network, Paperclip, Plus, Scan, Search, SquareTerminal, Workflow, X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { headerHeight, layout, nodeWidth, rowHeight, type Node, type Point } from "./bot-map-model";

const styles = {
  commands: { icon: SquareTerminal, color: "bg-sky-500/15 text-sky-800 dark:text-sky-200" },
  fallback: { icon: MessageCircleReply, color: "bg-orange-500/15 text-orange-900 dark:text-orange-200" },
  scenario: { icon: Workflow, color: "bg-primary/15 text-primary" },
};

type Positions = Record<string, Point>;
type Drag = { id?: string; start: Point; origin: Point; pointer: number };
type Wire = { source: Node; slot: number; label: string };

function curve(start: Point, end: Point) {
  const distance = Math.max(40, (end.x - start.x) / 2);
  if (end.x > start.x) return `M${start.x} ${start.y} C${start.x + distance} ${start.y} ${end.x - distance} ${end.y} ${end.x} ${end.y}`;
  const y = end.y - 58;
  return `M${start.x} ${start.y} h14 q12 0 12 -12 V${y} H${end.x - 26} V${end.y} H${end.x}`;
}

export function BotMap({ nodes, positions: saved, onLayout, first, active, canEdit = () => false, open, connect, openDestination }: {
  nodes: Node[]; positions?: Positions; onLayout?: (positions: Positions) => void; first?: string; active?: string;
  canEdit?: (node: Node) => boolean;
  open: (node: Node) => void;
  openDestination?: (source: string, target: string, linkId: string) => void;
  connect?: (wire: Wire, target: Node) => void;
}) {
  const [preview, setPreview] = useState<Positions>();
  const custom = preview ?? saved ?? {};
  const [size, setSize] = useState({ x: 0, y: 0 });
  const [camera, move] = useState<(Point & { scale: number })>();
  const [pending, setWire] = useState<Wire>();
  const [search, setSearch] = useState("");
  const [drag, setDrag] = useState<Drag>();
  const [line, setLine] = useState<{ start: Point; end: Point }>();
  const viewport = useRef<HTMLDivElement>(null);
  const defaults = layout(nodes, first);
  const positions = { ...defaults, ...custom };
  const byId = new Map(nodes.map(n => [n.id, n]));
  // Don't apply a pending connection to a different button after an edit.
  const source = pending && byId.get(pending.source.id);
  const wire = pending && source && canEdit(source) &&
    JSON.stringify(source.routes) === JSON.stringify(pending.source.routes) ? pending : undefined;
  const left = Math.min(0, ...nodes.map(n => positions[n.id].x));
  const top = Math.min(0, ...nodes.map(n => positions[n.id].y));
  const width = Math.max(1, ...nodes.map(n => positions[n.id].x + nodeWidth)) - left;
  const height = Math.max(1, ...nodes.map(n => positions[n.id].y + headerHeight + n.routes.length * rowHeight)) - top;
  function fit(min: number) {
    const scale = Math.max(min, Math.min(1, (size.x - 64) / width, (size.y - 112) / height));
    return { scale, x: Math.max(30, (size.x - width * scale) / 2) - left * scale,
      y: Math.max(24, (size.y - height * scale - 48) / 2) - top * scale };
  }
  const auto = fit(0.78);
  if (active && positions[active]) {
    const p = positions[active];
    auto.x = Math.min(auto.x, size.x - 32 - (p.x + nodeWidth) * auto.scale);
    auto.y = Math.min(auto.y, size.y - 96 - (p.y + headerHeight) * auto.scale);
  }
  const view = camera ?? auto;
  useLayoutEffect(() => {
    if (!viewport.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setSize({ x: entry.contentRect.width, y: entry.contentRect.height }));
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, []);

  function persist(next: Positions) {
    onLayout?.(next);
    setPreview(onLayout ? undefined : next);
  }
  function zoom(factor: number, x = size.x / 2, y = size.y / 2) {
    const scale = Math.max(0.1, Math.min(1.8, view.scale * factor));
    move({ scale, x: x - (x - view.x) * scale / view.scale, y: y - (y - view.y) * scale / view.scale });
  }
  function locate(id: string) {
    const p = positions[id];
    if (!p) return;
    move({ scale: 1, x: size.x / 2 - p.x - nodeWidth / 2, y: Math.max(12, size.y / 3 - 60) - p.y });
  }
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || (e.target as Element).closest("button,input,select")) return;
    const id = (e.target as Element).closest<HTMLElement>("[data-node]")?.dataset.node;
    e.currentTarget.setPointerCapture(e.pointerId);
    move(view);
    setDrag({ id, origin: id ? positions[id] : view, start: { x: e.clientX, y: e.clientY }, pointer: e.pointerId });
  }
  function dragTo(e: PointerEvent<HTMLDivElement>) {
    if (!drag || drag.pointer !== e.pointerId) return;
    const unit = drag.id ? view.scale : 1;
    const p = { x: drag.origin.x + (e.clientX - drag.start.x) / unit, y: drag.origin.y + (e.clientY - drag.start.y) / unit };
    if (drag.id) setPreview({ ...custom, [drag.id]: p });
    else move({ ...view, ...p });
  }
  function eligible(n: Node) {
    if (!wire) return true;
    if (wire.source.section === "scenario") return n.section === "scenario";
    return n.section === "commands" && !n.typedEntry && (wire.source.section !== "fallback" || n.saved) && !n.disabled && n.title.startsWith("/");
  }
  function choose(n: Node) {
    if (wire) {
      if (eligible(n) && canEdit(wire.source) && byId.has(wire.source.id)) { connect?.(wire, n); setWire(undefined); }
    } else { move(view); open(n); }
  }
  function port(source: Node, slot: number, label: string) {
    const request = { source, slot, label };
    return {
      onPointerDown(e: PointerEvent<HTMLButtonElement>) {
        const rect = viewport.current?.getBoundingClientRect();
        if (e.button !== 0 || !rect) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const start = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        setLine({ start, end: start });
        setWire(request);
      },
      onPointerMove(e: PointerEvent<HTMLButtonElement>) {
        if (!line || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const rect = viewport.current!.getBoundingClientRect();
        setLine({ start: line.start, end: { x: e.clientX - rect.left, y: e.clientY - rect.top } });
      },
      onPointerUp(e: PointerEvent<HTMLButtonElement>) {
        if (!line) return;
        setLine(undefined);
        if (Math.hypot(line.start.x - line.end.x, line.start.y - line.end.y) < 6) return;
        const id = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-node]")?.dataset.node;
        const target = id && byId.get(id);
        if (target && wire && eligible(target)) choose(target);
        else setWire(undefined);
      },
      onPointerCancel() { setLine(undefined); setWire(undefined); },
      onClick(e: React.MouseEvent) {
        if (!e.detail) setWire(request);
      },
    };
  }
  const matches = nodes.filter(n => [n.title, n.subtitle, n.text, ...n.routes.map(r => r.label)].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  return <section aria-label={openDestination ? "Карта сценария" : "Карта бота"} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-muted/60"
    onKeyDown={e => { if (e.key === "Escape") { setWire(undefined); setSearch(""); } }}>
    <div className="relative z-10 flex min-w-0 items-center gap-2 border-b bg-card px-3 py-2">
      <Search className="size-4 shrink-0 text-muted-foreground" />
      <input aria-label="Найти на карте" placeholder="Найти на карте" className="h-8 min-w-0 flex-1 rounded px-1 text-sm focus-visible:outline-ring"
        value={search} onChange={e => setSearch(e.target.value)} />
      {search && <Button size="icon" variant="ghost" aria-label="Очистить поиск" onClick={() => setSearch("")}><X /></Button>}
      <Button variant="ghost" size="sm" title="Сбросить расположение блоков" onClick={() => { persist({}); move(undefined); }}><Network />Упорядочить</Button>
      {search && <div className="absolute inset-x-2 top-full max-h-64 overflow-y-auto rounded-lg border bg-card p-1 text-sm shadow-lg">
        {matches.map(n => <button key={n.id} className="block w-full truncate rounded-md p-2 text-left hover:bg-muted"
          onClick={() => { locate(n.id); setSearch(""); }}>{n.title} · {n.subtitle}</button>)}
        {!matches.length && <p className="p-2">Ничего не найдено</p>}
      </div>}
    </div>
    <div ref={viewport} tabIndex={0} aria-label="Полотно карты" className="relative min-h-0 flex-1 touch-none overflow-clip select-none focus-visible:outline-ring"
      style={{ cursor: drag ? "grabbing" : "grab", backgroundImage: "radial-gradient(color-mix(in srgb, var(--muted-foreground) 24%, transparent) 1px, transparent 1px)", backgroundSize: "18px 18px", backgroundPosition: view.x + "px " + view.y + "px" }}
      onPointerDown={begin} onPointerMove={dragTo}
      onLostPointerCapture={() => { if (drag?.id) persist(custom); setDrag(undefined); }}
      onWheel={e => {
        if (e.ctrlKey || e.metaKey) return;
        const rect = e.currentTarget.getBoundingClientRect();
        zoom(Math.exp(-e.deltaY * 0.001), e.clientX - rect.left, e.clientY - rect.top);
      }}
      onKeyDown={e => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "+" || e.key === "=") zoom(1.2);
        if (e.key === "-") zoom(1 / 1.2);
        if (e.key.startsWith("Arrow")) {
          e.preventDefault();
          move({ ...view, x: view.x + (e.key === "ArrowLeft" ? 60 : e.key === "ArrowRight" ? -60 : 0),
            y: view.y + (e.key === "ArrowUp" ? 60 : e.key === "ArrowDown" ? -60 : 0) });
        }
      }}>
      <div className="absolute origin-top-left" style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.scale})` }}>
        <svg aria-hidden className="pointer-events-none absolute overflow-visible" width="1" height="1">
          {nodes.map(n => n.routes.map((r, i) => {
            if (!r.target || !byId.has(r.target)) return null;
            const from = positions[n.id], to = positions[r.target];
            const highlighted = active === n.id || active === r.target;
            return <g key={i} className={highlighted ? "text-primary" : "text-muted-foreground/60"}>
              <path d={curve({ x: from.x + nodeWidth, y: from.y + headerHeight + rowHeight * (i + 0.5) }, { x: to.x, y: to.y + 42 })}
                stroke="currentColor" strokeWidth={highlighted ? 2.5 : 1.7} fill="none" strokeDasharray={n.disabled || r.warning ? "5 4" : undefined} />
              <path d={`M${to.x - 8} ${to.y + 37} l8 5 -8 5 Z`} fill="currentColor" />
            </g>;
          }))}
        </svg>
        {nodes.map(n => {
          const { icon: Icon, color } = styles[n.section];
          const p = positions[n.id];
          return <article key={n.id} data-node={n.id} style={{ width: nodeWidth, left: p.x, top: p.y }}
            className={"absolute rounded-xl bg-card shadow-md ring-1 " + (drag?.id === n.id ? "z-10 " : "") +
              (wire ? eligible(n) ? "ring-2 ring-primary" : "opacity-60 ring-border" : n.id === active ? "ring-2 ring-primary" : "ring-border hover:ring-primary/60")}>
            <div title="Перетащите блок за заголовок" className="flex h-8 items-center gap-2 px-3 pt-1 text-xs text-muted-foreground">
              <GripHorizontal className="size-4 shrink-0" /><span className="truncate">{n.subtitle}</span>
              {n.disabled && <span className="ml-auto">Выкл.</span>}
              {n.canAdd && canEdit(n) && <button title="Добавить кнопку перехода" aria-label={"Добавить переход из " + n.title} className="ml-auto grid size-7 shrink-0 place-items-center rounded-md text-primary hover:bg-accent" {...port(n, -1, n.title)}><Plus className="size-4" /></button>}
              {!!n.files && <span className="ml-auto flex items-center gap-1"><Paperclip className="size-3" />{n.files}</span>}
            </div>
            <button className="block h-[84px] w-full rounded-lg px-3 pb-2 text-left hover:bg-muted/60 focus-visible:outline-ring"
              disabled={!eligible(n)} onClick={() => choose(n)} aria-label={(wire ? "Связать с " : "Открыть ") + n.title}
              onFocus={e => {
                if (!e.currentTarget.matches(":focus-visible")) return;
                const x = view.x + p.x * view.scale, y = view.y + p.y * view.scale;
                if (x < 0 || y < 0 || x + nodeWidth * view.scale > size.x || y + headerHeight * view.scale > size.y) {
                  move({ ...view, x: size.x / 2 - (p.x + nodeWidth / 2) * view.scale,
                    y: size.y / 2 - (p.y + headerHeight / 2) * view.scale });
                }
              }}>
              <span className="flex items-center gap-2"><span className={"grid size-7 shrink-0 place-items-center rounded-md " + color}><Icon className="size-4" /></span>
                <strong className="truncate text-sm">{n.title}</strong></span>
              <span className={"mt-1.5 line-clamp-2 text-[13px] leading-[18px] wrap-anywhere " + (n.warning ? "text-destructive" : "text-muted-foreground")}>
                {n.warning || n.text || "Нет текста ответа"}</span>
            </button>
            {n.routes.map((r, i) => {
              const target = r.target ? byId.get(r.target) : undefined;
              const linkId = openDestination ? `intake-map-route-${n.key}-${i}` : undefined;
              const label = r.note || target?.title || "Нет перехода";
              return <div key={i} className="flex items-center border-t px-3 text-xs" style={{ height: rowHeight }}>
                <button className="flex h-full min-w-0 flex-1 items-center gap-1.5 pr-1 hover:text-primary" id={linkId} disabled={!!wire || (!!openDestination && !target)}
                  title={r.label + " → " + label} onClick={() => {
                    if (target && openDestination && linkId) openDestination(n.key, target.key, linkId);
                    else if (target) locate(target.id);
                    else open(n);
                  }}>
                  <span className="min-w-0 flex-1 truncate text-left">{r.label}</span>
                  {r.warning ? <CircleAlert className="size-3.5 shrink-0 text-destructive" /> : <ArrowRight className="size-3 shrink-0 text-muted-foreground" />}
                  <span className="max-w-[44%] truncate font-medium text-primary">{label}</span>
                </button>
                {r.slot !== undefined && canEdit(n) && <button className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-primary"
                  title="Изменить переход" aria-label={"Изменить переход «" + r.label + "» из " + n.title}
                  {...port(n, r.slot, r.label)}><Link2 className="size-4" /></button>}
              </div>;
            })}
          </article>;
        })}
      </div>
      {line && <svg aria-hidden className="pointer-events-none absolute inset-0 size-full text-primary"><path d={curve(line.start, line.end)} fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="5 3" /></svg>}
    </div>
    {wire && !line && <div className="absolute right-2 bottom-16 left-2 mx-auto flex w-fit max-w-[95%] items-center gap-2 rounded-lg bg-foreground px-3 py-2 text-sm text-background shadow-lg">
      <span className="truncate">«{wire.label}» → {wire.source.section === "scenario" ? "выберите шаг" : wire.source.section === "fallback" ? "выберите сохранённую команду" : "выберите команду"}</span>
      <button aria-label="Отменить связь" className="rounded p-1" onClick={() => setWire(undefined)}><X className="size-4" /></button>
    </div>}
    <div className="absolute bottom-3 left-3 flex items-center rounded-lg border bg-card p-1 text-xs shadow-sm">
      <Button variant="ghost" size="icon" aria-label="Уменьшить" onClick={() => zoom(1 / 1.2)}><Minus /></Button>
      <button title="Масштаб 100%" className="w-12 py-2 tabular-nums" onClick={() => zoom(1 / view.scale)}>{Math.round(view.scale * 100)}%</button>
      <Button variant="ghost" size="icon" aria-label="Увеличить" onClick={() => zoom(1.2)}><Plus /></Button>
      <Button variant="ghost" size="icon" aria-label="Показать всю карту" title="Показать всю карту" onClick={() => move(fit(0.01))}><Scan /></Button>
      {active && <Button variant="ghost" size="icon" aria-label="Найти выбранный блок" title="Найти выбранный блок" onClick={() => locate(active)}><LocateFixed /></Button>}
    </div>
  </section>;
}
