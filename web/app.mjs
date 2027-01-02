// The app shell: sidebar, task view, pages and dialogs.
import { ActivityPage } from "./activitypage.mjs";
import { Approvals } from "./approvals.mjs";
import { Composer, startOptions } from "./composer.mjs";
import { GraphView } from "./flow-editor.mjs";
import { LocalReportsPage } from "./local-reports.mjs";
import { KeyDialog, ModelPicker, ModelsPage } from "./models.mjs";
import { desktop, folderName, isMac, keys, pickFolder } from "./native.mjs";
import { SettingsPage, SpendingPage, StartPage } from "./pages.mjs";
import { Palette } from "./palette.mjs";
import { Panel } from "./panel.mjs";
import { SecurityPage } from "./security.mjs";
import { SetupDialog, importSetup, saveSetup } from "./setups.mjs";
import {
  api,
  attempt,
  connect,
  dismissToast,
  openTask,
  rememberGraph,
  set,
  state,
  taskNow,
  toast,
  useDraft,
  useStore,
} from "./store.mjs";
import { setExplaining, startTips } from "./tips.mjs";
import { ToolsPage } from "./toolspage.mjs";
import { Transcript } from "./transcript.mjs";
import {
  Dialog,
  Guard,
  Icon,
  IconButton,
  SidebarButton,
  Switch,
  ago,
  customTip,
  html,
  memo,
  money,
  render,
  tip,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "./ui.mjs";
import { showView, useWork } from "./work.mjs";

const NAME = document.title;
const PAGES = {
  models: ModelsPage,
  security: () => html`<${state.windows ? LocalReportsPage : SecurityPage} />`,
  insights: SpendingPage,
  settings: SettingsPage,
  tools: ToolsPage,
  activity: ActivityPage,
};

// -------------------------------------------------------------- commands

const go = (page, more) => set({ page, taskId: null, ...more });

/** Runs a command from the menu bar, the palette or a shortcut. */
function run(name, data) {
  const task = taskNow(state.taskId);
  const step = (by) => {
    const at = state.tasks.findIndex((entry) => entry.id === state.taskId);
    const next = state.tasks[at < 0 ? 0 : (at + by + state.tasks.length) % state.tasks.length];
    if (next) openTask(next.id);
  };
  const act = {
    "new-task": () => go("task"),
    settings: () => go("settings"),
    graph: () => {
      if (task)
        return set({
          graphOf: state.graphOf === task.id ? undefined : task.id,
          graphRun: undefined,
          laneKey: "main",
        });
      showView(state.page === "task" && state.view === "graph" ? "simple" : "graph");
      go("task");
    },
    tools: () => go("tools"),
    palette: () => set({ palette: !state.palette }),
    sidebar: () => document.dispatchEvent(new Event("flip-sidebar")),
    panel: () => document.dispatchEvent(new Event("flip-panel")),
    stop: () => task && attempt("stop", { taskId: task.id }),
    "previous-task": () => step(-1),
    "next-task": () => step(1),
    explain: () => setExplaining(!document.documentElement.classList.contains("explaining")),
    "save-setup": () => saveSetup(task ?? startOptions()),
    "import-setup": () => importSetup(),
    setup: () => importSetup(data),
    folder: () => go("task", { draft: { cwd: data } }),
    "pick-folder": async () => {
      const cwd = await pickFolder();
      if (cwd) go("task", { draft: { cwd } });
    },
  }[name];
  act?.();
}

/** Only shortcuts that browsers leave to pages. The desktop app has all of them in its menu bar. */
const SHORTCUTS = { k: "palette", b: "sidebar", g: "graph", ".": "stop" };
addEventListener("keydown", (event) => {
  if (desktop || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || !SHORTCUTS[event.key])
    return;
  event.preventDefault();
  run(SHORTCUTS[event.key]);
});

// ----------------------------------------------------------------- frame

function App() {
  useStore();
  const [panel, setPanel] = useState(innerWidth > 1240);
  const [narrowMenu, setNarrowMenu] = useState(false); // sidebar on top of the page, on narrow screens
  useLayoutEffect(() => setNarrowMenu(false), [state.page, state.taskId, state.palette, state.view, state.graphOf]);
  const [sidebar, setSidebar] = useState(localStorage.getItem("sidebar") !== "off");
  const [wide, setWide] = useState(false); // a wider panel, for example to show the browser
  useEffect(() => {
    // Open the panel by default only if there is room for it beside the conversation.
    const roomy = matchMedia("(min-width: 1101px)");
    const adapt = () => setPanel(roomy.matches);
    const compact = matchMedia("(max-width: 860px)");
    const resetDrawer = () => setNarrowMenu(false);
    const flipSidebar = () =>
      compact.matches
        ? setNarrowMenu((on) => !on)
        : setSidebar((on) => (localStorage.setItem("sidebar", on ? "off" : "on"), !on));
    const flipPanel = () => setPanel((on) => !on);
    const flipWidth = () => setWide((on) => !on);
    const escape=event=>{
      if (event.key==="Escape" && !document.querySelector("dialog[open]")) setNarrowMenu(false);
    };
    document.addEventListener("keydown",escape);
    roomy.addEventListener("change", adapt);
    compact.addEventListener("change", resetDrawer);
    document.addEventListener("flip-sidebar", flipSidebar);
    document.addEventListener("flip-panel", flipPanel);
    document.addEventListener("widen-panel", flipWidth);
    return () => (
      document.removeEventListener("keydown",escape),
      roomy.removeEventListener("change", adapt),
      compact.removeEventListener("change", resetDrawer),
      document.removeEventListener("flip-sidebar", flipSidebar),
      document.removeEventListener("flip-panel", flipPanel),
      document.removeEventListener("widen-panel", flipWidth)
    );
  }, []);
  const task = state.page === "task" && state.tasks.find((entry) => entry.id === state.taskId);
  useEffect(() => {
    const { theme } = state.settings;
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
    if (theme) desktop?.setTheme(theme);
  }, [state.settings.theme]);
  const count = (status) => state.tasks.filter((entry) => entry.status === status).length;
  const [running, waiting] = [count("running"), count("waiting")];
  useEffect(() => desktop?.setBusy({ running: running + waiting, waiting }), [running, waiting]);
  useEffect(() => void (state.ready && desktop?.ready()), [state.ready]);
  const toasts = useRef();
  useEffect(() => {
    if (!state.toasts.length) return;
    toasts.current?.hidePopover(); // reopen it, so that it is above a dialog that opened in the meantime
    toasts.current?.showPopover();
  }, [state.toasts]);
  if (state.locked) {
    return html`
      <div class="welcome" style=${{ height: "100vh", alignContent: "center" }}>
        <h1>This page is locked</h1>
        <p>Open the app with its start command. The address it prints signs you in.</p>
      </div>
    `;
  }
  if (!state.ready) return null;
  const Page = PAGES[state.page];
  const isGraph = task && state.graphOf === task.id && state.laneKey === "main";
  const hasPanel = task && panel && !isGraph; // the graph has a side panel of its own
  return html`
    <div
      class=${`app ${hasPanel ? "with-panel" : ""} ${wide ? "wide-panel" : ""} ${narrowMenu ? "show-sidebar" : ""} ${sidebar ? "" : "no-sidebar"}`}
    >
      ${narrowMenu && html`<button class="nav-shade" aria-label="Close sidebar" type="button" onClick=${()=>setNarrowMenu(false)}></button>`}
      <${Sidebar} close=${() => setNarrowMenu(false)} />
      <main class="main" inert=${narrowMenu} data-page=${state.page}>
        ${!state.connected && html`
          <div class="offline" role="status">
            ${desktop ? "The app's engine room is starting again. This takes a moment." : "The app's server is not running. Start it again and this page reconnects by itself."}
          </div>
        `}
        ${task
          ? html`
            <${TaskView} key=${task.id} task=${task} panel=${panel} togglePanel=${() => setPanel(!panel)} />
          `
          : html`
            ${Page && html`<div class="topbar bare"><${SidebarButton} /></div>`}
            <${Guard} key=${state.page}>${Page ? html`<${Page} />` : html`<${StartPage} />`}</ />
          `}
      </main>
      ${hasPanel && html`<${Guard} key=${task.id}><${Panel} task=${task} close=${() => setPanel(false)} /></ />`}
    </div>
    ${[
      ["picking", ModelPicker],
      ["keyFor", KeyDialog],
      ["setup", SetupDialog],
      ["palette", Palette],
    ].map(
      ([name, Part]) =>
        state[name] &&
        html`
          <${Guard}
            key=${name}
            onError=${(error) => (set({ [name]: undefined }), toast(`That could not be shown: ${error.message}`, "bad"))}
          ><${Part} run=${run} /></ />
        `,
    )}
    <div class="toasts" role="status" ref=${toasts} popover="manual">
      ${state.toasts.map(({ id, text, tone }) => html`
        <div key=${id} class=${`toast ${tone}`}>
          <span>${text}</span>
          <${IconButton} icon="close" tipKey="close" onClick=${() => dismissToast(id)} />
        </div>
      `)}
    </div>
    <div class="sr" role="status">${state.said}</div>
    ${state.deleting && html`<${DeleteTask} id=${state.deleting} />`}
    <${ExplainBanner} />
  `;
}

function ExplainBanner() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const listen = (event) => setOn(event.detail);
    document.addEventListener("explaining", listen);
    return () => document.removeEventListener("explaining", listen);
  }, []);
  return (
    on &&
    html`
      <div class="explain-banner" role="status">
        Click anything outlined to see what it does. Press Esc when you are done.
      </div>
    `
  );
}

