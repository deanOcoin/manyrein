// The start screen, spending and settings.
import { fillRoles, suggestModel } from "./choices.mjs";
import {
  Composer,
  EffortMenu,
  ModeMenu,
  chooseMode,
  groupsFor,
  keepOptions,
  reasoningOf,
  modeTip,
  startOptions,
  withMode,
} from "./composer.mjs";
import { collections, matching, profile, section } from "./workflow-library.mjs";
import { Horizon, Planet } from "./reasoning.mjs";
import { Builder } from "./flow-builder.mjs";
import { GraphView } from "./flow-editor.mjs";
import { Origin } from "./flow-inspector.mjs";
import { KINDS } from "./flow-rules.mjs";
import { lineOf } from "./flow-view.mjs";
import { desktop, pickFolder, saveFile } from "./native.mjs";
import { toolOf } from "./results.mjs";
import { SetupButtons } from "./setups.mjs";
import { api, attempt, removeFlow, set, state, toast, useDraft } from "./store.mjs";
import { askToNotify, hostName, modelName } from "./transcript.mjs";
import {
  Icon,
  IconButton,
  SidebarButton,
  Switch,
  TextField,
  ago,
  customTip,
  html,
  money,
  memo,
  tip,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "./ui.mjs";
import { modeOf, showView, useOrigin, useWork } from "./work.mjs";

const STARTERS = [
  [
    "Explain this project",
    "Give me a tour of this project: what it does, how it is organized, how to run it, and the three files I should read first.",
  ],
  ["Find a bug", "Look for a real bug in this project. Prove it with a failing test, then fix it."],
  [
    "Review my changes",
    "Review my uncommitted changes. Look for bugs, missing cases and anything that could break existing behavior. Do not change files.",
  ],
  [
    "Write missing tests",
    "Find the most important code here without tests and add a few focused ones. Run them.",
  ],
];
const SECURITY_STARTERS = [
  [
    "Access control",
    "Test whether one user can see or change another user's data. Look at every route that takes an id.",
  ],
  [
    "Injection",
    "Follow input from outside to databases, shells, templates and file paths. Report only what you can demonstrate.",
  ],
  [
    "Secrets and settings",
    "Look for exposed keys, debug switches, default passwords and unsafe settings in the code and on the in-scope hosts.",
  ],
  [
    "Dependencies",
    "List the dependencies with known vulnerabilities and check which are really reachable from this code.",
  ],
  [
    "AI features",
    "If this project calls a language model, test it for prompt injection, data leaks through tool calls, and unsafe handling of the model's output.",
  ],
];

/**
 * Changes some options. Trust and the check command belong to one folder, so another one starts
 * without them.
 */
const changed = (options, patch) => ({
  ...options,
  ...(Object.hasOwn(patch,"cwd") && patch.cwd !== options.cwd && { trusted: false, check: "", settledFor: undefined }),
  ...patch,
});

/** Applies options from elsewhere, such as a file or another page, on top of the current ones. */
const merged = (options, draft) => {
  const next = changed(options, {
    ...draft,
    models: { ...options.models, ...draft?.models },
    ...(draft?.mode && { findingId: draft.findingId }),
    ...(draft?.engagementId && { lent: undefined }),
  });
  return { ...next, models: fillRoles(next.mode, next.models) };
};

function backToDraft(event) {
  const page = event.currentTarget.closest(".page");
  page.querySelector(".composer textarea")?.focus({ preventScroll: true });
  page.scrollTop = 0;
}

export function StartPage() {
  const [given, setOptions] = useState(() => merged(startOptions(), state.draft));
  const options = withMode(given);
  keepOptions(options);
  const [text, setText] = useDraft("new");
  const hasText = Boolean(text.trim());
  // Simple and Graph replace each other's DOM, but they share one draft.
  const position = useRef();
  const browsing = useRef();
  const [info, setInfo] = useState();
  const change = (patch) => setOptions((now) => changed(now, patch));
  useEffect(() => {
    if (!state.draft) return;
    const { draft } = state;
    setOptions((now) => merged(now, draft));
    set({ draft: undefined });
  }, [state.draft]);
  useEffect(() => {
    // After the first key was added, there is a model to choose.
    const main = suggestModel()?.slug;
    if (main && !options.models.main)
      change({ models: fillRoles(options.mode, { ...options.models, main }) });
  }, [state.models, state.hosts]);
  useEffect(() => {
    const { cwd } = options;
    setInfo(undefined);
    if (!cwd) return;
    let current = true;
    api("folderInfo", { cwd }).then(
      (result) => {
        if (!current) return;
        setInfo(result);
        // Suggest a check command once for each folder, unless there is one already.
        setOptions((now) =>
          now.settledFor === cwd ? now : { ...now, settledFor: cwd, check: now.check || result.check },
        );
      },
      () => {},
    );
    return () => (current = false);
  }, [options.cwd]);
  const work = useWork(options, change);
  const isGraph = state.view === "graph";
  const ready = state.account || state.hosts.some((host) => host.usable);
  const where = html`
    ${(state.needsSandbox || state.needsGit) && html`<${WindowsSetup} />`}
    <${Where} options=${options} change=${change} info=${info} />
  `;
  const composer = html`<${Composer} work=${work} options=${options} change=${change} text=${text} setText=${setText} position=${position} />`;
  return html`
    <div class=${`work ${isGraph ? "as-graph" : ""}`}>
      <header class="topbar">
        <${SidebarButton} />
        <${Switch}
          label="How to show the way of working"
          value=${state.view}
          onPick=${showView}
          views=${[
            ["simple", "steps", "Simple", "viewSimple"],
            ["graph", "graph", "Graph", "viewGraph"],
          ]}
        />
        ${isGraph && html`
          <${ModeMenu} options=${options} change=${change} />
          ${work.isOwn && html`<span class="chip" ...${tip("ownVersion")}>${state.saving ?? "Yours"}</span>`}
        `}
        <span class="push"><${SetupButtons} options=${options} /></span>
      </header>
      ${isGraph ? html`
        <${GraphView} work=${work} options=${options} change=${change} />
        <div class="composer-area">
          ${!ready && html`<${NoKey} />`} ${where} ${composer}
        </div>
      ` : html`
        <div class="page start">
          <div class=${`welcome ${work.isOwn ? "roomy" : ""}`}>
            <header class="start-title">
              <${Horizon} ...${reasoningOf(work, options)} />
              <h1>What should we work on?</h1>
              <button type="button" class="current-flow" onClick=${()=>showView("graph")} ...${tip("viewGraph")}>
                <${Icon} name="graph" /><span class="clip">${work.mode?.name}</span><span class="see-graph">View graph</span><${Icon} name="right" size=${13}/>
              </button>
              <${EffortMenu} work=${work} options=${options} change=${change} banner=${true} />
            </header>
            ${!ready && html`<${FirstKey} />`} ${where}
            <div>${composer}</div>
            ${work.isOwn && html`<${OwnVersion} work=${work} options=${options} change=${change} />`}
            <${WorkflowLibrary} options=${options} change=${change} browsing=${browsing}
              modes=${state.modes} flows=${state.flows} world=${state.world} />
            <section class="row wrap starters">
              <span class="muted small">${hasText ? "Add to request" : "Try a prompt"}</span>
              ${(options.engagementId ? SECURITY_STARTERS : STARTERS).map(([name, prompt]) => html`
                <button
                  type="button"
                  key=${name}
                  class="button"
                  onClick=${(event) => {
                    setText((current) => (current.trim() ? current + "\n\n" + prompt : prompt));
                    backToDraft(event);
                  }}
                  ...${hasText ? customTip("Add to request", prompt) : tip("starter")}
                >${name}</button>
              `)}
            </section>
          </div>
        </div>
      `}
    </div>
  `;
}

/** All ways of working by what matters most, to pick from. The graph view shows the picked one. */
const symbols = {solo:"bolt", lead:"layers", loop:"refresh", relay:"graph", tests:"check", race:"flag", council:"copies", mix:"swap", "flow:research":"search","flow:careful":"steps","flow:bug":"target","flow:panel":"eye"};
// The library includes a preview of each graph. Typing in the request does not change these.
const WorkflowLibrary = memo(Ways, (a,b) =>
  a.options === b.options && a.world === b.world && a.modes === b.modes && a.flows === b.flows);

function Ways({ options, change, browsing }) {
  const [filter, setFilter] = useState(browsing.current?.filter ?? "All");
  const [query, search] = useState(browsing.current?.query ?? "");
  const [building,build]=useState(false);
  // Some choices need more room above, for a check command or the user's changes. The page then
  // scrolls by as much, so that the card stays under the pointer.
  const clicked = useRef();
  useLayoutEffect(() => {
    if (!clicked.current) return;
    const { card, top } = clicked.current;
    clicked.current = undefined;
    const page = card.closest(".page");
    if(page && card.isConnected) page.scrollTop += card.getBoundingClientRect().top - top;
  }, [options.mode]);
  const pick = (id) => (event) => {
    const card = event.currentTarget;
    clicked.current = { card, top: card.getBoundingClientRect().top };
    chooseMode(id, options, change);
  };
  const draw = () => {
    if (options.mode !== "solo") chooseMode("solo", options, change);
    showView("graph");
  };
  const all = groupsFor(options).flatMap(([,modes])=>modes);
  const list = all.filter(matching(query, filter));
  // Keep the search on a round trip through Graph. A selection made in Graph or
  // Find anything can fall outside that search. Reveal it when that happens.
  useLayoutEffect(() => {
    if (browsing.current?.mode !== options.mode && !list.some((mode) => mode.id === options.mode)) {
      setFilter("All");
      search("");
    }
    browsing.current = { mode: options.mode, filter, query };
  }, [options.mode, filter, query]);
  const grouped = Map.groupBy(list, section);
  const filters = useRef();
  // A filter change deep in the library should show its first result.
  const rewind = () => {
    const bar = filters.current;
    const page = bar.closest(".page");
    const header = bar.previousElementSibling;
    const offset = header.getBoundingClientRect().top - page.getBoundingClientRect().top;
    if (offset < 0) page.scrollTop += offset - 12;
  };
  return html`
    <section class="stack library">
      <div class="row wrap">
        <h2>Workflows</h2>
        <span class="muted num" role="status" aria-label="Matching workflows">${list.length}</span>
        <button type="button" class="button push" onClick=${()=>build(true)} ...${tip("buildFlow")}><${Icon} name="plus" />New workflow</button>
      </div>
      <div ref=${filters} class="row wrap filter-bar">
        <div class="collection-tabs" aria-label="Workflow categories">
          ${collections.map(name=>html`
            <button type="button" key=${name} aria-pressed=${filter===name} onClick=${()=>{rewind();setFilter(name)}}>${name}</button>
          `)}
        </div>
        <label class="workflow-search row">
          <${Icon} name="search" size=${15} />
          <input type="search" aria-label="Search workflows" placeholder="Find a workflow" value=${query}
            onInput=${event=>{rewind();search(event.target.value)}}
            onKeyDown=${event=>{
              if(["Enter","ArrowDown"].includes(event.key)){
                event.preventDefault();
                filters.current.parentElement.querySelector(".choices .choice")?.focus();
              }
            }} />
        </label>
      </div>
      ${[...grouped].map(([group,modes])=>html`
        <div key=${group} class="workflow-section">
          ${group!=="Essentials" && html`<h3>${group}<span>${modes.length}</span></h3>`}
          <div class="choices">
            ${modes.map(mode=>{
              const selected=mode.id===options.mode;
              const info=profile(mode);
              return html`
                <article class="library-card" key=${mode.id}>
                  <button type="button" class="choice" data-mode=${mode.id} data-group=${mode.group}
                    aria-pressed=${selected} onClick=${pick(mode.id)} ...${modeTip(mode, options)}>
                    <span class="choice-glyph"><${Icon} name=${symbols[mode.id]??(mode.security?"shield":info.icon)} size=${17}/></span>
                    <div><b>${mode.name}</b><p>${mode.tagline || (mode.base ? "Made from "+modeOf(mode.base)?.name+"." : "Your own graph.")}</p></div>
                    ${mode.example && !selected && html`<small class="choice-facts">${info.labels.join(" · ")}</small>`}
                    ${selected && html`<span class="selected-check"><${Icon} name="check" size=${12}/></span>`}
                  </button>
                  ${mode.example && selected && html`
                    <div class="choice-actions">
                      <button type="button" onClick=${backToDraft}>Go to request</button>
                      <button type="button" onClick=${()=>showView("graph")}>View graph <${Icon} name="right" size=${12}/></button>
                    </div>`}
                </article>`;
            })}
            ${group==="Yours" && !query && html`<${DrawOwn} onClick=${draw} />`}
          </div>
        </div>
      `)}
      ${!query && !grouped.has("Yours") && ["Yours","All"].includes(filter) && html`<div class="choices"><${DrawOwn} onClick=${draw} /></div>`}
      ${!list.length && query && html`<div class="empty">No matching workflows. <button type="button" class="link" onClick=${()=>{search("");setFilter("All");}}>Clear filters</button></div>`}
      ${building && html`<${Builder} options=${options} change=${patch=>{change(patch);showView("graph");}} close=${()=>build(false)} />`}
    </section>
  `;
}

const DrawOwn = ({ onClick }) => html`
  <button type="button" class="choice draw" onClick=${onClick} ...${tip("drawOwn")}>
    <${Icon} name="graph" />
    <b>Draw your own</b>
  </button>
`;

/** Folder and engagement, above the request. */
function Where({ options, change, info }) {
  const pick = (engagementId) =>
    change({
      engagementId: engagementId || undefined,
      lent: undefined, // chosen on purpose now
      ...(!engagementId && modeOf(options.mode)?.security && { mode: "solo" }),
    });
  return html`
    <div class="row wrap where">
      <${FolderPicker} cwd=${options.cwd} change=${change} missing=${info?.exists === false} />
      ${state.engagements.length > 0 &&
      html`
        <label class="row" ...${tip("engagementPick")}>
          <span class="muted small">Engagement</span>
          <select
            style=${{ width: "auto" }}
            value=${options.engagementId ?? ""}
            onChange=${(event) => pick(event.target.value)}
          >
            <option value="">None</option>
            ${state.engagements.map((entry) => html`<option key=${entry.id} value=${entry.id}>${entry.name}</option>`)}
          </select>
        </label>
      `}
    </div>
    ${info?.instructions?.length > 0 &&
    html`
      <label class="check where" ...${tip("trust")}>
        <input
          type="checkbox"
          checked=${options.trusted}
          onChange=${(event) => change({ trusted: event.target.checked })}
        />
        <span>
          Use this folder's own agent instructions (
          ${info.instructions.join(" and ")}
          ). Only for code you trust.
        </span>
      </label>
    `}
  `;
}

