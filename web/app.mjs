// The frame around everything: sidebar, task view, pages and dialogs.
import { ActivityPage } from "./activitypage.mjs";
import { Approvals } from "./approvals.mjs";
import { Composer } from "./composer.mjs";
import { FlowsPage } from "./flowspage.mjs";
import { KeyDialog, ModelPicker, ModelsPage } from "./models.mjs";
import { desktop, pickFolder } from "./native.mjs";
import { SettingsPage, SpendingPage, StartPage, startOptions } from "./pages.mjs";
import { Palette } from "./palette.mjs";
import { Panel } from "./panel.mjs";
import { SecurityPage } from "./security.mjs";
import { SetupDialog, importSetup, saveSetup } from "./setups.mjs";
import {
  attempt,
  connect,
  dismissToast,
  openTask,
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
  Guard,
  Icon,
  IconButton,
  ago,
  customTip,
  html,
  memo,
  money,
  render,
  tip,
  useEffect,
  useRef,
  useState,
} from "./ui.mjs";

const NAME = document.title;
const PAGES = {
  models: ModelsPage,
  security: SecurityPage,
  insights: SpendingPage,
  settings: SettingsPage,
  flows: FlowsPage,
  tools: ToolsPage,
  activity: ActivityPage,
};

// -------------------------------------------------------------- commands

const go = (page, more) => set({ page, taskId: null, ...more });

/** Everything that the menu bar, the palette and the shortcuts can ask for. */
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
    flows: () => go("flows", { flowId: undefined }),
    tools: () => go("tools"),
    palette: () => set({ palette: !state.palette }),
    sidebar: () => document.dispatchEvent(new Event("flip-sidebar")),
    panel: () => document.dispatchEvent(new Event("flip-panel")),
    stop: () => task && attempt("stop", { taskId: task.id }),
    "previous-task": () => step(-1),
    "next-task": () => step(1),
    explain: () => setExplaining(!document.documentElement.classList.contains("explaining")),
    "save-setup": () => {
      const flow = state.page === "flows" && state.flows.find((entry) => entry.id === state.flowId);
      saveSetup(flow ? { mode: `flow:${flow.id}` } : (task ?? startOptions()), flow || undefined);
    },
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

