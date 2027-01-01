// The state behind all screens, and the only code that talks to the server.
import { OWN, asMode } from "./flow-presets.mjs";
import { useLayoutEffect, useState } from "./ui.mjs";

export const state = {
  ready: false,
  connected: false,
  locked: false,
  page: "task", // task | tools | models | security | activity | insights | settings
  taskId: null, // null means the "new task" screen
  view: localStorage.getItem("view") === "graph" ? "graph" : "simple", // of the "new task" screen
  graphOf: undefined, // id of the task whose graph is shown instead of its conversation
  graphRun: undefined, // id of an earlier run whose graph it is, to look back at
  laneKey: "main",
  tasks: [],
  archived: [],
  views: {}, // taskId -> what the transcript shows
  requests: [], // approvals waiting for an answer
  models: [],
  toolbox: {}, // slug -> which tools are proven to work with that model
  checking: [], // models whose tools are being checked right now
  servers: undefined, // status of the extra tool servers, once it was requested
  hosts: [],
  modes: [],
  runs: [], // results of earlier requests
  engagements: [],
  findings: [],
  settings: {},
  account: null,
  toasts: [],
  said: "", // the latest status change of a task, for screen readers
  world: 0, // counter, goes up when models, settings or other shared data change
  packs: [], // the app's own tools
  toolStatus: {}, // tool id -> result of its last use
  browsing: {}, // task id -> the page that is open in its browser
  flows: [],
  linux: undefined, // the Linux machines, once they were requested
  setup: undefined, // a setup from a file that waits for confirmation
  palette: false,
};

const listeners = new Set();
let scheduled = false;

/** Renders at most once per frame, however fast tokens arrive. */
export function changed() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    for (const listener of listeners) listener();
  });
}

