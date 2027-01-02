// The chosen way of working as a graph. The simple view and the graph view show the same one.
// A preset stays a preset until something about its steps or lines is changed. Then it is a
// version of the user's own, which is saved by itself, and undoing the change turns it back.
import { ANY, GRAPHED, changesOf, closest, graphOf, sameWork } from "./flow-presets.mjs";
import { isUsable } from "./choices.mjs";
import { problemsOf } from "./flow-rules.mjs";
import { nameOf } from "./flow-view.mjs";
import { toolOf } from "./results.mjs";
import { changed, keepFlow, removeFlow, set, state } from "./store.mjs";
import { useMemo, useRef } from "./ui.mjs";

const HISTORY = 200;
export const newId = () => Math.random().toString(36).slice(2, 9);
export const modeOf = (id) => state.modes.find((mode) => mode.id === id);
const flowIn = (id) =>
  id.startsWith("flow:") ? state.flows.find((flow) => flow.id === id.slice(5)) : undefined;

/** Switches between the two views of a new task. The next one opens the same way. */
export function showView(view) {
  localStorage.setItem("view", view);
  set({ view });
}

const places = new Map(); // id of a preset -> where the user has moved its steps
const arranged = new WeakMap(); // the graph of a preset -> the same with the steps where the user wants them

/** The graph of any way of working, with the models that are chosen for it. */
export const flowOf = (id, models) =>
  withPlaces(id, flowIn(id) ?? (GRAPHED.includes(id) ? graphOf(id, models) : undefined));

/** The graph of a preset, with its steps where the user has moved them. */
export function withPlaces(id, flow) {
  const at = places.get(id);
  if (!at || flow?.own || !flow?.nodes.every((node) => at.has(node.id))) return flow;
  const known = arranged.get(flow);
  if (known?.at === at) return known.flow;
  const next = { ...flow, nodes: flow.nodes.map((node) => ({ ...node, ...at.get(node.id) })) };
  arranged.set(flow, { at, flow: next });
  return next;
}

/** A name that no other version has: "Race, my version", "Race, my version 2", … */
function ownName(id) {
  const first = id === "solo" ? "My graph" : `${modeOf(id)?.name ?? "My graph"}, my version`;
  const taken = new Set(state.flows.map((flow) => flow.name));
  for (let n = 1; ; n++)
    if (!taken.has(n > 1 ? `${first} ${n}` : first)) return n > 1 ? `${first} ${n}` : first;
}

/**
 * The preset that comes closest to a graph, and what is different from it.
 * -> { mode, changes: [{ id, text }] } or undefined
 */
export function originOf(flow, models = {}) {
  const roles = ["stronger", "fourth", "racer3"]; // with these, a mode has more steps
  const variants = [
    models,
    ...[undefined, ANY].map((slug) => ({
      ...models,
      ...Object.fromEntries(roles.map((role) => [role, slug])),
    })),
  ];
  const presets = state.modes
    .filter((mode) => !mode.own && !mode.hidden)
    .flatMap(({ id }) =>
      GRAPHED.includes(id)
        ? variants.map((some) => ({ id, flow: graphOf(id, some) }))
        : [{ id, flow: flowIn(id) }],
    );
  const best = closest(flow, presets);
  return best && { mode: modeOf(best.id), changes: changesOf(best.flow, flow, nameOf) };
}

/** What keeps a graph from running with these options, and what is worth a look. */
export const problemsIn = (flow, { check, engagementId, private:isPrivate, models, cap }) =>
  problemsOf(flow, {
    main:models?.main,
    model: (slug) => state.models.some((model) => model.slug === slug && isUsable(model)),
    compatibility(slug) {
      const model=state.models.find(model=>model.slug===slug);
      const host=state.hosts.find(host=>host.id===model.host);
      const issues=[];
      if ((isPrivate || state.engagements.find(e=>e.id===engagementId)?.private) &&
          !host?.canBePrivate && model.privacy!=="sealed")
        issues.push({text:`${model.name} cannot guarantee private routing here.`,stops:true});
      if(cap!=null && !model.plan && !model.price)
        issues.push({text:`${model.name} has no price for the spending cap. Choose a priced model or change the cap.`,stops:true});
      if(model.tools===false) issues.push({text:`${model.name} can write text but cannot run tools.`,stops:false});
      if(model.plan) issues.push({text:"Plan requests go straight to OpenAI. The gateway cannot meter them or mask secrets.",stops:false});
      return issues;
    },
    tool: toolOf,
    check,
    engagement: engagementId,
  });

