// The layout of a flow: it runs from top to bottom, and its lines go around the steps, never
// behind them. Sizes are calculated and never measured, so drawing does not depend on the
// browser's layout. No browser code in here: the server arranges the built-in flows with it.
import { from, into, outsOf } from "./flow-rules.mjs";

export const WIDTH = 240;
export const GRID = 12;
export const TITLE = 60; // the name and the line below it
export const RACER = 22; // one model of a race
export const FOOT = 26; // the names of the results, when there are several
const NOTE = 96;
const GAP_X = 36; // between steps side by side, with room for a line
const GAP_Y = 54; // between two rows, with room for lines and their arrowheads

const CLEAR = 16; // distance that lines keep from steps
const APART = 9; // distance between two lines that have nothing to do with each other

/** Models of a race are listed in its card. */
export const racersOf = (node) => (node.kind === "race" ? (node.models ?? []).filter(Boolean) : []);
/** Whether the results are written into the card. "Go on if it fails" only has a small second dot. */
export const namesOuts = (node) => outsOf(node).length > 1 && !node.optional;

export const heightOf = (node) => {
  if (node.kind === "note") return NOTE;
  const racers = racersOf(node).length;
  return TITLE + (racers ? racers * RACER + 8 : 0) + (namesOuts(node) ? FOOT : 0);
};

export const snap = (value) => Math.round(value / GRID) * GRID;

/** Where each result leaves the step. Longer names get more of the width. -> [{ out, x, width }] */
export function portsOf(node) {
  const outs = outsOf(node);
  if (outs.length < 2) return outs.map((out) => ({ out, x: WIDTH / 2, width: WIDTH }));
  if (node.optional) return outs.map((out, n) => ({ out, x: n ? WIDTH - 26 : WIDTH / 2, width: 0 }));
  const sizes = outs.map((out) => Math.min(out.length, 18) + 4);
  const total = sizes.reduce((a, b) => a + b, 0);
  let left = 0;
  return outs.map((out, n) => {
    const width = (sizes[n] / total) * WIDTH;
    left += width;
    return { out, x: left - width / 2, width };
  });
}

export const inPort = (node) => ({ x: node.x + WIDTH / 2, y: node.y });
export function outPort(node, out) {
  const ports = portsOf(node);
  const port = ports.find((entry) => entry.out === out) ?? ports[0];
  return { x: node.x + (port?.x ?? WIDTH / 2), y: node.y + heightOf(node) };
}

/** Bounding box of some steps, or undefined if there are none. */
export function boundsOf(nodes) {
  if (!nodes.length) return undefined;
  const left = Math.min(...nodes.map((node) => node.x));
  const top = Math.min(...nodes.map((node) => node.y));
  return {
    left,
    top,
    width: Math.max(...nodes.map((node) => node.x + WIDTH)) - left,
    height: Math.max(...nodes.map((node) => node.y + heightOf(node))) - top,
  };
}

// ------------------------------------------------------------------ lines

const boxOf = (node) => ({
  id: node.id,
  left: node.x,
  top: node.y,
  right: node.x + WIDTH,
  bottom: node.y + heightOf(node),
});
const pairs = (points) => points.slice(1).map((point, n) => [points[n], point]);
export const lengthOf = (points) =>
  pairs(points).reduce((sum, [a, b]) => sum + Math.abs(a.x - b.x) + Math.abs(a.y - b.y), 0);

/** Removes corners that are none. */
function straighten(points) {
  const kept = points.filter((p, n) => !n || p.x !== points[n - 1].x || p.y !== points[n - 1].y);
  return kept.filter((p, n) => {
    const [a, b] = [kept[n - 1], kept[n + 1]];
    return !a || !b || !((a.x === p.x && p.x === b.x) || (a.y === p.y && p.y === b.y));
  });
}

/** Whether a horizontal or vertical piece runs through a step, or too close along it. */
const touches = ([a, b], box) =>
  Math.min(a.x, b.x) < box.right + 5 &&
  Math.max(a.x, b.x) > box.left - 5 &&
  Math.min(a.y, b.y) < box.bottom + 5 &&
  Math.max(a.y, b.y) > box.top - 5;

