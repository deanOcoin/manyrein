// The details panel beside a task: changes, context, cost and findings.
import { Miniature } from "./flow-view.mjs";
import { desktop } from "./native.mjs";
import { api, attempt, set, state } from "./store.mjs";
import { FindingCard, findingsOf } from "./security.mjs";
import { Changed, StepRows, modelName, modelOf } from "./transcript.mjs";
import {
  Icon,
  IconButton,
  count,
  customTip,
  html,
  money,
  tip,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "./ui.mjs";

const PARTS = {
  instructions: ["Instructions", "var(--muted)"],
  tools: ["Tool descriptions", "var(--line-strong)"],
  you: ["Your messages", "var(--accent)"],
  answers: ["Answers", "var(--info)"],
  thinking: ["Thinking", "light-dark(#8a63b8, #bb9ae0)"],
  calls: ["Commands and edits", "var(--warn)"],
  results: ["Command results", "var(--bad)"],
  images: ["Pictures", "var(--ok)"],
};

export function Panel({ task, close }) {
  const [picked, setTab] = useState();
  const view = state.views[task.id];
  const run = Object.values(view?.runs ?? {}).findLast((entry) => entry.flow && entry.mode !== "solo" && !entry.undone);
  const page = state.browsing[task.id];
  const tabs = [
    ["changes", "Changes"],
    ...(run ? [["flow", "Steps"]] : []),
    ...(page ? [["browser", "Browser"]] : []),
    ["context", "Context"],
    ["cost", "Cost"],
    ...(task.engagementId ? [["findings", "Findings"]] : []),
  ];
  // Default to what is active right now, until the user picks a tab.
  const lively = page && task.status !== "idle" ? "browser" : run?.status === "running" ? "flow" : "changes";
  const tab = tabs.some(([id]) => id === picked) ? picked : lively;
  return html`
    <aside class="panel" aria-label="Task details">
      <div class="tabs" role="tablist">
        ${tabs.map(([id, name]) => html`
          <button
            type="button"
            key=${id}
            role="tab"
            aria-selected=${tab === id}
            onClick=${(event) => (setTab(id), event.currentTarget.scrollIntoView({ block: "nearest", inline: "center" }))}
            ...${tip({ findings: "taskFindings", flow: "taskFlow", browser: "taskBrowser" }[id] ?? id)}
          >${name}</button>
        `)}
        <span class="push" style=${{ alignSelf: "center" }}>
          <${IconButton} icon="close" tipKey="panelToggle" onClick=${close} />
        </span>
      </div>
      <div class="panel-body" key=${tab}>
        ${tab === "changes" && html`<${Changes} task=${task} view=${view} />`}
        ${tab === "flow" && html`<${LiveFlow} task=${task} run=${run} />`}
        ${tab === "browser" && html`<${LiveBrowser} key=${task.id} task=${task} page=${page} />`}
        ${tab === "context" && html`<${Context} view=${view} task=${task} /><${Notes} task=${task} />`}
        ${tab === "cost" && html`<${Cost} view=${view} task=${task} />`}
        ${tab === "findings" && html`<${Findings} task=${task} />`}
      </div>
    </aside>
  `;
}

/** How far the last request is: its graph as a small picture, and below it every step. */
const LiveFlow = ({ task, run }) => html`
  <button
    type="button"
    class="small-graph"
    onClick=${() => set({ graphOf: task.id, graphRun: undefined })}
    ...${tip("viewTaskGraph")}
  >
    <${Miniature} flow=${run.flow} run=${run} width=${330} height=${200} />
  </button>
  <section class="run"><${StepRows} run=${run} /></section>
`;

const PICTURE_EVERY = 1200;

/**
 * The browser that the model uses. The desktop app shows the real page, which the user can
 * use too. Elsewhere it is a screenshot.
 */
function LiveBrowser({ task, page }) {
  const box = useRef();
  const [picture, setPicture] = useState();
  useLayoutEffect(() => {
    if (!desktop) return;
    const place = () => {
      const { x, y, width, height } = box.current.getBoundingClientRect();
      // The browser view is always on top of this page, so hide it while a menu or dialog is open.
      const isCovered = document.querySelector("dialog[open], .menu:popover-open");
      const next = isCovered ? null : { id: page.id, x, y, width, height };
      if (JSON.stringify(next) !== last) (desktop.placeBrowser(next), (last = JSON.stringify(next)));
    };
    let last;
    place();
    const timer = setInterval(place, 250);
    addEventListener("resize", place);
    return () => (clearInterval(timer), removeEventListener("resize", place), desktop.placeBrowser(null));
  }, [page.id]);
  useEffect(() => {
    if (desktop) return;
    let timer;
    let disposed = false;
    const look = async () => {
      if (!document.hidden)
        await api("browserPicture", { taskId: task.id }).then(
          ({ url }) => url && setPicture(url),
          () => {},
        );
      if (!disposed) timer = setTimeout(look, PICTURE_EVERY);
    };
    look();
    return () => {disposed=true;clearTimeout(timer)};
  }, [task.id]);
  return html`
    <div class="row">
      <div class="stack" style=${{ gap: 0, flex: 1, minWidth: 0 }}>
        <b class="clip">${page.title || "Page"}</b>
        <span class="muted small clip" ...${customTip("Address", page.url)}>${page.url}</span>
      </div>
      <button
        type="button"
        class="button"
        onClick=${() => document.dispatchEvent(new Event("widen-panel"))}
        ...${tip("widenPanel")}
      >Size</button>
      <button
        type="button"
        class="button"
        onClick=${() => attempt("closeBrowser", { taskId: task.id })}
        ...${tip("closeBrowser")}
      >Close</button>
    </div>
    <div class="browser-pane" ref=${box}>
      ${picture && html`<img src=${picture} alt=${`What the browser shows: ${page.title}`} />`}
    </div>
    <p class="muted small">
      ${desktop ? "This is the real page. Click and type in it yourself whenever you want, for example to sign in." : "A picture of the page, renewed every second. The desktop app shows the page itself, and you can use it there."}
    </p>
  `;
}

function Changes({ task, view }) {
  const runs = Object.values(view?.runs ?? {}).filter(
    (run) => run.files?.length && !run.undone && (!run.candidates || run.chosen),
  );
  if (!runs.length)
    return html`
      <div class="panel-blank">
        <span class="empty-orbit"><${Icon} name="copies" size=${22}/></span>
        <h3>No file changes yet</h3>
        <p>Edits and available checkpoints will appear here.</p>
      </div>
    `;
  return runs.reverse().map(
    (run, n) => html`
      <section key=${run.runId} class="stack" style=${{ gap: "6px" }}>
        <p class="clip muted small">${run.text || state.modes.find((mode) => mode.id === run.mode)?.name}</p>
        <${Changed} task=${task} run=${run} open=${n === 0} />
      </section>
    `,
  );
}

function Context({ view, task }) {
  const context = view?.lanes?.[state.laneKey]?.context;
  const price = modelOf(task.lanes.find((lane) => lane.key === state.laneKey)?.model)?.price;
  /** Cost of an item so far: full price once, then the cache price for every later step. */
  const rent = ({ tokens, sent }) => (tokens * (price.in + (sent - 1) * (price.cached ?? price.in))) / 1e6;
  if (!context)
    return html`
      <div class="empty">
        This fills in with the next step. It shows what the model is being sent and which parts take the most room.
      </div>
    `;
  const entries = Object.entries(context.parts).filter(([, tokens]) => tokens > 0);
  const total = entries.reduce((sum, [, tokens]) => sum + tokens, 0);
  const share = context.window ? total / context.window : 0;
  return html`
    <div class="stack context-breakdown" ...${tip("context")}>
      <div class="row">
        <span class="capacity" style=${{"--fill":Math.min(100,share*100)+"%"}}>
          <b>${(share*100).toFixed(share < 0.1 ? 1 : 0)}%</b>
        </span>
        <p><b class="num">${count(total)} tokens</b>
          <span class="muted small">${context.window ? "of "+count(context.window)+" available" : "Context used"}</span>
        </p>
      </div>
      <div class="meter" style=${{ height: "10px" }}>
        ${entries.map(([id, tokens]) => html`
          <i key=${id} style=${{ width: `${(tokens / total) * 100}%`, background: PARTS[id][1] }}></i>
        `)}
      </div>
    </div>
    <table>
      <tbody>
        ${entries.sort((a, b) => b[1] - a[1]).map(([id, tokens]) => html`
          <tr key=${id} ...${tip("contextPart")}>
            <td>
              <span class="row">
                <span class="dot" style=${{ background: PARTS[id][1] }}></span>
                ${PARTS[id][0]}
              </span>
            </td>
            <td class="num">${count(tokens)}</td>
            <td class="num muted">${Math.round((tokens / total) * 100)}%</td>
          </tr>
        `)}
      </tbody>
    </table>
    ${context.folded && html`
      <p class="row" ...${tip("folded")}>
        <span class="chip ok">${count(context.folded.saved)} tokens saved</span>
        ${context.folded.count} old ${context.folded.count === 1 ? "result is" : "results are"} shortened
      </p>
    `}
    ${context.masked > 0 && html`
      <p class="row" ...${tip("masked")}>
        <span class="chip ok">${context.masked} hidden</span>
        ${context.masked === 1 ? "secret was" : "secrets were"} kept from the host
      </p>
    `}
    ${context.flagged?.length > 0 && html`
      <div class="notice warn" ...${tip("flagged")}>
        <div>
          <b>Suspicious text in command output</b>
          ${context.flagged.map((entry) => html`<code key=${entry.callId}>${entry.text}</code>`)}
        </div>
      </div>
    `}
    ${state.laneKey === "main" && html`
      <button
        type="button"
        class="button"
        disabled=${task.status !== "idle"}
        onClick=${() => attempt("compact", { taskId: task.id })}
        ...${tip("compact")}
      >Summarize now</button>
    `}
    <section class="stack" style=${{ gap: "6px" }}>
      <h3>Largest pieces</h3>
      ${context.largest.map((item, n) => html`
        <div
          key=${n}
          class="row"
          ...${customTip(PARTS[item.kind][0], `${item.label}\n${price && item.sent ? `Read ${item.sent} ${item.sent === 1 ? "time" : "times"} so far, for about ${money(rent(item))} in all. It is read again at every step until the conversation is summarized.` : ""}`)}
        >
          <span class="clip small" style=${{ flex: 1 }}>${item.label}</span>
          <span class="num small muted">
            ${count(item.tokens)}
            ${price && item.sent ? ` · ${money(rent(item))}` : ""}
          </span>
        </div>
      `)}
    </section>
  `;
}

/**
 * Notes that earlier tasks in this folder left for later ones. Models can read them, so the
 * user should be able to as well.
 */
function Notes({ task }) {
  const [notes, setNotes] = useState([]);
  const load = () =>
    api("notes", { taskId: task.id }).then(
      (answer) => setNotes(answer.notes),
      () => {},
    );
  useEffect(() => void load(), [task.id, task.status]);
  if (!notes.length) return null;
  const remove = async (at) => (await attempt("removeNote", { taskId: task.id, at }), load());
  return html`
    <section class="stack" style=${{ gap: "6px" }}>
      <h3 ...${tip("notes")}>Notes for this ${task.engagementId ? "engagement" : "folder"}</h3>
      ${notes.toReversed().map((note) => html`
        <div key=${note.at} class="row note-line">
          <p class="small" style=${{ flex: 1 }}>${note.topic && html`<b>${note.topic}: </b>`}${note.text}</p>
          <${IconButton} icon="trash" tipKey="removeNote" onClick=${() => remove(note.at)} />
        </div>
      `)}
    </section>
  `;
}

function Cost({ view, task }) {
  const receipts = Object.values(view?.lanes ?? {}).flatMap((lane) =>
    lane.turns.map((turn) => turn.receipt).filter(Boolean),
  );
  const models = Map.groupBy(receipts, (receipt) => receipt.model);
  const sum = (list, key) => list.reduce((total, receipt) => total + (receipt[key] ?? 0), 0);
  const unknown = receipts.some((receipt) => receipt.requests && receipt.cost == null);
  const used = task.cap ? Math.min(1, task.spent / task.cap) : 0;
  return html`
    <div class="stack task-cost" ...${tip("cost")}>
      <div class="stat">
        <b>${money(task.spent)}</b>
        <span>${task.cap == null ? "No cap set" : `of ${money(task.cap)} allowed`}</span>
      </div>
      ${unknown && html`
        <p class="small" style=${{ color: "var(--warn)" }}>
          Part of the work has no known price and is not counted here.
        </p>
      `}
      ${task.cap != null && html`
        <div class=${`meter ${used > 0.9 ? "bad" : used > 0.7 ? "warn" : ""}`}>
          <i style=${{ width: `${used * 100}%` }}></i>
        </div>
      `}
    </div>
    ${models.size > 0 &&
    html`
      <table>
        <thead>
          <tr>
            <th>Model</th>
            <th class="num" ...${tip("receipt")}>Tokens</th>
            <th class="num" ...${tip("cachedShare")}>Cached</th>
            <th class="num">Cost</th>
          </tr>
        </thead>
        <tbody>
          ${[...models].map(([slug, list]) => {
            const input = sum(list, "input");
            return html`
              <tr key=${slug}>
                <td>${modelName(slug)}</td>
                <td class="num">${count(input + sum(list, "output"))}</td>
                <td class="num">${input ? Math.round((sum(list, "cached") / input) * 100) : 0}%</td>
                <td class="num">${modelOf(slug)?.plan ? "plan" : money(sum(list, "cost"))}</td>
              </tr>
            `;
          })}
        </tbody>
      </table>
    `}
    <button type="button" class="quiet" onClick=${() => set({ page: "insights" })}>All spending</button>
  `;
}

function Findings({ task }) {
  const findings = findingsOf(task.engagementId);
  if (!findings.length)
    return html`<div class="empty">No findings yet. Models record them here as they work.</div>`;
  return findings.map((finding) => html`<${FindingCard} key=${finding.id} finding=${finding} />`);
}
