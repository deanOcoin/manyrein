// The frame around everything: sidebar, task view and dialogs.
import { Composer } from "./composer.mjs";
import { KeyDialog, ModelPicker, ModelsPage } from "./models.mjs";
import { SettingsPage, SpendingPage, StartPage } from "./pages.mjs";
import { Panel } from "./panel.mjs";
import { SecurityPage } from "./security.mjs";
import { attempt, connect, dismissToast, openTask, set, state, useDraft, useStore } from "./store.mjs";
import { setExplaining, startTips } from "./tips.mjs";
import { Approvals, Transcript } from "./transcript.mjs";
import { Icon, IconButton, ago, customTip, html, money, render, tip, useEffect, useRef, useState } from "./ui.mjs";

const NAME = document.title;

function App() {
  useStore();
  const [panel, setPanel] = useState(innerWidth > 1240);
  const [sidebar, setSidebar] = useState(false);
  useEffect(() => {
    // Beside the conversation when there is room, never on top of it uninvited.
    const roomy = matchMedia("(min-width: 1101px)");
    const adapt = () => setPanel(roomy.matches);
    roomy.addEventListener("change", adapt);
    return () => roomy.removeEventListener("change", adapt);
  }, []);
  const task = state.page === "task" && state.tasks.find((entry) => entry.id === state.taskId);
  useEffect(() => {
    const { theme } = state.settings;
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
  }, [state.settings.theme]);
  const toasts = useRef();
  useEffect(() => {
    if (!state.toasts.length) return;
    toasts.current?.hidePopover(); // shown again, it lies above a dialog that opened meanwhile
    toasts.current?.showPopover();
  }, [state.toasts]);
  if (state.locked) {
    return html`<div class="welcome" style=${{ height: "100vh", alignContent: "center" }}><h1>This page is locked</h1><p>Open the app with its start command. The address it prints signs you in.</p></div>`;
  }
  if (!state.ready) return null;
  const pages = { models: ModelsPage, security: SecurityPage, insights: SpendingPage, settings: SettingsPage };
  const Page = pages[state.page];
  return html`
    <div class=${`app ${task && panel ? "with-panel" : ""} ${sidebar ? "show-sidebar" : ""}`}>
      <${Sidebar} close=${() => setSidebar(false)} />
      <main class="main">
        ${!state.connected && html`<div class="offline" role="status">The app's server is not running. Start it again and this page reconnects by itself.</div>`}
        ${task
          ? html`<${TaskView} key=${task.id} task=${task} panel=${panel} togglePanel=${() => setPanel(!panel)} openSidebar=${() => setSidebar(true)} />`
          : html`<div class="only-narrow topbar"><${IconButton} icon="steps" tipKey="menu" onClick=${() => setSidebar(true)} /></div>${Page ? html`<${Page} />` : html`<${StartPage} />`}`}
      </main>
      ${task && panel && html`<${Panel} task=${task} close=${() => setPanel(false)} />`}
    </div>
    ${state.picking && html`<${ModelPicker} />`}
    ${state.keyFor && html`<${KeyDialog} />`}
    <div class="toasts" role="status" ref=${toasts} popover="manual">
      ${state.toasts.map(({ id, text, tone }) => html`<div key=${id} class=${`toast ${tone}`}><span>${text}</span><${IconButton} icon="close" tipKey="close" onClick=${() => dismissToast(id)} /></div>`)}
    </div>
    <div class="sr" role="status">${state.said}</div>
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
  return on && html`<div class="explain-banner" role="status">Click anything outlined to see what it does. Press Esc when you are done.</div>`;
}

