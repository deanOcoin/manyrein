// The conversation: what was asked, what the models did, and what it cost.
import { PlanetInfo } from "./reasoning.mjs";
import { diffLines } from "./approvals.mjs";
import { plainCommand as unwrapped, visible } from "./command.mjs";
import { Diff, Prose, markdown, parseDiff } from "./markdown.mjs";
import { ToolCall, isLooking as isLookingTool, toolOf } from "./results.mjs";
import { isAsking } from "./flow-run.mjs";
import { api, attempt, set, state, taskNow, toast } from "./store.mjs";
import { TOOLS } from "./toolbox.mjs";
import {
  Icon,
  calm,
  count,
  customTip,
  duration,
  html,
  memo,
  money,
  tip,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "./ui.mjs";

export const modelOf = (slug) => state.models.find((model) => model.slug === slug);
export const hostName = (id) =>
  id === "chatgpt" ? "ChatGPT plan" : (state.hosts.find((host) => host.id === id)?.name ?? id);
export const modelName = (slug) =>
  (slug === "mix" ? "Two models in turn" : undefined) ??
  modelOf(slug)?.name ??
  slug?.split("/").at(-1) ??
  "No model";

const plainCommand = (command) => visible(unwrapped(command));

const elapsed = (since) => duration(Math.max(0, Date.now() - since));

const AT_ONCE = 150; // turns that are rendered at first, and added with every click on "earlier"

export function Transcript({ task }) {
  const view = state.views[task.id];
  const lane = view?.lanes?.[state.laneKey];
  const isMain = state.laneKey === "main";
  const idle = task.status === "idle";
  const first = useRef({});
  const { box, column, away, follow } = useFollowing(
    lane, first,
  );
  const newest = lane?.turns.findLast((turn) => !turn.kind);
  // The first visible turn stays the first one. New turns are added at the end, so what you
  // are reading does not move.
  const total = lane?.turns.length ?? 0;
  const [, redraw] = useState(0);
  const spot = `${task.id} ${state.laneKey}`;
  if (total && first.current.spot !== spot) first.current = { spot, at: Math.min(lane?.reading?.first ?? Infinity, Math.max(0, total - AT_ONCE)) };
  const hidden = Math.min(total, first.current.at ?? 0);
  const showEarlier = () => {
    const element=box.current;
    const below = element.scrollHeight - element.scrollTop;
    first.current.at = Math.max(0, hidden - AT_ONCE);
    redraw((n) => n + 1);
    requestAnimationFrame(() => (element.scrollTop = element.scrollHeight - below)); // keeps the scroll position
  };
  const shared = { task, idle, world: state.world };
  return html`
    <div class="scroll" ref=${box}>
      <div class="column" ref=${column}>
        ${!view || view.loading ? html`<p class="muted">Loading…</p>` : null}
        ${hidden > 0 && html`
          <button
            type="button"
            class="button"
            style=${{ justifySelf: "center" }}
            onClick=${showEarlier}
            ...${tip("earlier")}
          >Show earlier parts (${hidden})</button>
        `}
        ${lane?.turns.slice(hidden).map((turn) => {
          const { id, runId, undone } = turn;
          if (turn.kind === "run")
            return html`<${RunStart} key=${id} ...${shared} run=${view.runs[runId]} undone=${undone} />`;
          if (undone) return null;
          if (turn.kind === "end") return html`<${RunEnd} key=${id} ...${shared} run=${view.runs[runId]} />`;
          return html`
            <${Turn}
              key=${id}
              ...${shared}
              turn=${turn}
              v=${turn.v}
              isMain=${isMain}
              isLast=${turn === newest}
            />
          `;
        })}
        ${task.status === "running" && html`<${Working} turn=${newest?.status === "running" ? newest : undefined} />`}
      </div>
      ${away && html`
        <button type="button" class="button jump" onClick=${follow} ...${tip("jump")}>
          <${Icon} name="down" />
          Latest
        </button>
      `}
    </div>
  `;
}

/** Scrolls smoothly along with new output, until the user scrolls up to read something. */
function useFollowing(lane,first) {
  const requests=lane?.turns.filter(turn=>turn.kind==="run").length;
  const lastRequest=useRef(requests);
  const box = useRef();
  const column = useRef();
  const go = useRef();
  const [away, setAway] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    let isAway = false;
    let frame = 0;
    let [lastTop, lastHeight] = [0, 0];
    const rest = () => el.scrollHeight - el.clientHeight - el.scrollTop;
    const step = () => {
      frame = 0;
      const left = rest();
      if (isAway || left < 1) return;
      el.scrollTop += left > 1200 || calm.matches ? left : Math.max(1, left * 0.24);
      frame = requestAnimationFrame(step);
    };
    const wake = () => (frame ||= requestAnimationFrame(step));
    const leave = (value) => {
      if (isAway === value) return;
      setAway((isAway = value));
      if (!value) wake();
    };
    go.current = () => {leave(false); wake();};
    const onScroll = () => {
      if (restoring) return;
      const { scrollTop, scrollHeight } = el;
      // This only ever scrolls down itself, so a movement up comes from the user, unless content
      // above got shorter.
      if (scrollTop < lastTop - 1 && scrollHeight >= lastHeight) leave(true);
      else if (rest() < 30) leave(false);
      [lastTop, lastHeight] = [scrollTop, scrollHeight];
    };
    const onWheel = ({ deltaY, target }) => {
      if (deltaY >= 0 || el.scrollTop <= 0) return;
      for (let child=target;child && child!==el;child=child.parentElement)
        if (child.scrollHeight>child.clientHeight && child.scrollTop>0) return;
      leave(true);
    };
    const grown = new ResizeObserver(wake);
    grown.observe(column.current);
    grown.observe(el);
    const position = lane?.reading?.top;
    // Offscreen turns use content-visibility. Wait for their real heights before
    // deciding whether there is enough room to restore a saved position.
    let restoring = position != null;
    const restore = () => {
      el.scrollTop = position;
      lastTop=el.scrollTop;
      lastHeight=el.scrollHeight;
      restoring=false;
    };
    const placement=restoring ? requestAnimationFrame(restore) : 0;
    el.scrollTop = position ?? el.scrollHeight;
    isAway = restoring;
    setAway(isAway);
    lastTop=el.scrollTop;
    lastHeight=el.scrollHeight;
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      if (lane) lane.reading = isAway ? { top:lastTop,first:first.current.at } : undefined;
      grown.disconnect();
      cancelAnimationFrame(placement);
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll",onScroll);
      el.removeEventListener("wheel",onWheel);
      go.current=undefined;
    };
  }, [lane]);
  useEffect(()=>{
    if (requests>lastRequest.current) go.current?.();
    lastRequest.current=requests;
  }, [requests]);
  return { box, column, away, follow: () => go.current() };
}