/**
 * A graph of the user's own in the simple view: the preset that comes closest, what is
 * different, and the settings of every step.
 */
function OwnVersion({ work, options, change }) {
  const { flow } = work;
  const origin = useOrigin(work, options.models);
  const steps = flow.nodes.filter((node) => !["start", "note"].includes(node.kind));
  const remove = () => {
    if (!confirm(`Delete "${flow.name}"? Tasks that used it keep their results.`)) return;
    change({ mode: origin?.mode.id ?? "solo" });
    removeFlow(flow.id);
  };
  const pick = (node) =>
    set({
      picking: {
        title: `${node.name}: choose a model`,
        current: node.model ?? options.models.main,
        optional: true,
        onPick: (slug) =>
          work.edit((before) => ({
            ...before,
            nodes: before.nodes.map((other) => {
              if (other.id !== node.id) return other;
              const { model, ...rest } = other;
              return slug ? { ...rest, model: slug } : rest;
            }),
          })),
      },
    });
  return html`
    <section class="card own-version" aria-label="Your version">
      <div class="row">
        <${Icon} name="graph" />
        <b class="clip">${flow.name}</b>
        <${IconButton} icon="trash" tipKey="removeFlow" class="push" onClick=${remove} />
      </div>
      ${flow.base && html`<${Origin} origin=${origin} takePlain=${(mode) => change({ mode })} />`}
      <details class="step">
        <summary ...${tip("ownSteps")}>
          <${Icon} name="steps" />
          ${steps.length === 1 ? "The step" : `All ${steps.length} steps`} and who does them
        </summary>
        <ul class="own-steps">
          ${steps.map((node) => html`
            <li key=${node.id}>
              <${Icon} name=${(node.kind === "tool" && toolOf(node.tool)?.pack.icon) || KINDS[node.kind].icon} />
              <span class="clip"><b>${node.name}</b> <span class="muted small">${lineOf(node, options.models.main, options.check)}</span></span>
              ${KINDS[node.kind].fields.includes("model") && html`
                <button type="button" class="menu-button" onClick=${() => pick(node)} ...${tip("flow_model")}>
                  Change model
                </button>
              `}
            </li>
          `)}
        </ul>
      </details>
    </section>
  `;
}

