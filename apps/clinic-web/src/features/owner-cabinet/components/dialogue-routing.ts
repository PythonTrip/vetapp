export type Point = { x: number; y: number };
export type GraphNode = {
  id: string;
  height: number;
  ports: { target?: string; rowY?: number }[];
};
export type Edge = { source: string; side: boolean; slot: number; target: string; points: Point[] };
export const cardWidth = 266;
const clearance = 24;
const pitch = 14;
const margin = 48;
const column = cardWidth + 64;
// Leave editable space on both sides of even a single-column dialogue.
export const gutter = column / 2;

export function outputPoint(node: GraphNode, slot: number): Point {
  const y = node.ports[slot]?.rowY;
  return y === undefined ? { x: cardWidth / 2, y: node.height } : { x: cardWidth, y };
}

function exitPoint(start: Point, side: boolean) {
  return side ? { x: start.x + clearance, y: start.y } : { x: start.x, y: start.y + clearance };
}

// Ignore only DFS back edges for ranking. A join waits for its longest forward
// branch. Traversal in answer order keeps siblings stable as the draft grows.
function arrange(nodes: GraphNode[], manual: Record<string, Point>, moving?: string) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const children = new Map<string, string[]>();
  const visiting = new Set<string>();
  const order: string[] = [];
  function visit(id: string) {
    if (children.has(id)) return;
    const next: string[] = [];
    children.set(id, next);
    visiting.add(id);
    for (const { target } of byId.get(id)!.ports) {
      if (!target || !byId.has(target) || visiting.has(target)) continue;
      next.push(target);
      visit(target);
    }
    visiting.delete(id);
    order.push(id);
  }
  visit(nodes[0].id);
  const reachable = new Set(order);
  nodes.forEach((n) => visit(n.id));
  const level = new Map<string, number>();
  let depth = 0;
  for (const id of order.reverse()) {
    const rank = level.get(id) ?? 0;
    level.set(id, rank);
    if (reachable.has(id)) depth = Math.max(depth, rank);
    for (const dest of children.get(id)!) {
      if (reachable.has(id) === reachable.has(dest))
        level.set(dest, Math.max(rank + 1, level.get(dest) ?? 0));
    }
  }
  const rows: GraphNode[][] = [];
  for (const id of children.keys()) {
    const rank = level.get(id)! + (reachable.has(id) ? 0 : depth + 1);
    (rows[rank] ??= []).push(byId.get(id)!);
  }
  const span = Math.max(...rows.map((r) => r.length));
  const inputs = new Map<string, number>();
  for (const targets of children.values())
    for (const id of targets) inputs.set(id, (inputs.get(id) ?? 0) + 1);
  const positions: Record<string, Point> = Object.create(null);
  let y = margin;
  for (const [rank, row] of rows.entries()) {
    const slots = Math.max(
      ...row.map((n) => children.get(n.id)!.length),
      ...(rows[rank + 1] ?? []).map((n) => inputs.get(n.id) ?? 0),
    );
    row.forEach((n, i) => {
      const saved = manual[n.id];
      positions[n.id] =
        saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)
          ? { x: Math.max(margin, saved.x + gutter), y: Math.max(margin, saved.y) }
          : { x: margin + gutter + ((span - row.length) / 2 + i) * column, y };
    });
    y += Math.max(...row.map((n) => n.height)) + 76 + Math.max(0, slots - 2) * pitch;
  }
  // Keep enough room at each handle for the approach and exit. A manual
  // drag can pass another card without moving the rest of the diagram.
  const placed: GraphNode[] = [];
  const sequence = rows.flat().sort((a, b) => Number(a.id === moving) - Number(b.id === moving));
  for (const node of sequence) {
    const requested = positions[node.id];
    const gap = 2 * clearance + pitch;
    const conflicts = (p: Point) =>
      placed.filter((other) => {
        const q = positions[other.id];
        return (
          Math.abs(q.x - p.x) < cardWidth + gap &&
          p.y < q.y + other.height + gap &&
          q.y < p.y + node.height + gap
        );
      });
    const near = conflicts(requested);
    if (near.length) {
      const candidates: Point[] = [];
      for (const other of near) {
        const q = positions[other.id];
        candidates.push(
          { x: q.x - cardWidth - gap, y: requested.y },
          { x: q.x + cardWidth + gap, y: requested.y },
          { x: requested.x, y: q.y - node.height - gap },
          { x: requested.x, y: q.y + other.height + gap },
        );
      }
      const distance = (p: Point) => Math.hypot(p.x - requested.x, p.y - requested.y);
      positions[node.id] = candidates
        .filter((p) => p.x >= margin && p.y >= margin && !conflicts(p).length)
        .sort((a, b) => distance(a) - distance(b))[0] ?? {
        x: requested.x,
        y: Math.max(...placed.map((n) => positions[n.id].y + n.height)) + gap,
      };
    }
    placed.push(node);
  }
  return { positions, canvasWidth: 2 * margin + 2 * gutter + cardWidth + (span - 1) * column };
}

