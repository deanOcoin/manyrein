// The start screen, spending and settings.
import { fillRoles } from "./choices.mjs";
import { Composer, defaultOptions, groupsFor } from "./composer.mjs";
import { pickFolder, saveFile } from "./native.mjs";
import { SetupButtons } from "./setups.mjs";
import { api, attempt, set, state, toast, useDraft } from "./store.mjs";
import { askToNotify, hostName, modelName } from "./transcript.mjs";
import {
  Icon,
  TextField,
  ago,
  count,
  customTip,
  html,
  money,
  tip,
  useEffect,
  useRef,
  useState,
} from "./ui.mjs";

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

/** What the start page is set to right now, for the menu's "Save setup". */
let latest;
export const startOptions = () => latest ?? defaultOptions();

/** Choices that come from elsewhere, such as a flow or a file, on top of what is there. */
const merged = (options, draft) => {
  const next = { ...options, ...draft, models: { ...options.models, ...draft?.models } };
  return { ...next, models: fillRoles(next.mode, next.models) };
};

export function StartPage() {
  const [options, setOptions] = useState(() => merged(defaultOptions(), state.draft));
  latest = options;
  const [text, setText] = useDraft("new");
  const [info, setInfo] = useState();
  const change = (patch) => setOptions((now) => ({ ...now, ...patch }));
  const isGiven = useRef(Boolean(options.check)); // the check command came with a setup, so it is not replaced by a guess
  useEffect(() => {
    if (!state.draft) return;
    const { draft } = state;
    if (draft.check) isGiven.current = true;
    setOptions((now) => merged(now, draft));
    set({ draft: undefined });
  }, [state.draft]);
  useEffect(() => {
    // The first key was just added, so there is something to choose from now.
    const { main } = defaultOptions().models;
    if (main && !options.models.main)
      change({ models: fillRoles(options.mode, { ...options.models, main }) });
  }, [state.models, state.hosts]);
  useEffect(() => {
    if (!options.cwd) return setInfo(undefined);
    let current = true;
    api("folderInfo", { cwd: options.cwd }).then(
      (result) => {
        if (!current) return;
        setInfo(result);
        change({ trusted: false, ...(!isGiven.current && { check: result.check }) });
        isGiven.current = false; // the next folder has a check of its own
      },
      () => {},
    );
    return () => (current = false);
  }, [options.cwd]);

  const ready = state.account || state.hosts.some((host) => host.usable);
  const engagement = state.engagements.find((entry) => entry.id === options.engagementId);
  const starters = engagement ? SECURITY_STARTERS : STARTERS;
  return html`
    <div class="page start">
      <div class="corner"><${SetupButtons} options=${options} /></div>
      <div class="welcome">
        <h1>What should we work on?</h1>
        ${!ready && html`<${FirstKey} />`}
        <div class="row wrap">
          <${FolderPicker} cwd=${options.cwd} change=${change} missing=${info?.exists === false} />
          ${state.engagements.length > 0 &&
          html`
            <label class="row" ...${tip("engagementPick")}>
              <span class="muted small">Engagement</span>
              <select
                style=${{ width: "auto" }}
                value=${options.engagementId ?? ""}
                onChange=${(event) => change({ engagementId: event.target.value || undefined, ...(!event.target.value && state.modes.find((mode) => mode.id === options.mode)?.security && { mode: "solo" }) })}
              >
                <option value="">None</option>
                ${state.engagements.map((entry) => html`<option key=${entry.id} value=${entry.id}>${entry.name}</option>`)}
              </select>
            </label>
          `}
        </div>
        ${info?.instructions?.length > 0 &&
        html`
          <label class="check" ...${tip("trust")}>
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
        <div><${Composer} options=${options} change=${change} text=${text} setText=${setText} /></div>
        <section class="stack">
          <h2 ...${tip("mode")}>What matters most?</h2>
          <div class="choices">
            ${groupsFor(options.engagementId).map(
              ([group, modes]) => html`
                <div key=${group} role="group" aria-label=${group}>
                  <h3>${group}</h3>
                  ${modes.map((mode) => html`
                    <button
                      type="button"
                      key=${mode.id}
                      class=${`choice ${mode.flow ? "of-flow" : ""}`}
                      aria-pressed=${mode.id === options.mode}
                      onClick=${() => change({ mode: mode.id, models: fillRoles(mode.id, options.models) })}
                      ...${customTip(`${mode.name}: costs ${mode.cost}`, mode.tip)}
                    ><b>${mode.name}</b><p>${mode.tagline}</p></button>
                  `)}
                </div>
              `,
            )}
          </div>
        </section>
        <section class="row wrap">
          <span class="muted small">Try:</span>
          ${starters.map(([name, prompt]) => html`
            <button
              type="button"
              key=${name}
              class="button"
              onClick=${() => setText(prompt)}
              ...${tip("starter")}
            >${name}</button>
          `)}
        </section>
      </div>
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
        placeholder="/path/to/your/project"
        aria-label="Project folder"
        aria-invalid=${missing}
        value=${cwd}
        onSave=${(cwd) => change({ cwd })}
      />
      <datalist id="recent-folders">
        ${recent.map((folder) => html`<option key=${folder} value=${folder} />`)}
      </datalist>
    </label>
    <button type="button" class="button" onClick=${pick} ...${tip("folder")}>Choose…</button>
    ${missing && html`<span class="chip bad">No such folder</span>`}
  `;
}

const FirstKey = () => html`
  <section class="card">
    <h2>First, connect a model</h2>
    <p>
      The easiest start is <b>NanoGPT</b>
      : one small prepaid balance for about 600 models from every maker, web search included. Most of this app was tested with it.
    </p>
    <div class="row wrap">
      <button
        type="button"
        class="button primary"
        onClick=${() => set({ keyFor: "nanogpt" })}
        ...${tip("nanogpt")}
      >Use NanoGPT</button>
      <a
        class="button"
        href="https://nano-gpt.com/api"
        target="_blank"
        rel="noopener noreferrer"
        ...${customTip("Create a key", "Opens nano-gpt.com, where you add a few dollars and create the key.")}
      >Get a key</a>
    </div>
    <p class="muted">Or something you already pay for. Keys stay on this computer.</p>
    <div class="row wrap">
      ${["openrouter", "audn", "openai"]
        .map((id) => state.hosts.find((host) => host.id === id))
        .filter(Boolean)
        .map(
          (host) =>
            html`
              <button
                type="button"
                key=${host.id}
                class="button"
                onClick=${() => set({ keyFor: host.id })}
                ...${customTip(host.name, host.note ?? "")}
              >${host.name}</button>
            `,
        )}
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
  const since = (days) =>
    ledger
      .filter((entry) => entry.at > Date.now() - days * day)
      .reduce((sum, entry) => sum + (entry.cost ?? 0), 0);
  const models = [...Map.groupBy(ledger, (entry) => entry.model)]
    .map(([slug, entries]) => {
      const sum = (key) => entries.reduce((total, entry) => total + (entry[key] ?? 0), 0);
      const mine = ratings.filter((rating) => rating.model === slug);
      return {
        slug,
        host: entries[0].host,
        tasks: new Set(entries.map((entry) => entry.taskId)).size,
        requests: entries.length,
        cost: sum("cost"),
        cached: sum("cached") / (sum("input") || 1),
        speed: sum("output") / (sum("ms") / 1000 || 1),
        good: mine.filter((rating) => rating.good).length,
        rated: mine.length,
      };
    })
    .sort((a, b) => b.cost - a.cost);
  return html`
    <div class="page">
      <div class="page-body">
        <header>
          <h1>Spending</h1>
          <p>
            What your own work has cost, and which models earned it. Everything here is counted on this computer.
          </p>
        </header>
        <div class="grid-2" ...${tip("spent")}>
          ${[
            ["Last 24 hours", since(1)],
            ["Last 30 days", since(30)],
            ["All time", since(1e5)],
          ].map(
            ([name, value]) =>
              html`<div key=${name} class="card stat"><b>${money(value)}</b><span>${name}</span></div>`,
          )}
        </div>
        ${models.length
          ? html`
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
                      <td><b>${modelName(row.slug)}</b> <span class="muted">${hostName(row.host)}</span></td>
                      <td class="num">${row.tasks}</td>
                      <td class="num">${row.requests}</td>
                      <td class="num">${money(row.cost)}</td>
                      <td class="num">${money(row.cost / row.tasks)}</td>
                      <td class="num">${Math.round(row.cached * 100)}%</td>
                      <td class="num">${Math.round(row.speed)}</td>
                      <td class="num">
                        ${row.rated ? `${Math.round((row.good / row.rated) * 100)}% of ${row.rated}` : ""}
                      </td>
                    </tr>
                  `)}
                </tbody>
              </table>
            </div>
          `
          : html`<div class="empty">No requests yet. Costs appear here after your first task.</div>`}
        <section class="stack" ...${tip("swaps")}>
          <h2>Silent model changes</h2>
          ${swaps.length ? swaps.toReversed().map((swap) => html`
            <p key=${swap.at}>
              <b>${swap.name}</b> changed from ${swap.from} to ${swap.to}
              , noticed ${ago(swap.at)}
              .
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
      <div class="page-body" style=${{ maxWidth: "720px" }}>
        <header><h1>Settings</h1></header>
        <section class="card">
          <h2>Look</h2>
          <label class="row" ...${tip("theme")}>
            <span>Theme</span>
            <select
              style=${{ width: "auto" }}
              value=${settings.theme}
              onChange=${(event) => save({ theme: event.target.value })}
            >
              <option value="system">Same as my computer</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          <label class="check" ...${tip("notify")}>
            <input
              type="checkbox"
              checked=${settings.notify}
              onChange=${(event) => (event.target.checked ? askToNotify() : save({ notify: false }))}
            />
            <span>Tell me when a task finishes or needs me</span>
          </label>
        </section>
        <section class="card">
          <h2>Protection</h2>
          ${toggle("maskSecrets", "Hide passwords and keys from model hosts", "maskSecrets")}
          ${toggle("failover", "Continue on another host when one fails", "failover")}
        </section>
        <section class="card">
          <h2>Quality and cost</h2>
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
        </section>
        <${TrainingCard} />
        <section class="card" ...${tip("chatgpt")}>
          <h2>ChatGPT plan</h2>
          <p class="muted">
            Use GPT models through your subscription. This sign-in belongs to this app only; your existing Codex sign-in is not touched.
          </p>
          <div class="row">
            ${account ? html`
              <span class="chip ok">Signed in${account.email ? ` as ${account.email}` : ""}</span>
              <button type="button" class="button push" onClick=${() => attempt("logout")}>Sign out</button>
            ` : html`
              <button type="button" class="button primary" onClick=${signIn}>Continue with ChatGPT</button>
            `}
          </div>
        </section>
        <section class="card">
          <h2>About</h2>
          <p>
            Open source under the Apache 2.0 licence. The engine is OpenAI's open-source Codex ${state.engineVersion}
            , unmodified. Manyrein is not made or endorsed by OpenAI.
          </p>
          <p class="row" ...${tip("dataFolder")}>
            <span class="muted">Data folder</span>
            <code>${state.dataDir}</code>
          </p>
        </section>
      </div>
    </div>
  `;
}

/** Examples for training a model of your own. Off until you switch it on. */
function TrainingCard() {
  const { training } = state.settings;
  const [data, setData] = useState();
  const [thinking, setThinking] = useState(false);
  useEffect(() => void (training && api("training").then(setData, () => {})), [training]);
  const save = async () => {
    const { text } = await api("trainingText", { thinking });
    if (text) await saveFile("training-examples.jsonl", text, "application/x-ndjson");
  };
  const clear = async () => {
    if (!confirm("Delete all collected examples from this computer?")) return;
    await attempt("clearTraining");
    setData(await api("training"));
  };
  const terms = Object.entries(data?.terms ?? {});
  return html`
    <section class="card">
      <h2 ...${tip("training")}>Training examples</h2>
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