export async function askToNotify() {
  if ((await Notification.requestPermission()) !== "granted")
    return toast("Your browser blocks notifications for this page. Allow them in its site settings.", "warn");
  await attempt("saveSettings", { notify: true });
  toast("You will be told when a task finishes or needs you.");
}

function Working({ turn }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return html`
    <div class="working">
      <span class="dot running"></span>
      <span class="shine">${turn ? `Working for ${elapsed(turn.at)}` : "Working"}</span>
      ${turn?.notice && html`<span class="clip">${turn.notice.message} ${turn.notice.additionalDetails ?? ""}</span>`}
      ${!state.settings.notify && "Notification" in window && html`
        <button type="button" class="quiet push" onClick=${askToNotify} ...${tip("notify")}>
          Tell me when it is done
        </button>
      `}
    </div>
  `;
}

// ------------------------------------------------------------------- runs

const sameRun = (a, b) =>
  a.run === b.run && a.undone === b.undone && a.idle === b.idle && a.world === b.world;

const RunStart = memo(({ task, run, undone }) => {
  const mode = state.modes.find((entry) => entry.id === run.mode);
  if (undone)
    return html`
      <p class="undone" ...${tip("undone")}>
        <${Icon} name="back" size=${13} />
        <s>${run.text || mode?.name}</s>
      </p>
    `;
  return html`
    <div class="turn">
      ${(run.text || run.images?.length > 0) &&
      html`
        <div class="from-you">
          ${run.text}
          ${run.images?.map((url) => html`<img src=${url} alt="Attached picture" />`)}
        </div>
      `}
      ${run.noUndo && !run.before && html`
        <${Notice} icon="back">
          Undo is not available for this request, because the folder could not be saved first: ${run.noUndo}
        </ />
      `}
      ${run.since && html`
        <p class="muted small" ...${tip("since")}>
          Changed since the last request: ${run.since.slice(0, 5).join(", ")}
          ${run.since.length > 5 ? ` and ${run.since.length - 5} more` : ""}
        </p>
      `}
      ${run.mode !== "solo" && run.steps && html`<${Steps} task=${task} run=${run} mode=${mode} />`}
    </div>
  `;
}, sameRun);

const STATES = {
  done: "Finished",
  failed: "Failed",
  stopped: "Stopped",
  choosing: "Your turn to choose",
  planning: "Your turn to check the plan",
};