/**
 * An entry of the task list. Memoized, because there can be hundreds, and otherwise all of
 * them would render again with every token.
 */
const TaskItem = memo(
  ({ task, isCurrent, onOpen, archived }) => html`
    <div class="task-entry">
    <button
      type="button"
      class="nav-item"
      aria-current=${isCurrent}
      onClick=${() => onOpen(task.id)}
      ...${tip(archived ? "restoreTask" : "taskItem")}
    >
      <span class=${`dot ${task.status === "idle" && task.yourTurn ? "waiting" : task.status}`}></span>
      <span class="clip" style=${{ flex: 1 }}>${task.title}</span>
      <small>
        ${{ waiting: "asks", running: "working" }[task.status] ?? (task.yourTurn ? "your turn" : ago(task.updatedAt).replace(" ago", ""))}
      </small>
    </button>
    <${IconButton} class="task-remove" icon="trash" tipKey="deleteTask" aria-label=${`Delete ${task.title}`} onClick=${() => set({ deleting: task.id })} />
    </div>
  `,
  (a, b) => a.archived === b.archived && a.task === b.task && a.isCurrent === b.isCurrent && a.minute === b.minute,
);

function DeleteTask({ id }) {
  const task = taskNow(id) ?? state.archived.find(entry => entry.id === id);
  const [busy, setBusy] = useState(false);
  if (!task) return null;
  const close = () => set({ deleting: undefined });
  const remove = async () => {
    setBusy(true);
    try {
      const { missed } = await api("deleteTask", { taskId: id });
      close();
      if (missed) toast("Task removed from the list. Some saved task data could not be cleared.", "warn");
      else toast("Task deleted.");
    } catch (error) {
      toast(error.message, "bad");
      setBusy(false);
    }
  };
  return html`
    <${Dialog} title="Delete task?" keeps onClose=${close}>
      <div class="stack delete-task">
        <b class="wrap-text">${task.title}</b>
        <p>This permanently removes the conversation, queued messages, saved training examples and unchosen race copies. Project files, shared checkpoints, findings, activity and spending records stay in place.</p>
        ${task.status !== "idle" && html`<p class="notice">Stop this task before deleting it. You can review your changes first.</p>`}
        <div class="row wrap">
          <button type="button" class="button" autofocus onClick=${close}>Cancel</button>
          ${!task.archived && html`<button type="button" class="button" disabled=${busy} ...${tip("archive")}
            onClick=${async () => { if (await attempt("updateTask", {taskId:id, patch:{archived:true}})) close(); }}>Archive instead</button>`}
          ${task.status === "idle"
            ? html`<button type="button" class="button destructive push" disabled=${busy} onClick=${remove} ...${tip("deleteTask")}>
                <${Icon} name="trash" />Delete task</button>`
            : html`<button type="button" class="button danger push" onClick=${() => attempt("stop", {taskId:id})} ...${tip("stop")}>Stop task</button>`}
        </div>
      </div>
    </${Dialog}>
  `;
}