/** In a browser only those that it leaves to pages; the desktop app has a menu bar with all of them. */
const SHORTCUTS = { k: "palette", b: "sidebar", ".": "stop" };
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
  const [narrowMenu, setNarrowMenu] = useState(false); // over the page, where there is no room beside it
  const [sidebar, setSidebar] = useState(localStorage.getItem("sidebar") !== "off");
  const [wide, setWide] = useState(false); // more room for the panel, such as for a page in it
  useEffect(() => {
    // Beside the conversation when there is room, never on top of it uninvited.
    const roomy = matchMedia("(min-width: 1101px)");
    const adapt = () => setPanel(roomy.matches);
    const flipSidebar = () =>
      innerWidth <= 720
        ? setNarrowMenu((on) => !on)
        : setSidebar((on) => (localStorage.setItem("sidebar", on ? "off" : "on"), !on));
    const flipPanel = () => setPanel((on) => !on);
    const flipWidth = () => setWide((on) => !on);
    roomy.addEventListener("change", adapt);
    document.addEventListener("flip-sidebar", flipSidebar);
    document.addEventListener("flip-panel", flipPanel);
    document.addEventListener("widen-panel", flipWidth);
    return () => (
      roomy.removeEventListener("change", adapt),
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
    toasts.current?.hidePopover(); // shown again, it lies above a dialog that opened meanwhile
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
  const isEditor = state.page === "flows" && state.flowId;
  return html`
    <div
      class=${`app ${task && panel ? "with-panel" : ""} ${wide ? "wide-panel" : ""} ${narrowMenu ? "show-sidebar" : ""} ${sidebar ? "" : "no-sidebar"}`}
    >
      <${Sidebar} close=${() => setNarrowMenu(false)} />
      <main class="main">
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
            ${!isEditor && html`<div class="topbar bare"><${SidebarButton} /></div>`}
            <${Guard} key=${state.page}>${Page ? html`<${Page} />` : html`<${StartPage} />`}</ />
          `}
      </main>
      ${task && panel && html`<${Guard} key=${task.id}><${Panel} task=${task} close=${() => setPanel(false)} /></ />`}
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
    <${ExplainBanner} />
  `;
}

const SidebarButton = () =>
  html`
    <span class="sidebar-button">
      <${IconButton} icon="sidebar" tipKey="sidebar" onClick=${() => run("sidebar")} />
    </span>
  `;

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

/** One line of the list. There can be hundreds, and while a model writes, everything else would be drawn again with every word. */
const TaskItem = memo(
  ({ task, isCurrent, onOpen }) => html`
    <button
      type="button"
      class="nav-item"
      aria-current=${isCurrent}
      onClick=${() => onOpen(task.id)}
      ...${tip("taskItem")}
    >
      <span class=${`dot ${task.status === "idle" && task.yourTurn ? "waiting" : task.status}`}></span>
      <span class="clip" style=${{ flex: 1 }}>${task.title}</span>
      <small>
        ${{ waiting: "asks", running: "working" }[task.status] ?? (task.yourTurn ? "your turn" : ago(task.updatedAt).replace(" ago", ""))}
      </small>
    </button>
  `,
  (a, b) => a.task === b.task && a.isCurrent === b.isCurrent && a.minute === b.minute,
);

function Sidebar({ close }) {
  const minute = Math.floor(Date.now() / 60_000); // how long ago something was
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
        <${Logo} />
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
      </button>
      <div class="nav-list">
        ${state.tasks.length > 0 && html`<div class="nav-heading">Tasks</div>`}
        ${state.tasks.map((task) => html`
          <${TaskItem}
            key=${task.id}
            task=${task}
            isCurrent=${state.page === "task" && state.taskId === task.id}
            minute=${minute}
            onOpen=${openIt}
          />
        `)}
        ${!state.tasks.length && html`<p class="muted small" style=${{ padding: "8px" }}>Your tasks will be listed here.</p>`}
      </div>
      <div class="nav-links">
        ${link("flows", "graph", "Flows", "navFlows", { flowId: undefined })} ${link("tools", "wrench", "Tools", "navTools")}
        ${link("security", "shield", "Security work", "navSecurity")} ${link("activity", "clock", "Activity", "navActivity")}
        ${link("models", "layers", "Models and keys", "navModels")} ${link("insights", "chart", "Spending", "navSpending")}
        ${link("settings", "gear", "Settings", "navSettings")}
      </div>
    </nav>
  `;
}

const Logo = () =>
  html`
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" stroke-width="2.2">
      <path d="M8 3.5h8a4.500 4.500 0 0 1 0 9H8a4 4 0 0 0 0 8h9" />
    </svg>
  `;

/** The flow that a task worked with can be deleted, or be the graph of a way of working. */
function modeNow(id) {
  const isThere = (mode) => state.modes.some((entry) => entry.id === mode);
  return isThere(id) ? id : isThere(id.slice(5)) ? id.slice(5) : "solo";
}

function TaskView({ task, panel, togglePanel }) {
  const [text, setText] = useDraft(task.id);
  const change = (patch) => attempt("updateTask", { taskId: task.id, patch });
  const lane = task.lanes.find((entry) => entry.key === state.laneKey);
  const [title, setTitle] = useState(task.title);
  useEffect(() => {
    // After an undo, the request comes back to be changed and sent again.
    if (state.refill?.taskId !== task.id) return;
    if (!text) setText(state.refill.text ?? "");
    set({ refill: undefined });
  }, [state.refill]);
  const archive = () => {
    if (
      !confirm(
        `Remove "${task.title}" from the list? If it is still working, it stops. Its files stay as they are.`,
      )
    )
      return;
    change({ archived: true });
    set({ taskId: null });
  };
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
        <input
          class="title-field"
          aria-label="Task name"
          ...${tip("taskName")}
          value=${title}
          onInput=${(event) => setTitle(event.target.value)}
          onBlur=${() => title.trim() && title !== task.title && change({ title: title.trim() })}
          onKeyDown=${(event) => event.key === "Enter" && event.target.blur()}
        />
      `}
      <span class="push row">
        <button
          type="button"
          class="quiet clip"
          onClick=${() => desktop?.reveal(task.cwd)}
          ...${customTip("Project folder", `${task.cwd}${desktop ? "\nClick to show it in the Finder." : ""}`)}
        >${task.cwd.split("/").at(-1)}</button>
        ${task.spent > 0 && html`
          <span class="chip num" ...${tip("cost")}>
            ${money(task.spent)}
            ${task.cap ? ` of ${money(task.cap)}` : ""}
          </span>
        `}
        <${IconButton} icon="trash" tipKey="archive" onClick=${archive} />
        <${IconButton} icon="chart" tipKey="panelToggle" aria-pressed=${panel} onClick=${togglePanel} />
      </span>
    </header>
    <${Guard}><${Transcript} key=${`${task.id} ${state.laneKey}`} task=${task} /></ />
    <div class="composer-area">
      <${Approvals} task=${task} />
      ${state.laneKey === "main"
        ? html`
          <${Composer}
            task=${task}
            options=${{ ...task, mode: modeNow(task.mode) }}
            change=${change}
            text=${text}
            setText=${setText}
          />
        `
        : html`<p class="composer-hint">This is one step's own conversation. Go back to ask for more.</p>`}
    </div>
  `;
}

// A file that misses the field for requests must not replace the page. A setup is meant to be imported, wherever it lands.
addEventListener("dragover", (event) => event.preventDefault());
addEventListener("drop", async (event) => {
  if (event.defaultPrevented) return;
  event.preventDefault();
  const setup = [...event.dataTransfer.files].find(({ name }) => /\.manyrein$/i.test(name));
  if (setup) importSetup({ name: setup.name, text: await setup.text() });
});

if (desktop) document.documentElement.dataset.shell = desktop.platform === "darwin" ? "mac" : "other";
desktop?.onCommand(run);
addEventListener("blur", () => document.documentElement.classList.add("unfocused"));
addEventListener("focus", () => document.documentElement.classList.remove("unfocused"));
startTips();
render(html`<${App} />`, document.getElementById("app"));
connect();