/**
 * The way of working in `options`, to show and to change. `change(patch)` changes the options.
 * -> { id, key, flow, mode, isOwn, now, edit, undo, redo, canUndo, canRedo }
 */
export function useWork(options, change) {
  const { mode: id, models } = options;
  const flow = flowOf(id, models);
  // Each entry of the history is { id, flow, isOwn }. It belongs to what is on the screen: whenever the
  // user picks something else, it starts anew.
  const past = useRef();
  if (past.current?.id !== id) past.current = { id, back: [], ahead: [], last: {}, key: newId() };
  const history = past.current;
  const now = useRef();
  now.current = { id, flow, models, change };

  /** Shows this version, or this preset with its steps in these places. */
  const show = (next) => {
    const { id, models, change } = now.current;
    if (next.isOwn) keepFlow(next.flow);
    else places.set(next.id, new Map(next.flow.nodes.map((node) => [node.id, { x: node.x, y: node.y }])));
    now.current = { ...now.current, id: next.id, flow: flowOf(next.id, models) };
    history.id = next.id;
    if (next.id !== id) change({ mode: next.id });
    else changed();
  };
  /** The first change of a preset makes a version of the user's own. */
  const asOwn = (id, flow) => {
    const own = {
      ...flow,
      id: newId() + newId(),
      name: ownName(id),
      about: "",
      base: id,
      nodes: flow.nodes.map(({ roles, ...node }) => node),
    };
    return { id: `flow:${own.id}`, flow: own, isOwn: true };
  };
  /** `how` returns the changed graph. Quick changes in a row with the same `merge` are undone together. */
  const edit = (how, merge) => {
    const { id, flow } = now.current;
    const next = how(flow);
    if (next === flow) return;
    const { last } = history;
    const isOwn = Boolean(flowIn(id)?.own);
    if (!merge || last.merge !== merge || Date.now() - last.at > 900)
      history.back = [...history.back.slice(-HISTORY), { id, flow, isOwn }];
    Object.assign(history, { last: { merge, at: Date.now() }, ahead: [] });
    if (isOwn) show({ id, flow: { ...next, id: id.slice(5) }, isOwn });
    else show(sameWork(next, flow) ? { id, flow: next } : asOwn(id, next));
  };
  const step = (from, to) => () => {
    if (!history[from].length) return;
    const { id, flow } = now.current;
    const next = history[from].at(-1);
    history[to] = [...history[to], { id, flow, isOwn: Boolean(flowIn(id)?.own) }];
    history[from] = history[from].slice(0, -1);
    history.last = {};
    show(next);
    // Undoing the change that made this version takes the version away again.
    if (next.id !== id && from === "back") removeFlow(id.slice(5));
  };
  return {
    id,
    key: history.key, // stays the same while a preset turns into a version of the user's own
    flow,
    mode: modeOf(id),
    isOwn: Boolean(flow?.own),
    now: () => now.current.flow,
    edit,
    undo: step("back", "ahead"),
    redo: step("ahead", "back"),
    canUndo: history.back.length > 0,
    canRedo: history.ahead.length > 0,
  };
}

/** originOf() for the graph on the screen, worked out again only when it changes. */
export const useOrigin = ({ flow, isOwn }, models) =>
  useMemo(() => (isOwn ? originOf(flow, models) : undefined), [flow, isOwn, JSON.stringify(models)]);
