// The start screen, spending and settings.
import { Composer, defaultOptions, fillRoles, groupsFor } from "./composer.mjs";
import { api, attempt, set, state, toast, useDraft } from "./store.mjs";
import { askToNotify, hostName, modelName } from "./transcript.mjs";
import { Icon, ago, count, customTip, duration, html, money, tip, useEffect, useState } from "./ui.mjs";

const STARTERS = [
  ["Explain this project", "Give me a tour of this project: what it does, how it is organized, how to run it, and the three files I should read first."],
  ["Find a bug", "Look for a real bug in this project. Prove it with a failing test, then fix it."],
  ["Review my changes", "Review my uncommitted changes. Look for bugs, missing cases and anything that could break existing behavior. Do not change files."],
  ["Write missing tests", "Find the most important code here without tests and add a few focused ones. Run them."],
];
const SECURITY_STARTERS = [
  ["Access control", "Test whether one user can see or change another user's data. Look at every route that takes an id."],
  ["Injection", "Follow input from outside to databases, shells, templates and file paths. Report only what you can demonstrate."],
  ["Secrets and settings", "Look for exposed keys, debug switches, default passwords and unsafe settings in the code and on the in-scope hosts."],
  ["Dependencies", "List the dependencies with known vulnerabilities and check which are really reachable from this code."],
  ["AI features", "If this project calls a language model, test it for prompt injection, data leaks through tool calls, and unsafe handling of the model's output."],
];