/** How far two pieces run on top of each other. Lines that only cross do not count. */
function shared([a, b], [c, d]) {
  const [along, across] = a.y === b.y ? ["x", "y"] : ["y", "x"];
  if (c[across] !== d[across] || Math.abs(a[across] - c[across]) >= APART - 1) return 0;
  return Math.max(
    0,
    Math.min(Math.max(a[along], b[along]), Math.max(c[along], d[along])) -
      Math.max(Math.min(a[along], b[along]), Math.min(c[along], d[along])),
  );
}

/** The lines a connection could take, without looking at what is in the way. */
function* waysOf(a, start, end, boxes) {
  const b = { x: (end.left + end.right) / 2, y: end.top };
  const steps = [0, 1, -1, 2, -2, 3, -3].map((n) => n * APART);
  if (end !== start && b.y - a.y >= 26) {
    // Down: across in the gap above the next step, or right below this one.
    if (Math.abs(a.x - b.x) < 1) yield [a, { x: a.x, y: b.y }];
    const room = Math.min(GAP_Y / 2, (b.y - a.y) / 2);
    for (const by of steps) {
      if (Math.abs(by) > room - 10) continue;
      for (const y of new Set([b.y - room + by, a.y + room + by])) yield [a, { x: a.x, y }, { x: b.x, y }, b];
    }
    // Something is in between: down beside it.
    const low = b.y - room;
    for (const x of lanes(boxes, a.y, b.y, (a.x + b.x) / 2))
      for (const by of [0, APART, -APART]) {
        const y = a.y + room + by;
        yield [a, { x: a.x, y }, { x, y }, { x, y: low + by }, { x: b.x, y: low + by }, b];
      }
  }
  if (b.y - a.y >= 26) return;
  // Back up: around one side, and into the side of the step.
  const side = end.top + TITLE / 2;
  // Beside each other: down to its height, and straight into its side.
  const near = a.x > end.right ? end.right : a.x < end.left ? end.left : undefined;
  if (near !== undefined && end !== start && side > a.y + 10)
    yield [a, { x: a.x, y: side }, { x: near, y: side }];
  const [top, bottom] = [Math.min(end.top, start.top), Math.max(a.y, end.bottom) + 20];
  for (const x of lanes(boxes, top, bottom, a.x)) {
    const goal = x > end.right ? end.right : x < end.left ? end.left : undefined;
    if (goal === undefined) continue;
    for (const by of steps) {
      const y = a.y + 22 + by;
      if (y > a.y + 8) yield [a, { x: a.x, y }, { x, y }, { x, y: side }, { x: goal, y: side }];
    }
  }
}

/** Free columns between two heights, nearest first. */
function lanes(boxes, top, bottom, near) {
  const inTheWay = boxes.filter((box) => box.bottom > top && box.top < bottom);
  const found = new Set();
  for (const box of inTheWay)
    for (const by of [0, APART, APART * 2, APART * 3]) {
      found.add(box.right + CLEAR + by);
      found.add(box.left - CLEAR - by);
    }
  return [...found]
    .filter((x) => !inTheWay.some((box) => x > box.left - 6 && x < box.right + 6))
    .sort((a, b) => Math.abs(a - near) - Math.abs(b - near))
    .slice(0, 16);
}

/**
 * The line of a connection as corner points. `others` are [edge, points] that are drawn
 * already: lines may only run together if they start or end at the same place.
 */
export function routeOf(edge, start, end, boxes, others = []) {
  const a = outPort(start, edge.out);
  const [from, to] = [boxes.get(start.id) ?? boxOf(start), boxes.get(end.id) ?? boxOf(end)];
  const strangers = others.filter(
    ([other]) => other.to !== edge.to && !(other.from === edge.from && other.out === edge.out),
  );
  const pieces = strangers.flatMap(([, points]) => pairs(points));
  let best;
  let least = Infinity;
  for (const way of waysOf(a, from, start.id === end.id ? from : to, [...boxes.values()])) {
    const points = straighten(way);
    const plain = lengthOf(points) + points.length * 26;
    let cost = plain;
    const mine = pairs(points);
    for (let n = 0; n < mine.length && cost < least; n++) {
      for (const box of boxes.values()) {
        const isEnd = (box.id === start.id && n === 0) || (box.id === end.id && n === mine.length - 1);
        if (!isEnd && touches(mine[n], box)) cost += 3000;
      }
      for (const other of pieces) if (cost < least && shared(mine[n], other) > 4) cost += 70;
    }
    if (cost < least) [best, least] = [points, cost];
    if (cost === plain && points.length <= 4) break; // direct and free, so no detour can be better
  }
  return best ?? [a, { x: a.x, y: a.y + 20 }, { x: inPort(end).x, y: a.y + 20 }, inPort(end)];
}

