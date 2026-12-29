// The layout of a flow. Sizes are calculated and never measured, so drawing does not depend
// on the browser's layout. No browser code in here: the server arranges the built-in flows
// with it.
import { from, into, outsOf } from "./flow-rules.mjs";

export const WIDTH = 236;
export const GRID = 12;
const TITLE = 62; // the name and the line below it
const ROW = 24; // one result, when there are several
const GAP_X = 72;
const GAP_Y = 36;
const GAP_ROW = 92; // between two rows, with room for an edge that goes back to the left
const PER_ROW = 4;

export const heightOf = (node) =>
  node.kind === "note" ? 96 : TITLE + (outsOf(node).length > 1 ? outsOf(node).length * ROW + 6 : 0);
export const inPort = (node) => ({ x: node.x, y: node.y + TITLE / 2 });
export function outPort(node, out) {
  const outs = outsOf(node);
  return {
    x: node.x + WIDTH,
    y: outs.length > 1 ? node.y + TITLE + (Math.max(0, outs.indexOf(out)) + 0.5) * ROW : node.y + TITLE / 2,
  };
}
export const snap = (value) => Math.round(value / GRID) * GRID;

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

/**
 * The curve of an edge as Bézier points: [start, control, control, end], or two such pieces.
 * An edge that goes back to the left runs at the height `y`.
 */
export function curveOf(a, b, y = Math.max(a.y, b.y) + 88) {
  if (b.x >= a.x + 24) {
    const pull = Math.min(130, Math.max(36, (b.x - a.x) / 2));
    return [[a, { x: a.x + pull, y: a.y }, { x: b.x - pull, y: b.y }, b]];
  }
  const middle = { x: (a.x + b.x) / 2, y };
  const reach = Math.max(60, Math.min(120, (a.x - b.x) / 4 + 50));
  return [
    [a, { x: a.x + reach, y: a.y }, { x: a.x + reach, y }, middle],
    [middle, { x: b.x - reach, y }, { x: b.x - reach, y: b.y }, b],
  ];
}

/**
 * The curve between two steps. If it goes back to the left, it runs between them or below
 * both, so it never covers a step.
 */
export function lineBetween(start, out, end) {
  const [startEnds, endEnds] = [start, end].map((node) => node.y + heightOf(node));
  const y =
    end.y - startEnds > 24
      ? (startEnds + end.y) / 2
      : start.y - endEnds > 24
        ? (endEnds + start.y) / 2
        : Math.max(startEnds, endEnds) + 34;
  return curveOf(outPort(start, out), inPort(end), y);
}

export function pointOn([a, b, c, d], t) {
  const u = 1 - t;
  const mix = (key) =>
    u * u * u * a[key] + 3 * u * u * t * b[key] + 3 * u * t * t * c[key] + t * t * t * d[key];
  return { x: mix("x"), y: mix("y") };
}

/** Distance from a point to a curve, up to a few pixels off. Good enough for clicks. */
export function distanceTo(curve, point) {
  let best = Infinity;
  for (const piece of curve)
    for (let i = 0; i <= 24; i++) {
      const { x, y } = pointOn(piece, i / 24);
      best = Math.min(best, Math.hypot(x - point.x, y - point.y));
    }
  return best;
}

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

/**
 * Splits a long flow into rows, like lines of text, at the places where the fewest edges
 * cross. -> the first column of each row
 */
function rowsOf(count, edges, column) {
  const starts = [0];
  while (count - starts.at(-1) > PER_ROW + 1) {
    const crossing = (at) =>
      edges.filter((edge) => column.get(edge.from) < at && column.get(edge.to) >= at).length;
    const full = starts.at(-1) + PER_ROW;
    starts.push(crossing(full - 1) < crossing(full) ? full - 1 : full);
  }
  return starts;
}

/** Arranges the steps from left to right in columns and, if there are many, in rows. Notes stay where they are. */
export function tidy(flow) {
  const steps = flow.nodes.filter((node) => node.kind !== "note");
  if (!steps.length) return flow;
  const plain = { nodes: steps, edges: forward(flow) };
  const column = new Map(steps.map((node) => [node.id, 0]));
  for (let round = 0; round < steps.length; round++) {
    let moved = false;
    for (const { from: a, to: b } of plain.edges)
      if (column.get(b) < column.get(a) + 1) (column.set(b, column.get(a) + 1), (moved = true));
    if (!moved) break;
  }
  const columns = [];
  for (const node of steps) (columns[column.get(node.id)] ??= []).push(node);
  const place = new Map(); // id -> vertical center of the step's title
  const spread = (list, wanted) => {
    // Put them as close to their preferred position as their heights allow, in that order.
    const order = list
      .map((node, i) => ({ node, at: wanted(node) ?? 0, i }))
      .sort((a, b) => a.at - b.at || a.i - b.i);
    const total = order.reduce((sum, { node }) => sum + heightOf(node), 0) + GAP_Y * (order.length - 1);
    let y = order.reduce((sum, { at }) => sum + at, 0) / order.length - total / 2;
    for (const { node } of order) {
      place.set(node.id, y + TITLE / 2);
      y += heightOf(node) + GAP_Y;
    }
  };
  const average = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined);
  const portOf = ({ from: id, out }) => {
    const node = steps.find((entry) => entry.id === id);
    return place.get(id) + outPort({ ...node, y: 0 }, out).y - TITLE / 2;
  };
  for (const list of columns)
    spread(list, (node) =>
      average(
        into(plain, node.id)
          .filter((edge) => place.has(edge.from))
          .map(portOf),
      ),
    );
  for (let round = 0; round < 3; round++) {
    for (const list of columns.toReversed())
      spread(
        list,
        (node) => average(from(plain, node.id).map((edge) => place.get(edge.to))) ?? place.get(node.id),
      );
    for (const list of columns)
      spread(list, (node) => average(into(plain, node.id).map(portOf)) ?? place.get(node.id));
  }
  const starts = rowsOf(columns.length, plain.edges, column);
  const rowOf = (node) => starts.findLastIndex((at) => column.get(node.id) >= at);
  const at = new Map();
  let top = 0;
  for (const row of starts.keys()) {
    const inRow = steps.filter((node) => rowOf(node) === row);
    const first = Math.min(...inRow.map((node) => place.get(node.id)));
    for (const node of inRow)
      at.set(node.id, {
        x: snap((column.get(node.id) - starts[row]) * (WIDTH + GAP_X)),
        y: snap(top + place.get(node.id) - first),
      });
    top = Math.max(...inRow.map((node) => at.get(node.id).y + heightOf(node))) + GAP_ROW;
  }
  return { ...flow, nodes: flow.nodes.map((node) => ({ ...node, ...at.get(node.id) })) };
}