export function StartPage() {
  const [options, setOptions] = useState(() => {
    const first = { ...defaultOptions(), ...state.draft };
    return { ...first, models: fillRoles(first.mode, first.models) };
  });
  const [text, setText] = useDraft("new");
  const [info, setInfo] = useState();
  const change = (patch) => setOptions((now) => ({ ...now, ...patch }));
  useEffect(() => {
    if (!state.draft) return;
    change({ ...state.draft, models: fillRoles(state.draft.mode, options.models) });
    set({ draft: undefined });
  }, [state.draft]);
  useEffect(() => {
    // The first key was just added, so there is something to choose from now.
    const { main } = defaultOptions().models;
    if (main && !options.models.main) change({ models: fillRoles(options.mode, { ...options.models, main }) });
  }, [state.models, state.hosts]);
  useEffect(() => {
    if (!options.cwd) return setInfo(undefined);
    let current = true;
    api("folderInfo", { cwd: options.cwd }).then((result) => {
      if (!current) return;
      setInfo(result);
      change({ check: result.check, trusted: false });
    }, () => {});
    return () => (current = false);
  }, [options.cwd]);

  const ready = state.account || state.hosts.some((host) => host.usable);
  const engagement = state.engagements.find((entry) => entry.id === options.engagementId);
  const starters = engagement ? SECURITY_STARTERS : STARTERS;
  return html`
    <div class="page" style=${{ display: "grid" }}>
      <div class="welcome">
        <h1>What should we work on?</h1>
        ${!ready && html`<${FirstKey} />`}
        <div class="row wrap">
          <${FolderPicker} cwd=${options.cwd} change=${change} missing=${info?.exists === false} />
          ${state.engagements.length > 0 &&
          html`<label class="row" ...${tip("engagementPick")}><span class="muted small">Engagement</span>
            <select style=${{ width: "auto" }} value=${options.engagementId ?? ""} onChange=${(event) => change({ engagementId: event.target.value || undefined, ...(!event.target.value && state.modes.find((mode) => mode.id === options.mode)?.security && { mode: "solo" }) })}>
              <option value="">None</option>
              ${state.engagements.map((entry) => html`<option key=${entry.id} value=${entry.id}>${entry.name}</option>`)}
            </select></label>`}
        </div>
        ${info?.instructions?.length > 0 &&
        html`<label class="check" ...${tip("trust")}><input type="checkbox" checked=${options.trusted} onChange=${(event) => change({ trusted: event.target.checked })} /><span>Use this folder's own agent instructions (${info.instructions.join(" and ")}). Only for code you trust.</span></label>`}
        <div>
          <${Composer} options=${options} change=${change} text=${text} setText=${setText} />
        </div>
        <section class="stack">
          <h2 ...${tip("mode")}>What matters most?</h2>
          <div class="choices">
            ${groupsFor(options.engagementId).map(([group, modes]) => html`
              <div key=${group} role="group" aria-label=${group}>
                <h3>${group}</h3>
                ${modes.map((mode) => html`<button type="button" key=${mode.id} class="choice" aria-pressed=${mode.id === options.mode} onClick=${() => change({ mode: mode.id, models: fillRoles(mode.id, options.models) })} ...${customTip(`${mode.name}: costs ${mode.cost}`, mode.tip)}><b>${mode.name}</b><p>${mode.tagline}</p></button>`)}
              </div>`)}
          </div>
        </section>
        <section class="row wrap">
          <span class="muted small">Try:</span>
          ${starters.map(([name, prompt]) => html`<button type="button" key=${name} class="button" onClick=${() => setText(prompt)} ...${tip("starter")}>${name}</button>`)}
        </section>
      </div>
    </div>
  `;
}

function FolderPicker({ cwd, change, missing }) {
  const pick = async () => {
    const result = await attempt("pickFolder");
    if (result?.folder) change({ cwd: result.folder });
  };
  const recent = [...new Set(state.tasks.map((task) => task.cwd))].slice(0, 6);
  return html`
    <label class="row" style=${{ flex: "1 1 340px" }} ...${tip("folder")}>
      <${Icon} name="folder" />
      <input list="recent-folders" class="mono" placeholder="/path/to/your/project" aria-label="Project folder" aria-invalid=${missing} value=${cwd ?? ""} onChange=${(event) => change({ cwd: event.target.value.trim() })} />
      <datalist id="recent-folders">${recent.map((folder) => html`<option key=${folder} value=${folder} />`)}</datalist>
    </label>
    <button type="button" class="button" onClick=${pick} ...${tip("folder")}>Choose…</button>
    ${missing && html`<span class="chip bad">No such folder</span>`}
  `;
}

const FirstKey = () => html`
  <section class="card">
    <h2>First, connect a model</h2>
    <p class="muted">Add a key for any service you already pay, or sign in with your ChatGPT plan. Keys stay on this computer.</p>
    <div class="row wrap">
      ${["nanogpt", "openrouter", "audn", "openai"].map((id) => state.hosts.find((host) => host.id === id)).filter(Boolean).map((host) => html`<button type="button" key=${host.id} class="button" onClick=${() => set({ keyFor: host.id })} ...${customTip(host.name, host.note ?? "")}>${host.name}</button>`)}
      <button type="button" class="button" onClick=${signIn} ...${tip("chatgpt")}>ChatGPT plan</button>
      <button type="button" class="quiet" onClick=${() => set({ page: "models" })}>All hosts</button>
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

export function SpendingPage() {
  const [data, setData] = useState();
  useEffect(() => void attempt("insights").then(setData), []);
  if (!data) return html`<div class="page"><div class="page-body"><p class="muted">Loading…</p></div></div>`;
  const { ledger, swaps, ratings } = data;
  const day = 24 * 60 * 60_000;
  const since = (days) => ledger.filter((entry) => entry.at > Date.now() - days * day).reduce((sum, entry) => sum + (entry.cost ?? 0), 0);
  const models = [...Map.groupBy(ledger, (entry) => entry.model)]
    .map(([slug, entries]) => {
      const sum = (key) => entries.reduce((total, entry) => total + (entry[key] ?? 0), 0);
      const mine = ratings.filter((rating) => rating.model === slug);
      return { slug, host: entries[0].host, tasks: new Set(entries.map((entry) => entry.taskId)).size, requests: entries.length, cost: sum("cost"), cached: sum("cached") / (sum("input") || 1), speed: sum("output") / (sum("ms") / 1000 || 1), good: mine.filter((rating) => rating.good).length, rated: mine.length };
    })
    .sort((a, b) => b.cost - a.cost);
  return html`
    <div class="page"><div class="page-body">
      <header><h1>Spending</h1><p>What your own work has cost, and which models earned it. Everything here is counted on this computer.</p></header>
      <div class="grid-2" ...${tip("spent")}>
        ${[["Last 24 hours", since(1)], ["Last 30 days", since(30)], ["All time", since(1e5)]].map(([name, value]) => html`<div key=${name} class="card stat"><b>${money(value)}</b><span>${name}</span></div>`)}
      </div>
      ${models.length
        ? html`<div class="table-scroll"><table>
            <thead><tr><th>Model</th><th class="num">Tasks</th><th class="num">Requests</th><th class="num">Cost</th><th class="num">Per task</th><th class="num" ...${tip("cachedShare")}>Cached</th><th class="num" ...${tip("speed")}>Tokens/s</th><th class="num" ...${tip("rating")}>Rating</th></tr></thead>
            <tbody>${models.map((row) => html`<tr key=${row.slug}><td><b>${modelName(row.slug)}</b> <span class="muted">${hostName(row.host)}</span></td><td class="num">${row.tasks}</td><td class="num">${row.requests}</td><td class="num">${money(row.cost)}</td><td class="num">${money(row.cost / row.tasks)}</td><td class="num">${Math.round(row.cached * 100)}%</td><td class="num">${Math.round(row.speed)}</td><td class="num">${row.rated ? `${Math.round((row.good / row.rated) * 100)}% of ${row.rated}` : ""}</td></tr>`)}</tbody>
          </table></div>`
        : html`<div class="empty">No requests yet. Costs appear here after your first task.</div>`}
      <section class="stack" ...${tip("swaps")}>
        <h2>Silent model changes</h2>
        ${swaps.length ? swaps.toReversed().map((swap) => html`<p key=${swap.at}><b>${swap.name}</b> changed from ${swap.from} to ${swap.to}, noticed ${ago(swap.at)}.</p>`) : html`<p class="muted">None noticed so far. When a host puts a different model behind the same name, it is listed here.</p>`}
      </section>
    </div></div>
  `;
}

// --------------------------------------------------------------- settings

export function SettingsPage() {
  const { settings, account } = state;
  const save = (patch) => attempt("saveSettings", patch);
  const toggle = (key, name, words) => html`
    <label class="check" ...${tip(words)}><input type="checkbox" checked=${settings[key]} onChange=${(event) => save({ [key]: event.target.checked })} /><span>${name}</span></label>
  `;
  return html`
    <div class="page"><div class="page-body" style=${{ maxWidth: "720px" }}>
      <header><h1>Settings</h1></header>
      <section class="card">
        <h2>Look</h2>
        <label class="row" ...${tip("theme")}><span>Theme</span><select style=${{ width: "auto" }} value=${settings.theme} onChange=${(event) => save({ theme: event.target.value })}><option value="system">Same as my computer</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
        <label class="check" ...${tip("notify")}><input type="checkbox" checked=${settings.notify} onChange=${(event) => (event.target.checked ? askToNotify() : save({ notify: false }))} /><span>Tell me when a task finishes or needs me</span></label>
      </section>
      <section class="card">
        <h2>Protection</h2>
        ${toggle("maskSecrets", "Hide passwords and keys from model hosts", "maskSecrets")}
        ${toggle("failover", "Continue on another host when one fails", "failover")}
      </section>
      <section class="card" ...${tip("chatgpt")}>
        <h2>ChatGPT plan</h2>
        <p class="muted">Use GPT models through your subscription. This sign-in belongs to this app only; your existing Codex sign-in is not touched.</p>
        <div class="row">${account ? html`<span class="chip ok">Signed in${account.email ? ` as ${account.email}` : ""}</span><button type="button" class="button push" onClick=${() => attempt("logout")}>Sign out</button>` : html`<button type="button" class="button primary" onClick=${signIn}>Continue with ChatGPT</button>`}</div>
      </section>
      <${ExtraTools} servers=${settings.servers} />
      <section class="card">
        <h2>About</h2>
        <p>An independent fork of OpenAI's open-source Codex, under the Apache 2.0 licence. It is not made or endorsed by OpenAI. The engine is Codex ${state.engineVersion}, unmodified.</p>
        <p class="row" ...${tip("dataFolder")}><span class="muted">Data folder</span><code>${state.dataDir}</code></p>
      </section>
    </div></div>
  `;
}

function ExtraTools({ servers }) {
  const [form, setForm] = useState({ name: "", target: "" });
  const [status, setStatus] = useState([]);
  useEffect(() => {
    if (servers.length) api("serverStatus").then(setStatus, () => {});
  }, [servers]);
  const field = (key) => ({ value: form[key], onInput: (event) => setForm({ ...form, [key]: event.target.value }) });
  const add = async (event) => {
    event.preventDefault();
    if (await attempt("saveServer", form)) setForm({ name: "", target: "" });
  };
  return html`
    <section class="card">
      <h2 ...${tip("servers")}>Extra tools</h2>
      <p class="muted">Connect MCP tool servers. New tasks can use them right away.</p>
      ${servers.map(({ name, target }) => {
        const now = status.find((entry) => entry.name === name);
        return html`<div key=${name} class="row"><b>${name}</b><code class="clip" style=${{ flex: 1 }}>${target}</code>
          ${now && html`<span class=${`chip ${now.error ? "bad" : "ok"}`} ...${customTip(name, now.error ?? now.tools.join(", "))}>${now.error ? "Not working" : `${now.tools.length} tools`}</span>`}
          <button type="button" class="quiet" onClick=${() => attempt("removeServer", { name })} ...${tip("removeServer")}>Remove</button></div>`;
      })}
      <form class="row wrap" onSubmit=${add}>
        <input required style=${{ width: "130px" }} placeholder="Name" aria-label="Name" ...${field("name")} ...${tip("serverName")} />
        <input required class="mono" style=${{ flex: "1 1 260px", width: "auto" }} placeholder="npx -y @scope/server, or https://…" aria-label="Command or address" ...${field("target")} ...${tip("serverTarget")} />
        <button class="button" ...${tip("servers")}>Add</button>
      </form>
    </section>
  `;
}