type Box = { left: number; right: number; top: number; bottom: number };
type Segment = { horizontal: boolean; axis: number; lo: number; hi: number };
function segment(a: Point, b: Point): Segment {
  const horizontal = a.y === b.y;
  const from = horizontal ? a.x : a.y,
    to = horizontal ? b.x : b.y;
  return { horizontal, axis: horizontal ? a.y : a.x, lo: Math.min(from, to), hi: Math.max(from, to) };
}

function cost(s: Segment, boxes: Box[], used: Segment[]) {
  const { horizontal, axis, lo, hi } = s;
  for (const b of boxes) {
    if (
      horizontal
        ? axis > b.top && axis < b.bottom && hi > b.left && lo < b.right
        : axis > b.left && axis < b.right && hi > b.top && lo < b.bottom
    )
      return Infinity;
  }
  let price = hi - lo;
  for (const other of used) {
    if (horizontal === other.horizontal) {
      if (Math.abs(axis - other.axis) < pitch && lo < other.hi && hi > other.lo)
        price += 10000 + Math.min(hi, other.hi) - Math.max(lo, other.lo);
    } else if (axis >= other.lo && axis <= other.hi && other.axis >= lo && other.axis <= hi) price += 90;
  }
  return price;
}

function simplify(path: Point[]) {
  const points: Point[] = [];
  for (const p of path) {
    const a = points.at(-2),
      b = points.at(-1);
    if (b && b.x === p.x && b.y === p.y) continue;
    if (a && b && ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y))) points.pop();
    points.push(p);
  }
  return points;
}

// A rectilinear visibility grid needs tracks only at endpoints, padded card
// boundaries and free lanes beside earlier routes. Keep arrival direction in
// the search state so a shorter zigzag doesn't beat a clear, straight run.
function route(start: Point, end: Point, boxes: Box[], used: Segment[], side: boolean) {
  const a = exitPoint(start, side),
    b = { x: end.x, y: end.y - clearance };
  const mid = (a.y + b.y) / 2;
  if (a.y <= b.y) {
    const direct = side
      ? simplify([a, { x: b.x, y: a.y }, b])
      : simplify([a, { x: a.x, y: mid }, { x: b.x, y: mid }, b]);
    if (
      direct.every(
        (p, i) =>
          !i ||
          cost(segment(direct[i - 1], p), boxes, used) ===
            Math.abs(p.x - direct[i - 1].x) + Math.abs(p.y - direct[i - 1].y),
      )
    )
      return simplify([start, ...direct, end]);
  }
  const xs = new Set([a.x, b.x]),
    ys = new Set([a.y, b.y, mid]);
  for (const box of boxes) {
    xs.add(box.left).add(box.right);
    ys.add(box.top).add(box.bottom);
  }
  for (const s of used) {
    const tracks = s.horizontal ? ys : xs;
    if (s.axis > pitch + 8) tracks.add(s.axis - pitch);
    tracks.add(s.axis + pitch);
  }
  const x = [...xs].sort((l, r) => l - r),
    y = [...ys].sort((l, r) => l - r);
  const key = (i: number, j: number, h: number) => (j * x.length + i) * 2 + h;
  type State = { i: number; j: number; h: number; price: number; estimate: number; prev?: State };
  const open = new Map<number, State>(),
    best = new Map<number, number>();
  function push(i: number, j: number, h: number, price: number, prev?: State) {
    const id = key(i, j, h);
    if (price >= (best.get(id) ?? Infinity)) return;
    best.set(id, price);
    const estimate = price + Math.abs(x[i] - b.x) + Math.abs(y[j] - b.y);
    open.set(id, { i, j, h, price, estimate, prev });
  }
  push(x.indexOf(a.x), y.indexOf(a.y), Number(side), 0);
  while (open.size) {
    let current: State | undefined;
    for (const item of open.values()) if (!current || item.estimate < current.estimate) current = item;
    const u: State = current!;
    open.delete(key(u.i, u.j, u.h));
    const point = { x: x[u.i], y: y[u.j] };
    if (point.x === b.x && point.y === b.y) {
      const path = [end];
      for (let v: State | undefined = u; v; v = v.prev) path.push({ x: x[v.i], y: y[v.j] });
      return simplify([...path, start].reverse());
    }
    for (const [di, dj] of [
      [0, 1],
      [-1, 0],
      [1, 0],
      [0, -1],
    ]) {
      const i = u.i + di,
        j = u.j + dj,
        h = Math.abs(di);
      if (i < 0 || j < 0 || i >= x.length || j >= y.length) continue;
      const next = { x: x[i], y: y[j] };
      const bend = h === u.h ? 0 : 32;
      const finish = h && next.x === b.x && next.y === b.y ? 32 : 0;
      push(i, j, h, u.price + bend + finish + cost(segment(point, next), boxes, used), u);
    }
  }
  throw new Error("No free track between separated dialogue cards");
}