/**
 * The lines of a whole flow. -> Map of edge to its corner points. `kept` are lines from before
 * that are still right, so that moving one step does not mean working out all of them.
 */
export function routesOf({ nodes, edges }, kept = new Map()) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const boxes = new Map(nodes.filter((node) => node.kind !== "note").map((node) => [node.id, boxOf(node)]));
  const drop = ({ from: a, to: b }) => (byId.get(b)?.y ?? 0) - (byId.get(a)?.y ?? 0);
  // Short ones first, and those that lead back last, so that long loops go around short ones.
  const order = edges
    .filter((edge) => !kept.has(edge) && byId.has(edge.from) && byId.has(edge.to))
    .sort((a, b) => (drop(a) <= 0) - (drop(b) <= 0) || Math.abs(drop(a)) - Math.abs(drop(b)));
  const routes = new Map(kept);
  for (const edge of order)
    routes.set(edge, routeOf(edge, byId.get(edge.from), byId.get(edge.to), boxes, [...routes]));
  return routes;
}

/** The lines that stay as they are when some steps move from `before` to `after`. */
export function untouched(routes, ids, before, after) {
  const boxes = [...ids].flatMap((id) => [before(id), after(id)]).map(boxOf);
  return new Map(
    [...routes].filter(
      ([edge, points]) =>
        !ids.has(edge.from) &&
        !ids.has(edge.to) &&
        !pairs(points).some((piece) => boxes.some((box) => touches(piece, box))),
    ),
  );
}

/** Distance from a point to a line. */
export function distanceTo(points, { x, y }) {
  let best = Infinity;
  for (const [a, b] of pairs(points)) {
    const left = Math.max(Math.min(a.x, b.x) - x, x - Math.max(a.x, b.x), 0);
    const up = Math.max(Math.min(a.y, b.y) - y, y - Math.max(a.y, b.y), 0);
    best = Math.min(best, Math.hypot(left, up));
  }
  return best;
}

/** The middle of the longest piece of a line, where its label goes. */
export function middleOf(points) {
  const size = ([a, b]) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  const [a, b] = pairs(points).reduce((best, piece) => (size(piece) > size(best) + 1 ? piece : best));
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

// -------------------------------------------------------------- arranging

/** The edges that go forward. Without the ones that go back, the steps have an order. */
function forward(flow) {
  const start = flow.nodes.find((node) => node.kind === "start") ?? flow.nodes[0];
  const state = new Map(); // id -> "open" while its followers are visited, then "done"
  const back = new Set();
  const visit = (id) => {
    state.set(id, "open");
    for (const edge of from(flow, id)) {
      if (state.get(edge.to) === "open") back.add(edge);
      else if (!state.has(edge.to)) visit(edge.to);
    }
    state.set(id, "done");
  };
  if (start) visit(start.id);
  for (const node of flow.nodes) if (!state.has(node.id)) visit(node.id);
  return flow.edges.filter((edge) => !back.has(edge));
}

/** The row of each step: below everything that leads to it, but no lower than necessary. */
function rowsOf(nodes, edges) {
  const row = new Map(nodes.map((node) => [node.id, 0]));
  for (let round = 0; round < nodes.length; round++) {
    let moved = false;
    for (const { from: a, to: b } of edges)
      if (row.get(b) < row.get(a) + 1) (row.set(b, row.get(a) + 1), (moved = true));
    if (!moved) break;
  }
  return row;
}

/**
 * Positions as close as possible to the wanted ones, in the given order and with at least the
 * given distances. (Isotonic regression: neighbours that would overlap move as one block.)
 */
function spread(wanted, distance) {
  const blocks = [];
  for (const [n, want] of wanted.entries()) {
    let block = { sum: want - n * distance, count: 1 };
    while (blocks.length && blocks.at(-1).sum / blocks.at(-1).count > block.sum / block.count) {
      const last = blocks.pop();
      block = { sum: last.sum + block.sum, count: last.count + block.count };
    }
    blocks.push(block);
  }
  return blocks.flatMap(({ sum, count }) => Array(count).fill(sum / count)).map((at, n) => at + n * distance);
}

/**
 * Before version 1.1, flows ran from left to right. One that still does is arranged again, so
 * that its lines do not have to go around everything. `down` says that a flow is newer, and
 * then every step stays where the user has put it.
 */
export function upright(flow) {
  if (flow.down) return flow;
  const at = new Map(flow.nodes.map((node) => [node.id, node]));
  const ahead = forward(flow);
  const sideways = ahead.filter((edge) => at.get(edge.to).y < at.get(edge.from).y + TITLE);
  return sideways.length > ahead.length / 2 ? tidy(flow) : flow;
}

const average = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined);

