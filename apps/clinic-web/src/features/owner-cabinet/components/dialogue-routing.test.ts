import { expect, it } from "vitest";
import {
  cardWidth,
  graphGeometry,
  roundedPath,
  type Edge,
  type GraphNode,
  type Point,
} from "./dialogue-routing";

function node(id: string, ...targets: string[]): GraphNode {
  return {
    id,
    height: Math.max(120, 80 + targets.length * 38),
    ports: targets.map((target, i) => ({ target, rowY: targets.length > 1 ? 60 + 38 * i : undefined })),
  };
}
function inspect(nodes: GraphNode[], manual: Record<string, Point> = {}) {
  const graph = graphGeometry(nodes, manual);
  const tracks: { axis: number; lo: number; hi: number; vertical: boolean; edge: Edge }[] = [];
  for (const edge of graph.edges) {
    const { source, target, points } = edge;
    const from = graph.positions[source],
      to = graph.positions[target];
    const n = nodes.find((n) => n.id === source)!;
    const row = n.ports[edge.slot].rowY;
    if (row !== undefined) {
      expect(points[0]).toEqual({ x: from.x + cardWidth, y: from.y + row });
      expect(points[1].x - points[0].x).toBeGreaterThanOrEqual(20);
    } else {
      expect(points[0]).toEqual({ x: from.x + cardWidth / 2, y: from.y + n.height });
      expect(points[1].y - points[0].y).toBeGreaterThanOrEqual(20);
    }
    expect(points.at(-1)!.y).toBe(to.y);

    expect(to.y - points.at(-2)!.y).toBeGreaterThanOrEqual(20);
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i],
        vertical = a.x === b.x;
      expect(vertical).not.toBe(a.y === b.y);
      const axis = vertical ? a.x : a.y;
      const lo = vertical ? Math.min(a.y, b.y) : Math.min(a.x, b.x);
      const hi = vertical ? Math.max(a.y, b.y) : Math.max(a.x, b.x);
      for (const n of nodes) {
        const { x, y } = graph.positions[n.id];
        const padding = n.id === source || n.id === target ? 0 : 16;
        const blocked = vertical
          ? axis > x - padding &&
            axis < x + cardWidth + padding &&
            hi > y - padding &&
            lo < y + n.height + padding
          : axis > y - padding &&
            axis < y + n.height + padding &&
            hi > x - padding &&
            lo < x + cardWidth + padding;
        expect(blocked, source + " → " + target + " intersects " + n.id).toBe(false);
      }
      for (const t of tracks) {
        if (edge !== t.edge && vertical === t.vertical && lo < t.hi && hi > t.lo)
          expect(Math.abs(axis - t.axis)).toBeGreaterThanOrEqual(14);
      }
      tracks.push({ axis, lo, hi, vertical, edge });
    }
  }
  return graph;
}

it("runs a single straight line between opposing center handles", () => {
  const { edges, positions } = inspect([node("a", "b"), node("b")]);
  const x = positions.a.x + cardWidth / 2;
  expect(edges[0].points).toEqual([
    { x, y: positions.a.y + 120 },
    { x, y: positions.b.y },
  ]);
  expect(roundedPath(edges[0].points)).not.toContain("Q");
});

it("places joins below the longest branch and gives each input a separate approach", () => {
  const nodes = [node("entry", "ask", "finish"), node("finish"), node("ask", "finish")];
  const { positions, edges } = inspect(nodes);
  expect(positions.finish.y).toBeGreaterThan(positions.ask.y + 120);
  expect(edges.find((e) => e.source === "ask")!.points).toHaveLength(2);
  expect(roundedPath(edges.find((e) => e.slot === 1)!.points)).toContain("Q");
  expect(graphGeometry(nodes).edges).toEqual(edges);
});

it("fans out in answer order, merges independently and routes the restart around the cards", () => {
  const choices = ["d", "c", "b", "a"];
  const { positions, edges } = inspect([
    node("start", ...choices),
    ...choices.map((id) => node(id, "finish")),
    node("finish", "start"),
  ]);
  expect(positions.d.x).toBeLessThan(positions.c.x);
  const inputs = edges.filter((e) => e.target === "finish").map((e) => e.points.at(-1)!.x);
  expect(new Set(inputs).size).toBe(4);
  const exits = edges.filter((e) => e.source === "start").map((e) => e.points[0].y);
  expect(new Set(exits).size).toBe(4);
});

it("keeps repeated destinations, self loops and external navigation distinct", () => {
  const { edges } = inspect([node("start", "next", "/help", "next"), node("next", "next")]);
  expect(edges).toHaveLength(3);
  expect(edges.map((e) => e.slot)).toContain(2);
});

it("recalculates around obstructions, including changed heights and manually moved cards", () => {
  const nodes = [node("a", "b"), node("b"), node("obstacle")];
  const manual = { a: { x: 200, y: 64 }, b: { x: 200, y: 700 }, obstacle: { x: 200, y: 290 } };
  const first = inspect(nodes, manual);
  expect(first.edges[0].points.length).toBeGreaterThan(2);
  nodes[2].height = 240;
  const taller = inspect(nodes, manual);
  expect(taller.edges[0].points).not.toEqual(first.edges[0].points);
  manual.obstacle.x = 570;
  expect(inspect(nodes, manual).edges[0].points).toHaveLength(2);
  expect(inspect(nodes.slice(0, 2), manual).edges[0].points).toHaveLength(2);
});

it("reserves approach space even when saved positions collide", () => {
  const { positions } = inspect([node("a", "b"), node("b")], { a: { x: 120, y: 80 }, b: { x: 125, y: 95 } });
  expect(positions.b.y - positions.a.y).toBeGreaterThanOrEqual(168);
});

it("maintains independent lanes with twelve answers converging at one destination", () => {
  const choices = Array.from({ length: 12 }, (_, i) => "choice" + i);
  const graph = inspect([
    node("start", ...choices),
    ...choices.map((id) => node(id, "finish")),
    node("finish"),
  ]);
  expect(graph.edges).toHaveLength(24);
});

it("keeps the standard continuation below a message with inline answers", () => {
  const message = node("reply", "answer", "next");
  message.ports[1].rowY = undefined;
  const { edges } = inspect([message, node("answer"), node("next")]);
  expect(edges.find((e) => e.slot === 0)?.side).toBe(true);
  expect(edges.find((e) => e.slot === 1)?.side).toBe(false);
});
