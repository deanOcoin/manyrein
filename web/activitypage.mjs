// The Activity page: the log of what the models, the app and the user did on this computer.
import { visible } from "./command.mjs";
import { saveFile } from "./native.mjs";
import { api, attempt, openTask, state, toast, watchActivity } from "./store.mjs";
import { modelName } from "./transcript.mjs";
import { Icon, customTip, duration, html, memo, tip, useEffect, useMemo, useRef, useState } from "./ui.mjs";

const KINDS = {
  "": ["Everything", "steps"],
  command: ["Commands", "terminal"],
  edit: ["File changes", "edit"],
  tool: ["Tools", "gear"],
  outside: ["Browser and computer", "screen"],
  decision: ["Decisions", "shield"],
  change: ["Your changes", "hand"],
};
const who = (name) =>
  !name
    ? ""
    : name.includes("/")
      ? modelName(name)
      : name === "you"
        ? "You"
        : name === "the app"
          ? "The app"
          : name;
const dayOf = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" }).format;
const timeOf = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format;
const monthOf = new Intl.DateTimeFormat("sv", { year: "numeric", month: "2-digit" }).format;
const monthName = (month) =>
  new Date(`${month}-15`).toLocaleDateString(undefined, { month: "long", year: "numeric" });

const Entry = memo(
  ({ entry, linked }) => html`
    <li data-kind=${entry.kind}>
      <time class="muted small num">${timeOf(entry.at)}</time>
      <span class="aicon" ...${customTip(...[KINDS[entry.kind]?.[0] ?? entry.kind, entry.where ? `Where: ${entry.where}` : ""])}><${Icon} name=${KINDS[entry.kind]?.[1] ?? "steps"} size=${15} /></span>
      <div>
        <code class="awhat">${visible(entry.what)}</code>
        <p class="muted small">
          ${who(entry.by)}${entry.allowedBy && html`, allowed by ${who(entry.allowedBy)}`}${entry.ms > 400 && ` · ${duration(entry.ms)}`}
          ${entry.title && !/^by-hand/.test(entry.task) && (linked ? html` · <button type="button" class="link small" onClick=${() => openTask(entry.task)}>${entry.title}</button>` : ` · ${entry.title}`)}
          ${entry.why && html`<br /><span style=${{ color: "var(--warn)" }}>${visible(entry.why)}</span>`}
        </p>
      </div>
      ${entry.ok === false ? html`<span class="chip ${entry.kind === "decision" ? "warn" : "bad"}">${entry.kind === "decision" ? "Refused" : entry.code > 0 ? `Exit ${entry.code}` : "Failed"}</span>` : entry.kind === "decision" ? html`<span class="chip ok">Allowed</span>` : null}
    </li>
  `,
  (a, b) => a.entry === b.entry && a.linked === b.linked,
);

