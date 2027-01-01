// The Activity page: the log of what the models, the app and the user did on this computer.
import { visible } from "./command.mjs";
import { saveFile } from "./native.mjs";
import { attempt, openTask, state, watchActivity } from "./store.mjs";
import { modelName } from "./transcript.mjs";
import { Icon, customTip, duration, html, memo, tip, useEffect, useRef, useState } from "./ui.mjs";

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
const dayOf = (at) =>
  new Date(at).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
const timeOf = (at) =>
  new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const monthName = (month) =>
  new Date(`${month}-15`).toLocaleDateString(undefined, { month: "long", year: "numeric" });

const Entry = memo(
  ({ entry }) => html`
    <li>
      <time class="muted small num">${timeOf(entry.at)}</time>
      <span class="aicon" ...${customTip(...[KINDS[entry.kind]?.[0] ?? entry.kind, entry.where ? `Where: ${entry.where}` : ""])}><${Icon} name=${KINDS[entry.kind]?.[1] ?? "steps"} size=${15} /></span>
      <div>
        <code class="awhat">${visible(entry.what)}</code>
        <p class="muted small">
          ${who(entry.by)}${entry.allowedBy && html`, allowed by ${who(entry.allowedBy)}`}${entry.ms > 400 && ` · ${duration(entry.ms)}`}
          ${entry.title && !/^by-hand/.test(entry.task) && (state.tasks.some((task) => task.id === entry.task) ? html` · <button type="button" class="link small" onClick=${() => openTask(entry.task)}>${entry.title}</button>` : ` · ${entry.title}`)}
          ${entry.why && html`<br /><span style=${{ color: "var(--warn)" }}>${visible(entry.why)}</span>`}
        </p>
      </div>
      ${entry.ok === false ? html`<span class="chip ${entry.kind === "decision" ? "warn" : "bad"}">${entry.kind === "decision" ? "Refused" : entry.code > 0 ? `Exit ${entry.code}` : "Failed"}</span>` : entry.kind === "decision" ? html`<span class="chip ok">Allowed</span>` : null}
    </li>
  `,
  (a, b) => a.entry === b.entry,
);

export function ActivityPage() {
  const [kind, setKind] = useState("");
  const [query, setQuery] = useState("");
  const [month, setMonth] = useState();
  const [data, setData] = useState();
  const latest = useRef(0);
  const ask = async (more) => {
    const mine = ++latest.current;
    const answer = await attempt("activity", {
      month,
      kind: kind || undefined,
      query,
      before: more ? data.entries.at(-1)?.at : undefined,
    });
    if (answer && mine === latest.current)
      setData(
        more ? { ...answer, entries: [...data.entries, ...answer.entries], found: data.found } : answer,
      );
  };
  useEffect(() => {
    const timer = setTimeout(ask, query ? 200 : 0);
    return () => clearTimeout(timer);
  }, [kind, query, month]);
  useEffect(
    () =>
      watchActivity((entry) => {
        if ((kind && entry.kind !== kind) || query) return;
        setData((now) =>
          now && (!month || month === now.months[0])
            ? { ...now, total: now.total + 1, found: now.found + 1, entries: [entry, ...now.entries] }
            : now,
        );
      }),
    [kind, query, month],
  );
  const save = async () => {
    const result = await attempt("activityText", { month: data.month });
    if (result) await saveFile(`activity-${data.month}.jsonl`, result.text, "application/x-ndjson");
  };
  const days = Map.groupBy(data?.entries ?? [], (entry) => dayOf(entry.at));
  return html`
    <div class="page">
      <div class="page-body">
        <header>
          <h1>Activity</h1>
          <p>
            Every command, file change, tool and permission, taken from what ran and not from what a model says. Passwords and keys are blanked out.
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
              value=${data.month}
              onChange=${(event) => setMonth(event.target.value)}
            >
              ${data.months.map((entry) => html`<option key=${entry} value=${entry}>${monthName(entry)}</option>`)}
            </select>
          `}
          ${data?.total > 0 &&
          html`
            <span class=${`chip ${data.broken < 0 ? "ok" : "bad"}`} ...${tip("activityChain")}>
              <${Icon} name=${data.broken < 0 ? "lock" : "alert"} size=${12} />
              ${data.broken < 0 ? "Unchanged since it was written" : `Changed at entry ${data.broken + 1}`}
            </span>
            <button type="button" class="button" onClick=${save} ...${tip("activitySave")}>
              <${Icon} name="export" size=${15} />
              Save
            </button>
          `}
        </div>
        <div class="row wrap" role="radiogroup" aria-label="What to show">
          ${Object.entries(KINDS).map(([id, [name, icon]]) => html`
            <button
              type="button"
              key=${id}
              role="radio"
              aria-checked=${kind === id}
              class=${`chip pick ${kind === id ? "accent" : ""}`}
              onClick=${() => setKind(id)}
            ><${Icon} name=${icon} size=${13} />${name}</button>
          `)}
        </div>
        ${!data ? html`<p class="muted">Loading…</p>` : !data.entries.length ? html`
          <div class="empty">
            ${data.total ? "Nothing fits these words." : "Nothing has happened yet. Whatever a task does on this computer is listed here."}
          </div>
        ` : null}
        ${[...days].map(([day, entries]) => html`
          <section key=${day}>
            <h2 class="aday">${day}</h2>
            <ol class="activity">
              ${entries.map((entry) => html`<${Entry} key=${entry.hash} entry=${entry} />`)}
            </ol>
          </section>
        `)}
        ${data?.entries.length < data?.found && html`
          <button type="button" class="button" style=${{ justifySelf: "center" }} onClick=${() => ask(true)}>
            Show earlier ones
          </button>
        `}
      </div>
    </div>
  `;
}