export function useStore() {
  const [, redraw] = useState(0);
  // Subscribe before the first paint: data can arrive within that frame, and a change that no
  // listener gets leaves the page blank.
  useLayoutEffect(() => {
    const listener = () => redraw((n) => n + 1);
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, []);
  return state;
}

export function set(patch) {
  Object.assign(state, patch);
  changed();
}

// Keep images separate so each keystroke only serializes text. Preserve older
// drafts (which bundled the images) until the first write in this session.
function readDrafts(name) {
  try {
    const raw = JSON.parse(sessionStorage.getItem(name));
    if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
  } catch {}
  return {};
}
const drafts = {...readDrafts("drafts"), ...readDrafts("draft-pictures")};
const draftViews = new Map();
let split = false;
function saveDrafts(picturesChanged) {
  const entries = Object.entries(drafts);
  const pictures = entries.filter(([key]) => key.startsWith("pictures of "));
  const writePictures = () => {
    try {
      sessionStorage.removeItem("draft-pictures");
      if (pictures.length) sessionStorage.setItem("draft-pictures", JSON.stringify(Object.fromEntries(pictures)));
    } catch { /* Large attachments can survive navigation only in memory. */ }
  };
  const text = entries.filter(([key]) => !key.startsWith("pictures of "));
  const writeText = () => sessionStorage.setItem("drafts",JSON.stringify(Object.fromEntries(text)));
  try {
    writeText();
  } catch {
    // When storage is full, prioritize unsent text over attachment previews.
    try {
      sessionStorage.removeItem("draft-pictures");
      writeText();
    } catch {}
  }
  if (picturesChanged || !split) writePictures();
  split = true;
}

/** A request can resolve after its editor has unmounted. Notify the current editor for this key. */
export function useDraft(key, empty = "", taskId) {
  const [, redraw] = useState(0);
  useLayoutEffect(() => {
    const views = draftViews.get(key) ?? new Set();
    draftViews.set(key, views);
    views.add(redraw);
    return () => {
      views.delete(redraw);
      if (!views.size) draftViews.delete(key);
    };
  }, [key]);
  const change = (next) => {
    // A late FileReader callback or rejected send must not recreate deleted drafts.
    if (taskId && !state.tasks.some(t => t.id === taskId) && !state.archived.some(t => t.id === taskId)) return;
    const now = typeof next === "function" ? next(drafts[key] ?? empty) : next;
    if (now === empty || now?.length === 0) delete drafts[key];
    else drafts[key] = now;
    for (const refresh of draftViews.get(key) ?? []) refresh(n => n + 1);
    saveDrafts(key.startsWith("pictures of "));
  };
  return [drafts[key] ?? empty, change];
}

// ----------------------------------------------------------------- server

// The start command opens "/#key". A fragment is never sent over the network,
// and local storage, unlike a cookie, is not shared with other local servers.
// Any web page can link here with a made-up key, so the server has to know it.
if (location.hash.length > 20) {
  const response = await fetch("/enter", {
    method: "POST",
    body: JSON.stringify({ code: location.hash.slice(1) }),
  });
  if (response.ok) localStorage.setItem("key", (await response.json()).key);
  history.replaceState(null, "", "/");
}
// Every start creates a new key. Tabs that are still open reload once a new tab has stored
// it.
addEventListener("storage", (event) => event.key === "key" && location.reload());
const authorization = `Bearer ${localStorage.getItem("key")}`;
// Pasting the address into an open tab only changes the fragment.
addEventListener("hashchange", () => location.reload());

/**
 * `keepalive`: the request is still sent if the window closes right now. Browsers only allow
 * this for small requests.
 */
export async function api(name, params = {}, { keepalive } = {}) {
  const body = JSON.stringify(params);
  const response = await fetch(`/api/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization },
    body,
    // The browser measures the request in bytes, not JavaScript string units.
    keepalive: Boolean(keepalive) && body.length < 50_000 && new TextEncoder().encode(body).length < 50_000,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

const going = new Set();
/** For click handlers: shows errors as a toast, and ignores the second half of a double-click. */
export async function attempt(name, params) {
  const same = JSON.stringify([name, params]);
  if (going.has(same)) return;
  going.add(same);
  try {
    return await api(name, params);
  } catch (error) {
    toast(error.message, "bad");
  } finally {
    going.delete(same);
  }
}

let toastId = 0;
export function toast(text, tone = "ok") {
  const id = ++toastId;
  set({ toasts: [...state.toasts, { id, text, tone }] });
  setTimeout(() => dismissToast(id), tone === "bad" ? 12_000 : 5000);
}
export const dismissToast = (id) => set({ toasts: state.toasts.filter((entry) => entry.id !== id) });

/** Follows the server's event stream, reconnecting whenever it drops. */
export async function connect() {
  for (;;) {
    try {
      const response = await fetch("/events", { headers: { authorization } });
      if (response.status === 401) return set({ locked: true });
      await load();
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const events = (buffer + value).split("\n\n");
        buffer = events.pop();
        for (const event of events) if (event.startsWith("data: ")) receive(event.slice(6));
      }
    } catch {
      // The server is restarting or gone; the banner says so.
    }
    set({ connected: false });
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

// ---------------------------------------------------------- own versions

// A removal (null) and a save for the same id must stay in order. Undo can
// remove a graph and redo can bring it back before the first save returns.
const unsaved = new Map(); // id -> the newest version of a flow, or null
let saving;
let saveTimer;

/** Puts a flow of the user into the lists right away. The server gets it a little later. */
export function keepFlow(flow) {
  unsaved.set(flow.id, flow);
  placeFlows();
  set({ saving: "Saving…" });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveFlows, 700);
}

function placeFlows() {
  for (const [id, flow] of unsaved) {
    if (flow === null) {
      state.flows = state.flows.filter((entry) => entry.id !== id);
      state.modes = state.modes.filter((mode) => mode.id !== `flow:${id}`);
      continue;
    }
    const entry = { ...flow, own: true, group: OWN };
    const replace = (list, one) =>
      list.some(({ id }) => id === one.id) ? list.map((old) => (old.id === one.id ? one : old)) : undefined;
    state.flows = replace(state.flows, entry) ?? [entry, ...state.flows];
    const first = state.modes.findIndex((mode) => mode.id.startsWith("flow:"));
    const mode = asMode(entry);
    state.modes = replace(state.modes, mode) ?? state.modes.toSpliced(first < 0 ? Infinity : first, 0, mode);
  }
}

/** Saves what is not saved yet, one request at a time. -> whether the server has everything now */
export async function saveFlows() {
  if (!unsaved.size && !saving) return true;
  clearTimeout(saveTimer);
  const work = async () => {
    try {
      while (unsaved.size) {
        const [[id, flow]] = unsaved;
        if (flow === null) await api("removeFlow", { id }, { keepalive: true });
        else await api("saveFlow", flow, { keepalive: true });
        if (unsaved.get(id) === flow) unsaved.delete(id);
      }
      set({ saving: "Saved" });
      return true;
    } catch (error) {
      set({ saving: "Not saved" });
      toast(error.message, "bad");
      return false;
    }
  };
  return (saving ??= work().finally(() => (saving = undefined)));
}
addEventListener("pagehide", () => unsaved.size && saveFlows());

export function removeFlow(id) {
  unsaved.set(id, null);
  placeFlows();
  set({ saving: "Saving…" });
  return saveFlows();
}

/** Also runs after every reconnect, to catch up on missed events. */
async function load() {
  Object.assign(state, await api("state"), {
    ready: true,
    connected: true,
    views: {},
    world: state.world + 1,
  });
  placeFlows();
  if (!state.tasks.some((task) => task.id === state.taskId)) state.taskId = null;
  changed();
  if (state.taskId) openTask(state.taskId, state.laneKey, {graph:state.graphOf===state.taskId});
}

function receive(data) {
  const { type, ...event } = JSON.parse(data);
  HANDLERS[type]?.(event);
  announce();
  changed();
}

const NAME = document.title;
/** Not part of rendering: browsers stop rendering background tabs, which is when this matters. */
function announce() {
  const waiting = state.tasks.filter((task) => task.status === "waiting").length;
  document.title = waiting ? `(${waiting}) ${NAME}` : NAME;
}

/** Announces a status change once: to screen readers, and as a notification if the page is not focused. */
function tell(task) {
  const news = {
    waiting: "needs an answer from you",
    idle: task.yourTurn ? "is waiting for your decision" : "has finished",
  }[task.status];
  if (!news) return;
  state.said = `${task.title}: ${news}.`;
  if (!state.settings.notify || document.hasFocus()) return;
  const card = new Notification(task.title, { body: `This task ${news}.`, tag: task.id });
  card.onclick = () => (window.focus(), openTask(task.id), card.close());
}

/** Data that finished parts of a conversation show as well: names, prices, permissions. */
const WORLD = ["models", "hosts", "modes", "settings", "engagements", "account", "packs"];

const HANDLERS = {
  taskDeleted({ taskId }) {
    state.tasks = state.tasks.filter(task => task.id !== taskId);
    state.archived = state.archived.filter(task => task.id !== taskId);
    state.requests = state.requests.filter(request => request.taskId !== taskId);
    graphTasks.delete(taskId);
    delete state.views[taskId];
    delete state.browsing[taskId];
    delete drafts[taskId];
    delete drafts[`pictures of ${taskId}`];
    saveDrafts(true);
    if (state.taskId === taskId) Object.assign(state, { taskId: null, laneKey: "main", graphOf: undefined, graphRun: undefined, picking: undefined });
    if (state.refill?.taskId === taskId) state.refill = undefined;
    if (state.deleting === taskId) state.deleting = undefined;
  },
  task({ task }) {
    if (task.exact) return;
    const archived = state.archived.filter(other => other.id !== task.id);
    state.archived = task.archived ? [task, ...archived] : archived;
    if (task.archived && state.taskId === task.id) state.taskId = null;
    const before = state.tasks.find((other) => other.id === task.id);
    if (before && before.status !== task.status) tell(task);
    const others = state.tasks.filter((other) => other.id !== task.id);
    state.tasks = task.archived ? others : [task, ...others].sort((a, b) => b.updatedAt - a.updatedAt);
  },
  event({ taskId, ...event }) {
    const view = state.views[taskId];
    if (view) apply(view, event);
  },
  request(view) {
    state.requests = [...state.requests.filter((r) => r.key !== view.key), view];
  },
  answered({ key }) {
    state.requests = state.requests.filter((request) => request.key !== key);
  },
  patch({ patch }) {
    if ("ownFlows" in patch) {
      const own = patch.ownFlows.map(flow => ({ ...flow, own: true, group: OWN }));
      const modes = state.modes.filter(mode => !mode.own);
      const first = modes.findIndex(mode => mode.id.startsWith("flow:"));
      state.modes = modes.toSpliced(first < 0 ? modes.length : first, 0, ...own.map(asMode));
      state.flows = [...own, ...state.flows.filter(flow => !flow.own)];
      state.world++;
      placeFlows(); // an edit still being saved takes priority over the server copy
      delete patch.ownFlows;
    }
    // Tools report after every use. Rendering a long conversation again each time would make it
    // stutter.
    if (WORLD.some((key) => key in patch && JSON.stringify(patch[key]) !== JSON.stringify(state[key])))
      state.world++;
    Object.assign(state, patch);
    if ("flows" in patch) placeFlows();
  },
  activity({ entry }) {
    for (const listener of watching) listener(entry);
  },
  toast({ text, tone }) {
    toast(text, tone);
  },
};

const watching = new Set();
/** For the Activity page. Returns a function that removes the listener. */
export function watchActivity(listener) {
  watching.add(listener);
  return () => watching.delete(listener);
}

export const taskNow = (id) => state.tasks.find((task) => task.id === id);

// -------------------------------------------------------------- transcript

// Preserve the view of each task for this session.
const graphTasks=new Set();
export function rememberGraph(taskId,graph) {
  if (graph) graphTasks.add(taskId);
  else graphTasks.delete(taskId);
}

export async function openTask(taskId, laneKey = "main", { graph } = {}) {
  graph ??= graphTasks.has(taskId);
  rememberGraph(taskId,graph);
  set({ page: "task", taskId, laneKey, graphOf: graph ? taskId : undefined, graphRun: undefined });
  if (state.views[taskId]) return;
  const view = { lanes: {}, runs: {}, context: {} };
  const early = []; // events that arrive while the history loads
  state.views[taskId] = { loading: true, early };
  const history = await api("conversation", { taskId }).catch(error => {
    if (state.views[taskId]?.early === early) {
      delete state.views[taskId];
      if (state.taskId === taskId) state.taskId = null;
      toast(error.message, "bad");
    }
  });
  if (!history || state.views[taskId]?.early !== early) return;
  const { events, upTo } = history;
  for (const event of [...events, ...early.filter(({ n }) => n > upTo)]) apply(view, event);
  state.views[taskId] = view;
  changed();
}

const laneOf = (view, key) => (view.lanes[key] ??= { turns: [] });

/** Applies an event to the view of a task. Live and stored events have the same format. */
function apply(view, event) {
  if (view.loading) return view.early.push(event);
  const { lane: key, method, params, at } = event;
  const lane = laneOf(view, key);
  const last = lane.turns.at(-1);
  const turn = lane.turns.findLast((t) => t.id === params.turnId) ?? lane.turns.findLast((t) => !t.kind);
  if (turn) turn.v = (turn.v ?? 0) + 1; // version number, so that unchanged turns are not rendered again
  if (last && last !== turn) last.v = (last.v ?? 0) + 1;
  switch (method) {
    case "turn/started":
      lane.turns.push({ id: params.turn.id, status: "running", items: [], at });
      break;
    case "item/started":
    case "item/completed":
      upsert(turn, params.item, method === "item/completed");
      break;
    case "item/agentMessage/delta":
      grow(turn, params.itemId, "text", params.delta);
      break;
    case "item/reasoning/textDelta":
    case "item/reasoning/summaryTextDelta":
      grow(turn, params.itemId, "thinking", params.delta);
      break;
    case "item/commandExecution/outputDelta":
      grow(turn, params.itemId, "aggregatedOutput", params.delta);
      break;
    case "turn/plan/updated":
      if (turn) turn.plan = params.plan;
      break;
    case "error":
      if (turn) turn.notice = params.willRetry ? params.error : undefined;
      break;
    case "turn/completed":
      if (!turn) break;
      turn.status = params.turn.status;
      turn.error = params.turn.error;
      turn.notice = undefined;
      break;
    case "turn/receipt":
      if (turn) turn.receipt = params;
      break;
    case "context":
      lane.context = params;
      break;
    case "app/undone": {
      const from = lane.turns.findIndex((t) => t.id === params.runId);
      for (const gone of from < 0 ? [] : lane.turns.slice(from)) {
        gone.undone = true;
        gone.v = (gone.v ?? 0) + 1;
        if (gone.runId) view.runs[gone.runId] = { ...view.runs[gone.runId], undone: true };
      }
      const note = { id: `note-${at}`, type: "note", method, ...params };
      lane.turns.push({ id: note.id, status: "completed", items: [note], at });
      break;
    }
    case "app/checked":
      if (turn) turn.checks = { ...turn.checks, [params.itemId]: params };
      break;
    case "run/started":
    case "run/step":
    case "run/finished": {
      const known = lane.turns.some((t) => t.id === `${params.runId}-end`);
      view.runs[params.runId] = { ...view.runs[params.runId], ...params,
        ...(method==="run/started" && {startedAt: params.startedAt ?? at}),
        ...(method==="run/finished" && {finishedAt:params.finishedAt ?? at}) };
      // The request and its result are shown before and after the turns it caused.
      if (method === "run/started")
        lane.turns.push({ id: params.runId, kind: "run", runId: params.runId, items: [] });
      if (method === "run/finished" && !known)
        lane.turns.push({ id: `${params.runId}-end`, kind: "end", runId: params.runId, items: [] });
      break;
    }
    default: {
      // Notes from the app itself: rerouted, blocked, failed, steered.
      if (!/^(?:app|user|run)\//.test(method)) return;
      const note = { id: `note-${at}-${method}`, type: "note", method, ...params };
      if (last && !last.kind) last.items.push(note);
      else lane.turns.push({ id: note.id, status: "completed", items: [note], at });
    }
  }
}

function upsert(turn, item, done) {
  if (!turn) return;
  const at = turn.items.findIndex((other) => other.id === item.id);
  const next = { ...turn.items[at], ...item, done };
  if (item.type === "reasoning") {
    next.thinking = item.content?.join("\n") || item.summary?.join("\n") || next.thinking || "";
  }
  if (at < 0) turn.items.push(next);
  else turn.items[at] = next;
}

function grow(turn, id, field, delta) {
  const at = turn?.items.findIndex((item) => item.id === id) ?? -1;
  if (at < 0) return;
  const item = turn.items[at];
  turn.items[at] = { ...item, [field]: (item[field] ?? "") + delta };
}