/** Arranges the steps from top to bottom, in rows. Notes stay where they are. */
export function tidy(flow) {
  const steps = flow.nodes.filter((node) => node.kind !== "note");
  if (!steps.length) return flow;
  const plain = { nodes: steps, edges: forward(flow) };
  const row = rowsOf(steps, plain.edges);
  let rows = [];
  for (const node of steps) (rows[row.get(node.id)] ??= []).push(node);
  rows = rows.filter(Boolean);
  const byId = new Map(steps.map((node) => [node.id, node]));
  const above = new Map(steps.map(({ id }) => [id, into(plain, id)]));
  const below = new Map(steps.map(({ id }) => [id, from(plain, id)]));
  const port = ({ from: id, out }) =>
    portsOf(byId.get(id)).find((entry) => entry.out === out)?.x ?? WIDTH / 2;

  // Order within the rows: near the middle of what is above, then of what is below.
  const place = new Map();
  const number = () => {
    for (const list of rows) for (const [n, node] of list.entries()) place.set(node.id, n);
  };
  const sort = (list, wish) => {
    const at = new Map(list.map((node) => [node.id, wish(node) ?? place.get(node.id)]));
    list.sort((a, b) => at.get(a.id) - at.get(b.id));
  };
  const crossings = () => {
    let count = 0;
    const x = (edge) => [
      row.get(edge.from),
      place.get(edge.from) + port(edge) / WIDTH / 2,
      row.get(edge.to),
      place.get(edge.to) + 0.25,
    ];
    const all = plain.edges.map(x);
    for (const [i, [r1, a, r2, b]] of all.entries())
      for (const [q1, c, q2, d] of all.slice(i + 1))
        if (r1 === q1 && r2 === q2 && (a - c) * (b - d) < 0) count++;
    return count;
  };
  let best = { count: Infinity };
  const keep = () => {
    number();
    const count = crossings();
    if (count < best.count) best = { count, rows: rows.map((list) => [...list]) };
  };
  keep();
  for (let round = 0; round < 6 && best.count; round++) {
    for (const list of rows) {
      sort(list, ({ id }) => average(above.get(id).map((e) => place.get(e.from) + port(e) / WIDTH / 2)));
      number();
    }
    keep();
    for (const list of rows.toReversed()) {
      sort(list, ({ id }) => average(below.get(id).map((e) => place.get(e.to) - port(e) / WIDTH / 8)));
      number();
    }
    keep();
  }
  ({ rows } = best);

  // Positions: straight lines where possible.
  const x = new Map();
  for (const list of rows)
    for (const [n, node] of list.entries()) x.set(node.id, (n - (list.length - 1) / 2) * (WIDTH + GAP_X));
  const settle = (list, wish) => {
    const wanted = list.map((node) => wish(node) ?? x.get(node.id));
    for (const [n, at] of spread(wanted, WIDTH + GAP_X).entries()) x.set(list[n].id, at);
  };
  const byAbove = ({ id }) => average(above.get(id).map((edge) => x.get(edge.from) + port(edge) - WIDTH / 2));
  const byBelow = ({ id }) => average(below.get(id).map((edge) => x.get(edge.to) + WIDTH / 2 - port(edge)));
  for (let round = 0; round < 4; round++) {
    for (const list of rows.slice(1)) settle(list, byAbove);
    for (const list of rows.slice(0, -1).toReversed()) settle(list, byBelow);
  }
  // A step with several results stays above the main one instead of between all of them.
  for (const list of rows.slice(1)) settle(list, byAbove);

  const left = Math.min(...x.values());
  const at = new Map();
  let top = 0;
  for (const list of rows) {
    for (const node of list) at.set(node.id, { x: Math.round(x.get(node.id) - left), y: top });
    top += Math.max(...list.map(heightOf)) + GAP_Y;
  }
  return { ...flow, nodes: flow.nodes.map((node) => ({ ...node, ...at.get(node.id) })) };
}