/** One line about a run with several steps. The list opens on a click; the panel shows it as well. */
function Steps({ task, run, mode }) {
  const now = run.steps.filter((step) => step.status === "running");
  const sum = (key) => run.steps.reduce((total, step) => total + (step[key] ?? 0), 0);
  const line =
    run.status === "running"
      ? now.length
        ? now.map((step) => step.name).slice(0, 3).join(", ") + (now.length > 3 ? ` and ${now.length - 3} more` : "")
        : "Working"
      : [STATES[run.status], `${run.steps.length} ${run.steps.length === 1 ? "step" : "steps"}`, sum("cost") > 0 && money(sum("cost"))]
          .filter(Boolean)
          .join(" · ");
  return html`
    <details class="step run-steps" open=${run.status === "failed"}>
      <summary ...${tip("runSteps")}>
        ${run.status === "running" ? html`<span class="dot running"></span>` : html`<${Icon} name="steps" />`}
        <b>${mode?.name ?? run.flow?.name ?? "This request"}</b>
        <span class="muted small clip">${line}</span>
        ${run.flow && html`
          <button
            type="button"
            class="quiet push"
            onClick=${(event) => (event.preventDefault(), set({ graphOf: task.id, graphRun: run.runId }))}
            ...${tip("viewTaskGraph")}
          >Graph</button>
        `}
      </summary>
      <${StepRows} run=${run} withOutput />
    </details>
  `;
}

const open = (step) => step.lane && set({ laneKey: step.lane });

/** One row for each step of a run: who, how long, how much, and how it went. */
export function StepRows({ run, withOutput }) {
  return (run.steps ?? []).map((step, n) => {
    const own = step.lane && step.lane !== "main"; // it has its own conversation, which can be opened
    return html`
      <${own ? "button" : "div"}
        key=${n}
        class="run-step"
        ...${own ? { type: "button", onClick: () => open(step), ...tip("runStep") } : {}}
      >
        ${{ running: html`<span class=${`dot ${isAsking(run.flow, step) ? "waiting" : run.status === "running" ? "running" : ""}`}></span>`, done: html`<${Icon} name="check" />`, failed: html`<${Icon} name="alert" />` }[step.status]}
        <span class="clip">${step.name}</span>
        <span class="muted small num">
          ${step.ms ? duration(step.ms) : ""}
          ${step.cost ? ` · ${money(step.cost)}` : ""}
        </span>
        <small class="clip">
          ${step.model ? modelName(step.model) : ""}
          ${step.note ? `${step.model ? " · " : ""}${step.note}` : ""}
        </small>
      </ />
      ${withOutput && step.output && step.status === "failed" && html`
        <details class="step check-output">
          <summary ...${tip("checkOutput")}><${Icon} name="terminal" />What the check printed</summary>
          <div class="step-body"><pre class="output">${step.output}</pre></div>
        </details>
      `}
    `;
  });
}

const RunEnd = memo(({ task, run }) => {
  const { message, error, files, candidates, chosen } = run;
  const alreadyShown = state.views[task.id].lanes.main?.turns.some((turn) => turn.error?.message === error);
  return html`
    ${error && !alreadyShown && html`<${Notice} tone="bad">${error}</ />`}
    ${message &&
    (message.tone === "opinion"
      ? html`
        <section class="card prose">
          <h3 class="row"><${Icon} name="eye" /> Second opinion from ${modelName(message.model)}</h3>
          ${markdown(message.text)}
        </section>
      `
      : html`
        <${Notice} tone=${message.tone} icon=${message.tone === "ok" ? "check" : "alert"}>${message.text}</ />
      `)}
    ${candidates && html`<${Candidates} task=${task} run=${run} />`}
    ${run.areas && html`<${HuntPlan} task=${task} run=${run} />`}
    ${run.tests && html`<${TestPlan} task=${task} run=${run} />`}
    ${run.steps?.filter((step) => step.setAside).map((step) => html`
      <${Notice} icon="back">
        The first model's failed attempt was set aside.
        <button
          type="button"
          class="button"
          disabled=${task.status !== "idle"}
          onClick=${() => bringBack(task, step.setAside)}
          ...${tip("bringBack")}
        >Bring it back</button>
      </ />
    `)}
    ${files?.length > 0 && (!candidates || chosen) && html`<${Changed} task=${task} run=${run} />`}
    ${!files && run.status === "stopped" && run.before && html`
      <button
        type="button"
        class="button"
        style=${{ justifySelf: "start" }}
        disabled=${task.status !== "idle"}
        onClick=${() => undo(task, run)}
        ...${tip("undo")}
      >Undo what it did so far</button>
    `}
  `;
}, sameRun);

async function bringBack(task, checkpoint, only) {
  if (await attempt("restoreFiles", { taskId: task.id, checkpoint, only }))
    toast("Those files are back in your folder.");
}