const NoKey = () => html`
  <p class="notice needs">
    <${Icon} name="layers" />
    <span>No model is connected yet.</span>
    <button type="button" class="button push" onClick=${() => set({ keyFor: "nanogpt" })} ...${tip("nanogpt")}>
      Add a NanoGPT key
    </button>
    <button type="button" class="button" onClick=${() => set({ page: "models" })} ...${tip("navModels")}>
      Other hosts
    </button>
  </p>
`;

function WindowsSetup() {
  const [busy, setBusy] = useState(false);
  const setup = async () => {
    setBusy(true);
    if (await attempt("setupSandbox")) toast("The sandbox is ready.");
    setBusy(false);
  };
  if (state.needsGit) return html`
    <p class="notice needs">
      Manyrein needs Git for Windows for checkpoints and Undo. Install it and reopen Manyrein.
      <a href="https://git-scm.com/downloads/win" class="button push" target="_blank" rel="noopener"
        ...${tip("getGit")}>Get Git</a>
    </p>
  `;
  return html`
    <div class="notice needs">
      <${Icon} name="shield" />
      <span>Before the first task, Codex needs an administrator to set up the Windows sandbox.
        It adds local accounts and firewall rules to limit what commands can change and reach.</span>
      <button type="button" class="button push" disabled=${busy} onClick=${setup} ...${tip("setupSandbox")}>
        ${busy ? "Setting up…" : "Set up sandbox"}
      </button>
    </div>
  `;
}

