// The flow editor: who does what, in which order, and what happens when a step fails. Drag
// from the right edge of a step to connect it to the next one.
import { Arguments } from "./forms.mjs";
import { GRID, WIDTH, boundsOf, heightOf, outPort, snap, tidy } from "./flow-layout.mjs";
import {
  FILES,
  KINDS,
  LIMITS,
  OVER,
  PICKS,
  TALK,
  VARIABLES,
  after,
  answersOf,
  closesLoop,
  filesOf,
  from as waysFrom,
  outsOf,
  problemsOf,
  talkOf,
} from "./flow-rules.mjs";
import { Stage, wheelMoves } from "./flow-stage.mjs";
import { Card } from "./flow-view.mjs";
import { toolOf } from "./results.mjs";
import { SetupButtons } from "./setups.mjs";
import { api, set, state, toast } from "./store.mjs";
import {
  Icon,
  IconButton,
  TextField,
  customTip,
  html,
  isMoved,
  tip,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "./ui.mjs";

const HISTORY = 200;
const newId = () => Math.random().toString(36).slice(2, 9);
const keyOf = (edge) => edge && `${edge.from} ${edge.out} ${edge.to}`;
const modelName = (slug) => state.models.find((model) => model.slug === slug)?.name ?? slug.split("/").at(-1);
const world = { model: (slug) => state.models.some((model) => model.slug === slug), tool: toolOf };
const STEPS = "manyrein-steps"; // identifies steps on the clipboard

let opened = 0;
/** Opens a flow in the editor, or an empty one without an id. */
export const openFlow = (id) => set({ page: "flows", flowId: id ?? "new", flowKey: ++opened, taskId: null });

const EMPTY = {
  name: "My flow",
  about: "",
  nodes: [
    { id: "start", kind: "start", name: "Your request", x: 0, y: 0 },
    { id: "first", kind: "model", name: "Work", x: WIDTH + 76, y: 0 },
  ],
  edges: [{ from: "start", out: "done", to: "first" }],
};

/** Returns a name that no other step has: "Check", "Check 2", … */
function freeName(flow, name) {
  const taken = new Set(flow.nodes.map((node) => node.name.trim().toLowerCase()));
  for (let n = 1; ; n++)
    if (!taken.has(n === 1 ? name.toLowerCase() : `${name.toLowerCase()} ${n}`))
      return n === 1 ? name : `${name} ${n}`;
}

const overlaps = (a, b) =>
  a.x < b.x + WIDTH + 12 &&
  a.x + WIDTH + 12 > b.x &&
  a.y < b.y + heightOf(b) + 12 &&
  a.y + heightOf(a) + 12 > b.y;
/** Moves a step down until it does not overlap another one. */
function freePlace(flow, node) {
  const at = { ...node, x: snap(node.x), y: snap(node.y) };
  while (flow.nodes.some((other) => other.kind !== "note" && overlaps(at, other))) at.y += GRID * 2;
  return at;
}

// ---------------------------------------------------------------- editor

/**
 * Keeps a flow with its undo history. `change(edit, merge)`: quick changes in a row with the
 * same `merge` count as one.
 */
function useFlow(saved) {
  const [flow, setFlow] = useState(() => saved ?? EMPTY);
  const past = useRef([]);
  const future = useRef([]);
  const last = useRef({});
  const now = useRef(flow);
  const put = (next) => ((now.current = next), setFlow(next));
  const change = useCallback((edit, merge) => {
    const before = now.current;
    const next = typeof edit === "function" ? edit(before) : edit;
    if (next === before) return;
    const isSame = merge && last.current.merge === merge && Date.now() - last.current.at < 900;
    if (!isSame) past.current = [...past.current.slice(-HISTORY), before];
    last.current = { merge, at: Date.now() };
    future.current = [];
    put(next);
  }, []);
  const step = (from, to) => {
    if (!from.current.length) return;
    to.current = [...to.current, now.current];
    last.current = {};
    put({ ...from.current.at(-1), id: now.current.id }); // a save may have assigned the id in the meantime
    from.current = from.current.slice(0, -1);
  };
  return {
    flow,
    now,
    change,
    put,
    undo: () => step(past, future),
    redo: () => step(future, past),
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
  };
}

export function FlowEditor({ saved }) {
  const { flow, now, change, put, undo, redo, canUndo, canRedo } = useFlow(saved);
  const [chosen, setChosen] = useState(() => new Set());
  const [line, setLine] = useState();
  const [adding, setAdding] = useState();
  const [saving, setSaving] = useState("");
  const [isOwn, setOwn] = useState(Boolean(saved?.own));
  const root = useRef();
  const stage = useRef();
  const lasso = useRef();
  const map = useRef();
  const percent = useRef();
  const lineTools = useRef();
  const chosenNow = useRef(chosen);
  chosenNow.current = chosen;
  const glideNext = useRef(false);

  const problems = useMemo(() => problemsOf(flow, world), [flow, state.world]);
  const problemOf = (id) =>
    problems.find((problem) => problem.id === id && problem.stops) ??
    problems.find((problem) => problem.id === id);
  const attach = useMemo(() => (id, element) => stage.current?.attach(id, element), []);

  // ------------------------------------------------------------- saving
  // `done` is the last version saved on the server. `mine` is false for built-in and new
  // flows, which get an id of their own with the first save.
  const keeper = useRef({ done: flow, mine: isOwn, isOpen: true, busy: undefined, timer: 0 });
  /** Saves the current version. Repeats until the server has the latest one, with one request at a time. */
  const save = useCallback(() => {
    const kept = keeper.current;
    clearTimeout(kept.timer);
    const work = async () => {
      if (kept.done === now.current) return;
      try {
        while (kept.done !== now.current) {
          const sent = now.current;
          // Built-in flows never change. Editing one saves a copy that belongs to the user.
          const result = await api(
            "saveFlow",
            kept.mine
              ? sent
              : {
                  ...sent,
                  id: undefined,
                  name: sent.name === saved?.name ? `${saved.name}, my version` : sent.name,
                },
            { keepalive: true },
          );
          kept.done = sent;
          if (kept.mine) continue;
          // Only take the id and the name from the response, the user may have kept editing.
          const next = {
            ...now.current,
            id: result.id,
            ...(now.current.name === sent.name && { name: result.name }),
          };
          if (now.current === sent) kept.done = next;
          kept.mine = true;
          put(next);
          setOwn(true);
          if (kept.isOpen) state.flowId = result.id;
          if (saved) toast(`This is your own copy now. "${saved.name}" stays as it was.`);
        }
        setSaving("Saved");
      } catch (error) {
        setSaving("Not saved");
        toast(error.message, "bad");
      }
    };
    return (kept.busy ??= work().finally(() => (kept.busy = undefined)));
  }, []);
  useEffect(() => {
    if (keeper.current.done === flow) return;
    setSaving("Saving…");
    keeper.current.timer = setTimeout(save, 700);
    return () => clearTimeout(keeper.current.timer);
  }, [flow]);
  useEffect(() => {
    // Save pending changes when the user leaves the editor or closes the window.
    const leave = () => void (keeper.current.done !== now.current && save());
    addEventListener("pagehide", leave);
    return () => {
      keeper.current.isOpen = false;
      removeEventListener("pagehide", leave);
      leave();
    };
  }, []);

  // -------------------------------------------------------------- stage
  useLayoutEffect(() => {
    const now = new Stage(root.current, {
      onDraw() {
        if (map.current) now.map(map.current);
        if (percent.current) percent.current.textContent = `${Math.round(now.view.k * 100)}%`;
        const middle = now.chosenLine && now.middle(now.chosenLine);
        if (lineTools.current && middle) {
          const { x, y } = now.toScreen(middle);
          lineTools.current.style.transform = `translate(${x}px, ${y}px)`;
        }
      },
    });
    stage.current = now;
    for (const element of root.current.querySelectorAll("[data-node]"))
      now.attach(element.dataset.node, element);
    now.setFlow(flow);
    const stop = wheelMoves(root.current, now);
    root.current.focus({ preventScroll: true });
    return () => (stop(), now.close());
  }, []);
  useLayoutEffect(() => {
    stage.current.setFlow(flow, { glide: glideNext.current });
    glideNext.current = false;
  }, [flow]);
  useLayoutEffect(() => {
    stage.current.chosenLine = flow.edges.find((edge) => keyOf(edge) === line);
    stage.current.draw();
  }, [flow, line]);

  // ------------------------------------------------------------ changing
  const choose = (ids) => (setChosen(new Set(ids)), setLine(undefined));
  /** `renamed` is { from, to } of an answer that was renamed, so that its edge is kept. */
  const patch = (id, values, merge = Object.keys(values).join(), renamed) =>
    change((before) => {
      const nodes = before.nodes.map((node) => (node.id === id ? clean({ ...node, ...values }) : node));
      const next = { ...before, nodes };
      const changed = nodes.find((node) => node.id === id);
      const old = before.nodes.find((node) => node.id === id);
      const outs = outsOf(changed);
      const edges = before.edges
        .map((edge) => (edge.from === id && edge.out === renamed?.from ? { ...edge, out: renamed.to } : edge))
        .filter((edge) => edge.from !== id || outs.includes(edge.out));
      // Texts refer to other steps by name, so a rename has to update them too.
      if (values.name === undefined || !old.name.trim() || !values.name.trim()) return { ...next, edges };
      const place = new RegExp(
        `\\{\\{\\s*${old.name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\}\\}`,
        "gi",
      );
      const rename = (value) =>
        typeof value === "string" ? value.replace(place, () => `{{${values.name.trim()}}}`) : value;
      return {
        ...next,
        edges,
        nodes: nodes.map((node) => ({
          ...node,
          ...(node.prompt && { prompt: rename(node.prompt) }),
          ...(node.args && {
            args: Object.fromEntries(Object.entries(node.args).map(([key, value]) => [key, rename(value)])),
          }),
        })),
      };
    }, `${id} ${merge}`);
  /** Whether `more` steps still fit. A flow above the limit could not be saved any more. */
  const hasRoom = (more) =>
    now.current.nodes.length + more <= LIMITS.nodes ||
    void toast(`A flow can have at most ${LIMITS.nodes} steps.`, "warn");
  const connect = (from, out, to) => {
    const goal = now.current.nodes.find((node) => node.id === to);
    if (!goal || ["start", "note"].includes(goal.kind))
      return toast(
        goal?.kind === "note"
          ? "Notes do nothing, so nothing can lead to them."
          : "Nothing can lead back to your request. Connect to the step after it.",
        "warn",
      );
    const edge = { from, out, to };
    if (now.current.edges.some((other) => keyOf(other) === keyOf(edge))) return setLine(keyOf(edge));
    const isLoop = closesLoop({ ...now.current, edges: [...now.current.edges, edge] }, edge);
    change((before) => ({ ...before, edges: [...before.edges, isLoop ? { ...edge, max: 3 } : edge] }));
    if (isLoop) (setChosen(new Set()), setLine(keyOf(edge)));
  };
  const add = (kind, { from, out, at, tool, split } = {}) => {
    const { x, y } = at ?? stage.current.toFlow(center());
    if (!hasRoom(1)) return;
    const id = newId();
    const source = now.current.nodes.find((node) => node.id === from);
    const port = source && outPort(source, out);
    const node = freePlace(now.current, {
      id,
      kind,
      name: freeName(now.current, tool ? toolOf(tool).name : KINDS[kind].name),
      ...(tool && { tool }),
      x: at || !port ? x - (port ? 0 : WIDTH / 2) : port.x + 76,
      y: at || !port ? y - 31 : port.y - 31,
    });
    change((before) => {
      let { edges } = before;
      if (split && outsOf(node).length)
        edges = edges.flatMap((edge) =>
          keyOf(edge) === split
            ? [
                { ...edge, to: id },
                { from: id, out: outsOf(node)[0], to: edge.to },
              ]
            : [edge],
        );
      else if (from && kind !== "note") edges = [...edges, { from, out, to: id }];
      return { ...before, nodes: [...before.nodes, node], edges };
    });
    choose([id]);
    setAdding();
    requestAnimationFrame(() => stage.current.reveal(node));
  };
  const remove = () => {
    if (line)
      return (
        change((before) => ({ ...before, edges: before.edges.filter((edge) => keyOf(edge) !== line) })),
        setLine()
      );
    const gone = new Set(
      [...chosenNow.current].filter(
        (id) => now.current.nodes.find((node) => node.id === id)?.kind !== "start",
      ),
    );
    if (!gone.size) return;
    change((before) => {
      const kept = before.edges.filter((edge) => !gone.has(edge.from) && !gone.has(edge.to));
      // Removing a single step from a chain connects its neighbours.
      const [only] = gone.size === 1 ? gone : [];
      const [ins, outs] = [
        before.edges.filter((edge) => edge.to === only && !edge.max),
        before.edges.filter((edge) => edge.from === only && !edge.max),
      ];
      const healed =
        only &&
        ins.length === 1 &&
        outs.length === 1 &&
        ins[0].from !== outs[0].to &&
        !kept.some((edge) => edge.from === ins[0].from && edge.out === ins[0].out && edge.to === outs[0].to)
          ? [{ ...ins[0], to: outs[0].to }]
          : [];
      return {
        ...before,
        nodes: before.nodes.filter((node) => !gone.has(node.id)),
        edges: [...kept, ...healed],
      };
    });
    choose([]);
  };
  /** Inserts copies of steps, with the edges between them. */
  const paste = ({ nodes, edges }, by = GRID * 3) => {
    if (!hasRoom(nodes.length)) return;
    const ids = new Map(nodes.map((node) => [node.id, newId()]));
    change((before) => {
      let next = before;
      for (const node of nodes.filter(({ kind }) => kind !== "start" && KINDS[kind]))
        next = {
          ...next,
          nodes: [
            ...next.nodes,
            {
              ...node,
              id: ids.get(node.id),
              name: freeName(next, node.name.replace(/ \d+$/, "")),
              x: node.x + by,
              y: node.y + by,
            },
          ],
        };
      return {
        ...next,
        edges: [
          ...next.edges,
          ...edges
            .filter((edge) => ids.has(edge.from) && ids.has(edge.to))
            .map((edge) => ({ ...edge, from: ids.get(edge.from), to: ids.get(edge.to) })),
        ],
      };
    });
    choose(ids.values());
  };
  const picked = () => ({
    nodes: now.current.nodes.filter((node) => chosenNow.current.has(node.id) && node.kind !== "start"),
    edges: now.current.edges.filter(
      (edge) => chosenNow.current.has(edge.from) && chosenNow.current.has(edge.to),
    ),
  });
  const arrange = () => {
    glideNext.current = true;
    change((before) => tidy(before));
    setTimeout(() => stage.current?.fit(), 60);
  };
  const center = () => {
    const box = root.current.getBoundingClientRect();
    return { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
  };

  // ------------------------------------------------------------- pointer
  const onPointerDown = (event) => {
    if (event.target.closest(".flow-over, .quick-add")) return;
    if (adding) setAdding();
    if (event.button === 2) return;
    root.current.focus({ preventScroll: true });
    const now_ = stage.current;
    const card = event.target.closest("[data-node]");
    const port = event.target.closest(".port.out");
    const start = { x: event.clientX, y: event.clientY };
    const id = card?.dataset.node;
    const isPan = event.button === 1 || (!card && !event.shiftKey);
    let moved = false;
    let onMove = () => {};
    let onUp = () => {};
    let latest = event;

    if (port) {
      const { out } = port.dataset;
      let goal;
      onMove = (at) => {
        const under = document.elementFromPoint(at.clientX, at.clientY)?.closest?.("[data-node]");
        if (under !== goal) (goal?.classList.remove("goal"), under?.classList.add("goal"), (goal = under));
        now_.loose = { from: id, out, ...now_.toFlow(at) };
        now_.draw();
      };
      onUp = (at) => {
        goal?.classList.remove("goal");
        now_.loose = undefined;
        now_.draw();
        if (!moved) return setAdding({ ...place(at), from: id, out });
        if (goal) return connect(id, out, goal.dataset.node);
        setAdding({ ...place(at), from: id, out, at: now_.toFlow(at) });
      };
    } else if (card && !isPan) {
      const many = event.shiftKey || event.metaKey || event.ctrlKey;
      const before = chosenNow.current;
      const ids = before.has(id) ? before : many ? new Set([...before, id]) : new Set([id]);
      if (ids !== before) choose(ids);
      else if (line) setLine();
      const from = new Map([...ids].map((one) => [one, now_.places.get(one)]));
      const own = now_.flow.nodes.find((node) => node.id === id);
      const others = now_.flow.nodes.filter((node) => !ids.has(node.id));
      let isUp = false;
      onMove = (at) => {
        if (!isUp) now_.lift(ids, (isUp = true));
        const { k } = now_.view;
        const { x, y } = from.get(id);
        const wish = { x: x + (at.clientX - start.x) / k, y: y + (at.clientY - start.y) / k };
        const { place: to, guides } = align(own, wish, others, 7 / k, at.altKey);
        now_.guides = guides;
        now_.move(
          new Map([...from].map(([one, was]) => [one, { x: was.x + to.x - x, y: was.y + to.y - y }])),
        );
      };
      onUp = () => {
        now_.guides = [];
        now_.lift(ids, false);
        now_.draw();
        if (!moved)
          return before.has(id) && many
            ? choose([...before].filter((other) => other !== id))
            : before.has(id) && before.size > 1 && choose([id]);
        const places = new Map([...ids].map((one) => [one, now_.places.get(one)]));
        change((flowNow) => ({
          ...flowNow,
          nodes: flowNow.nodes.map((node) =>
            places.has(node.id) ? { ...node, ...places.get(node.id) } : node,
          ),
        }));
      };
    } else if (isPan) {
      const hit = event.button === 0 && now_.lineAt(now_.toFlow(event));
      let speed = { x: 0, y: 0 };
      let last = { ...start, at: event.timeStamp };
      root.current.classList.add("panning");
      onMove = (at) => {
        const [dx, dy, dt] = [at.clientX - last.x, at.clientY - last.y, Math.max(1, at.timeStamp - last.at)];
        now_.pan(dx, dy);
        speed = { x: speed.x * 0.6 + (dx / dt) * 16 * 0.4, y: speed.y * 0.6 + (dy / dt) * 16 * 0.4 };
        last = { x: at.clientX, y: at.clientY, at: at.timeStamp };
      };
      onUp = (at) => {
        root.current.classList.remove("panning");
        if (moved) return at.timeStamp - last.at < 60 && now_.fling(speed.x, speed.y);
        setChosen(new Set());
        setLine(hit ? keyOf(hit) : undefined);
      };
    } else {
      const from = now_.toFlow(event);
      const before = new Set(chosenNow.current);
      onMove = (at) => {
        const to = now_.toFlow(at);
        const [left, top, right, bottom] = [
          Math.min(from.x, to.x),
          Math.min(from.y, to.y),
          Math.max(from.x, to.x),
          Math.max(from.y, to.y),
        ];
        const a = now_.toScreen({ x: left, y: top });
        Object.assign(lasso.current.style, {
          display: "block",
          left: `${a.x}px`,
          top: `${a.y}px`,
          width: `${(right - left) * now_.view.k}px`,
          height: `${(bottom - top) * now_.view.k}px`,
        });
        const inside = now_.flow.nodes
          .filter(
            (node) =>
              node.x < right && node.x + WIDTH > left && node.y < bottom && node.y + heightOf(node) > top,
          )
          .map((node) => node.id);
        const next = new Set([...before, ...inside]);
        if (next.size !== chosenNow.current.size || [...next].some((one) => !chosenNow.current.has(one)))
          choose(next);
      };
      onUp = () => (lasso.current.style.display = "none");
    }

    // Scroll the view when the pointer is near an edge.
    let edge = 0;
    const follow = () => {
      edge = 0;
      const box = root.current.getBoundingClientRect();
      const push = (at, low, high) =>
        at < low + 34
          ? Math.min(14, (low + 34 - at) / 2.4)
          : at > high - 34
            ? -Math.min(14, (at - high + 34) / 2.4)
            : 0;
      const [dx, dy] = [push(latest.clientX, box.left, box.right), push(latest.clientY, box.top, box.bottom)];
      if (!dx && !dy) return;
      start.x += dx;
      start.y += dy;
      now_.pan(dx, dy);
      onMove(latest);
      edge = requestAnimationFrame(follow);
    };
    const move = (at) => {
      if (at.pointerId !== event.pointerId) return;
      if (!moved && Math.hypot(at.clientX - start.x, at.clientY - start.y) < 4) return;
      moved = true;
      latest = at;
      onMove(at);
      if (!isPan) edge ||= requestAnimationFrame(follow);
    };
    const end = (at) => {
      if (at.pointerId !== event.pointerId) return;
      cancelAnimationFrame(edge);
      for (const [name, listener] of [
        ["pointermove", move],
        ["pointerup", end],
        ["pointercancel", end],
      ])
        removeEventListener(name, listener);
      onUp(at);
    };
    for (const [name, listener] of [
      ["pointermove", move],
      ["pointerup", end],
      ["pointercancel", end],
    ])
      addEventListener(name, listener);
    event.preventDefault();
  };
  /** Position of a small menu next to the pointer, kept within the editor. */
  const place = ({ clientX, clientY }) => {
    const box = root.current.getBoundingClientRect();
    return {
      left: Math.min(Math.max(12, clientX - box.left + 10), box.width - 332),
      top: Math.min(Math.max(12, clientY - box.top - 30), Math.max(12, box.height - 420)),
    };
  };
  const hovering = useRef(0);
  const onPointerMove = (event) => {
    if (event.buttons || hovering.current) return;
    hovering.current = requestAnimationFrame(() => {
      hovering.current = 0;
      if (!stage.current) return;
      const isFree =
        event.target === root.current ||
        event.target.tagName === "CANVAS" ||
        event.target.classList.contains("flow-world");
      const hover = isFree ? stage.current.lineAt(stage.current.toFlow(event)) : undefined;
      if (hover === stage.current.hoverLine) return;
      stage.current.hoverLine = hover;
      root.current.classList.toggle("on-line", Boolean(hover));
      stage.current.draw();
    });
  };
  const onDoubleClick = (event) => {
    if (event.target.closest(".flow-over, .quick-add")) return;
    if (event.target.closest("[data-node]")) return document.querySelector(".flow-side input")?.select();
    setAdding({ ...place(event), at: stage.current.toFlow(event) });
  };

  // ------------------------------------------------------------ keyboard
  const onKeyDown = (event) => {
    if (event.target.closest("input, textarea, select") || event.defaultPrevented) return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    const focused = event.target.closest?.("[data-node]")?.dataset.node;
    const arrow = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[key];
    const act = {
      backspace: remove,
      delete: remove,
      escape: () => (adding ? setAdding() : choose([])),
      enter: () =>
        focused
          ? (choose([focused]),
            requestAnimationFrame(() => document.querySelector(".flow-side input")?.select()))
          : false, // Enter on a button presses the button
      n: () => !mod && setAdding(place(center())),
      z: () => mod && (event.shiftKey ? redo() : undo()),
      y: () => mod && redo(),
      a: () => mod && choose(now.current.nodes.map((node) => node.id)),
      d: () => mod && chosen.size && paste(picked()),
      0: () => mod && stage.current.zoom(1 / stage.current.view.k, undefined, { glide: true }),
      1: () => !mod && stage.current.fit(),
      "+": () => stage.current.zoom(1.25, undefined, { glide: true }),
      "=": () => stage.current.zoom(1.25, undefined, { glide: true }),
      "-": () => stage.current.zoom(0.8, undefined, { glide: true }),
    }[key];
    if (arrow && chosen.size) {
      const by = event.shiftKey ? GRID * 4 : GRID;
      change(
        (before) => ({
          ...before,
          nodes: before.nodes.map((node) =>
            chosen.has(node.id) ? { ...node, x: node.x + arrow[0] * by, y: node.y + arrow[1] * by } : node,
          ),
        }),
        "arrows",
      );
    } else if (arrow) stage.current.pan(-arrow[0] * 60, -arrow[1] * 60);
    else if (!act || act() === false) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const onCopy = (event) => {
    if (event.target.closest("input, textarea") || !chosen.size) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", JSON.stringify({ manyrein: STEPS, ...picked() }));
    if (event.type === "cut") remove();
  };
  const onPaste = (event) => {
    if (event.target.closest("input, textarea")) return;
    try {
      const given = JSON.parse(event.clipboardData.getData("text/plain"));
      if (given?.manyrein === STEPS && Array.isArray(given.nodes))
        paste({ nodes: given.nodes, edges: given.edges ?? [] });
    } catch {
      // Something other than steps is on the clipboard, which is fine.
    }
  };

  const use = async () => {
    const stops = problems.find((problem) => problem.stops);
    if (stops)
      return (
        toast(stops.text, "warn"),
        stops.id &&
          (choose([stops.id]), stage.current.reveal(flow.nodes.find((node) => node.id === stops.id)))
      );
    const kept = keeper.current;
    if (!kept.mine && !saved) kept.done = undefined; // an unchanged new flow is not on the server yet, so force a save
    await save();
    if (kept.done !== now.current) return; // the save failed and already showed why
    const { id } = kept.mine ? now.current : saved;
    // The basic flows also exist as modes, which do a little more than their graph can show.
    // Prefer the mode.
    set({
      page: "task",
      taskId: null,
      draft: { mode: state.modes.some((mode) => mode.id === id) ? id : `flow:${id}` },
    });
  };
  const only = chosen.size === 1 && flow.nodes.find((node) => chosen.has(node.id));
  const edge = line && flow.edges.find((entry) => keyOf(entry) === line);
  return html`
    <div class="flow-page">
      <header class="topbar">
        <button
          type="button"
          class="button"
          onClick=${() => set({ flowId: undefined })}
          ...${tip("allFlows")}
        ><${Icon} name="back" />Flows</button>
        <input
          class="title-field"
          aria-label="Name of the flow"
          value=${flow.name}
          onInput=${(event) => change((before) => ({ ...before, name: event.target.value }), "name")}
          ...${tip("flowName")}
        />
        <span class="chip" ...${tip(isOwn ? "flowSaved" : "flowBuiltIn")}>
          ${saving || (isOwn ? "Your own" : saved ? "Comes with the app" : "New")}
        </span>
        <span class="push row">
          <${IconButton} icon="undo" tipKey="undoEdit" disabled=${!canUndo} onClick=${undo} />
          <${IconButton} icon="redo" tipKey="redoEdit" disabled=${!canRedo} onClick=${redo} />
          <${SetupButtons} options=${{ mode: `flow:${flow.id ?? "new"}` }} flow=${flow} />
          <button type="button" class="button primary" onClick=${use} ...${tip("useFlow")}>
            <${Icon} name="play" />
            Use it
          </button>
        </span>
      </header>
      <div class="flow-body">
        <div
          class="flow editable"
          ref=${root}
          tabindex="0"
          role="application"
          aria-label="Flow editor. Tab moves through the steps, N adds one, arrows move what is chosen."
          onPointerDown=${onPointerDown}
          onPointerMove=${onPointerMove}
          onDblClick=${onDoubleClick}
          onKeyDown=${onKeyDown}
          onCopy=${onCopy}
          onCut=${onCopy}
          onPaste=${onPaste}
        >
          <canvas></canvas>
          <div class="flow-world">
            ${flow.nodes.map((node) => html`
              <${Card}
                key=${node.id}
                node=${node}
                editable
                chosen=${chosen.has(node.id)}
                problem=${problemOf(node.id)}
                attach=${attach}
              />
            `)}
          </div>
          <div class="flow-lasso" ref=${lasso}></div>
          ${edge && html`
            <div class="flow-line-tools flow-over" ref=${lineTools}>
              <${LineTools}
                edge=${edge}
                isLoop=${closesLoop(flow, edge)}
                change=${(max) => change((before) => ({ ...before, edges: before.edges.map((other) => (keyOf(other) === line ? { from: other.from, out: other.out, to: other.to, ...(max && { max }) } : other)) }))}
                insert=${(event) => setAdding({ ...place(event), split: line, at: stage.current.middle(edge) })}
                remove=${remove}
              />
            </div>
          `}
          ${adding && html`
            <${QuickAdd}
              isBetween=${Boolean(adding.split)}
              style=${{ left: `${adding.left}px`, top: `${adding.top}px` }}
              onPick=${(kind, tool) => add(kind, { ...adding, tool })}
              close=${() => (setAdding(), root.current.focus())}
            />
          `}
          <div class="flow-bar flow-over">
            <button
              type="button"
              class="button primary"
              onClick=${(event) => setAdding(adding ? undefined : { ...place({ clientX: event.currentTarget.getBoundingClientRect().left, clientY: event.currentTarget.getBoundingClientRect().top - 380 }), from: only && outsOf(only)[0] ? only.id : undefined, out: only && outsOf(only)[0] })}
              ...${tip("addStep")}
            ><${Icon} name="plus" />Add step</button>
            <${IconButton} icon="tidy" tipKey="tidyFlow" onClick=${arrange} />
            <${IconButton} icon="fit" tipKey="fitFlow" onClick=${() => stage.current.fit()} />
            <${IconButton}
              icon="minus"
              tipKey="zoomOut"
              onClick=${() => stage.current.zoom(0.8, undefined, { glide: true })}
            />
            <button
              type="button"
              class="quiet num"
              ref=${percent}
              onClick=${() => stage.current.zoom(1 / stage.current.view.k, undefined, { glide: true })}
              ...${tip("zoomReset")}
            >100%</button>
            <${IconButton}
              icon="plus"
              tipKey="zoomIn"
              onClick=${() => stage.current.zoom(1.25, undefined, { glide: true })}
            />
          </div>
          <${SmallMap} stage=${stage} canvas=${map} />
        </div>
        <aside class="flow-side" aria-label="Details of the step">
          ${only ? html`
            <${Inspector}
              key=${only.id}
              node=${only}
              flow=${flow}
              patch=${(values, merge, renamed) => patch(only.id, values, merge, renamed)}
              connect=${(out, to) => connect(only.id, out, to)}
              cut=${(edge) => change((before) => ({ ...before, edges: before.edges.filter((other) => other !== edge) }))}
              remove=${remove}
              copy=${() => paste(picked())}
              problems=${problems.filter((problem) => problem.id === only.id)}
            />
          ` : chosen.size > 1 ? html`<${ManyChosen} count=${chosen.size} remove=${remove} copy=${() => paste(picked())} />` : html`
            <${Overview}
              flow=${flow}
              change=${change}
              problems=${problems}
              show=${(id) => (choose([id]), stage.current.reveal(flow.nodes.find((node) => node.id === id)))}
            />
          `}
        </aside>
      </div>
    </div>
  `;
}

const clean = (node) =>
  Object.fromEntries(
    Object.entries(node).filter(([key, value]) => value !== undefined && (key === "name" || value !== "")),
  );

/** Aligns a step with others nearby, or else with the grid. -> { place, guides } */
function align(own, wish, others, near, isFree) {
  if (isFree) return { place: wish, guides: [] };
  const place = { x: snap(wish.x), y: snap(wish.y) };
  const guides = [];
  const closest = (key) =>
    others
      .map((other) => [Math.abs(other[key] - wish[key]), other])
      .filter(([distance]) => distance < near)
      .sort(
        (a, b) =>
          a[0] - b[0] ||
          Math.hypot(a[1].x - wish.x, a[1].y - wish.y) - Math.hypot(b[1].x - wish.x, b[1].y - wish.y),
      )[0]?.[1];
  const [left, top] = [closest("x"), closest("y")];
  if (left) place.x = left.x;
  if (top) place.y = top.y;
  if (left)
    guides.push([
      { x: left.x, y: Math.min(left.y, place.y) - 16 },
      { x: left.x, y: Math.max(left.y + heightOf(left), place.y + heightOf(own)) + 16 },
    ]);
  if (top)
    guides.push([
      { x: Math.min(top.x, place.x) - 16, y: top.y + 31 },
      { x: Math.max(top.x, place.x) + WIDTH + 16, y: top.y + 31 },
    ]);
  return { place, guides };
}

function SmallMap({ stage, canvas }) {
  const go = (event) => {
    if (event.type === "pointermove" && !event.buttons) return;
    const box = event.currentTarget.getBoundingClientRect();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    stage.current.goTo({ x: event.clientX - box.left, y: event.clientY - box.top });
  };
  return html`
    <canvas
      class="flow-map flow-over"
      ref=${canvas}
      onPointerDown=${go}
      onPointerMove=${go}
      aria-hidden="true"
      ...${tip("smallMap")}
    ></canvas>
  `;
}

const LineTools = ({ edge, isLoop, change, insert, remove }) => html`
  <div class="line-tools">
    ${isLoop || edge.max
      ? html`
        <span class="small" ...${tip("loopLimit")}>At most</span>
        <${IconButton}
          icon="minus"
          tipKey="loopLimit"
          disabled=${edge.max <= 1}
          onClick=${() => change(Math.max(1, (edge.max ?? 2) - 1))}
        />
        <b class="num">${edge.max ?? "∞"}</b>
        <${IconButton}
          icon="plus"
          tipKey="loopLimit"
          disabled=${edge.max >= LIMITS.rounds}
          onClick=${() => change(Math.min(LIMITS.rounds, (edge.max ?? 0) + 1))}
        />
        <span class="small muted">times</span>
      `
      : html`
        <button type="button" class="quiet" onClick=${() => change(3)} ...${tip("loopLimit")}>
          Set a limit
        </button>
      `}
    <${IconButton} icon="bolt" tipKey="insertStep" onClick=${insert} />
    <${IconButton} icon="trash" tipKey="removeLine" onClick=${remove} />
  </div>
`;

// ------------------------------------------------------------- quick add

/** `isBetween`: the step is inserted into an edge, so only steps with an output are offered. */
function QuickAdd({ style, onPick, close, isBetween }) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (text) => words.every((word) => text.toLowerCase().includes(word));
  const kinds = Object.entries(KINDS)
    .filter(
      ([id, kind]) =>
        id !== "start" && !(isBetween && !outsOf({ kind: id }).length) && fits(`${kind.name} ${kind.about}`),
    )
    .map(([id, kind]) => ({
      id,
      icon: kind.icon,
      name: kind.name,
      about: kind.about,
      pick: () => onPick(id),
    }));
  const tools = words.length
    ? state.packs
        .flatMap((pack) =>
          pack.tools
            .filter((tool) => !tool.talk && fits(`${tool.name} ${tool.about} ${pack.name}`))
            .map((tool) => ({
              id: tool.id,
              icon: pack.icon,
              name: tool.name,
              about: tool.about,
              pick: () => onPick("tool", tool.id),
            })),
        )
        .slice(0, 30)
    : [];
  const all = [...kinds, ...tools];
  const chosen = Math.min(at, all.length - 1);
  useEffect(
    () => list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" }),
    [chosen],
  );
  const onKeyDown = (event) => {
    event.stopPropagation();
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (move) setAt((chosen + move + all.length) % all.length);
    else if (event.key === "Enter") all[chosen]?.pick();
    else if (event.key === "Escape") close();
    else return;
    event.preventDefault();
  };
  return html`
    <div class="quick-add" style=${style} role="dialog" aria-label="Add a step" onKeyDown=${onKeyDown}>
      <input
        autofocus
        ref=${(element) => element && document.activeElement !== element && !query && element.focus({ preventScroll: true })}
        placeholder="Add a step, or search all tools"
        value=${query}
        aria-label="Search steps and tools"
        onInput=${(event) => (setQuery(event.target.value), setAt(0))}
      />
      <div class="quick-list" ref=${list} role="listbox">
        ${all.map((entry, n) => html`
          <button
            type="button"
            key=${entry.id}
            class="option"
            role="option"
            aria-selected=${n === chosen}
            onPointerMove=${(event) => isMoved(event) && setAt(n)}
            onClick=${entry.pick}
          >
            <${Icon} name=${entry.icon} />
            <b>${entry.name}</b>
            <span></span>
            <small>${entry.about}</small>
          </button>
        `)}
        ${!all.length && html`<p class="muted small" style=${{ padding: "10px" }}>Nothing is called like that.</p>`}
      </div>
    </div>
  `;
}

// ------------------------------------------------------------- inspector

function Overview({ flow, change, problems, show }) {
  const steps = flow.nodes.filter((node) => !["start", "note"].includes(node.kind)).length;
  return html`
    <h2>About this flow</h2>
    <label class="field" ...${tip("flowAbout")}>
      <span>What is it good for?</span>
      <textarea
        rows="3"
        value=${flow.about}
        onInput=${(event) => change((before) => ({ ...before, about: event.target.value }), "about")}
      ></textarea>
    </label>
    <p class="muted small">
      ${steps} ${steps === 1 ? "step" : "steps"}
      . Steps without a model of their own use the task's main model, so you can change it later in one place.
    </p>
    <section class="stack" style=${{ gap: "6px" }}>
      <h3 ...${tip("flowProblems")}>${problems.length ? "Worth a look" : "Ready to use"}</h3>
      ${problems.length ? problems.map((problem) => html`
        <button
          type="button"
          key=${problem.text}
          class=${`problem ${problem.stops ? "bad" : ""}`}
          disabled=${!problem.id}
          onClick=${() => show(problem.id)}
        >
          <${Icon} name="alert" size=${14} />
          <span>
            ${problem.id && html`<b>${flow.nodes.find((node) => node.id === problem.id)?.name}. </b>`}
            ${problem.text}
          </span>
        </button>
      `) : html`
        <p class="row"><span class="chip ok"><${Icon} name="check" size=${12} />No problems found</span></p>
      `}
    </section>
    <section class="stack hints">
      <h3>How to</h3>
      <ul>
        <li>
          Pull a line from the dot at a step's right edge to the next step, or let go in the open to add one.
        </li>
        <li>Double-click the background, or press <kbd>N</kbd>, to add a step anywhere.</li>
        <li>Hold <kbd>Shift</kbd> and drag to choose several steps.</li>
        <li>A line that leads back makes a loop. Click it to set how often.</li>
      </ul>
    </section>
  `;
}

const ManyChosen = ({ count, remove, copy }) => html`
  <h2>${count} steps</h2>
  <p class="muted">Drag one to move them all. Copy and paste works between flows, too.</p>
  <div class="row">
    <button type="button" class="button" onClick=${copy} ...${tip("copyStep")}>
      <${Icon} name="copies" />
      Duplicate
    </button>
    <button type="button" class="button danger" onClick=${remove} ...${tip("removeStep")}>
      <${Icon} name="trash" />
      Remove
    </button>
  </div>
`;

const LABELS = { model: "Model", helper: "Cheaper helper", partner: "Takes turns with", judge: "Judge" };

function ModelField({ name, node, patch }) {
  const pick = () =>
    set({
      picking: {
        title: `${node.name}: ${LABELS[name].toLowerCase()}`,
        current: node[name],
        optional: true,
        onPick: (slug) => patch({ [name]: slug }),
      },
    });
  return html`
    <div class="field" ...${tip(`flow_${name}`)}>
      <span>${LABELS[name]}</span>
      <button type="button" class="menu-button field" onClick=${pick}>
        <${Icon} name="layers" />
        <span class="clip" style=${{ flex: 1, textAlign: "left" }}>
          ${node[name] ? modelName(node[name]) : ({ model: "The task's main model", judge: "The task's main model" }[name] ?? "Nobody")}
        </span>
        <${Icon} name="down" size=${13} />
      </button>
    </div>
  `;
}

const Choices = ({ name, table, value, onPick, title }) => html`
  <fieldset class="choices-list" ...${tip(`flow_${name}`)}>
    <legend>${title}</legend>
    ${Object.entries(table).map(([id, [label, text]]) => html`
      <label key=${id} class="check">
        <input type="radio" name=${name} checked=${value === id} onChange=${() => onPick(id)} />
        <span>${label}<br /><span class="muted small">${text}</span></span>
      </label>
    `)}
  </fieldset>
`;

/** Text field for instructions, with buttons that insert placeholders. */
function PromptField({ node, flow, patch, label, placeholder, rows = 7 }) {
  const box = useRef();
  const [all, setAll] = useState(false);
  // Only steps that have run by then have a result. The closest ones come first, they are the
  // most likely choice.
  const earlier = flow.nodes.filter(
    (other) =>
      other.id !== node.id &&
      !["start", "note", "end"].includes(other.kind) &&
      after(flow, other.id).has(node.id),
  );
  const near = (other) => Math.hypot(other.x - node.x, other.y - node.y);
  const steps = earlier.toSorted((a, b) => near(a) - near(b)).map((other) => other.name);
  const names = [
    ...Object.keys(VARIABLES).filter((name) => name !== "item" || node.kind === "each"),
    ...(all ? steps : steps.slice(0, 6)),
  ];
  const insert = (name) => {
    const { selectionStart: from, selectionEnd: to, value } = box.current;
    const text = `{{${name}}}`;
    patch({ prompt: value.slice(0, from) + text + value.slice(to) });
    requestAnimationFrame(
      () => (box.current.focus(), box.current.setSelectionRange(from + text.length, from + text.length)),
    );
  };
  return html`
    <div class="field">
      <label class="field" ...${tip("flow_prompt")}>
        <span>${label}</span>
        <textarea
          ref=${box}
          rows=${rows}
          placeholder=${placeholder}
          value=${node.prompt ?? ""}
          onInput=${(event) => patch({ prompt: event.target.value })}
        ></textarea>
      </label>
      ${node.kind !== "note" && html`
        <div class="places">
          ${names.map((name) => html`
            <button
              type="button"
              key=${name}
              class="chip"
              onClick=${() => insert(name)}
              ...${customTip(`{{${name}}}`, VARIABLES[name] ?? `What "${name}" said.`)}
            >${name}</button>
          `)}
          ${!all && steps.length > 6 && html`
            <button type="button" class="quiet" onClick=${() => setAll(true)}>
              ${steps.length - 6} more
            </button>
          `}
        </div>
      `}
    </div>
  `;
}

const PROMPTS = {
  model: ["What should it do?", "Leave it empty to pass on the request as it is."],
  each: ["What should it do with each item?", "{{item}} stands for the item."],
  race: ["Anything to add to the request?", "The racers get the request by themselves."],
  decide: ["The question", "Did the tests pass?"],
  ask: ["What do you want to be asked?", "Shall it go on like this?"],
  end: ["A line for you at the end", "Leave it empty to just finish."],
  note: ["Your note", "Why this flow is built like this…"],
};
const SWITCHES = {
  clean: [
    "Start over from a clean folder",
    "Takes back what this request has changed so far, and forgets the conversation about it.",
  ],
  lock: ["Lock the files it writes", "Later steps can read them but not change them. Good for tests."],
  optional: ["Go on if it fails", "Adds a second way out for when this step fails."],
  expectFail: [
    "It should fail",
    'A failing command is then shown as expected, for example a test that proves a bug. The way out for it is still "failed".',
  ],
  retest: ["Attack fixed findings again", "Checks confirmed findings after a fix, instead of new ones."],
};

/** Shows where a step leads, and connects it without dragging an edge. */
function Ways({ node, flow, connect, cut }) {
  const nameOf = (id) => flow.nodes.find((other) => other.id === id)?.name;
  const goals = flow.nodes.filter((other) => !["start", "note"].includes(other.kind));
  return html`
    <div class="field" ...${tip("flow_ways")}>
      <span>Goes on with</span>
      ${outsOf(node).map((out) => {
        const edges = waysFrom(flow, node.id, out);
        return html`
          <div key=${out} class="row wrap">
            ${outsOf(node).length > 1 && html`<span class="muted small">${out}:</span>`}
            ${edges.map((edge) => html`
              <span key=${edge.to} class="chip with-cross">
                ${nameOf(edge.to)}
                <${IconButton} icon="close" tipKey="removeLine" onClick=${() => cut(edge)} />
              </span>
            `)}
            <select
              class="connect"
              aria-label=${`Connect "${out}" to`}
              value=""
              onChange=${(event) => (connect(out, event.target.value), (event.target.value = ""))}
            >
              <option value="">Connect to…</option>
              ${goals.filter((goal) => !edges.some((edge) => edge.to === goal.id)).map((goal) => html`<option key=${goal.id} value=${goal.id}>${goal.name}</option>`)}
            </select>
          </div>
        `;
      })}
    </div>
  `;
}

function Inspector({ node, flow, patch, connect, cut, remove, copy, problems }) {
  const kind = KINDS[node.kind];
  const has = (name) => kind.fields.includes(name);
  const tool = node.kind === "tool" ? toolOf(node.tool) : undefined;
  const switches = Object.keys(SWITCHES).filter(
    (name) => has(name) && !(name === "clean" && talkOf(node) !== "main"),
  );
  return html`
    <div class="row">
      <span class="ficon"><${Icon} name=${tool?.pack.icon ?? kind.icon} /></span>
      <div><h2>${kind.name}</h2><p class="muted small">${kind.about}</p></div>
    </div>
    ${problems.map((problem) => html`
      <p key=${problem.text} class=${`problem ${problem.stops ? "bad" : ""}`}>
        <${Icon} name="alert" size=${14} />
        <span>${problem.text}</span>
      </p>
    `)}
    ${node.kind !== "start" && node.kind !== "note" && html`
      <label class="field" ...${tip("stepName")}>
        <span>Name</span>
        <${TextField} maxlength="60" value=${node.name} onSave=${(name) => (name ? patch({ name }) : false)} />
      </label>
    `}
    ${node.kind === "start" && html`
      <p>Everything starts with what you write in the task. {{request}} stands for it in later steps.</p>
    `}
    ${has("tool") && html`<${ToolField} node=${node} patch=${patch} />`}
    ${tool && html`
      <${Arguments}
        key=${tool.id}
        tool=${tool}
        args=${node.args}
        places
        onChange=${(args) => patch({ args })}
      />
    `}
    ${has("model") && html`<${ModelField} name="model" node=${node} patch=${patch} />`}
    ${has("models") && html`<${RacersField} node=${node} patch=${patch} />`}
    ${has("over") && html`
      <${Choices}
        name="over"
        title="For each what?"
        table=${OVER}
        value=${node.over ?? "list"}
        onPick=${(over) => patch({ over })}
      />
    `}
    ${has("lines") && node.over === "lines" && html`
      <label class="field" ...${tip("flow_lines")}>
        <span>The items, one per line</span>
        <textarea
          rows="4"
          value=${node.lines ?? ""}
          onInput=${(event) => patch({ lines: event.target.value })}
        ></textarea>
      </label>
    `}
    ${has("prompt") && html`
      <${PromptField}
        node=${node}
        flow=${flow}
        patch=${patch}
        label=${PROMPTS[node.kind][0]}
        placeholder=${PROMPTS[node.kind][1]}
        rows=${["ask", "end", "decide"].includes(node.kind) ? 4 : 8}
      />
    `}
    ${has("command") && html`
      <label class="field" ...${tip("flow_command")}>
        <span>Command</span>
        <input
          class="mono"
          placeholder="The task's check command"
          value=${node.command ?? ""}
          onInput=${(event) => patch({ command: event.target.value })}
        />
      </label>
    `}
    ${has("answers") && html`<${AnswersField} node=${node} patch=${patch} />`}
    ${has("talk") && html`
      <${Choices}
        name="talk"
        title="Conversation"
        table=${TALK}
        value=${talkOf(node)}
        onPick=${(talk) => patch({ talk })}
      />
    `}
    ${has("files") && html`
      <${Choices}
        name="files"
        title="The project's files"
        table=${FILES}
        value=${filesOf(node)}
        onPick=${(files) => patch({ files })}
      />
    `}
    ${has("pick") && html`
      <${Choices}
        name="pick"
        title="Who wins?"
        table=${PICKS}
        value=${node.pick ?? "judge"}
        onPick=${(pick) => patch({ pick })}
      />
    `}
    ${has("judge") && node.pick !== "first" && html`<${ModelField} name="judge" node=${node} patch=${patch} />`}
    ${has("together") && html`
      <label class="field" ...${tip("flow_together")}>
        <span>At the same time</span>
        <input
          class="num-field"
          type="number"
          min="1"
          max=${LIMITS.side}
          placeholder=${filesOf(node) === "change" ? 1 : 4}
          value=${node.together ?? ""}
          onInput=${(event) => patch({ together: event.target.value ? Number(event.target.value) : undefined })}
        />
      </label>
    `}
    ${has("effort") && html`
      <label class="field" ...${tip("effort")}>
        <span>Thinking</span>
        <select
          value=${node.effort ?? ""}
          onChange=${(event) => patch({ effort: event.target.value || undefined })}
        >
          <option value="">As the task is set</option>
          <option value="low">Quick</option>
          <option value="medium">Balanced</option>
          <option value="high">Deep</option>
          <option value="max">Maximum</option>
        </select>
      </label>
    `}
    ${(has("helper") || has("partner")) && html`
      <details class="step">
        <summary ...${tip("flow_team")}><${Icon} name="swap" />Work with a second model</summary>
        <div class="step-body">
          <${ModelField} name="helper" node=${node} patch=${patch} />
          <${ModelField} name="partner" node=${node} patch=${patch} />
        </div>
      </details>
    `}
    ${switches.map((name) => html`
      <label key=${name} class="check" ...${customTip(...SWITCHES[name])}>
        <input
          type="checkbox"
          checked=${Boolean(node[name])}
          onChange=${(event) => patch({ [name]: event.target.checked || undefined })}
        />
        <span>${SWITCHES[name][0]}<br /><span class="muted small">${SWITCHES[name][1]}</span></span>
      </label>
    `)}
    ${outsOf(node).length > 0 && html`<${Ways} node=${node} flow=${flow} connect=${connect} cut=${cut} />`}
    ${node.kind !== "start" && html`
      <div class="row">
        <button type="button" class="button" onClick=${copy} ...${tip("copyStep")}>
          <${Icon} name="copies" />
          Duplicate
        </button>
        <button type="button" class="button danger push" onClick=${remove} ...${tip("removeStep")}>
          <${Icon} name="trash" />
          Remove
        </button>
      </div>
    `}
  `;
}

function ToolField({ node, patch }) {
  // A default name or the name of the previous tool is replaced along with the tool. A custom
  // name stays.
  const isGiven = [KINDS.tool.name, toolOf(node.tool)?.name].includes(node.name.replace(/ \d+$/, ""));
  return html`
    <label class="field" ...${tip("flow_tool")}>
      <span>Tool</span>
      <select
        value=${node.tool ?? ""}
        onChange=${(event) => patch({ tool: event.target.value || undefined, args: undefined, ...(isGiven && { name: toolOf(event.target.value)?.name ?? node.name }) })}
      >
        <option value="">Choose…</option>
        ${state.packs.map((pack) => html`
          <optgroup key=${pack.id} label=${pack.name}>
            ${pack.tools.filter((tool) => !tool.talk).map((tool) => html`<option key=${tool.id} value=${tool.id}>${tool.name}</option>`)}
          </optgroup>
        `)}
      </select>
      ${toolOf(node.tool) && html`<span class="muted small">${toolOf(node.tool).about}</span>`}
    </label>
  `;
}

function RacersField({ node, patch }) {
  const models = node.models ?? [];
  const pick = (n) =>
    set({
      picking: {
        title: `Racer ${n + 1}`,
        current: models[n],
        onPick: (slug) => patch({ models: n < models.length ? models.with(n, slug) : [...models, slug] }),
      },
    });
  return html`
    <div class="field" ...${tip("flow_models")}>
      <span>Racers</span>
      ${models.map((slug, n) => html`
        <div key=${n} class="row">
          <button type="button" class="menu-button field" style=${{ flex: 1 }} onClick=${() => pick(n)}>
            <${Icon} name="flag" />
            <span class="clip" style=${{ flex: 1, textAlign: "left" }}>${modelName(slug)}</span>
          </button>
          <${IconButton}
            icon="close"
            tipKey="removeRacer"
            onClick=${() => patch({ models: models.filter((_, i) => i !== n) })}
          />
        </div>
      `)}
      ${models.length < 5 && html`
        <button type="button" class="button" onClick=${() => pick(models.length)}>
          <${Icon} name="plus" />
          Add a racer
        </button>
      `}
    </div>
  `;
}

/**
 * Each answer has its own edge, so renaming an answer has to update the edge. That is why a
 * new text is only applied once it is complete.
 */
function AnswersField({ node, patch }) {
  const answers = answersOf(node);
  const free = () => {
    for (let n = answers.length + 1; ; n++) if (!answers.includes(`answer ${n}`)) return `answer ${n}`;
  };
  const rename = (n, text) => {
    if (text === answers[n]) return;
    if (text && !answers.includes(text))
      return patch({ answers: answers.with(n, text) }, "answers", { from: answers[n], to: text });
    toast(
      text
        ? "There is this answer already. Each needs its own words."
        : "An answer cannot be empty. Remove it with the cross.",
      "warn",
    );
    return false;
  };
  return html`
    <div class="field" ...${tip("flow_answers")}>
      <span>Answers, each with its own way out</span>
      ${answers.map((answer, n) => html`
        <div key=${answer} class="row">
          <${TextField}
            maxlength="60"
            value=${answer}
            aria-label=${`Answer ${n + 1}`}
            onSave=${(text) => rename(n, text)}
          />
          ${answers.length > 1 && html`
            <${IconButton}
              icon="close"
              tipKey="removeAnswer"
              onClick=${() => patch({ answers: answers.filter((_, i) => i !== n) }, "answers")}
            />
          `}
        </div>
      `)}
      ${answers.length < 6 && html`
        <button
          type="button"
          class="button"
          onClick=${() => patch({ answers: [...answers, free()] }, "answers")}
        ><${Icon} name="plus" />Add an answer</button>
      `}
    </div>
  `;
}

export { EMPTY, boundsOf };