/** What the tests check, in plain words. Nothing is built until the user agrees. */
function TestPlan({ task, run }) {
  const [busy, setBusy] = useState(false);
  const { files, list } = run.tests;
  const start = async () => {
    setBusy(true);
    await attempt("startBuild", { taskId: task.id, runId: run.runId });
    setBusy(false);
  };
  if (run.status !== "planning")
    return html`<p class="muted small">You approved these tests: ${files.join(", ")}.</p>`;
  return html`
    <section class="card" aria-label="Tests to approve">
      <h3 class="row" ...${tip("testPlan")}><${Icon} name="lock" />Are these the right tests?</h3>
      <div class="prose">${markdown(list)}</div>
      <details class="step">
        <summary ...${tip("edit")}>
          <${Icon} name="edit" />
          Read ${files.length === 1 ? files[0] : `the ${files.length} test files`}
        </summary>
        <div class="step-body">
          <${LazyDiff} params=${{ taskId: task.id, before: run.before, after: run.after }} />
        </div>
      </details>
      <div class="row">
        <button
          type="button"
          class="button primary"
          disabled=${busy || task.status !== "idle"}
          onClick=${start}
          ...${tip("startBuild")}
        >Lock them and build</button>
        <span class="muted small">Or edit the files, or say below what is missing.</span>
      </div>
    </section>
  `;
}

/** The list of areas from the scout. Nothing is tested until the user starts it. */
function HuntPlan({ task, run }) {
  const [areas, setAreas] = useState(run.areas);
  const [extra, setExtra] = useState("");
  const [busy, setBusy] = useState(false);
  if (run.status !== "planning") {
    const names = (skipped) =>
      run.areas
        .filter((area) => Boolean(area.skipped) === skipped)
        .map((area) => area.name)
        .join(", ");
    return html`
      <p class="muted small">You approved: ${names(false)}.${names(true) && ` Left out: ${names(true)}.`}</p>
    `;
  }
  const flip = (n) =>
    setAreas(areas.map((area, i) => (i === n ? { ...area, skipped: !area.skipped } : area)));
  const add = (event) => {
    event.preventDefault();
    if (!extra.trim()) return;
    setAreas([...areas, { name: extra.trim(), where: "", why: "The user asked for this.", how: "" }]);
    setExtra("");
  };
  const start = async () => {
    setBusy(true);
    await attempt("startHunt", { taskId: task.id, runId: run.runId, areas });
    setBusy(false);
  };
  const chosen = areas.filter((area) => !area.skipped).length;
  return html`
    <section class="card" aria-label="Test plan">
      <h3 class="row" ...${tip("huntPlan")}><${Icon} name="target" />What should be tested?</h3>
      ${areas.map((area, n) => html`
        <label key=${n} class="check">
          <input type="checkbox" checked=${!area.skipped} onChange=${() => flip(n)} ...${tip("huntArea")} />
          <span>
            <b>${area.name}</b> ${area.where && html`<code>${area.where}</code>`}
            <br />
            <span class="muted small">${area.why}</span>
          </span>
        </label>
      `)}
      <form class="row" onSubmit=${add}>
        <input
          placeholder="Add something else to test"
          aria-label="Another area to test"
          value=${extra}
          onInput=${(event) => setExtra(event.target.value)}
          ...${tip("huntArea")}
        />
        <button class="button" ...${tip("huntArea")}>Add</button>
      </form>
      <div class="row">
        <button
          type="button"
          class="button primary"
          disabled=${busy || !chosen || task.status !== "idle"}
          onClick=${start}
          ...${tip("startHunt")}
        >Start testing ${chosen} ${chosen === 1 ? "area" : "areas"}</button>
      </div>
    </section>
  `;
}

const total = (files, key) => files.reduce((sum, file) => sum + file[key], 0);
export const Counts = ({ files }) => html`
  <span class="num">
    <span style=${{ color: "var(--ok)" }}>+${total(files, "added")}</span>
    ${" "}
    <span style=${{ color: "var(--bad)" }}>−${total(files, "removed")}</span>
  </span>
`;

async function undo(task, { runId, text }) {
  if (!(await attempt("undo", { taskId: task.id, runId }))) return;
  set({ refill: { taskId: task.id, text } });
  toast("Files and conversation are back to before that request.");
}

/** The files a request changed, with the diff on demand and an undo. */
export function Changed({ task, run, open = false }) {
  const { files, before, after } = run;
  return html`
    <details class="step" open=${open}>
      <summary ...${tip("changes")}>
        <${Icon} name="edit" />
        <span>${files.length} ${files.length === 1 ? "file" : "files"} changed</span>
        <${Counts} files=${files} />
        <button
          type="button"
          class="quiet push"
          disabled=${task.status !== "idle"}
          onClick=${(event) => (event.preventDefault(), undo(task, run))}
          ...${tip("undo")}
        >Undo</button>
      </summary>
      <div class="step-body"><${LazyDiff} params=${{ taskId: task.id, before, after }} /></div>
    </details>
  `;
}

