import { useRef, useState, useEffect } from "react";
import {
  ArrowRight,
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
type Point = { x: number; y: number };
export type Port = { id: string; slot: number };
type Card = {
  id: string;
  type: Action | "entry";
  title: string;
  body: string;
  ports: { text: string; target?: string; fixed?: boolean }[];
};
const width = 266;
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
        ports: outputs(s),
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
  select: (id: string) => void;
  connect: (p: Port, id: string) => void;
  add: (type: Action, p?: Port) => void;
  remove: (id: string) => void;
}) {
  const view = useRef<HTMLDivElement>(null);
  const pan = useRef<Point | null>(null);
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const [zoom, setZoom] = useState(() =>
    Object.values(d.flow.steps).some((s) => s.owner === c.name && (s.options?.length ?? 0) > 1) ? 0.92 : 1,
  );
  const [manual, setManual] = useState<Record<string, Point>>(() => {
    try {
      return JSON.parse(localStorage.getItem(storage) || "{}");
    } catch {
      return {};
    }
  });
  const [link, setLink] = useState<Port>();
  const [menu, setMenu] = useState<Port | null>();
  const wire = useRef<Port | null>(null);
  const [cursor, setCursor] = useState<Point>();
  const plane = useRef<HTMLDivElement>(null);
  const nodes = cards(d, c);
  const levels = new Map([["@", 0]]);
  for (const [key, level] of levels) {
    for (const port of nodes.find((n) => n.id === key)?.ports ?? [])
      if (port.target && !levels.has(port.target) && nodes.some((n) => n.id === port.target))
        levels.set(port.target, level + 1);
  }
  const error = (id: string) => issues.find((i) => i.name === c.name && i.id === id)?.text;
  const bodyHeight = (n: Card) =>
    n.type === "entry"
      ? 28
      : 24 +
        20 *
          Math.min(
            5,
            Math.max(
              1,
              n.body.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 29)), 0),
            ),
          );
  const height = (n: Card) => 48 + bodyHeight(n) + n.ports.length * 38 + (error(n.id) ? 38 : 0);
  const last = Math.max(...levels.values()) + 1;
  const rows = Array.from({ length: last + 1 }, (_, i) =>
    nodes.filter((n) => (levels.get(n.id) ?? last) === i),
  );
  const span = Math.max(...rows.map((r) => r.length)) * (width + 44);
  let y = 32;
  const positions: Record<string, Point> = {};
  for (const row of rows) {
    row.forEach(
      (n, i) =>
        (positions[n.id] = manual[n.id] ?? {
          x: 28 + (span - row.length * (width + 44)) / 2 + i * (width + 44),
          y,
        }),
    );
    y += Math.max(0, ...row.map(height)) + 64;
  }
  const w = Math.max(...nodes.map((n) => positions[n.id].x + width + 54));
  const h = Math.max(...nodes.map((n) => positions[n.id].y + height(n) + 120));
  const center = playing || selected;
  const x0 = positions[center]?.x,
    y0 = positions[center]?.y;
  useEffect(() => {
    const el = view.current;
    if (el && x0 !== undefined && !drag.current)
      el.scrollTo?.({
        left: (x0 + width / 2) * zoom - el.clientWidth / 2,
        top: y0 * zoom - 60,
        behavior: "instant",
      });
  }, [center, focus, zoom, x0, y0]);
  function store(next: Record<string, Point>) {
    setManual(next);
    try {
      localStorage.setItem(storage, JSON.stringify(next));
    } catch {
      /* Private browsing */
    }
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
        className="absolute inset-0 overflow-auto"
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
        <div style={{ width: w * zoom, height: h * zoom, minWidth: "100%", overflow: "hidden" }}>
          <div
            ref={plane}
            className="relative mx-auto origin-top-left"
            style={{
              width: w,
              height: h,
              transform: "scale(" + zoom + ")",
              marginLeft: "max(0px, (100% - " + w * zoom + "px)/2)",
            }}
          >
            <svg width={w} height={h} className="pointer-events-none absolute inset-0" aria-hidden>
              <defs>
                <marker id="tip" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                  <path d="M0 0L6 3L0 6" fill="context-stroke" />
                </marker>
              </defs>
              {nodes.flatMap((n) =>
                n.ports.map((p, i) => {
                  const to = p.target && Object.hasOwn(positions, p.target) && positions[p.target];
                  if (!to || typeof to !== "object") return null;
                  const from = positions[n.id],
                    end = to.x + width / 2;
                  const start = from.x + width,
                    sy = from.y + 59 + bodyHeight(n) + i * 38;
                  const lane = start + 12 + i * 5;
                  const route =
                    to.y === from.y && to.x > start
                      ? "M" + start + " " + sy + " H" + lane + " V" + (to.y + 20) + " H" + (to.x - 4)
                      : to.y > sy && to.y - from.y < height(n) + 160
                        ? "M" +
                          start +
                          " " +
                          sy +
                          " H" +
                          lane +
                          " V" +
                          (to.y - 30) +
                          " H" +
                          end +
                          " V" +
                          (to.y - 4)
                        : "M" +
                          start +
                          " " +
                          sy +
                          " H" +
                          (Math.max(start, to.x + width) + 36 + i * 3) +
                          " V" +
                          (to.y - 24) +
                          " H" +
                          end +
                          " V" +
                          (to.y - 4);
                  return (
                    <path
                      key={n.id + i}
                      d={route}
                      strokeWidth="2"
                      strokeLinejoin="round"
                      markerEnd="url(#tip)"
                      fill="none"
                      stroke={
                        selected === n.id || selected === p.target
                          ? "var(--primary)"
                          : "var(--muted-foreground)"
                      }
                    />
                  );
                }),
              )}
              {cursor && link && positions[link.id] && (
                <line
                  stroke="var(--primary)"
                  strokeDasharray="5 3"
                  strokeWidth="2"
                  x1={positions[link.id].x + width}
                  y1={
                    positions[link.id].y +
                    59 +
                    bodyHeight(nodes.find((n) => n.id === link.id)!) +
                    link.slot * 38
                  }
                  x2={cursor.x}
                  y2={cursor.y}
                />
              )}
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
                  style={{ left: pos.x, top: pos.y, width, height: height(n) }}
                >
                  <div className="flex h-10 items-center gap-2 px-3">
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
                      onPointerDown={(e) => {
                        e.currentTarget.setPointerCapture(e.pointerId);
                        drag.current = {
                          id: n.id,
                          dx: e.clientX / zoom - pos.x,
                          dy: e.clientY / zoom - pos.y,
                        };
                      }}
                      onPointerMove={(e) => {
                        const a = drag.current;
                        if (a?.id === n.id)
                          setManual({
                            ...manual,
                            [n.id]: {
                              x: Math.max(12, e.clientX / zoom - a.dx),
                              y: Math.max(36, e.clientY / zoom - a.dy),
                            },
                          });
                      }}
                      onLostPointerCapture={() => {
                        drag.current = null;
                        store(manual);
                      }}
                    >
                      <GripHorizontal size={18} />
                    </button>
                  </div>
                  <button
                    style={{ height: bodyHeight(n) }}
                    className={
                      "block w-full px-3 pb-1 text-left leading-5 wrap-anywhere " +
                      (n.type === "entry" ? "text-muted-foreground" : "")
                    }
                    title={n.body}
                    onClick={() => pick(n.id)}
                  >
                    <span
                      style={{ WebkitLineClamp: Math.max(1, (bodyHeight(n) - 4) / 20) }}
                      className="line-clamp-5"
                    >
                      {n.body}
                    </span>
                  </button>
                  {n.ports.map((p, slot) => {
                    const port = { id: n.id, slot };
                    const target = p.target;
                    const external =
                      target?.startsWith("/") || target === "Сотрудник" || target?.startsWith("https:");
                    return (
                      <div key={slot} className="flex h-[38px] items-center gap-1 border-t px-2 text-xs">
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
                              className="touch-none cursor-crosshair rounded p-1 hover:bg-muted"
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
                              <ArrowRight size={16} />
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
                        <span
                          className={
                            "absolute -right-1.5 size-2.5 rounded-full " +
                            (target
                              ? "bg-primary"
                              : n.id === "#"
                                ? "border-2 border-primary bg-card"
                                : "bg-destructive")
                          }
                        />
                      </div>
                    );
                  })}
                  {error(n.id) && (
                    <button
                      className="w-full truncate px-3 py-2 text-left text-xs text-destructive"
                      onClick={() => select(n.id)}
                    >
                      {error(n.id)}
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
          onClick={() => store({})}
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