export function ActivityPage() {
  const [kind, setKind] = useState("");
  const [query, setQuery] = useState("");
  const [month, setMonth] = useState();
  const [data, setData] = useState();
  const latest = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const links = useMemo(() => new Set(state.tasks.map(t => t.id)), [state.tasks]);
  const ask = async (more) => {
    const mine = ++latest.current;
    setBusy(true);
    try {
      const last = more && data.entries.at(-1);
      const answer = await api("activity", {
        month,
        kind: kind || undefined,
        query,
        before: last ? last.at : undefined,
        beforeHash: last ? last.hash : undefined,
      });
      if (mine !== latest.current) return;
      setData(now => more ? { ...answer, entries: [...now.entries, ...answer.entries], found: now.found } : answer);
      setError(false);
    } catch (problem) {
      if (mine !== latest.current) return;
      setError(true);
      toast(problem.message, "bad");
    } finally {
      if (mine === latest.current) setBusy(false);
    }
  };
  useEffect(() => {
    setBusy(true);
    const timer = setTimeout(() => ask(false), query ? 180 : 0);
    return () => {
      latest.current++;
      clearTimeout(timer);
    };
  }, [kind, query, month]);
  useEffect(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return watchActivity(entry => {
      const happened = monthOf(entry.at);
      if (month && month !== happened) return;
      const text = [entry.what, entry.title, entry.by, entry.where].join(" ").toLowerCase();
      const matches = (!kind || entry.kind === kind) && words.every(word => text.includes(word));
      setData(now => {
        if (!now || now.month !== happened || now.entries[0]?.hash === entry.hash) return now;
        const change = { ...now, total: now.total + 1 };
        if (matches) {
          change.found++;
          change.entries = [entry, ...now.entries];
        }
        return change;
      });
    });
  }, [kind, query, month]);
  const nextKind = event => {
    const keys = ["ArrowUp", "ArrowLeft", "ArrowRight", "ArrowDown", "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const ids = Object.keys(KINDS);
    const step = keys.indexOf(event.key) < 2 ? -1 : 1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? ids.length - 1
      : (ids.indexOf(kind) + step + ids.length) % ids.length;
    setKind(ids[next]);
    event.currentTarget.querySelectorAll("button")[next].focus();
  };
  const save = async () => {
    const result = await attempt("activityText", { month: data.month });
    if (result) await saveFile(`activity-${data.month}.jsonl`, result.text, "application/x-ndjson");
  };
  const days = useMemo(() => Map.groupBy(data?.entries ?? [], entry => dayOf(entry.at)), [data?.entries]);
  return html`
    <div class="page">
      <div class="page-body activity-page">
        <header>
          <h1>Activity</h1>
          <p>
            Commands, file changes and permissions recorded on this computer. Passwords and keys are hidden.
          </p>
        </header>
        <div class="row wrap page-search">
          <input
            type="search"
            style=${{ flex: "1 1 220px", width: "auto" }}
            placeholder="Search what happened"
            aria-label="Search the activity"
            value=${query}
            onInput=${(event) => setQuery(event.target.value)}
            ...${tip("activitySearch")}
          />
          ${data?.months.length > 1 && html`
            <select
              style=${{ width: "auto" }}
              aria-label="Month"
              value=${month ?? data.month}
              onChange=${(event) => setMonth(event.target.value)}
            >
              ${data.months.map((entry) => html`<option key=${entry} value=${entry}>${monthName(entry)}</option>`)}
            </select>
          `}
          ${data?.total > 0 &&
          html`
            <span class=${`chip ${data.broken < 0 ? "ok" : "bad"}`} ...${tip("activityChain")}>
              <${Icon} name=${data.broken < 0 ? "lock" : "alert"} size=${12} />
              ${data.broken < 0 ? "Log intact" : `Changed at entry ${data.broken + 1}`}
            </span>
            <button type="button" class="button" disabled=${busy || error} onClick=${save} ...${tip("activitySave")}>
              <${Icon} name="export" size=${15} />
              Save month
            </button>
          `}
        </div>
        <div class="row wrap" role="radiogroup" aria-label="What to show" onKeyDown=${nextKind}>
          ${Object.entries(KINDS).map(([id, [name, icon]]) => html`
            <button
              type="button"
              key=${id}
              role="radio"
              tabIndex=${kind === id ? 0 : -1}
              aria-checked=${kind === id}
              class=${`chip pick ${kind === id ? "accent" : ""}`}
              onClick=${() => setKind(id)}
            ><${Icon} name=${icon} size=${13} />${name}</button>
          `)}
        </div>
        ${error ? html`<div class="empty">
          Couldn’t load the activity log. <button type="button" class="link" onClick=${()=>ask(false)}>Try again</button>
        </div>` : !data ? html`<p class="muted">Loading…</p>` : !data.entries.length ? html`
          <div class="empty">
            <${Icon} name="clock" size=${24} />
            ${data.total ? "No activity matches these filters." : "No activity this month. Actions will appear here as tasks run."}
            ${(kind || query) && html`<button type="button" class="link" onClick=${()=>{setQuery("");setKind("");}}>Clear filters</button>`}
          </div>
        ` : null}
        ${[...days].map(([day, entries]) => html`
          <section key=${day}>
            <h2 class="aday">${day}<span class="muted small num">${entries.length}</span></h2>
            <ol class="activity">
              ${entries.map((entry) => html`<${Entry} key=${entry.hash} entry=${entry} linked=${links.has(entry.task)} />`)}
            </ol>
          </section>
        `)}
        ${data?.entries.length < data?.found && html`
          <button type="button" class="button" style=${{ justifySelf: "center" }} disabled=${busy || error} onClick=${() => ask(true)}>
            Show earlier ones
          </button>
        `}
      </div>
    </div>
  `;
}