export function LazyDiff({ params }) {
  const [diff, setDiff] = useState();
  const box = useRef();
  const load = () =>
    diff ??
    api("changes", params).then(
      (result) => setDiff(parseDiff(result.diff)),
      (error) => setDiff(error),
    );
  useEffect(() => {
    // Load the diff only when the section around it is opened.
    const parent = box.current.closest("details");
    if (!parent || parent.open) load();
    else parent.addEventListener("toggle", load, { once: true });
  }, []);
  return html`
    <div ref=${box} class="stack">
      ${!diff && html`<p class="muted">Loading…</p>`}
      ${diff instanceof Error && html`<p>${diff.message}</p>`}
      ${Array.isArray(diff) &&
      diff.map(
        (file) => html`
          <div key=${file.path}>
            <div class="row">
              <code class="clip">${file.path}</code>
              ${file.kind && html`<span class="chip">${file.kind}</span>`}
              <${Counts} files=${[file]} />
            </div>
            <${Diff} lines=${file.lines} />
          </div>
        `,
      )}
    </div>
  `;
}

function Candidates({ task, run }) {
  const [busy, setBusy] = useState(false);
  const choose = async (letter) => {
    setBusy(true);
    await attempt("choose", { taskId: task.id, runId: run.runId, letter });
    setBusy(false);
  };
  return html`
    ${run.advice?.why && html`
      <${Notice} icon="flag">
        <span ...${tip("judgePick")}>
          ${run.advice.best && html`<b>Suggested: ${run.advice.best}.</b> `}
          ${run.advice.why}
        </span>
      </ />
    `}
    <div class="candidates">
      ${run.candidates.map((candidate) => {
        const step = run.steps.find((entry) => entry.lane === candidate.lane);
        return html`
          <article key=${candidate.letter} class=${`card ${run.chosen === candidate.letter ? "chosen" : ""}`}>
            <header class="row" ...${tip("candidate")}>
              <h3>${candidate.letter}: ${modelName(step?.model)}</h3>
              ${candidate.check === true && html`<span class="chip ok" ...${tip("checkPassed")}>Check passed</span>`}
              ${candidate.check === false && html`<span class="chip bad" ...${tip("checkFailed")}>Check failed</span>`}
              ${run.advice?.best === candidate.letter && html`<span class="chip accent" ...${tip("judgePick")}>Suggested</span>`}
            </header>
            <p class="muted small">
              ${candidate.stats.length} ${candidate.stats.length === 1 ? "file" : "files"} <${Counts} files=${candidate.stats} />
              ${step?.cost ? ` · ${money(step.cost)}` : ""}
            </p>
            ${run.advice?.notes?.[candidate.letter] && html`<p>${run.advice.notes[candidate.letter]}</p>`}
            ${!run.chosen &&
            html`
              <details class="step">
                <summary><${Icon} name="edit" />See the changes</summary>
                <div class="step-body">
                  <${LazyDiff}
                    params=${{ taskId: task.id, before: candidate.before, after: candidate.after, dir: candidate.dir }}
                  />
                </div>
              </details>
              <div class="row">
                <button
                  type="button"
                  class="button primary"
                  disabled=${busy}
                  onClick=${() => choose(candidate.letter)}
                  ...${tip("choose")}
                >Use ${candidate.letter}</button>
                <button
                  type="button"
                  class="quiet"
                  onClick=${() => set({ laneKey: candidate.lane })}
                  ...${tip("runStep")}
                >Read the conversation</button>
              </div>
            `}
            ${run.chosen === candidate.letter && html`<span class="chip accent">In your folder now</span>`}
          </article>
        `;
      })}
    </div>
  `;
}

// ------------------------------------------------------------------ turns

const Turn = memo(
  ({ task, turn, isMain, isLast }) => {
    const slug = turn.receipt?.model ?? task.lanes.find(lane=>lane.key===state.laneKey)?.model;
    return html`
      <div class="turn assistant-turn">
        ${slug && html`
          <div class="answer-by">
            <${PlanetInfo} slug=${slug} size=${28}/>
            <b class="clip">${modelName(slug)}</b>
            ${slug.includes("/") && html`<span class="clip">${hostName(slug.split("/")[0])}</span>`}
          </div>`}
        ${turn.plan?.length > 0 && html`<${Plan} steps=${turn.plan} live=${turn.status === "running"} />`}
        ${grouped(turn.items).map((entry) =>
          entry.group
            ? html`<${Looked} key=${entry.group[0].id} items=${entry.group} />`
            : html`
              <${Item}
                key=${entry.id}
                item=${entry}
                task=${task}
                isMain=${isMain}
                live=${turn.status === "running"}
                check=${turn.checks?.[entry.id]}
              />
            `,
        )}
        ${turn.error && html`<${TurnError} error=${turn.error} task=${task} />`}
        ${turn.status === "interrupted" && html`<p class="muted small">Stopped.</p>`}
        ${turn.receipt && html`<${Receipt} turn=${turn} task=${task} isMain=${isMain} isLast=${isLast} />`}
      </div>
    `;
  },
  (a, b) =>
    a.turn === b.turn &&
    a.v === b.v &&
    a.idle === b.idle &&
    a.world === b.world &&
    a.isMain === b.isMain &&
    a.isLast === b.isLast,
);

