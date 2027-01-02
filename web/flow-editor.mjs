// The graph of a way of working: who does what, in which order, and what happens when a step
// fails. It is the other view of what the simple view shows, and shares its state (work.mjs).
// Pull a line from the dot below a step to connect it to the next one.
import { GRID, TITLE, WIDTH, heightOf, outPort, portsOf, snap, tidy, upright } from "./flow-layout.mjs";
import { KINDS, LIMITS, VARIABLES, closesLoop, from as waysFrom, outsOf } from "./flow-rules.mjs";
import { Inspector, ManyChosen, Overview, RunSide } from "./flow-inspector.mjs";
import { Stage, wheelMoves } from "./flow-stage.mjs";
import { Builder, Outline } from "./flow-builder.mjs";
import { appendPoint, assignModel, copySteps, usesModel } from "./flow-compose.mjs";
import { liveOf, trailOf } from "./flow-run.mjs";
import { Card } from "./flow-view.mjs";
import { sameWork } from "./flow-presets.mjs";
import { toolOf } from "./results.mjs";
import { removeFlow, set, state, toast } from "./store.mjs";
import {
  Icon,
  IconButton,
  html,
  isMoved,
  tip,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "./ui.mjs";
import { newId, problemsIn, useOrigin, withPlaces } from "./work.mjs";

const keyOf = (edge) => edge && `${edge.from} ${edge.out} ${edge.to}`;
const STEPS = "manyrein-steps"; // identifies steps on the clipboard
const GAP_X = 36;
const GAP_Y = 54;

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
/** Moves a step to the right until it does not overlap another one. */
function freePlace(flow, node) {
  const at = { ...node, x: Math.round(node.x), y: Math.round(node.y) };
  for (;;) {
    const other = flow.nodes.find((one) => one.kind !== "note" && overlaps(at, one));
    if (!other) return at;
    at.x = other.x + WIDTH + GAP_X;
  }
}

/** Whether all steps are where the app would put them. Then it also keeps them in order. */
const isNeat = (flow) => {
  const neat = tidy(flow);
  return flow.nodes.every(
    ({ x, y }, n) => Math.abs(x - neat.nodes[n].x) < 1.5 && Math.abs(y - neat.nodes[n].y) < 1.5,
  );
};
/** Whether two versions differ in anything that takes up room. */
const sameShape = (a, b) =>
  a.edges === b.edges &&
  a.nodes.length === b.nodes.length &&
  a.nodes.every((node, n) => node.id === b.nodes[n].id && heightOf(node) === heightOf(b.nodes[n]));

const seen = new Map(); // key of a way of working -> the part of its graph that the user was looking at

const clean = (node) =>
  Object.fromEntries(
    Object.entries(node).filter(([key, value]) => value !== undefined && (key === "name" || value !== "")),
  );

/**
 * `work`: see useWork(). `run`: a run of the task, usually the last one, which lights up the
 * steps. While it is working, its graph is shown and cannot be changed. `isPast`: the user looks
 * back at this run, whatever is chosen for the next one. `toChat`: shows the conversation
 */
export function GraphView({ work, options, change, run, isPast, toChat }) {
  const graph = useMemo(() => run?.flow && withPlaces(run.mode, upright(run.flow)), [run?.flow]);
  const isSame = useMemo(() => graph && sameWork(graph, work.flow), [graph, work.flow]);
  const [editing, setEditing] = useState(false);
  useLayoutEffect(()=>{if (run?.status==="running") setEditing(false);}, [run?.runId,run?.status]);
  const [building, build] = useState(false);
  const [following, follow] = useState(true);
  const [collapsed, collapse] = useState(false);
  const isLive = Boolean(graph) && (run.status === "running" || (isPast || (isSame && !editing)));
  const flow = isLive ? graph : work.flow;
  const shown = isLive || isSame ? run : undefined;
  const live = useMemo(() => shown && liveOf(shown), [shown]);
  const { undo, redo, canUndo, canRedo } = work;
  const main = (isLive && run.mainModel) || options.models.main;
  const [picks, setChosen] = useState(() => new Set());
  const chosen = useMemo(
    () => new Set(flow.nodes.map(({ id }) => id).filter((id) => picks.has(id))), // without those that are gone
    [flow, picks],
  );
  const [line, setLine] = useState();
  const [adding, setAdding] = useState();
  const root = useRef();
  const stage = useRef();
  const tracking = useRef();
  const side = useRef();
  const lasso = useRef();
  const map = useRef();
  const percent = useRef();
  const lineTools = useRef();
  const chosenNow = useRef(chosen);
  chosenNow.current = chosen;
  const glideNext = useRef(false);
  const keyNow = useRef();
  keyNow.current = work.key;
  const now = isLive ? () => flow : work.now;

  const problems = useMemo(
    () => (isLive ? [] : problemsIn(flow, options)),
    [flow, isLive, options.check, options.engagementId, options.private, options.cap, main, state.world],
  );
  const problemOf = (id) =>
    problems.find((problem) => problem.id === id && problem.stops) ??
    problems.find((problem) => problem.id === id);
  const origin = useOrigin(work, options.models);
  const attach = useMemo(() => (id, element) => stage.current?.attach(id, element), []);

  // -------------------------------------------------------------- stage
  useLayoutEffect(() => {
    let hides;
    const now = new Stage(root.current, {
      onResize(view) {
        // Auto-fit can move a selected or active node under the inspector on a narrow screen.
        if (tracking.current) view.reveal(view.flow.nodes.find(node => node.id === tracking.current));
      },
      onDraw() {
        if (map.current) {
          const clipped = now.hides;
          if (hides !== clipped) map.current.classList.toggle("needed", (hides = clipped));
          if (hides) now.map(map.current);
        }
        const zoom = now.view.k < 0.01 ? "<1%" : `${Math.round(now.view.k * 100)}%`;
        if (percent.current && percent.current.textContent !== zoom) percent.current.textContent = zoom;
        const middle = now.chosenLine && now.middle(now.chosenLine);
        if (lineTools.current && middle) {
          const { x, y } = now.toScreen(middle);
          // Keep the edge controls reachable near a viewport boundary, including while panning.
          const { width, height } = now.size;
          const half = Math.min(136, width / 2);
          const left = Math.max(half, Math.min(x, width - half));
          const top = Math.max(52, Math.min(y + 14, height - 108));
          lineTools.current.style.transform = `translate(${left}px, ${top}px)`;
        }
      },
    });
    stage.current = now;
    for (const element of root.current.querySelectorAll("[data-node]"))
      now.attach(element.dataset.node, element);
    now.setFlow(flow);
    now.home();
    const stop = wheelMoves(root.current, now);
    return () => {
      stop();
      cancelAnimationFrame(hovering.current);
      seen.set(keyNow.current, now.kept);
      now.close();
      stage.current = undefined;
    };
  }, []);
  const isFirst = useRef(true);
  useLayoutEffect(() => {
    if (isFirst.current) return void (isFirst.current = false);
    stage.current.setFlow(flow, { glide: glideNext.current });
    glideNext.current = false;
  }, [flow]);
  useLayoutEffect(() => {
    // Another way of working was chosen: start over with a view of all of it, or with the last one.
    const view = !isLive && seen.get(work.key);
    seen.clear();
    if (view) stage.current.kept = view;
    else stage.current.home();
    setChosen(new Set());
    setLine();
    setAdding();
    follow(true);
    collapse(false);
  }, [work.key, isLive, run?.runId]);
  useLayoutEffect(() => {
    if (side.current) side.current.scrollTop = 0;
  }, [work.key, [...chosen].join(" "), isLive,run?.runId]);
  const active = isLive && run.status==="running" && run.steps?.findLast(step=>step.node && step.status==="running")?.node;
  tracking.current = chosen.size === 1 ? chosen.values().next().value : following && active;
  useLayoutEffect(() => {
    if (active && following && !chosen.size)
      stage.current.reveal(flow.nodes.find(node=>node.id===active));
  }, [active,following,chosen.size,flow]);
  useLayoutEffect(() => {
    stage.current.setStates(new Map([...(live ?? [])].map(([id, { status }]) => [id, status])), trailOf(shown));
  }, [live]);
  useLayoutEffect(() => {
    stage.current.chosenLine = flow.edges.find((edge) => keyOf(edge) === line);
    stage.current.draw();
  }, [flow, line]);

  // ------------------------------------------------------------ changing
  const choose = (ids) => {
    const next = new Set(ids);
    if (next.size) collapse(false);
    setChosen(next);
    setLine(undefined);
  };
  const assign = nodes => {
    const ids = new Set(nodes.map(node=>node.id));
    set({picking:{
      title:nodes.length===1 ? "Model for "+nodes[0].name : "Model for "+nodes.length+" steps",
      current:nodes[0].model ?? main,
      optional:nodes.some(node=>node.model),
      onPick:slug=>work.edit(before=>assignModel(before,ids,slug)),
    }});
  };
  const show = (id) => {
    choose([id]);
    stage.current.reveal(now().nodes.find((node) => node.id === id));
  };
  const openReasoning = (id) => {
    show(id);
    if (isLive) return follow(false);
    // Wait for the inspector to mount and reset its scroll position for this step.
    requestAnimationFrame(() => {
      if (chosenNow.current.size !== 1 || !chosenNow.current.has(id)) return;
      const control = side.current?.querySelector(".step-thinking .effort-control");
      if (!control) return;
      control.scrollIntoView({ block: "nearest", behavior: "instant", container: "nearest" });
      control.focus({ preventScroll: true });
      control.click();
    });
  };
  /** Changes the graph. As long as nobody has moved a step by hand, the others make room by themselves. */
  const edit = (how, merge) =>
    work.edit((before) => {
      const next = how(before);
      if (next === before || sameShape(before, next) || !isNeat(before)) return next;
      glideNext.current = true;
      return tidy(next);
    }, merge);
  /** `renamed` is { from, to } of an answer that was renamed, so that its edge is kept. */
  const patch = (id, values, merge = Object.keys(values).join(), renamed) => {
    // The models of a preset belong to its roles, which the simple view shows as well.
    const [[field, value]] = Object.entries(values);
    const role = !work.isOwn && now().nodes.find((node) => node.id === id)?.roles?.[field];
    if (field === "models" && role && value.length > 1 && value.length < 4) {
      const [main, second, racer3] = value;
      return change({ models: { ...options.models, main, second, racer3 } });
    }
    // A shared main role must not silently change other steps when only this one was edited.
    const shared = role && now().nodes.filter(node=>node.roles?.[field]===role).length>1;
    if (role && !shared && !Array.isArray(role)) return change({ models: { ...options.models, [role]: value } });
    edit((before) => {
      const nodes = before.nodes.map((node) => (node.id === id ? clean({ ...node, ...values }) : node));
      const next = { ...before, nodes };
      const changed = nodes.find((node) => node.id === id);
      const old = before.nodes.find((node) => node.id === id);
      const outs = outsOf(changed);
      const lost = before.edges.some(
        (edge) => edge.from === id && (edge.out === renamed?.from || !outs.includes(edge.out)),
      );
      const edges = !lost
        ? before.edges
        : before.edges
            .map((edge) =>
              edge.from === id && edge.out === renamed?.from ? { ...edge, out: renamed.to } : edge,
            )
            .filter((edge) => edge.from !== id || outs.includes(edge.out));
      // Texts refer to other steps by name, so a rename has to update them too.
      if (values.name === undefined || !old.name.trim() || !values.name.trim()) return { ...next, edges };
      const place = new RegExp(
        `\\{\\{\\s*${old.name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\}\\}`,
        "gi",
      );
      const rename = (value) =>
        typeof value === "string" ? value.replace(place, (original) => {
          const ref = original.slice(2,-2).trim();
          return Object.hasOwn(VARIABLES,ref) ? original : `{{${values.name.trim()}}}`;
        }) : value;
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
  };
  /** Whether `more` steps still fit. A flow above the limit could not be saved any more. */
  const hasRoom = (more) =>
    now().nodes.length + more <= LIMITS.nodes ||
    void toast(`A graph can have at most ${LIMITS.nodes} steps.`, "warn");
  const connect = (from, out, to) => {
    const goal = now().nodes.find((node) => node.id === to);
    if (!goal || ["start", "note"].includes(goal.kind))
      return toast(
        goal?.kind === "note"
          ? "Notes do nothing, so nothing can lead to them."
          : "Nothing can lead back to your request. Connect to the step after it.",
        "warn",
      );
    const edge = { from, out, to };
    if (now().edges.some((other) => keyOf(other) === keyOf(edge))) return (setChosen(new Set()), setLine(keyOf(edge)));
    if (now().edges.length >= LIMITS.edges) return toast("This graph has reached its connection limit.", "warn");
    const isLoop = closesLoop({ ...now(), edges: [...now().edges, edge] }, edge);
    edit((before) => ({ ...before, edges: [...before.edges, isLoop ? { ...edge, max: 3 } : edge] }));
    if (isLoop) (setChosen(new Set()), setLine(keyOf(edge)));
  };
  /**
   * Adds a step: `from` a result of another one, in the middle of the line `split`, or at a
   * point in the open.
   */
  const add = (kind, { from, out, at, tool, split } = {}) => {
    if (!hasRoom(1)) return;
    if ((from || split) && kind !== "note" && now().edges.length >= LIMITS.edges)
      return toast("This graph has reached its connection limit.", "warn");
    const { x, y } = at ?? stage.current.toFlow(center());
    const id = newId();
    const source = now().nodes.find((node) => node.id === from);
    const node = {
      id,
      kind,
      name: freeName(now(), tool ? toolOf(tool).name : KINDS[kind].name),
      ...(tool && { tool }),
    };
    edit((before) => {
      if (split && outsOf(node).length) {
        const edge = before.edges.find((entry) => keyOf(entry) === split);
        const [start, end] = [edge.from, edge.to].map((one) => before.nodes.find((entry) => entry.id === one));
        // Everything below makes room for it.
        const room = heightOf(node) + GAP_Y;
        const place = { x: end.x, y: end.y > start.y ? end.y : start.y + heightOf(start) + GAP_Y };
        return {
          ...before,
          nodes: [
            ...before.nodes.map((other) => (other.y >= place.y - 1 ? { ...other, y: other.y + room } : other)),
            { ...node, ...place },
          ],
          edges: before.edges.flatMap((entry) =>
            entry === edge
              ? [
                  { ...edge, to: id },
                  { from: id, out: outsOf(node)[0], to: edge.to },
                ]
              : [entry],
          ),
        };
      }
      const port = source && outPort(source, out);
      const place = at || !port ? { x: x - WIDTH / 2, y: port ? y : y - TITLE / 2 } : { x: port.x - WIDTH / 2, y: port.y + GAP_Y };
      return {
        ...before,
        nodes: [...before.nodes, freePlace(before, { ...node, ...place })],
        edges: from && kind !== "note" ? [...before.edges, { from, out, to: id }] : before.edges,
      };
    });
    choose([id]);
    setAdding();
    root.current.focus({ preventScroll: true });
    requestAnimationFrame(() => stage.current?.reveal(now().nodes.find((entry) => entry.id === id)));
  };
  const remove = () => {
    if (line)
      return (
        edit((before) => ({ ...before, edges: before.edges.filter((edge) => keyOf(edge) !== line) })),
        setLine()
      );
    const gone = new Set(
      [...chosenNow.current].filter((id) => now().nodes.find((node) => node.id === id)?.kind !== "start"),
    );
    if (!gone.size) return;
    edit((before) => {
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
  const paste = selection => {
    if (!selection.nodes.length || !hasRoom(selection.nodes.length)) return;
    const before=now();
    if (before.edges.length + selection.edges.length > LIMITS.edges)
      return toast("This graph has reached its connection limit.", "warn");
    const copies = copySteps(before,selection,newId,WIDTH+GAP_X,0);
    if (!copies.nodes.length) return;
    while (copies.nodes.some(node=>before.nodes.some(other=>overlaps(node,other))))
      for (const node of copies.nodes) node.x+=WIDTH+GAP_X;
    work.edit(flow=>({...flow,nodes:[...flow.nodes,...copies.nodes],edges:[...flow.edges,...copies.edges]}));
    choose(copies.nodes.map(node=>node.id));
    requestAnimationFrame(()=>stage.current?.reveal(copies.nodes[0]));
  };
  const picked = () => ({
    nodes: now().nodes.filter((node) => chosenNow.current.has(node.id) && node.kind !== "start"),
    edges: now().edges.filter((edge) => chosenNow.current.has(edge.from) && chosenNow.current.has(edge.to)),
  });
  const arrange = () => {
    glideNext.current = true;
    work.edit((before) => (isNeat(before) ? before : tidy(before)));
    requestAnimationFrame(() => stage.current?.home(true));
  };
  const takePlain = (mode) => change({ mode });
  const removeAll = () => {
    if (!confirm(`Delete "${flow.name}"? Tasks that used it keep their results.`)) return;
    change({ mode: origin?.mode.id ?? "solo" });
    removeFlow(flow.id);
  };
  const center = () => {
    const box = root.current.getBoundingClientRect();
    return { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
  };

  // ------------------------------------------------------------- pointer
  const onPointerDown = (event) => {
    if (event.target.closest(".flow-over, .quick-add")) {
      if (isLive && event.target.closest(".flow-bar, .flow-map")) follow(false);
      return;
    }
    if (adding) setAdding();
    if (event.button === 2) return;
    if (isLive) follow(false);
    root.current.focus({ preventScroll: true });
    const now_ = stage.current;
    const card = event.target.closest("[data-node]");
    const port = !isLive && event.target.closest(".port");
    const start = { x: event.clientX, y: event.clientY };
    const id = card?.dataset.node;
    const isPan = isLive || event.button === 1 || (!card && !event.shiftKey);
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
        if (at.type === "pointercancel") return;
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
      const straight = ids.size === 1 ? straightFor(now_.flow, own) : [];
      let isUp = false;
      onMove = (at) => {
        if (!isUp) now_.lift(ids, (isUp = true));
        const { k } = now_.view;
        const { x, y } = from.get(id);
        const wish = { x: x + (at.clientX - start.x) / k, y: y + (at.clientY - start.y) / k };
        const { place: to, guides } = align(own, wish, others, straight, 7 / k, at.altKey);
        now_.guides = guides;
        now_.move(
          new Map([...from].map(([one, was]) => [one, { x: was.x + to.x - x, y: was.y + to.y - y }])),
        );
      };
      const planet = event.target.closest(".model-icon");
      onUp = (at) => {
        now_.guides = [];
        now_.lift(ids, false);
        if (!moved && !many && planet && at.type === "pointerup") return openReasoning(id);
        if (!moved && !many && now_.farOverview) now_.reveal(own);
        if (!moved)
          return before.has(id) && many
            ? choose([...before].filter((other) => other !== id))
            : before.has(id) && before.size > 1 && choose([id]);
        const places = new Map([...ids].map((one) => [one, now_.places.get(one)]));
        work.edit((flowNow) => ({
          ...flowNow,
          nodes: flowNow.nodes.map((node) => (places.has(node.id) ? { ...node, ...places.get(node.id) } : node)),
        }));
      };
    } else if (isPan) {
      const hit = event.button === 0 && !isLive && now_.lineAt(now_.toFlow(event));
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
        if (at.type === "pointercancel") return;
        if (moved) return at.timeStamp - last.at < 60 && now_.fling(speed.x, speed.y);
        if (isLive && id && event.button === 0) return show(id);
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
    const edgeScroll = () => {
      edge = 0;
      if (!root.current) return;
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
      edge = requestAnimationFrame(edgeScroll);
    };
    const move = (at) => {
      if (at.pointerId !== event.pointerId) return;
      if (!moved && Math.hypot(at.clientX - start.x, at.clientY - start.y) < 4) return;
      moved = true;
      latest = at;
      onMove(at);
      if (!isPan && !isLive) edge ||= requestAnimationFrame(edgeScroll);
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
      if (root.current) onUp(at);
    };
    for (const [name, listener] of [
      ["pointermove", move],
      ["pointerup", end],
      ["pointercancel", end],
    ])
      addEventListener(name, listener);
    event.preventDefault();
  };
  /** Position of a small menu next to the pointer, kept within the canvas. */
  const place = ({ clientX, clientY }) => {
    const box = root.current.getBoundingClientRect();
    const height = Math.max(80, Math.min(410, box.height - 24));
    return {
      left: Math.max(8, Math.min(Math.max(12, clientX - box.left + 12), box.width - 332)),
      top: Math.min(Math.max(12, clientY - box.top - 30), Math.max(12, box.height - height - 12)),
    };
  };
  const hovering = useRef(0);
  const onPointerMove = (event) => {
    if (event.buttons || hovering.current || isLive) return;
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
    if (isLive || event.target.closest(".flow-over, .quick-add, .model-icon")) return;
    if (event.target.closest("[data-node]")) return side.current?.querySelector("input,textarea")?.select();
    setAdding({ ...place(event), at: stage.current.toFlow(event) });
  };

  // ------------------------------------------------------------ keyboard
  const onKeyDown = (event) => {
    if (event.target.closest("input, textarea, select") || event.defaultPrevented || event.isComposing) return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    const focused = event.target.closest?.("[data-node]")?.dataset.node;
    if (isLive && (["arrowleft","arrowright","arrowup","arrowdown","=","+","-","1","0"].includes(key) ||
      event.target.closest(".flow-bar") && [" ", "enter"].includes(key))) follow(false);
    const arrow = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[key];
    const view = {
      escape: () => (adding ? setAdding() : choose([])),
      " ": () => focused ? show(focused) : false,
      r: () => !mod && !event.altKey && focused && event.target.querySelector(".model-icon")
        ? openReasoning(focused) : false,
      enter: () =>
        focused
          ? (choose([focused]),
            !isLive && requestAnimationFrame(() => side.current?.querySelector("input,textarea")?.select()))
          : false, // Enter on a button presses the button
      0: () => mod && stage.current.resetZoom(),
      1: () => !mod && stage.current.fit(),
      "+": () => stage.current.zoom(1.25, undefined, { glide: true }),
      "=": () => stage.current.zoom(1.25, undefined, { glide: true }),
      "-": () => stage.current.zoom(0.8, undefined, { glide: true }),
    };
    const act = {
      ...view,
      ...(!isLive && {
        backspace: remove,
        delete: remove,
        n: () => !mod && openAdd(place(center())),
        z: () => mod && (event.shiftKey ? redo() : undo()),
        y: () => mod && redo(),
        a: () => mod && choose(now().nodes.map((node) => node.id)),
        d: () => mod && chosen.size && paste(picked()),
      }),
    }[key];
    if (arrow && chosen.size && !isLive) {
      const by = event.shiftKey ? GRID * 4 : GRID;
      work.edit(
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
    if (event.target.closest("input, textarea") || !chosen.size || isLive) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", JSON.stringify({ manyrein: STEPS, ...picked() }));
    if (event.type === "cut") remove();
  };
  const onPaste = (event) => {
    if (event.target.closest("input, textarea") || isLive) return;
    try {
      const given = JSON.parse(event.clipboardData.getData("text/plain"));
      if (given?.manyrein === STEPS && Array.isArray(given.nodes))
        paste({ nodes: given.nodes, edges: given.edges ?? [] });
    } catch {
      // Something other than steps is on the clipboard, which is fine.
    }
  };

  const only = chosen.size === 1 && flow.nodes.find((node) => chosen.has(node.id));
  const edge = !isLive && line && flow.edges.find((entry) => keyOf(entry) === line);
  /** The first result of a step that leads nowhere yet, or else its first one. */
  const freeOut = (node) =>
    node && (outsOf(node).find((out) => !waysFrom(flow, node.id, out).length) ?? outsOf(node)[0]);
  const openAdd = position => {
    const out = only && freeOut(only);
    const target = edge ? {split:line} : out ? {from:only.id,out} : !only && !chosen.size && appendPoint(flow);
    setAdding({...position,...target});
  };
  const addFromBar = (event) => {
    if (adding) return setAdding();
    const { left, top } = event.currentTarget.getBoundingClientRect();
    openAdd(place({ clientX: left - 12, clientY: top - 380 }));
  };
  return html`
    <div class=${`flow-body ${collapsed?"side-hidden":""} ${isLive?"monitor":""}`}>
      <div
        class=${`flow ${isLive ? "" : "editable"}`}
        ref=${root}
        tabindex="0"
        role="application"
        aria-label=${isLive ? "The graph of a request. Tab moves through the steps." : "Graph of the way of working. Tab moves through the steps, N adds one, arrows move what is chosen."}
        onWheel=${event=>{if(isLive && !event.target.closest(".flow-over")) follow(false)}}
        onFocusIn=${event=>{
          const id=event.target.dataset.node;
          if(id) stage.current?.reveal(flow.nodes.find(node=>node.id===id));
        }}
        onPointerDown=${onPointerDown}
        onPointerMove=${onPointerMove}
        onDblClick=${onDoubleClick}
        onKeyDown=${onKeyDown}
        onCopy=${onCopy}
        onCut=${onCopy}
        onPaste=${onPaste}
      >
        <canvas></canvas>
        <div class="canvas-controls flow-over">
          ${!isLive && html`<button class="button" type="button" onClick=${()=>build(true)} ...${tip("buildFlow")}><${Icon} name="graph" />New workflow</button>`}
          ${isLive && run.status==="running" && html`
            <button type="button" class="button follow-live" aria-pressed=${following && !chosen.size}
              onClick=${()=>{choose([]);follow(!following||Boolean(chosen.size));}} ...${tip("followLive")}>
              <${Icon} name="target" />${following&&!chosen.size?"Following":"Follow live"}
            </button>
          `}
        </div>
        <div class="canvas-panel flow-over"><${IconButton} icon="sidebar" tipKey="flowPanel" aria-expanded=${!collapsed} onClick=${()=>collapse(!collapsed)} /></div>
        <div class="flow-world">
          ${flow.nodes.map((node) => html`
            <${Card}
              key=${node.id}
              node=${node}
              main=${main}
              effort=${options.effort}
              check=${options.check}
              request=${shown?.text}
              world=${state.world}
              editable=${!isLive}
              chosen=${chosen.has(node.id)}
              live=${live?.get(node.id)}
              problem=${problemOf(node.id)}
              attach=${attach}
            />
          `)}
        </div>
        <svg class="flow-pull" aria-hidden="true"><path /></svg>
        <div class="flow-lasso" ref=${lasso}></div>
        ${edge && html`
          <div class="flow-line-tools flow-over" ref=${lineTools}>
            <${LineTools}
              edge=${edge}
              isLoop=${closesLoop(flow, edge)}
              change=${(max) => edit((before) => ({ ...before, edges: before.edges.map((other) => (keyOf(other) === line ? { from: other.from, out: other.out, to: other.to, ...(max && { max }) } : other)) }))}
              insert=${(event) => setAdding({ ...place(event), split: line })}
              remove=${remove}
            />
          </div>
        `}
        ${adding && html`
          <${QuickAdd}
            isBetween=${Boolean(adding.split)}
            source=${flow.nodes.find(node=>node.id===adding.from)?.name}
            output=${adding.out}
            style=${{
              left: `clamp(8px, ${adding.left}px, 100% - 332px)`,
              top: `clamp(8px, ${adding.top}px, 100% - 422px)`,
            }}
            onPick=${(kind, tool) => add(kind, { ...adding, tool })}
            close=${() => (setAdding(), root.current.focus({ preventScroll: true }))}
          />
        `}
        <div class="flow-bar flow-over">
          ${!isLive && html`
            <button type="button" class="button" aria-label="Add step" onClick=${addFromBar} ...${tip("addStep")}>
              <${Icon} name="plus" />
              Add step
            </button>
            <${IconButton} icon="undo" tipKey="undoEdit" disabled=${!canUndo} onClick=${undo} />
            <${IconButton} icon="redo" tipKey="redoEdit" disabled=${!canRedo} onClick=${redo} />
            <${IconButton} icon="tidy" tipKey="tidyFlow" onClick=${arrange} />
            <i class="bar-line"></i>
          `}
          <${IconButton} icon="fit" tipKey="fitFlow" onClick=${() => stage.current.fit()} />
          <${IconButton}
            icon="minus"
            tipKey="zoomOut"
            onClick=${() => stage.current.zoom(0.8, undefined, { glide: true })}
          />
          <button
            type="button"
            class="quiet num"
            aria-label="Normal size"
            ref=${percent}
            onClick=${() => stage.current.resetZoom()}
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
      <aside class="flow-side" ref=${side} aria-label="Details of the step" aria-hidden=${collapsed}>
        ${!isLive && chosen.size>0 && html`
          <div class="row step-nav">
            <button type="button" class="quiet" onClick=${()=>choose([])} ...${tip("flowOverview")}><${Icon} name="back" />Workflow</button>
            ${only && html`
              <span class="push muted small">${flow.nodes.indexOf(only)+1} / ${flow.nodes.length}</span>
              <${IconButton} icon="back" tipKey="previousStep" disabled=${only===flow.nodes[0]} onClick=${()=>show(flow.nodes[flow.nodes.indexOf(only)-1].id)} />
              <${IconButton} icon="right" tipKey="nextStep" disabled=${only===flow.nodes.at(-1)} onClick=${()=>show(flow.nodes[flow.nodes.indexOf(only)+1].id)} />
            `}
          </div>
        `}
        ${isLive ? html`<${RunSide} run=${run} node=${only} toChat=${toChat}
          show=${show} clear=${()=>{choose([]); follow(true);}}
          edit=${()=>{setEditing(true);set({graphRun:undefined});}} />` : only ? html`
          <${Inspector}
            key=${only.id}
            node=${only}
            flow=${flow}
            work=${work}
            options=${options}
            run=${shown}
            patch=${(values, merge, renamed) => patch(only.id, values, merge, renamed)}
            connect=${(out, to) => connect(only.id, out, to)}
            addAfter=${out=>setAdding({...place(center()),from:only.id,out})}
            cut=${(edge) => edit((before) => ({ ...before, edges: before.edges.filter((other) => other !== edge) }))}
            remove=${remove}
            copy=${() => paste(picked())}
            problems=${problems.filter((problem) => problem.id === only.id)}
          />
        ` : chosen.size > 1 ? html`
          ${flow.nodes.some(node=>chosen.has(node.id)&&usesModel(node)) && html`
            <button type="button" class="button" onClick=${()=>assign(flow.nodes.filter(node=>chosen.has(node.id)&&usesModel(node)))} ...${tip("allModels")}>Assign model to selection</button>`}
          <${ManyChosen} count=${chosen.size} remove=${remove} copy=${() => paste(picked())} />` : html`
          <${Overview}
            work=${work}
            outline=${html`<${Outline} flow=${flow} main=${main} effort=${options.effort} show=${show} assign=${assign} problems=${problems} />`}
            origin=${origin}
            edit=${work.edit}
            problems=${problems}
            show=${show}
            takePlain=${takePlain}
            remove=${removeAll}
            run=${shown}
            toChat=${toChat}
          />
        `}
      </aside>
      ${building && html`<${Builder} options=${options} change=${change} close=${()=>build(false)} />`}
    </div>
  `;
}

/** The places where a step would be straight below or above the steps it is connected to. -> [x] */
function straightFor(flow, node) {
  const nodeOf = (id) => flow.nodes.find((other) => other.id === id);
  return flow.edges.flatMap((edge) => {
    if (edge.max || edge.from === edge.to) return [];
    if (edge.to === node.id) return [outPort(nodeOf(edge.from), edge.out).x - WIDTH / 2];
    if (edge.from !== node.id) return [];
    const port = portsOf(node).find(({ out }) => out === edge.out);
    return [nodeOf(edge.to).x + WIDTH / 2 - (port?.x ?? WIDTH / 2)];
  });
}

/** Aligns a step with others nearby, or else with the grid. -> { place, guides } */
function align(own, wish, others, straight, near, isFree) {
  if (isFree) return { place: wish, guides: [] };
  const place = { x: snap(wish.x), y: snap(wish.y) };
  const guides = [];
  const closest = (list, key) =>
    list
      .map((other) => [Math.abs(other[key] - wish[key]), other])
      .filter(([distance]) => distance < near)
      .sort(
        (a, b) =>
          a[0] - b[0] ||
          Math.hypot(a[1].x - wish.x, a[1].y - wish.y) - Math.hypot(b[1].x - wish.x, b[1].y - wish.y),
      )[0]?.[1];
  const line = closest(straight.map((x) => ({ x, y: wish.y })), "x");
  const [column, row] = [line ? undefined : closest(others, "x"), closest(others, "y")];
  if (line) place.x = line.x;
  if (column) place.x = column.x;
  if (row) place.y = row.y;
  if (column) {
    const x = column.x + WIDTH / 2;
    guides.push([
      { x, y: Math.min(column.y, place.y) - 16 },
      { x, y: Math.max(column.y + heightOf(column), place.y + heightOf(own)) + 16 },
    ]);
  }
  if (row)
    guides.push([
      { x: Math.min(row.x, place.x) - 16, y: row.y + TITLE / 2 },
      { x: Math.max(row.x, place.x) + WIDTH + 16, y: row.y + TITLE / 2 },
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
function QuickAdd({ style, onPick, close, isBetween, source, output }) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef();
  const input = useRef();
  const viaKeys = useRef(true);
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), []);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (text) => words.every((word) => text.toLowerCase().includes(word));
  const kinds = Object.entries(KINDS)
    .filter(([, kind]) => !state.windows || !kind.security)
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
  useLayoutEffect(() => {
    if (viaKeys.current) list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [chosen, query]);
  const onKeyDown = (event) => {
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === "Enter" && event.target.closest("button")) {
      event.preventDefault();
      event.target.closest("button").click();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const target = event.target === input.current ? event.currentTarget.querySelector(".quick-title button") : input.current;
      target?.focus({ preventScroll: true });
      return;
    }
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (move && all.length) {
      viaKeys.current = true;
      input.current?.focus({ preventScroll: true });
      setAt((chosen + move + all.length) % all.length);
    }
    else if (event.key === "Enter") all[chosen]?.pick();
    else if (event.key === "Escape") close();
    else return;
    event.preventDefault();
  };
  return html`
    <div class="quick-add" style=${style} role="dialog" aria-label="Add a step" onKeyDown=${onKeyDown}>
      <div class="row quick-title"><b class="clip">${isBetween ? "Insert between steps" : source ? "After "+source+(output!=="done"?" · "+output:"") : "Add unconnected step"}</b>
        <${IconButton} class="push" icon="close" tipKey="close" onClick=${close} />
      </div>
      <input
        autofocus
        ref=${input}
        role="combobox"
        aria-expanded="true"
        aria-controls="graph-results"
        aria-activedescendant=${chosen >= 0 ? "graph-result-" + chosen : undefined}
        placeholder="Add a step, or search all tools"
        value=${query}
        aria-label="Search steps and tools"
        onInput=${(event) => (viaKeys.current = true, setQuery(event.target.value), setAt(0))}
      />
      <div class="quick-list" ref=${list} role="listbox" id="graph-results" aria-label="Steps and tools">
        ${all.map((entry, n) => html`
          <button
            type="button"
            key=${entry.id}
            class="option"
            id=${"graph-result-" + n}
            role="option"
            tabindex="-1"
            aria-selected=${n === chosen}
            onPointerMove=${(event) => isMoved(event) && (viaKeys.current = false, setAt(n))}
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