function FolderPicker({ cwd, change, missing }) {
  const pick = async () => {
    const folder = await pickFolder();
    if (folder) change({ cwd: folder });
  };
  const recent = [...new Set(state.tasks.map((task) => task.cwd))].slice(0, 6);
  return html`
    <label class="row" style=${{ flex: "1 1 340px" }} ...${tip("folder")}>
      <${Icon} name="folder" />
      <${TextField}
        list="recent-folders"
        class="mono"
        placeholder=${state.windows ? "C:\\Projects\\my-app" : "/path/to/your/project"}
        aria-label="Project folder"
        aria-invalid=${missing}
        value=${cwd}
        onSave=${(cwd) => change({ cwd })}
      />
      <datalist id="recent-folders">
        ${recent.map((folder) => html`<option key=${folder} value=${folder} />`)}
      </datalist>
    </label>
    ${(!state.windows || desktop) && html`<button type="button" class="button choose-project" onClick=${pick} ...${tip("folder")}>Choose…</button>`}
    ${missing && html`<span class="chip bad">No such folder</span>`}
  `;
}

const FirstKey = () => html`
  <section class="card connect-host">
    <div class="row">
      <span class="ficon"><${Icon} name="layers" /></span>
      <div><h2>Connect your first model</h2>
        <p class="muted">Choose a provider, sign in with a plan, or connect your own server. Keys stay on this computer.</p></div>
    </div>
    <div class="row wrap">
      ${["openai","anthropic","gemini","openrouter","nanogpt"]
        .map(id=>state.hosts.find(host=>host.id===id)).filter(Boolean)
        .map(host=>html`<button type="button" key=${host.id} class="button" onClick=${()=>set({keyFor:host.id})}
          ...${customTip(host.name,host.note??"")}><${Planet} slug=${host.id} size=${20}/>${host.name}</button>`)}
      <button type="button" class="button" onClick=${signIn} ...${tip("chatgpt")}>ChatGPT plan</button>
      <button type="button" class="quiet" onClick=${()=>set({page:"models"})} ...${tip("navModels")}>All providers <${Icon} name="right" size=${12}/></button>
    </div>
  </section>
`;