const isLooking = (item) =>
  isLookingTool(item) ||
  (item.type === "commandExecution" &&
    item.status === "completed" &&
    item.exitCode === 0 &&
    item.commandActions?.length > 0 &&
    item.commandActions.every((action) => action.type !== "unknown"));

/** Folds consecutive read-only items into one line, so that real work stands out. */
function grouped(items) {
  const out = [];
  for (const item of items) {
    if (!isLooking(item)) out.push(item);
    else if (out.at(-1)?.group) out.at(-1).group.push(item);
    else out.push({ group: [item] });
  }
  return out.map((entry) => (entry.group?.length === 1 ? entry.group[0] : entry));
}

function Looked({ items }) {
  const actions = items.flatMap(
    (item) =>
      item.commandActions ??
      (item.tool === "read_files"
        ? [item.arguments?.files].flat().map(() => ({ type: "read" }))
        : [{ type: "look" }]),
  );
  const read = actions.filter((action) => action.type === "read").length;
  const other = actions.length - read;
  const words = [
    read && `read ${read} ${read === 1 ? "file" : "files"}`,
    other && `looked around ${other === 1 ? "once" : other === 2 ? "twice" : `${other} times`}`,
  ]
    .filter(Boolean)
    .join(", ");
  return html`
    <details class="step">
      <summary ...${tip("command")}>
        <${Icon} name="eye" />
        <span class="muted">${words[0].toUpperCase()}${words.slice(1)}</span>
      </summary>
      <div class="step-body">${items.map((item) => html`<${Item} key=${item.id} item=${item} />`)}</div>
    </details>
  `;
}

