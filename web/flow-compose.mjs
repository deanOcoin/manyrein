// Pure edits shared by the workflow form and canvas.
import { tidy } from "./flow-layout.mjs";
import { KINDS, PLACE, VARIABLES, readFlow, outsOf, from } from "./flow-rules.mjs";

export function chainOf(id, name, steps) {
  const start = { id: "start", name: "Your request", kind: "start" };
  const nodes = [
    start,
    ...steps.map(({ id, name, prompt, model, files, talk }) => ({
      id,
      name: name.trim(),
      kind: "model",
      model,
      prompt,
      files,
      talk,
    })),
  ];
  const edges = steps.map((step, n) => ({ from: nodes[n].id, to: step.id, out: "done" }));
  return tidy(readFlow({ id, name, nodes, edges, down: true }));
}

export const usesModel = (node) => KINDS[node.kind].fields.includes("model");

/** An unambiguous end of a simple chain. Never guess between branches. */
export function appendPoint(flow) {
  const ends = flow.nodes.filter((node) => outsOf(node).length === 1 && !from(flow, node.id).length);
  return ends.length === 1 ? { from: ends[0].id, out: outsOf(ends[0])[0] } : undefined;
}

export function assignModel(flow, ids, slug) {
  return {
    ...flow,
    nodes: flow.nodes.map((node) => {
      if (!ids.has(node.id) || !usesModel(node)) return node;
      const { model, ...rest } = node;
      return slug ? { ...rest, model: slug } : rest;
    }),
  };
}

/** Copy internal references, leaving references to steps outside the selection alone. */
export function copySteps(flow, selection, makeId, dx, dy) {
  const names = new Map();
  const ids = new Map();
  const taken = new Set(flow.nodes.map((node) => node.name.toLowerCase()));
  const { nodes, edges } = readFlow(selection);
  const copies = nodes
    .filter((node) => node.kind !== "start")
    .map((node) => {
      const base = node.name.replace(/ \d+$/, "").slice(0, 55);
      let name = base;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = base + " " + n;
      taken.add(name.toLowerCase());
      names.set(node.name.toLowerCase(), name);
      const id = makeId();
      ids.set(node.id, id);
      return { ...node, id, name, x: node.x + dx, y: node.y + dy };
    });
  const rewrite = (value) =>
    typeof value === "string"
      ? value.replace(PLACE, (all, name) => {
          const next = names.get(name.toLowerCase());
          return next && !Object.hasOwn(VARIABLES, name) ? "{{" + next + "}}" : all;
        })
      : value;
  return {
    nodes: copies.map((node) => ({
      ...node,
      ...(node.prompt && { prompt: rewrite(node.prompt) }),
      ...(node.args && {
        args: Object.fromEntries(Object.entries(node.args).map(([k, v]) => [k, rewrite(v)])),
      }),
    })),
    edges: edges
      .filter((edge) => ids.has(edge.from) && ids.has(edge.to))
      .map((edge) => ({ ...edge, from: ids.get(edge.from), to: ids.get(edge.to) })),
  };
}