async function signIn() {
  const result = await attempt("login");
  if (!result?.url) return;
  window.open(result.url, "_blank", "noopener");
  toast("Finish signing in on the OpenAI page. This window updates by itself.");
}

// --------------------------------------------------------------- spending

const day = 24 * 60 * 60_000;

function spendingReport({ ledger, ratings, now }, days, query) {
  // A large ledger often has thousands of requests for the same few models.
  // Resolve each name once, and compute the overview and table for the same snapshot.
  const term = query.toLowerCase().trim();
  const match = new Map();
  const matching = term ? ledger.filter(({ model, host }) => {
    if (!match.has(model))
      match.set(model, [modelName(model), model, hostName(host)].join(" ").toLowerCase().includes(term));
    return match.get(model);
  }) : ledger;
  const since = n => matching.reduce((sum, e) => !n || e.at > now - n * day ? sum + (e.cost ?? 0) : sum, 0);
  const inPeriod = e => !days || e.at > now - days * day;
  const filtered = matching.filter(inPeriod);
  const unpriced = filtered.filter(e => e.cost == null).length;
  const rated = Map.groupBy(ratings.filter(inPeriod), e => e.model);
  const models = [...Map.groupBy(filtered, e => e.model)]
    .map(([slug, entries]) => {
      const sum = key => entries.reduce((total, e) => total + (e[key] ?? 0), 0);
      const mine = rated.get(slug) ?? [];
      return {
        slug,
        host: entries[0].host,
        tasks: new Set(entries.map(e => e.taskId).filter(Boolean)).size,
        requests: entries.length,
        cost: sum("cost"),
        unpriced: entries.filter(e => e.cost == null).length,
        cached: sum("input") ? sum("cached") / sum("input") : null,
        speed: sum("ms") ? sum("output") / (sum("ms") / 1000) : null,
        good: mine.filter(e => e.good).length,
        rated: mine.length,
      };
    })
    .sort((a, b) => b.cost - a.cost);
  const summary = [["Last 24 hours", since(1), "clock"], ["Last 30 days", since(30), "chart"], ["All time", since(0), "coin"]];
  return { summary, total: since(days), models, unpriced, filtered };
}

