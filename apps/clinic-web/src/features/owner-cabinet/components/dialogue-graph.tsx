import { useRef, useState, useEffect, useMemo } from "react";
import {
  ArrowDown,
  CircleStop,
  CornerDownRight,
  GitFork,
  GripHorizontal,
  HelpCircle,
  LayoutDashboard,
  MessageSquare,
  Minus,
  Play,
  Plus,
  Trash2,
  Users,
} from "lucide-react";
import {
  cardWidth as width,
  graphGeometry,
  gutter,
  outputPoint,
  roundedPath,
  type Point,
} from "./dialogue-routing";
import { Button } from "@/shared/ui/button";
import {
  callback,
  fallback,
  kinds,
  mode,
  outputs,
  plain,
  type Action,
  type Command,
  type Draft,
  type problems,
} from "./dialogue";

const headerHeight = 40;
const rowHeight = 38;
const icons = {
  entry: Play,
  message: MessageSquare,
  question: HelpCircle,
  choice: GitFork,
  transition: CornerDownRight,
  end: CircleStop,
  handoff: Users,
};
const colors = {
  entry: "text-primary",
  message: "text-sky-700 dark:text-sky-300",
  choice: "text-violet-700 dark:text-violet-300",
  question: "text-amber-700 dark:text-amber-300",
  transition: "text-primary",
  end: "text-muted-foreground",
  handoff: "text-emerald-700 dark:text-emerald-300",
};

export type Port = { id: string; slot: number };
type Card = {
  id: string;
  type: Action | "entry";
  title: string;
  body: string;
  ports: { text: string; target?: string; branch?: boolean; fixed?: boolean }[];
};

function cards(d: Draft, c: Command): Card[] {
  const name = c.name;
  const first = Object.hasOwn(d.flow.routes, name) ? d.flow.routes[name] : undefined;
  const reply = mode(d, name) !== "Диалог";
  const list: Card[] = [
    {
      id: "@",
      type: "entry",
      title: name === fallback ? "Неизвестная команда" : "/" + name,
      body: mode(d, name),
      ports: [
        { text: reply ? "Отправить ответ" : "Начать диалог", target: reply ? "#" : first, fixed: reply },
      ],
    },
  ];
  if (reply) {
    const ports: Card["ports"] = (c.buttons ?? []).map((b) => ({
      branch: true,
      text: b.label || "Новая кнопка",
      target:
        d.flow.routes[callback(b, name)] ??
        (b.action === "command" ? "/" + b.command_name : b.action === "url" ? b.url : "Сотрудник"),
      fixed: b.action === "url",
    }));
    if (name !== fallback) ports.push({ text: first ? "Начать диалог" : "Продолжить", target: first });
    list.push({
      id: "#",
      type: "message",
      title: kinds.message,
      body: plain(c.reply_document) || (c.file_ids?.length ? "Вложения" : "Добавьте ответ"),
      ports,
    });
  }
  for (const [id, s] of Object.entries(d.flow.steps))
    if (s.owner === name)
      list.push({
        id,
        type: s.action,
        title: s.name || kinds[s.action],
        body:
          s.action === "transition"
            ? "Автоматический переход"
            : s.text || (s.file_ids?.length ? "Вложения · " + s.file_ids.length : kinds[s.action]),
        ports: outputs(s).map((port) => ({
          ...port,
          branch: s.action === "choice" || (s.action === "message" && !!s.options?.length),
        })),
      });
  return list;
}