export function graphGeometry(nodes: GraphNode[], manual: Record<string, Point> = {}, moving?: string) {
  const { positions, canvasWidth } = arrange(nodes, manual, moving);
  const boxes = nodes.map((n) => {
    const { x, y } = positions[n.id];
    return {
      left: x - clearance,
      right: x + cardWidth + clearance,
      top: y - clearance,
      bottom: y + n.height + clearance,
    };
  });
  const incoming = new Map<string, Edge[]>();
  const edges: Edge[] = [];
  for (const n of nodes)
    n.ports.forEach(({ target }, slot) => {
      if (!target || !positions[target]) return;
      const from = positions[n.id];
      const offset = outputPoint(n, slot);
      const edge = {
        source: n.id,
        slot,
        target,
        points: [{ x: from.x + offset.x, y: from.y + offset.y }],
        side: n.ports[slot].rowY !== undefined,
      };
      const group = incoming.get(target) ?? [];
      group.push(edge);
      incoming.set(target, group);
      edges.push(edge);
    });
  const used: Segment[] = [];
  for (const [id, group] of incoming) {
    const pos = positions[id];
    group.sort((l, r) => l.points[0].x - r.points[0].x);
    const gap = Math.min(18, (cardWidth - 32) / Math.max(1, group.length - 1));
    const middle = (group.length - 1) / 2;
    const center = pos.x + cardWidth / 2;
    const aligned = group.findIndex(
      ({ points: [p] }, i) => Math.abs(i - middle) <= 0.5 && p.x === center && p.y < pos.y,
    );
    const anchor =
      aligned >= 0 && Math.max(aligned, group.length - 1 - aligned) * gap <= cardWidth / 2 - 16
        ? aligned
        : middle;
    group.forEach(({ points, side }, i) => {
      const end = { x: center + (i - anchor) * gap, y: pos.y };
      points.push(end);
      const start = points[0];
      used.push(segment(start, exitPoint(start, side)), segment(end, { x: end.x, y: end.y - clearance }));
    });
  }
  // Reserve short forward connections first. Long skips and cycles then
  // take their own tracks around the outside of the occupied area.
  function priority({ points: [a, b] }: Edge) {
    return b.y > a.y ? b.y - a.y : Infinity;
  }
  edges.sort((l, r) => priority(l) - priority(r));
  for (const edge of edges) {
    const [a, b] = edge.points;
    const points = route(a, b, boxes, used, edge.side);

    edge.points = points;
    for (let i = 1; i < points.length; i++) used.push(segment(points[i - 1], points[i]));
  }
  const points = edges.flatMap((e) => e.points);
  const width = Math.max(
    canvasWidth,
    ...boxes.map((b) => b.right + clearance),
    ...points.map((p) => p.x + 16),
  );
  const height = Math.max(...boxes.map((b) => b.bottom + 96), ...points.map((p) => p.y + 96));
  return { positions, edges, width, height };
}

export function roundedPath(points: Point[]) {
  const offset = (p: Point, q: Point, r: number) =>
    [p.x + Math.sign(q.x - p.x) * r, p.y + Math.sign(q.y - p.y) * r].join(" ");
  const length = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  let path = "M" + points[0].x + " " + points[0].y;
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1],
      p = points[i],
      b = points[i + 1];
    const r = Math.min(8, length(a, p) / 2, length(p, b) / 2);
    path += " L" + offset(p, a, r) + " Q" + p.x + " " + p.y + " " + offset(p, b, r);
  }
  const last = points.at(-1)!;
  return path + " L" + last.x + " " + last.y;
}