// Equal time intervals measured backwards from the last refresh, like the period filters.
function SpendingChart({ entries, now, days }) {
  const [inspected, inspect] = useState();
  const series = useMemo(() => {
    const start = days ? now - days * day : entries.reduce((first, e) => Math.min(first, e.at), now - day);
    const slots = days === 1 ? 24 : days || Math.min(48, Math.max(8, Math.ceil((now - start) / day)));
    const width = (now - start) / slots;
    const fmt = new Intl.DateTimeFormat(undefined, {
      month: "short", day: "numeric", ...(width < day && { hour: "numeric", minute: "2-digit" }),
      ...(now - start > 365 * day && { year: "numeric" }),
    });
    const bars = Array.from({ length: slots }, (_, i) => ({
      range: fmt.formatRange(start + i * width, start + (i + 1) * width), cost: 0, requests: 0, unpriced: 0,
    }));
    for (const entry of entries) {
      const bin = bars[Math.min(slots - 1, Math.floor((entry.at - start) / width))];
      if (!bin) continue;
      bin.cost += entry.cost ?? 0;
      bin.requests++;
      if (entry.cost == null) bin.unpriced++;
    }
    return { bars, peak: Math.max(...bars.map(b => b.cost)), from: fmt.format(start), to: fmt.format(now) };
  }, [entries, now, days]);
  const last = series.bars.length - 1;
  const active = Math.min(inspected ?? last, last);
  const { range, requests, cost, unpriced } = series.bars[active];
  const readout = range + " · " + money(cost) + " · " + requests + (requests === 1 ? " request" : " requests")
    + (unpriced ? " · " + unpriced + " unpriced" : "");
  const move = event => {
    const keys = { Home: 0, End: last, ArrowLeft: active-1, ArrowRight: active+1, ArrowUp: active+1, ArrowDown: active-1 };
    if (!Object.hasOwn(keys, event.key)) return;
    event.preventDefault();
    inspect(Math.min(last, Math.max(0, keys[event.key])));
  };
  return html`
    <figure class="cost-plot">
      <div class="cost-bars" role="slider" tabIndex="0" aria-label="Inspect costs by time" aria-valuemin="0"
        aria-valuemax=${last} aria-valuenow=${active} aria-valuetext=${readout}
        onKeyDown=${move} onFocus=${() => inspect(active)} onBlur=${()=>inspect()}
        onPointerLeave=${event=>{if (!event.currentTarget.matches(":focus-visible")) inspect();}}>
        ${series.bars.map(({ cost }, i) => html`
          <span key=${i} data-focus=${inspected != null && active === i}
            onPointerEnter=${()=>inspect(i)} onClick=${()=>inspect(i)}>
            <i style=${{ height: series.peak ? (cost / series.peak) * 100 + "%" : "0%" }} data-paid=${cost > 0}></i>
          </span>`)}
      </div>
      <figcaption class="row muted small">
        ${inspected == null ? html`<span>${series.from}</span>
          <b>Peak ${money(series.peak)}</b><span>${series.to}</span>` : html`<strong>${readout}</strong>`}
      </figcaption>
    </figure>
  `;
}

export function SpendingPage() {
  const [days,period] = useState(0);
  const [query,search] = useState("");
  const [data, setData] = useState();
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    try {
      setData({ ...await api("insights"), now: Date.now() });
    } catch (error) {
      toast(error.message, "bad");
      setData(before => before ?? null);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void refresh(), []);
  const report = useMemo(() => data && spendingReport(data, days, query), [data, days, query, state.models, state.hosts]);
  if (!report) return html`<div class="page"><div class="page-body">
    <header><h1>Spending</h1></header>
    ${data === null ? html`<button type="button" class="button" onClick=${refresh}>Retry loading costs</button>` : "Loading…"}
  </div></div>`;
  const { ledger, swaps } = data;
  const { summary, total, models, unpriced, filtered } = report;
  return html`
    <div class="page">
      <div class="page-body spending-page">
        <header>
          <div class="row">
            <h1>Spending</h1>
            <button class="button push" type="button" onClick=${refresh} disabled=${busy}>
              <${Icon} name="refresh" />${busy ? "Refreshing…" : "Refresh"}
            </button>
          </div>
          <p>Known API costs and estimates on this computer. Totals exclude plan usage and unpriced requests.</p>
        </header>
        <div class="cost-summary" ...${tip("spent")}>
          ${summary.map(([name, value, icon]) => html`
            <div key=${name} class="card stat">
              <b>${money(value)}</b>
              <span>${name}</span>
              <${Icon} name=${icon} size=${17} />
            </div>
          `)}
        </div>
        <div class="row wrap filter-bar">
          <div class="collection-tabs" aria-label="Spending period">
            ${[[1,"24 hours"],[7,"7 days"],[30,"30 days"],[0,"All time"]].map(([n,label])=>html`
              <button key=${n} type="button" aria-pressed=${days===n} onClick=${()=>period(n)}>${label}</button>`)}
          </div>
          <input class="cost-search" type="search" placeholder="Find a model or provider" aria-label="Filter spending" value=${query} onInput=${e=>search(e.target.value)} />
        </div>
        <div class="row wrap">
          <h2>${days === 1 ? "Last 24 hours" : days ? "Last " + days + " days" : "All time"}</h2>
          <span class="muted small">${filtered.length} ${filtered.length === 1 ? "request" : "requests"}${unpriced ? " · "+unpriced+" without a price" : ""}</span>
          <strong class="push num">${money(total)}</strong>
        </div>
        ${models.length
          ? html`
            <${SpendingChart} entries=${filtered} days=${days} now=${data.now} />
            <h2>By model</h2>
            <div class="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Model</th>
                    <th class="num">Tasks</th>
                    <th class="num">Requests</th>
                    <th class="num">Cost</th>
                    <th class="num">Per task</th>
                    <th class="num" ...${tip("cachedShare")}>Cached</th>
                    <th class="num" ...${tip("speed")}>Tokens/s</th>
                    <th class="num" ...${tip("rating")}>Rating</th>
                  </tr>
                </thead>
                <tbody>
                  ${models.map((row) => html`
                    <tr key=${row.slug}>
                      <td><b>${modelName(row.slug)}</b><div class="muted small">${hostName(row.host)}</div></td>
                      <td class="num">${row.tasks}</td>
                      <td class="num">${row.requests}</td>
                      <td class="num">${row.unpriced < row.requests ? money(row.cost) : "—"}
                        ${row.unpriced > 0 && html`<div class="muted small">${row.unpriced} unpriced</div>`}
                        ${row.cost>0 && html`<span class="cost-share" style=${{width:(row.cost/total)*100+"%"}}></span>`}
                      </td>
                      <td class="num">${!row.unpriced && row.tasks ? money(row.cost / row.tasks) : "—"}</td>
                      <td class="num">${row.cached == null ? "—" : Math.round(row.cached * 100) + "%"}</td>
                      <td class="num">${row.speed == null ? "—" : Math.round(row.speed)}</td>
                      <td class="num">
                        ${row.rated ? `${Math.round((row.good / row.rated) * 100)}% of ${row.rated}` : "—"}
                      </td>
                    </tr>
                  `)}
                </tbody>
              </table>
            </div>
          `
          : html`<div class="empty">
              <${Icon} name="chart" size=${24} />
              ${ledger.length?"No requests match these filters.":"Costs will appear after your first metered request."}
              ${ledger.length>0 && html`<button type="button" class="link" onClick=${() => {search(""); period(0);}}>Clear filters</button>`}
            </div>`}
        <section class="stack" ...${tip("swaps")}>
          <h2><${Icon} name="swap" /> Silent model changes</h2>
          ${swaps.length ? swaps.toReversed().map((swap) => html`
            <p key=${swap.at}>
              <b>${swap.name}</b> changed from ${swap.from} to ${swap.to}, noticed ${ago(swap.at)}.
            </p>
          `) : html`
            <p class="muted">
              None noticed so far. When a host puts a different model behind the same name, it is listed here.
            </p>
          `}
        </section>
      </div>
    </div>
  `;
}