export function DialogueGraph({
  d,
  c,
  selected,
  focus,
  issues,
  writable,
  playing,
  storage,
  layout,
  saveLayout,
  highlight,
  select,
  connect,
  add,
  remove,
}: {
  d: Draft;
  c: Command;
  selected: string;
  focus: number;
  issues: ReturnType<typeof problems>;
  writable: boolean;
  playing?: string;
  storage: string;
  layout?: Record<string, Point>;
  saveLayout: (before: Record<string, Point>, after: Record<string, Point>) => void;
  highlight: (id: string) => void;
  select: (id: string) => void;
  connect: (p: Port, id: string) => void;
  add: (type: Action, p?: Port) => void;
  remove: (id: string) => void;
}) {
  const view = useRef<HTMLDivElement>(null);
  const pan = useRef<Point | null>(null);
  const drag = useRef<{ id: string; pointer: number; x: number; y: number; dx: number; dy: number } | null>(
    null,
  );
  const [zoom, setZoom] = useState(() =>
    Object.values(d.flow.steps).some((s) => s.owner === c.name && (s.options?.length ?? 0) > 1) ? 0.92 : 1,
  );
  const [initial] = useState<Record<string, Point>>(() => {
    try {
      return JSON.parse(localStorage.getItem(storage) || "{}");
    } catch {
      return {};
    }
  });
  const manual = layout ?? initial;
  useEffect(() => {
    if (layout)
      try {
        localStorage.setItem(storage, JSON.stringify(layout));
      } catch {
        /* Private browsing */
      }
  }, [layout, storage]);
  const [link, setLink] = useState<Port>();
  const [menu, setMenu] = useState<Port | null>();
  const wire = useRef<Port | null>(null);
  const [cursor, setCursor] = useState<Point>();
  const plane = useRef<HTMLDivElement>(null);
  const nodes = useMemo(
    () =>
      cards(d, c).map((n) => {
        const error = issues.find((i) => i.name === c.name && i.id === n.id)?.text;
        const bodyHeight =
          n.type === "entry"
            ? 28
            : 24 +
              20 *
                Math.min(
                  5,
                  Math.max(
                    1,
                    n.body
                      .split("\n")
                      .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 29)), 0),
                  ),
                );
        const ports = n.ports.map((p, i) => ({
          ...p,
          rowY: p.branch ? 1 + headerHeight + bodyHeight + (i + 0.5) * rowHeight : undefined,
        }));
        const height = 48 + bodyHeight + ports.length * rowHeight + (error ? 38 : 0);
        return { ...n, ports, error, bodyHeight, height };
      }),
    [d, c, issues],
  );
  const {
    positions,
    edges,
    width: w,
    height: h,
  } = useMemo(() => graphGeometry(nodes, manual), [nodes, manual]);
  // Keep the plane origin fixed when a drop extends the right edge.
  const [initialWidth] = useState(w);
  const inset = "max(0px, (100cqw - " + initialWidth * zoom + "px)/2)";
  const origin = link && nodes.find((n) => n.id === link.id);
  const center = playing || selected;
  const x0 = positions[center]?.x,
    y0 = positions[center]?.y;
  const lastFocus = useRef<number>(-1);
  useEffect(() => {
    if (!playing && lastFocus.current === focus) return;
    lastFocus.current = focus;
    const el = view.current;
    if (el && x0 !== undefined && !drag.current)
      el.scrollTo?.({
        left: (x0 + width / 2) * zoom - el.clientWidth / 2,
        top: y0 * zoom - 60,
        behavior: "instant",
      });
  }, [playing, center, focus, zoom, x0, y0]);
  function finishDrag(e: React.PointerEvent<HTMLButtonElement>, commit: boolean) {
    const a = drag.current;
    if (!a || a.pointer !== e.pointerId) return;
    drag.current = null;
    e.currentTarget.closest("article")!.style.transform = "";
    if (!commit || !writable || (!a.dx && !a.dy)) return;
    const start = positions[a.id];
    const next = Object.fromEntries(
      Object.entries(positions).map(([key, p]) => [key, { x: p.x - gutter, y: p.y }]),
    );
    next[a.id] = { x: start.x + a.dx - gutter, y: start.y + a.dy };
    const drop = graphGeometry(nodes, next, a.id).positions[a.id];
    next[a.id] = { x: drop.x - gutter, y: drop.y };
    if (drop.x !== start.x || drop.y !== start.y) saveLayout(manual, { ...manual, ...next });
  }
  function pick(id: string) {
    if (writable && link && id !== "@" && id !== "#") {
      connect(link, id);
      setLink(undefined);
    } else select(id);
  }
  return (
    <div className="relative min-w-0 flex-1 bg-muted/40">
      <div
        className="absolute inset-0 overflow-auto [container-type:inline-size] [overflow-anchor:none] [scrollbar-gutter:stable]"
        ref={view}
        onPointerDown={(e) => {
          if (e.pointerType !== "mouse" || e.button !== 0 || (e.target as HTMLElement).closest("article"))
            return;
          e.currentTarget.setPointerCapture(e.pointerId);
          pan.current = {
            x: e.clientX + e.currentTarget.scrollLeft,
            y: e.clientY + e.currentTarget.scrollTop,
          };
        }}
        onPointerMove={(e) => {
          if (pan.current) e.currentTarget.scrollTo(pan.current.x - e.clientX, pan.current.y - e.clientY);
        }}
        onLostPointerCapture={() => {
          pan.current = null;
        }}
        style={{
          backgroundImage:
            "radial-gradient(color-mix(in srgb,var(--muted-foreground) 23%,transparent) 1px,transparent 1px)",
          backgroundSize: "18px 18px",
        }}
      >
        <div
          style={{ width: "calc(" + w * zoom + "px + " + inset + ")", height: h * zoom, minWidth: "100%" }}
        >
          <div
            ref={plane}
            className="relative origin-top-left"
            style={{
              width: w,
              height: h,
              transform: "scale(" + zoom + ")",
              marginLeft: inset,
            }}
          >
            <svg width={w} height={h} className="pointer-events-none absolute inset-0" aria-hidden>
              {edges.map(({ source, target, slot, points }) => {
                const end = points.at(-1)!;
                const path = roundedPath(points);
                const active = selected === source || selected === target;
                return (
                  <g
                    key={source + ":" + slot}
                    data-edge={source + ":" + slot}
                    data-target={target}
                    className={active ? "text-primary" : "text-muted-foreground/80 hover:text-primary"}
                  >
                    <path d={path} fill="none" stroke="transparent" strokeWidth={14} pointerEvents="stroke" />
                    <path d={path} fill="none" stroke="currentColor" strokeWidth={1.75} />
                    <path d={`M${end.x - 4} ${end.y - 11}h8l-4 7z`} fill="currentColor" />
                  </g>
                );
              })}
              {cursor &&
                link &&
                origin &&
                (() => {
                  const offset = outputPoint(origin, link.slot);
                  const x = positions[origin.id].x + offset.x,
                    y = positions[origin.id].y + offset.y;
                  const side = origin.ports[link.slot]?.branch;
                  const turn = side
                    ? Math.max(x + 24, (x + cursor.x) / 2)
                    : Math.max(y + 20, (y + cursor.y) / 2);
                  const bends = side
                    ? [
                        { x: turn, y },
                        { x: turn, y: cursor.y },
                      ]
                    : [
                        { x, y: turn },
                        { x: cursor.x, y: turn },
                      ];
                  return (
                    <path
                      stroke="var(--primary)"
                      fill="none"
                      strokeDasharray="5 3"
                      strokeWidth="2"
                      d={roundedPath([{ x, y }, ...bends, cursor])}
                    />
                  );
                })()}
            </svg>
            {nodes.map((n) => {
              const pos = positions[n.id],
                Icon = icons[n.type];
              return (
                <article
                  key={n.id}
                  data-node={n.id}
                  className={
                    "absolute rounded-xl border bg-card shadow-sm " +
                    (playing === n.id
                      ? "ring-4 ring-emerald-500"
                      : selected === n.id
                        ? "ring-2 ring-primary"
                        : link && n.id !== "@" && n.id !== "#"
                          ? "ring-2 ring-primary/40"
                          : "hover:border-primary")
                  }
                  style={{ left: pos.x, top: pos.y, width, height: n.height }}
                >
                  {n.id !== "@" &&
                    (() => {
                      const ports = edges
                        .filter((edge) => edge.target === n.id)
                        .map((edge) => edge.points.at(-1)!.x - pos.x);
                      if (!ports.length) ports.push(width / 2);
                      return ports.map((x, i) => (
                        <button
                          key={i}
                          type="button"
                          aria-label={"Вход · " + n.title + (ports.length > 1 ? " · " + (i + 1) : "")}
                          title={link ? "Завершить соединение" : n.title}
                          className="absolute -top-px flex size-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center"
                          style={{ left: x - 1 }}
                          onClick={() => pick(n.id)}
                        >
                          <span
                            className={
                              "rounded-full border-2 bg-card " +
                              (link && n.id !== "#"
                                ? "size-3 border-primary"
                                : "size-2 border-muted-foreground")
                            }
                          />
                        </button>
                      ));
                    })()}
                  <div className="flex items-center gap-2 px-3" style={{ height: headerHeight }}>
                    <Icon className={"size-4 shrink-0 " + colors[n.type]} />
                    <button
                      className="min-w-0 flex-1 truncate text-left font-semibold"
                      title={n.title}
                      onClick={() => pick(n.id)}
                    >
                      {n.title}
                    </button>
                    {writable && n.id !== "@" && n.id !== "#" && (
                      <button
                        aria-label={"Удалить " + n.title}
                        className="text-muted-foreground hover:text-destructive"
                        onClick={() => remove(n.id)}
                      >
                        <Trash2 size={15} />
                      </button>
                    )}
                    <button
                      className="touch-none cursor-grab p-1 text-muted-foreground"
                      aria-label={"Переместить " + n.title}
                      disabled={!writable}
                      onPointerDown={(e) => {
                        if (e.button !== 0 || drag.current) return;
                        e.preventDefault();
                        e.currentTarget.setPointerCapture(e.pointerId);
                        drag.current = {
                          id: n.id,
                          pointer: e.pointerId,
                          x: e.clientX,
                          y: e.clientY,
                          dx: 0,
                          dy: 0,
                        };
                      }}
                      onPointerMove={(e) => {
                        const a = drag.current;
                        if (!a || a.pointer !== e.pointerId || a.id !== n.id) return;
                        const dx = e.clientX - a.x,
                          dy = e.clientY - a.y;
                        if (!a.dx && !a.dy && Math.hypot(dx, dy) < 4) return;
                        a.dx = Math.max(48 - pos.x, dx / zoom);
                        a.dy = Math.max(48 - pos.y, dy / zoom);
                        e.currentTarget.closest("article")!.style.transform =
                          "translate(" + a.dx + "px," + a.dy + "px)";
                      }}
                      onPointerUp={(e) => finishDrag(e, true)}
                      onPointerCancel={(e) => finishDrag(e, false)}
                      onLostPointerCapture={(e) => finishDrag(e, false)}
                    >
                      <GripHorizontal size={18} />
                    </button>
                  </div>
                  <button
                    style={{ height: n.bodyHeight }}
                    className={
                      "block w-full px-3 pb-1 text-left leading-5 wrap-anywhere " +
                      (n.type === "entry" ? "text-muted-foreground" : "")
                    }
                    title={n.body}
                    onClick={() => (link ? pick(n.id) : highlight(n.id))}
                    onDoubleClick={() => select(n.id)}
                  >
                    <span
                      style={{ WebkitLineClamp: Math.max(1, (n.bodyHeight - 4) / 20) }}
                      className="line-clamp-5"
                    >
                      {n.body}
                    </span>
                  </button>
                  {n.ports.map((p, slot) => {
                    const port = { id: n.id, slot };
                    const offset = outputPoint(n, slot);
                    const handleStyle = { left: offset.x - 1, top: offset.y - 1 };
                    const target = p.target;
                    const external =
                      target?.startsWith("/") || target === "Сотрудник" || target?.startsWith("https:");
                    return (
                      <div
                        key={slot}
                        className="flex items-center gap-1 border-t pl-2 pr-3 text-xs"
                        style={{ height: rowHeight }}
                      >
                        <button
                          className={
                            "min-w-0 flex-1 truncate text-left font-medium " +
                            (!target && n.id !== "#" ? "text-destructive" : "")
                          }
                          title={p.text}
                          onClick={() =>
                            target && Object.hasOwn(positions, target) ? pick(target) : select(n.id)
                          }
                        >
                          {p.text}
                        </button>
                        {external && (
                          <button
                            title={target}
                            className="max-w-24 truncate text-primary hover:underline"
                            onClick={() => select(target?.startsWith("/") ? target : n.id)}
                          >
                            {target?.startsWith("https:") ? "Ссылка" : target}
                          </button>
                        )}
                        {writable && !p.fixed && (
                          <>
                            <button
                              title="Соединить с шагом"
                              aria-label={"Соединить · " + p.text}
                              style={handleStyle}
                              className={
                                "absolute flex size-4 -translate-x-1/2 -translate-y-1/2 touch-none cursor-crosshair items-center justify-center rounded-full border bg-card text-[10px] font-semibold hover:border-primary hover:bg-primary hover:text-primary-foreground " +
                                (link?.id === n.id && link.slot === slot
                                  ? "border-primary text-primary"
                                  : "border-muted-foreground text-foreground")
                              }
                              onPointerDown={(e) => {
                                e.currentTarget.setPointerCapture(e.pointerId);
                                wire.current = port;
                                setMenu(undefined);
                                setLink(port);
                              }}
                              onPointerMove={(e) => {
                                if (wire.current && plane.current) {
                                  const rect = plane.current.getBoundingClientRect();
                                  setCursor({
                                    x: (e.clientX - rect.x) / zoom,
                                    y: (e.clientY - rect.y) / zoom,
                                  });
                                }
                              }}
                              onPointerUp={(e) => {
                                const dest = document
                                  .elementFromPoint(e.clientX, e.clientY)
                                  ?.closest<HTMLElement>("[data-node]")?.dataset.node;
                                if (dest && dest !== n.id && dest !== "@" && dest !== "#") {
                                  connect(port, dest);
                                  setLink(undefined);
                                }
                                wire.current = null;
                                setCursor(undefined);
                              }}
                              onPointerCancel={() => {
                                wire.current = null;
                                setCursor(undefined);
                                setLink(undefined);
                              }}
                              onClick={(e) => {
                                if (!e.detail) {
                                  setMenu(undefined);
                                  setLink(port);
                                }
                              }}
                            >
                              {p.branch ? (
                                <span className="size-1.5 rounded-full bg-current" />
                              ) : (
                                <ArrowDown size={12} />
                              )}
                            </button>
                            <button
                              title="Добавить следующий шаг"
                              aria-label={"Добавить · " + p.text}
                              className="rounded bg-primary/10 p-1 text-primary"
                              onClick={() => {
                                setLink(undefined);
                                setMenu(port);
                              }}
                            >
                              <Plus size={16} />
                            </button>
                          </>
                        )}
                        {(!writable || p.fixed) && !external && (
                          <span
                            aria-hidden
                            style={handleStyle}
                            className="absolute flex size-3 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-muted-foreground bg-card text-[10px]"
                          />
                        )}
                      </div>
                    );
                  })}
                  {n.error && (
                    <button
                      className="w-full truncate px-3 py-2 text-left text-xs text-destructive"
                      onClick={() => select(n.id)}
                    >
                      {n.error}
                    </button>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      </div>
      {writable && link && (
        <button
          className="absolute top-2 left-1/2 -translate-x-1/2 rounded-lg bg-primary px-3 py-2 text-primary-foreground shadow"
          onClick={() => setLink(undefined)}
        >
          Выберите шаг · Отмена
        </button>
      )}
      <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-xl border bg-card p-1 shadow-md">
        <Button
          size="icon"
          variant="ghost"
          aria-label="Уменьшить"
          onClick={() => setZoom(Math.max(0.5, zoom - 0.1))}
        >
          <Minus />
        </Button>
        <button className="text-xs tabular-nums" onClick={() => setZoom(1)}>
          {Math.round(zoom * 100)}%
        </button>
        <Button
          size="icon"
          variant="ghost"
          aria-label="Увеличить"
          onClick={() => setZoom(Math.min(1.6, zoom + 0.1))}
        >
          <Plus />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label="Авторасстановка"
          title="Авторасстановка"
          disabled={!writable}
          onClick={() => saveLayout(manual, {})}
        >
          <LayoutDashboard />
        </Button>
        {writable && (
          <Button
            size="sm"
            onClick={() => {
              setMenu(menu === undefined ? null : undefined);
              setLink(undefined);
            }}
          >
            <Plus />
            Шаг
          </Button>
        )}
      </div>
      {writable && menu !== undefined && (
        <div className="absolute bottom-18 left-1/2 grid w-60 -translate-x-1/2 rounded-xl border bg-card p-2 shadow-lg">
          {(Object.keys(kinds) as Action[]).map((type) => {
            const Icon = icons[type];
            return (
              <button
                className="flex items-center gap-3 rounded-md p-2 hover:bg-muted"
                key={type}
                onClick={() => {
                  add(type, menu ?? undefined);
                  setMenu(undefined);
                }}
              >
                <Icon size={17} className={colors[type]} />
                {kinds[type]}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