function Sidebar({ close }) {
  const go = (page) => (set({ page, taskId: null }), close());
  const link = (page, icon, name, words) => html`<button type="button" class="nav-item" aria-current=${state.page === page} onClick=${() => go(page)} ...${tip(words)}><${Icon} name=${icon} />${name}</button>`;
  return html`
    <nav class="sidebar" aria-label="Main">
      <div class="brand"><${Logo} />${NAME}
        <span class="push" data-always-works><${IconButton} icon="help" tipKey="explain" onClick=${() => setExplaining(!document.documentElement.classList.contains("explaining"))} /></span>
      </div>
      <button type="button" class="button primary" onClick=${() => go("task")} ...${tip("newTask")}><${Icon} name="plus" />New task</button>
      <div class="nav-list">
        ${state.tasks.length > 0 && html`<div class="nav-heading">Tasks</div>`}
        ${state.tasks.map(
          (task) => html`
            <button type="button" key=${task.id} class="nav-item" aria-current=${state.page === "task" && state.taskId === task.id} onClick=${() => (openTask(task.id), close())} ...${tip("taskItem")}>
              <span class=${`dot ${task.status === "idle" && task.yourTurn ? "waiting" : task.status}`}></span><span class="clip" style=${{ flex: 1 }}>${task.title}</span><small>${{ waiting: "asks", running: "working" }[task.status] ?? (task.yourTurn ? "your turn" : ago(task.updatedAt).replace(" ago", ""))}</small>
            </button>
          `,
        )}
        ${!state.tasks.length && html`<p class="muted small" style=${{ padding: "8px" }}>Your tasks will be listed here.</p>`}
      </div>
      <div>
        ${link("models", "layers", "Models and hosts", "navModels")} ${link("security", "shield", "Security work", "navSecurity")}
        ${link("insights", "chart", "Spending", "navSpending")} ${link("settings", "gear", "Settings", "navSettings")}
      </div>
    </nav>
  `;
}

const Logo = () => html`<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" stroke-width="2.2"><path d="M8 3.5h8a4.500 4.500 0 0 1 0 9H8a4 4 0 0 0 0 8h9" /></svg>`;

function TaskView({ task, panel, togglePanel, openSidebar }) {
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
    if (!confirm(`Remove "${task.title}" from the list? If it is still working, it stops. Its files stay as they are.`)) return;
    change({ archived: true });
    set({ taskId: null });
  };
  return html`
    <header class="topbar">
      <span class="only-narrow"><${IconButton} icon="steps" tipKey="menu" onClick=${openSidebar} /></span>
      ${state.laneKey !== "main" && html`<button type="button" class="button" onClick=${() => set({ laneKey: "main" })} ...${tip("backToMain")}><${Icon} name="back" />Back</button><h1 class="clip">${lane?.label}</h1>`}
      ${state.laneKey === "main" && html`<input class="clip" style=${{ border: 0, background: "none", fontWeight: 620, padding: 0, flex: 1 }} aria-label="Task name" ...${tip("taskName")} value=${title} onInput=${(event) => setTitle(event.target.value)} onBlur=${() => title.trim() && title !== task.title && change({ title: title.trim() })} />`}
      <span class="push row">
        <span class="muted small clip" ...${customTip("Project folder", task.cwd)}>${task.cwd.split("/").at(-1)}</span>
        ${task.spent > 0 && html`<span class="chip num" ...${tip("cost")}>${money(task.spent)}${task.cap ? ` of ${money(task.cap)}` : ""}</span>`}
        <${IconButton} icon="trash" tipKey="archive" onClick=${archive} />
        <${IconButton} icon="chart" tipKey="panelToggle" aria-pressed=${panel} onClick=${togglePanel} />
      </span>
    </header>
    <${Transcript} task=${task} />
    <div class="composer-area">
      <${Approvals} task=${task} />
      ${state.laneKey === "main"
        ? html`<${Composer} task=${task} options=${task} change=${change} text=${text} setText=${setText} />`
        : html`<p class="composer-hint">This is one step's own conversation. Go back to ask for more.</p>`}
    </div>
  `;
}

startTips();
render(html`<${App} />`, document.getElementById("app"));
connect();