function Sidebar({ close }) {
  const [query, setQuery] = useState("");
  const [archive, setArchive] = useState(false);
  const archived = archive && state.archived.length > 0;
  const list = archived ? state.archived : state.tasks;
  const matching = list.filter(task => `${task.title} ${task.cwd ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()));
  const restore = async id => {
    if (await attempt("updateTask", {taskId:id, patch:{archived:false}})) {
      setArchive(false);
      setQuery("");
      openIt(id);
    }
  };
  const minute = Math.floor(Date.now() / 60_000); // forces a re-render every minute, for the relative times
  const openIt = (id) => (openTask(id), close());
  const open = (page, more) => (go(page, more), close());
  const link = (page, icon, name, words, more) =>
    html`
      <button
        type="button"
        class="nav-item"
        aria-current=${state.page === page}
        onClick=${() => open(page, more)}
        ...${tip(words)}
      ><${Icon} name=${icon} />${name}</button>
    `;
  return html`
    <nav class="sidebar" aria-label="Main">
      <div class="brand">
        <span class="brand-mark"><img src="/icon.svg" width="34" height="34" alt=""/></span>
        <span class="brand-name">${NAME}</span>
        <span class="push row" style=${{ gap: "2px" }}>
          <${IconButton} icon="search" tipKey="palette" onClick=${() => run("palette")} />
          <span data-always-works>
            <${IconButton} icon="help" tipKey="explain" onClick=${() => run("explain")} />
          </span>
        </span>
      </div>
      <button type="button" class="button primary" onClick=${() => open("task")} ...${tip("newTask")}>
        <${Icon} name="plus" />
        New task
        ${desktop && html`<kbd class="push">${keys("Mod+N")}</kbd>`}
      </button>
      <div class="task-library">
        <div class="nav-heading row">
          ${archived ? "Archived" : "Tasks"} <span class="num">${list.length}</span>
          ${state.archived.length > 0 && html`<button type="button" class="quiet push" ...${tip("archives")} onClick=${() => { setArchive(!archived); setQuery(""); }}>${archived ? "Back" : "Archived"}</button>`}
        </div>
        ${(list.length > 4 || query) && html`<input type="search" aria-label="Filter tasks" placeholder="Filter tasks…" value=${query} onInput=${event=>setQuery(event.target.value)} ...${tip("taskFilter")} />`}
      </div>
      <div class="nav-list">
        ${matching.map((task) => html`
          <${TaskItem}
            key=${task.id}
            task=${task}
            isCurrent=${state.page === "task" && state.taskId === task.id}
            minute=${minute}
            archived=${archived}
            onOpen=${archived ? restore : openIt}
          />
        `)}
        ${!matching.length && html`<p class="muted small task-empty">${query ? "No matching tasks." : "Your recent tasks will appear here."}</p>`}
      </div>
      <div class="nav-links">
        ${link("tools", "wrench", "Tools", "navTools")}
        ${link("security", "shield", "Security work", state.windows ? "navReports" : "navSecurity")}
        ${link("activity", "clock", "Activity", "navActivity")}
        ${link("models", "layers", "Models and keys", "navModels")} ${link("insights", "chart", "Spending", "navSpending")}
        ${link("settings", "gear", "Settings", "navSettings")}
      </div>
    </nav>
  `;
}

/** -> the mode to select. The graph that a task was started with may have been deleted since. */
function modeNow(id) {
  if (id === "flow:hardening") return "fix"; // until version 1.0 there were two of the same
  const isThere = (mode) => state.modes.some((entry) => entry.id === mode);
  return isThere(id) ? id : isThere(id.slice(5)) ? id.slice(5) : "solo";
}

/** Changes options of a task. The page shows them at once, and takes them back if that fails. */
async function changeTask({ id }, patch) {
  const put = (values) =>
    set({ tasks: state.tasks.map((task) => (task.id === id ? { ...task, ...values } : task)) });
  const task = taskNow(id);
  if (!task) return;
  const before = Object.fromEntries(Object.keys(patch).map((key) => [key, task[key]]));
  put(patch);
  try {
    await api("updateTask", { taskId: id, patch });
  } catch (error) {
    const now = taskNow(id);
    if (now) put(Object.fromEntries(Object.entries(before).filter(([key])=>now[key]===patch[key])));
    toast(error.message, "bad");
  }
}

function TaskView({ task, panel, togglePanel }) {
  const [text, setText] = useDraft(task.id, "", task.id);
  const change = (patch) => changeTask(task, patch);
  const options = { ...task, mode: modeNow(task.mode) };
  const work = useWork(options, change);
  const isGraph = state.graphOf === task.id && state.laneKey === "main";
  useEffect(()=>rememberGraph(task.id, state.graphOf===task.id),[task.id,state.graphOf]);
  const { runs = {} } = state.views[task.id] ?? {};
  const lastRun = Object.values(runs).findLast((run) => run.flow && !run.undone);
  const run = lastRun?.status==="running" ? lastRun : runs[state.graphRun] ?? lastRun;
  const lane = task.lanes.find((entry) => entry.key === state.laneKey);
  const [title, setTitle] = useState(task.title);
  useEffect(()=>setTitle(task.title),[task.title]);
  useEffect(() => {
    // After an undo, put the request back into the input so it can be edited and sent again.
    if (state.refill?.taskId !== task.id) return;
    if (!text) setText(state.refill.text ?? "");
    set({ refill: undefined });
  }, [state.refill]);
  return html`
    <header class="topbar">
      <${SidebarButton} />
      ${state.laneKey !== "main" && html`
        <button
          type="button"
          class="button"
          onClick=${() => set({ laneKey: "main" })}
          ...${tip("backToMain")}
        ><${Icon} name="back" />Back</button>
        <h1 class="clip">${lane?.label}</h1>
      `}
      ${state.laneKey === "main" && html`
        <${Switch}
          label="What to show of this task"
          value=${isGraph ? "graph" : "talk"}
          onPick=${(view) => set({ graphOf: view === "graph" ? task.id : undefined, graphRun: undefined })}
          views=${[
            ["talk", "file", "Chat", "viewTalk"],
            ["graph", "graph", "Graph", "viewTaskGraph"],
          ]}
        />
      `}
      ${state.laneKey === "main" && html`
        <input
          class="title-field"
          aria-label="Task name"
          ...${tip("taskName")}
          value=${title}
          onInput=${(event) => setTitle(event.target.value)}
          onBlur=${(event) => {
            const next=event.currentTarget.value.trim() || task.title;
            setTitle(next);
            if(next!==task.title) change({title:next});
          }}
          onKeyDown=${(event) => {
            if(event.isComposing) return;
            if(event.key==="Escape") event.currentTarget.value=task.title;
            if(["Escape","Enter"].includes(event.key)) event.currentTarget.blur();
          }}
        />
      `}
      <span class="push row">
        <button
          type="button"
          class="quiet clip"
          onClick=${() => desktop?.reveal(task.cwd)}
          ...${customTip("Project folder", `${task.cwd}${desktop ? "\nClick to show this folder." : ""}`)}
        >${folderName(task.cwd)}</button>
        ${task.spent > 0 && html`
          <span class="chip num" ...${tip("cost")}>
            ${money(task.spent)}
            ${task.cap ? ` of ${money(task.cap)}` : ""}
          </span>
        `}
        <${IconButton} icon="trash" tipKey="deleteTask" onClick=${() => set({deleting:task.id})} />
        ${!isGraph && html`<${IconButton} icon="chart" tipKey="panelToggle" aria-pressed=${panel} onClick=${togglePanel} />`}
      </span>
    </header>
    ${isGraph ? html`
      <${Guard}>
        <${GraphView}
          work=${work}
          options=${options}
          change=${change}
          run=${run?.status === "running" && task.status === "idle" ? { ...run, status: "stopped" } : run}
          isPast=${Boolean(runs[state.graphRun])}
          toChat=${() => set({ graphOf: undefined })}
        />
      </ />
    ` : html`<${Guard}><${Transcript} key=${`${task.id} ${state.laneKey}`} task=${task} /></ />`}
    <div class="composer-area">
      <${Approvals} task=${task} />
      ${state.laneKey === "main"
        ? html`
          <${Composer}
            work=${work}
            task=${task}
            options=${options}
            change=${change}
            text=${text}
            setText=${setText}
            runs=${isGraph}
          />
        `
        : html`<p class="composer-hint">This is one step's own conversation. Go back to ask for more.</p>`}
    </div>
  `;
}

// A file dropped outside the input must not replace the page. Setup files are imported
// wherever they are dropped.
addEventListener("dragover", (event) => event.preventDefault());
addEventListener("drop", async (event) => {
  if (event.defaultPrevented) return;
  event.preventDefault();
  const setup = [...event.dataTransfer.files].find(({ name }) => /\.manyrein$/i.test(name));
  if (setup) importSetup({ name: setup.name, text: await setup.text() });
});

if (desktop) document.documentElement.dataset.shell = isMac ? "mac" : desktop.platform === "win32" ? "windows" : "other";
desktop?.onCommand(run);
addEventListener("blur", () => document.documentElement.classList.add("unfocused"));
addEventListener("focus", () => document.documentElement.classList.remove("unfocused"));
startTips();
render(html`<${App} />`, document.getElementById("app"));
connect();