// --------------------------------------------------------------- settings

export function SettingsPage() {
  const { settings, account } = state;
  const [section,select]=useState("All");
  const sections=["All","General","Models","Training","About"];
  const show=name=>section==="All" || section===name;
  const save = (patch) => attempt("saveSettings", patch);
  const toggle = (key, name, words) => html`
    <label class="check" ...${tip(words)}>
      <input
        type="checkbox"
        checked=${settings[key]}
        onChange=${(event) => save({ [key]: event.target.checked })}
      />
      <span>${name}</span>
    </label>
  `;
  return html`
    <div class="page">
      <div class="page-body settings-page">
        <header><h1>Settings</h1></header>
        <div class="collection-tabs" aria-label="Settings sections">
          ${sections.map(name=>html`<button type="button" key=${name} aria-pressed=${section===name} onClick=${event=>{select(name);event.currentTarget.closest(".page").scrollTop=0;}}>${name}</button>`)}
        </div>
        ${show("General") && html`<section class="card">
          <h2><${Icon} name="sun" />Appearance and notifications</h2>
          <div class="theme-picker" role="radiogroup" aria-label="Theme" ...${tip("theme")}>
            ${[["system","System"], ["light","Light"], ["dark","Dark"]].map(([id,label]) => html`
              <label key=${id} class="theme-tile" data-swatch=${id}>
                <span class="sky-preview" aria-hidden="true"><i></i><i></i><i></i></span>
                <span class="row">
                  <input type="radio" name="theme" value=${id} checked=${settings.theme===id} onChange=${()=>save({theme:id})} />
                  ${label}
                </span>
              </label>
            `)}
          </div>
          <label class="check" ...${tip("notify")}>
            <input
              type="checkbox"
              checked=${!!settings.notify}
              disabled=${!("Notification" in window) && !settings.notify}
              onChange=${(event) => (event.target.checked ? askToNotify().catch(error=>toast(error.message, "bad")) : save({ notify: false }))}
            />
            <span>Tell me when a task finishes or needs me</span>
          </label>
        </section>
        <section class="card">
          <h2><${Icon} name="shield" />Protection</h2>
          ${toggle("maskSecrets", "Hide passwords and keys from model hosts", "maskSecrets")}
          ${toggle("failover", "Continue on another host when one fails", "failover")}
        </section>`}
        ${show("Models") && html`<section class="card">
          <h2><${Icon} name="layers" />Models and cost</h2>
          <div class="row" ...${tip("expert")}>
            <span style=${{ flex: 1 }}>Expert that other models may ask when they are stuck</span>
            <button
              type="button"
              class="menu-button field"
              onClick=${() => set({ picking: { title: "Who is the expert?", current: settings.expert, optional: true, onPick: (expert) => save({ expert: expert ?? null }) } })}
            >
              <span class="clip">${settings.expert ? modelName(settings.expert) : "Nobody"}</span>
              <${Icon} name="down" size=${13} />
            </button>
          </div>
          <label class="check" ...${tip("foldResults")}>
            <input
              type="checkbox"
              checked=${settings.foldResults !== false}
              onChange=${(event) => save({ foldResults: event.target.checked })}
            />
            <span>Shorten old results in long conversations</span>
          </label>
          ${toggle("economy", "Take the cheapest route on NanoGPT", "economy")}
        </section>`}
        ${show("Training") && html`<${TrainingCard} />`}
        ${show("Models") && html`<section class="card" ...${tip("chatgpt")}>
          <h2><${Icon} name="globe" />ChatGPT plan</h2>
          <p class="muted">
            Use GPT models through your subscription. Your Manyrein sign-in is separate from Codex.
          </p>
          <div class="row">
            ${account ? html`
              <span class="chip ok">Signed in${account.email ? ` as ${account.email}` : ""}</span>
              <button type="button" class="button push" onClick=${() => attempt("logout")}>Sign out</button>
            ` : html`
              <button type="button" class="button primary" onClick=${signIn}>Continue with ChatGPT</button>
            `}
          </div>
        </section>`}
        ${show("About") && html`<section class="card">
          <h2><${Icon} name="book" />About Manyrein</h2>
          <p>
            Open source under the Apache 2.0 licence. Runs the unmodified Codex ${state.engineVersion} engine. Manyrein is not made or endorsed by OpenAI.
          </p>
          <p class="row" ...${tip("dataFolder")}>
            <span class="muted">Data folder</span>
            <code>${state.dataDir}</code>
          </p>
        </section>`}
      </div>
    </div>
  `;
}