const Item = memo(
  ({ item, task, isMain, live, check }) => {
    switch (item.type) {
      case "userMessage": {
        if (isMain) return null; // shown with the request itself
        const text = item.content.map((part) => part.text ?? "").join("\n");
        return html`
          <details class="step">
            <summary><${Icon} name="file" /><span class="muted">Instructions for this step</span></summary>
            <div class="step-body prose">${markdown(text)}</div>
          </details>
        `;
      }
      case "agentMessage":
        if (!item.text) return null;
        // Some steps answer in JSON for the app to read, not for people.
        if (/^\s*(?:```(?:json)?\s*)?\{\s*"(?:ok|best|areas|result)"/.test(item.text)) {
          return html`
            <details class="thinking">
              <summary>Answer for the app</summary>
              <div class="mono">${item.text}</div>
            </details>
          `;
        }
        return html`<${Prose} text=${item.text} live=${live && !item.done} />`;
      case "reasoning":
        return item.thinking
          ? html`
            <details class="thinking">
              <summary ...${tip("thinking")}>
                ${item.done ? "Thought" : html`<span class="shine">Thinking…</span>`}
              </summary>
              <div>${item.thinking}</div>
            </details>
          `
          : null;
      case "commandExecution":
        return html`<${Command} item=${item} check=${check} />`;
      case "fileChange":
        return item.changes.map(
          (change) => html`
            <details class="step" key=${change.path}>
              <summary ...${tip("edit")}>
                <${Icon} name="edit" />
                <code class="clip">${change.path.split("/").slice(-2).join("/")}</code>
                <span class="muted small">
                  ${{ add: "new", delete: "deleted" }[change.kind.type] ?? "changed"}
                </span>
                ${item.status === "failed" && html`<span class="chip bad push">Did not apply</span>`}
                ${item.status === "declined" && html`<span class="chip push" ...${checkTip(check)}>Not allowed</span>`}
              </summary>
              <div class="step-body"><${Diff} lines=${diffLines(change)} /></div>
            </details>
          `,
        );
      case "dynamicToolCall":
        return html`<${ToolCall} item=${item} />`;
      case "mcpToolCall":
        return html`
          <details class="step">
            <summary ...${tip("servers")}>
              <${Icon} name="gear" />
              <span class="clip">${item.server}: ${item.tool}</span>
              ${item.status === "failed" && html`<span class="chip bad push">Failed</span>`}
            </summary>
            <div class="step-body">
              <pre class="output">
                ${JSON.stringify(item.arguments, null, 2)}
                ${"\n\n"}
                ${item.error?.message ?? item.result?.content?.map((part) => part.text ?? `(${part.type})`).join("\n") ?? "Running…"}
              </pre>
            </div>
          </details>
        `;
      case "contextCompaction":
        return html`<p class="muted small">Earlier parts of the conversation were summarized to make room.</p>`;
      case "note":
        return html`<${Note} note=${item} task=${task} />`;
      default:
        return null;
    }
  },
  (a, b) =>
    a.item === b.item &&
    a.check === b.check &&
    a.live === b.live &&
    a.isMain === b.isMain &&
    a.item.type !== "note",
);

const checkTip = (check) =>
  check &&
  customTip(
    check.by === "you"
      ? "Your decision"
      : check.by === "rule"
        ? "Safety rule"
        : `Checked by ${modelName(check.by)}`,
    check.reason,
  );

function Command({ item, check }) {
  const running = item.status === "inProgress";
  const failed = item.status === "failed" || item.exitCode > 0;
  return html`
    <details class="step">
      <summary ...${tip("command")}>
        <${Icon} name="terminal" />
        <code class="clip">${plainCommand(item.command)}</code>
        <span class="push row small muted num">
          ${running && html`<span class="dot running"></span>`}
          ${item.status === "declined" && html`<span class="chip bad" ...${checkTip(check)}>Not allowed</span>`}
          ${check?.decision === "allow" && check.by !== "rule" && html`
            <span class="chip ok" ...${checkTip(check)}>
              <${Icon} name="shield" size=${12} />
              ${check.by === "you" ? "You allowed it" : "Checked"}
            </span>
          `}
          ${failed && html`<span class="chip bad">${item.exitCode > 0 ? `Exit ${item.exitCode}` : "Failed"}</span>`}
          ${item.durationMs > 400 && duration(item.durationMs)}
        </span>
      </summary>
      <div class="step-body">
        <pre class="output">$ ${plainCommand(item.command)}${"\n"}${item.aggregatedOutput ?? ""}</pre>
      </div>
    </details>
  `;
}

const Plan = ({ steps, live }) => html`
  <ul class="plan card" ...${tip("plan")}>
    ${steps.map((entry) => html`
      <li key=${entry.step} class=${entry.status}>
        ${entry.status === "completed" ? html`<${Icon} name="check" size=${14} />` : html`<span class=${`dot ${live && entry.status === "inProgress" ? "running" : ""}`}></span>`}
        <span>${entry.step}</span>
      </li>
    `)}
  </ul>
`;

export const Notice = ({ tone = "", icon = "alert", children }) =>
  html`<div class=${`notice ${tone}`}><${Icon} name=${icon} /><div>${children}</div></div>`;

function Note({ note, task }) {
  switch (note.method) {
    case "app/continuing":
      return html`<${Notice} icon="refresh">Shortened the context and continued automatically · part ${note.count + 1}</>`;
    case "app/rerouted":
      return html`
        <${Notice} icon="swap"><span ...${tip("rerouted")}>Continued on ${note.to}. ${note.reason}</span></ />
      `;
    case "app/blocked": {
      const engagement = state.engagements.find((entry) => entry.id === note.engagementId);
      const add = () => {
        if (
          !confirm(
            `Add ${note.host} to the scope of "${engagement.name}"? Only do this if your authorization covers it.`,
          )
        )
          return;
        attempt("saveEngagement", { ...engagement, scope: [...engagement.scope, note.host] }).then(
          (saved) => saved && toast(`${note.host} is in scope from the next message on.`),
        );
      };
      return html`
        <${Notice} tone="warn" icon="lock">
          <span ...${tip("blocked")}>
            Blocked a connection to <b>${note.host}</b>
            . ${engagement ? "It is not in the engagement's scope." : "This task may not reach it."}
          </span>
          ${engagement && !engagement.exclude.includes(note.host) && html`<button type="button" class="button" onClick=${add}>Add to scope</button>`}
        </ />
      `;
    }
    case "app/undone":
      return html`
        <${Notice} icon="back">
          Files and conversation went back to before that request.
          <button
            type="button"
            class="button"
            disabled=${task.status !== "idle"}
            onClick=${() => bringBack(task, note.saved, note.only)}
            ...${tip("bringBack")}
          >Bring the files back</button>
        </ />
        ${note.left && html`
          <${Notice} icon="file">
            <span ...${tip("leftAlone")}>
              Left as they are, because you probably changed them yourself: ${note.left.slice(0, 6).join(", ")}
              ${note.left.length > 6 ? ` and ${note.left.length - 6} more` : ""}
            </span>
            <button
              type="button"
              class="button"
              disabled=${task.status !== "idle"}
              onClick=${() => bringBack(task, note.before, note.left)}
              ...${tip("leftAlone")}
            >Undo these too</button>
          </ />
        `}
      `;
    case "app/restored":
      return html`
        <${Notice} icon="back">
          An earlier state of the files is back in the folder.
          <button
            type="button"
            class="button"
            disabled=${task.status !== "idle"}
            onClick=${() => bringBack(task, note.saved)}
            ...${tip("bringBack")}
          >Go back to before that</button>
        </ />
      `;
    case "user/steered":
      return html`<div class="from-you" ...${tip("steer")}>${note.text}</div>`;
    case "run/failed":
      return html`<${Notice} tone="bad">${note.message}</ />`;
    default:
      return null;
  }
}

function TurnError({ error, task }) {
  const { message } = error;
  const host = state.hosts.find(
    ({ id, name }) =>
      message.startsWith(`${name} did not accept`) || message.startsWith(`No key for the host of "${id}/`),
  );
  return html`
    <${Notice} tone="bad">
      <span>${message}</span>
      ${host && html`
        <button type="button" class="button" onClick=${() => set({ keyFor: host.id })} ...${tip("hostKey")}>
          ${host.keyFrom ? "Change" : "Add"} the key for ${host.name}
        </button>
      `}
    </ />
  `;
}

const CLAIMS = {
  proven: ["ok", "check", "claimProven"],
  stale: ["warn", "alert", "claimStale"],
  contradicted: ["bad", "close", "claimContradicted"],
  unproven: ["warn", "help", "claimUnproven"],
};

function Receipt({ turn, task, isMain, isLast }) {
  const { receipt } = turn;
  const [rated, setRated] = useState();
  const answer = turn.items.findLast((item) => item.type === "agentMessage")?.text;
  const last = isMain && isLast && task.status === "idle";
  const rate = (good) => (setRated(good), attempt("rate", { taskId: task.id, model: receipt.model, good }));
  const failures = Object.entries(receipt.tools ?? {}).filter(([, { failed }]) => failed);
  const failed = failures.reduce((sum, [, tool]) => sum + tool.failed, 0);
  const other = () =>
    set({
      picking: {
        title: "Which model should do it instead?",
        current: task.models.main,
        security: true,
        onPick: (main) =>
          attempt("updateTask", { taskId: task.id, patch: { models: { ...taskNow(task.id).models, main } } }),
      },
    });
  return html`
    ${receipt.declined && html`
      <${Notice} tone="warn" icon="flag">
        <span ...${tip("declined")}>
          <b>${modelName(receipt.model)} declined this.</b> That happens with authorized testing too. Nothing was sent to another model.
        </span>
        ${isMain && html`
          <button type="button" class="button" onClick=${other} ...${tip("declined")}>
            Choose another model
          </button>
        `}
      </ />
    `}
    ${receipt.claims?.length > 0 &&
    html`
      <div class="row wrap">
        ${receipt.claims.map(({ label, verdict, detail }) => {
          const [tone, icon, words] = CLAIMS[verdict];
          return html`
            <span key=${label} class=${`chip ${tone}`} ...${tip(words, detail)}>
              <${Icon} name=${icon} size=${12} />
              ${label}
            </span>
          `;
        })}
      </div>
    `}
    <div class="receipt">
      ${receipt.estimated && html`<span class="chip" ...${tip("estimated")}>Estimate</span>`}
      <span ...${tip("receipt")}>
        ${receipt.requests ? `${receipt.cost == null ? "Price unknown" : money(receipt.cost)} · ${count(receipt.input + receipt.output)} tokens${receipt.cached && receipt.input ? `, ${Math.round((receipt.cached / receipt.input) * 100)}% cached` : ""} · ` : ""}
        ${duration(receipt.ms)}
      </span>
      ${failed > 0 && html`
        <span
          ...${tip("failedCalls", failures.map(([id, tool]) => `\n${TOOLS[id]?.[0] ?? toolOf(id)?.name ?? id} (${tool.failed}): ${tool.why}`).join(""))}
        >· ${failed} failed tool ${failed === 1 ? "call" : "calls"}</span>
      `}
      <span class="row push">
        ${answer && html`
          <button
            type="button"
            class="quiet"
            onClick=${() => navigator.clipboard.writeText(answer).then(() => toast("Copied."), () => toast("The clipboard is unavailable. Select the text to copy it.", "warn"))}
            ...${tip("copyAnswer")}
          ><${Icon} name="copy" size=${13}/>Copy</button>
        `}
        ${last && html`
          <button
            type="button"
            class="quiet"
            onClick=${() => set({ picking: { title: "Who should give a second opinion?", onPick: (slug) => attempt("secondOpinion", { taskId: task.id, model: slug }) } })}
            ...${tip("opinion")}
          >Second opinion</button>
        `}
        ${rated === undefined
          ? html`
            <button type="button" class="quiet" onClick=${() => rate(true)} ...${tip("good")}>Good</button>
            <button type="button" class="quiet" onClick=${() => rate(false)} ...${tip("bad")}>Bad</button>
          `
          : html`<span class="small">Rated ${rated ? "good" : "bad"}</span>`}
      </span>
    </div>
  `;
}