/** Examples for training your own model. Off by default. */
function TrainingCard() {
  const { training } = state.settings;
  const [data, setData] = useState();
  const [thinking, setThinking] = useState(false);
  useEffect(() => {
    let current = true;
    if (training) api("training").then(result => { if (current) setData(result); }, error => toast(error.message, "bad"));
    else setData(undefined);
    return () => { current = false; };
  }, [training]);
  const save = async () => {
    const result = await attempt("trainingText", { thinking });
    if (result?.text) await saveFile("training-examples.jsonl", result.text, "application/x-ndjson");
  };
  const clear = async () => {
    if (!confirm("Delete all collected examples from this computer?")) return;
    await attempt("clearTraining");
    setData(await attempt("training"));
  };
  const terms = Object.entries(data?.terms ?? {});
  return html`
    <section class="card">
      <h2 ...${tip("training")}><${Icon} name="box" />Training examples</h2>
      <label class="check" ...${tip("training")}>
        <input
          type="checkbox"
          checked=${training}
          onChange=${(event) => attempt("saveSettings", { training: event.target.checked })}
        />
        <span>Collect my finished work as examples for training a model of my own</span>
      </label>
      ${training &&
      data &&
      html`
        <p class="muted small">
          ${data.total ? `${data.total} ${data.total === 1 ? "example" : "examples"} so far, ${data.good} of them good. Failed, undone and badly rated work is left out.` : "Nothing yet. Only models whose terms allow it are collected, and never security work or private tasks."}
        </p>
        ${terms.length > 0 && html`
          <ul class="plain-list">
            ${terms.map(([slug, { allowed, why, source }]) => html`
              <li key=${slug} class="row">
                <span class=${`chip ${allowed ? "ok" : ""}`}>${allowed ? "Allowed" : "Not collected"}</span>
                <b>${modelName(slug)}</b>
                <span
                  class="muted small clip"
                  ...${customTip(modelName(slug), `${why}${source ? `\n${source}` : ""}`)}
                >${why}</span>
              </li>
            `)}
          </ul>
        `}
        <div class="row wrap">
          <button
            type="button"
            class="button"
            disabled=${!data.good}
            onClick=${save}
            ...${tip("trainingSave")}
          >Save as JSONL</button>
          <label class="check small" ...${tip("trainingThinking")}>
            <input
              type="checkbox"
              checked=${thinking}
              onChange=${(event) => setThinking(event.target.checked)}
            />
            <span>With the thinking</span>
          </label>
          ${data.total > 0 && html`<button type="button" class="quiet push" onClick=${clear}>Delete all</button>`}
        </div>
      `}
    </section>
  `;
}
