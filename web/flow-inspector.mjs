// The side panel of the graph: what the whole flow is about, or the settings of one step.
import { Arguments } from "./forms.mjs";
import {
  KINDS,
  LIMITS,
  OVER,
  PICKS,
  TALK,
  VARIABLES,
  after,
  answersOf,
  filesFor,
  filesOf,
  from as waysFrom,
  outsOf,
  talkOf,
} from "./flow-rules.mjs";
import { nameOf, StepIcon } from "./flow-view.mjs";
import { Planet, PlanetInfo, ReasoningMenu } from "./reasoning.mjs";
import { toolOf } from "./results.mjs";
import { hostName, modelName, modelOf, StepRows } from "./transcript.mjs";
import { set, state, toast } from "./store.mjs";
import {
  Icon,
  IconButton,
  TextField,
  customTip,
  duration,
  html,
  money,
  tip,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "./ui.mjs";

const isStep = (node) => !["start", "note"].includes(node.kind);

/** Nothing is chosen: what this way of working is, and what is wrong with it. */
export function Overview({ work, outline, origin, problems, show, edit, takePlain, remove, run, toChat }) {
  const { flow, mode, isOwn } = work;
  const steps = flow.nodes.filter(isStep).length;
  const count = `${steps} ${steps === 1 ? "step" : "steps"}`;
  return html`
    ${run && html`<${LastRun} run=${run} toChat=${toChat} />`}
    ${isOwn ? html`
      <label class="field" ...${tip("flowName")}>
        <span>Name</span>
        <${TextField}
          maxlength="60"
          value=${flow.name}
          onSave=${(name) => (name ? edit((before) => ({ ...before, name })) : false)}
        />
      </label>
      <label class="field" ...${tip("flowAbout")}>
        <span>What is it good for?</span>
        <textarea
          rows="2"
          placeholder="Optional description"
          maxLength="300"
          value=${flow.about}
          onInput=${(event) => edit((before) => ({ ...before, about: event.target.value }), "about")}
        ></textarea>
      </label>
      ${flow.base && html`<${Origin} origin=${origin} show=${show} takePlain=${takePlain} />`}
    ` : html`
      <div class="stack flow-summary">
        <h2>${mode?.name}</h2>
        <p>${mode?.tip}</p>
        ${mode?.example && html`<details class="flow-example">
          <summary>Example request</summary>
          <p>${mode.example}</p>
        </details>`}
        <p class="muted small">${count}${mode?.cost ? ` · costs ${mode.cost}` : ""}</p>
      </div>
      <p class="muted small">Edits save as a separate workflow.</p>
    `}
    ${problems.length > 0 && html`
      <section class="stack" style=${{ gap: "6px" }}>
        <h3 ...${tip("flowProblems")}>Worth a look</h3>
        ${problems.map((problem) => html`
          <button
            type="button"
            key=${problem.text}
            class=${`problem ${problem.stops ? "bad" : ""}`}
            disabled=${!problem.id}
            onClick=${() => show(problem.id)}
          >
            <${Icon} name="alert" size=${14} />
            <span>
              ${problem.id && html`<b>${flow.nodes.find((node) => node.id === problem.id)?.name}. </b>`}
              ${problem.text}
            </span>
          </button>
        `)}
      </section>
    `}
    ${!problems.some(problem=>problem.stops) && html`<div class="validation"><${Icon} name="check" />Connections checked</div>`}
    ${outline}
    <details class="step hints">
      <summary><${Icon} name="help" />Canvas shortcuts</summary>
      <ul>
        <li>Pull a line from the dot below a step to the next one. Let go in the open, or just click the dot, to add a step.</li>
        <li>Press <kbd>N</kbd> to append a step, or double-click the background to place it yourself.</li>
        <li>Click a model’s planet or focus its step and press <kbd>R</kbd> to choose reasoning.</li>
        <li>Hold <kbd>Shift</kbd> and drag to choose several steps.</li>
        <li>A line that leads back makes a loop. Click it to set how often.</li>
      </ul>
    </details>
    ${isOwn && html`
      <button type="button" class="button danger" style=${{ justifySelf: "start" }} onClick=${remove} ...${tip("removeFlow")}>
        <${Icon} name="trash" />
        Delete this version
      </button>
    `}
  `;
}

const ENDINGS = {
  done: ["The work is done", "Read the answer"],
  failed: ["Something went wrong", "See what happened"],
  stopped: ["You stopped it", "See what was done"],
  choosing: ["Your turn: pick the winner", "Compare the results"],
  planning: ["Your turn: check the plan", "Read the plan"],
};

/** How the last run of this graph ended, with the way to its answer. */
function LastRun({ run, toChat }) {
  const [text, button] = ENDINGS[run.status] ?? ENDINGS.done;
  const sum = (key) => (run.steps ?? []).reduce((total, step) => total + (step[key] ?? 0), 0);
  return html`
    <section class="card last-run">
      <b>${text}</b>
      <p class="muted small">
        ${(run.steps ?? []).length} ${run.steps?.length === 1 ? "step" : "steps"}, ${duration(sum("ms"))} of work${sum("cost") ? `, ${money(sum("cost"))}` : ""}
      </p>
      <div class="row wrap">
        <button type="button" class="button" onClick=${toChat} ...${tip("viewTalk")}>${button}</button>
        <button type="button" class="quiet" onClick=${()=>set({graphRun:run.runId})} ...${tip("viewTaskGraph")}>View run</button>
      </div>
    </section>
  `;
}

/** Which preset a graph comes closest to, and what is different. */
export function Origin({ origin, show, takePlain }) {
  if (!origin)
    return html`<p class="muted small">Your own graph. None of the presets comes close to it.</p>`;
  const { mode, changes } = origin;
  return html`
    <section class="stack origin" style=${{ gap: "6px" }}>
      <h3 ...${tip("flowOrigin")}>
        ${mode.name}, ${changes.length ? `with ${changes.length} ${changes.length === 1 ? "change" : "changes"}` : "arranged your way"}
      </h3>
      ${changes.length > 0 && html`
        <ul>
          ${changes.slice(0, 8).map(({ id, text }) => html`
            <li key=${text}>
              ${id && show ? html`<button type="button" class="quiet" onClick=${() => show(id)}>${text}</button>` : html`<span>${text}</span>`}
            </li>
          `)}
          ${changes.length > 8 && html`<li><span class="muted">And ${changes.length - 8} more.</span></li>`}
        </ul>
      `}
      <button type="button" class="button" style=${{ justifySelf: "start" }} onClick=${() => takePlain(mode.id)} ...${tip("takePlain")}>
        <${Icon} name="back" size=${15} />
        Use ${mode.name} as it is
      </button>
    </section>
  `;
}

/** Read the exact turn for this step, even if several steps used the main lane. */
function detailFor(step) {
  if (!step) return;
  const lane = state.views[state.taskId]?.lanes?.[step?.lane];
  const turn = lane?.turns.findLast(turn => !turn.kind && (step.turnId
    ? turn.id===step.turnId
    : turn.at>=step.at && (step.status==="running" || turn.at<=step.at+step.ms)));
  if (!turn) return step?.output || step?.note;
  const item = turn.items.findLast(item=>["agentMessage","commandExecution","fileChange","dynamicToolCall","mcpToolCall"].includes(item.type));
  const continuation=turn.items.findLast(item=>item.method==="app/continuing");
  if (!item && continuation && turn.status==="running") return "Continuing with part "+(continuation.count+1)+"…";
  if (item?.type==="commandExecution") return [item.command,item.aggregatedOutput].filter(Boolean).join("\n");
  if (item?.type==="fileChange") return item.changes?.map(change=>change.path).join("\n");
  return item?.text || item?.tool || turn.notice?.message || step.note;
}

/** Keep the latest lines visible unless the reader scrolled back in this step. */
function OutputPreview({ sample, active }) {
  const box = useRef();
  const follow = useRef(active);
  useLayoutEffect(() => {
    const element = box.current;
    if (follow.current) element.scrollTop = element.scrollHeight;
  }, [sample]);
  return html`
    <pre class="live-text" ref=${box} tabindex="0" aria-label="Output preview"
      onScroll=${({ currentTarget: el }) => {
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 4;
      }}
    >${sample.length > 1200 ? "…" + sample.slice(-1200) : sample}</pre>
  `;
}

/** This indicator describes the current state, not a percentage. Branches and loops can still start. */
function StatusMark({ status }) {
  const icon = { done: "check", failed: "alert", stopped: "stop", running: "play" }[status] ?? "hand";
  return html`
    <span class=${"run-mark mark-" + status} aria-hidden="true">
      <${Icon} name=${icon} size=${17} />
    </span>
  `;
}

/** Keep the clock local to the monitor so a tick never rebuilds the canvas. */
export function RunSide({ run, node, toChat, show, clear, edit }) {
  const [now,tick] = useState(Date.now());
  const task = state.tasks.find(task=>task.id===state.taskId);
  const steps=run.steps??[];
  const running=run.status==="running";
  const pending=running && state.requests.some(request=>request.taskId===task?.id);
  const active=steps.filter(step=>running && step.status==="running");
  const done=steps.filter(step=>step.status==="done");
  const failed=steps.filter(step=>step.status==="failed");
  const selected=node ? steps.filter(step=>step.node===node.id) : steps;
  const [attempt,inspect]=useState();
  const pinned=node && attempt?.node===node.id && attempt?.runId===run.runId ? selected[attempt.index] : undefined;
  const focus=pinned ?? selected.findLast(step=>step.status==="running") ?? selected.at(-1);
  const inspectStep=(step)=>{
    if (!step.node) return;
    const index=steps.filter(entry=>entry.node===step.node).indexOf(step);
    inspect({node:step.node,index,runId:run.runId});
    show(step.node);
  };
  const sample=node?.kind==="start" ? run.text : detailFor(focus);
  const first=run.startedAt ?? steps[0]?.at;
  const end=running?now:run.finishedAt??Math.max(first??0,...steps.map(step=>step.at+(step.ms??0)));
  const spent=running && run.spentBefore!=null ? Math.max(0,(task?.spent??0)-run.spentBefore) : steps.reduce((sum,step)=>sum+(step.cost??0),0);
  useEffect(()=>{
    if(!running) return;
    tick(Date.now());
    const id=setInterval(()=>tick(Date.now()),1000);
    return ()=>clearInterval(id);
  },[running,run.runId]);
  const all=Object.values(state.views[state.taskId]?.runs??{}).filter(entry=>entry.flow && !entry.undone);
  const status=pending ? "Needs your input" : running ? active.length ? "Running" : steps.length ? "Finishing" : "Preparing" : (ENDINGS[run.status]?.[0] ?? "Finished");
  return html`
    <section class="monitor-head stack">
      ${all.length>1 && html`
        <select disabled=${running} aria-label="Request history" value=${run.runId} onChange=${event=>set({graphRun:event.target.value})}>
          ${all.map((entry,n)=>html`<option value=${entry.runId} key=${entry.runId}>${n+1} · ${entry.text?.slice(0,65) || entry.flow.name}</option>`)}
        </select>
      `}
      <div class="row run-title">
        <${StatusMark} status=${pending ? "waiting" : run.status} />
        <div class="run-name">
          <h2 role="status">${status}</h2>
          <div class="clip small muted">${run.flow?.name}</div>
        </div>
        ${first && html`<span class="num push muted">${duration(Math.max(0,end-first))}</span>`}
      </div>
      <div class="run-stats">
        <span><b>${done.length}</b>Done</span>
        <span><b>${active.length}</b>Active</span>
        <span><b>${failed.length}</b>Failed</span>
        <span><b>${money(spent)}</b>Cost</span>
      </div>
      ${pending && html`<p class="notice">Review the request below the graph to continue.</p>`}
      ${run.error && html`<p class="notice bad wrap-text">${run.error}</p>`}
      ${!running && html`
        <div class="row wrap last-run">
          <button class="button primary" type="button" onClick=${toChat} ...${tip("viewTalk")}>${ENDINGS[run.status]?.[1] ?? "Open chat"}</button>
          <button class="button" type="button" onClick=${edit} ...${tip("editNext")}>Edit workflow</button>
        </div>
      `}
    </section>
    ${node && html`<button class="quiet back-all" type="button" onClick=${clear} ...${tip("flowOverview")}><${Icon} name="back"/>All steps</button>`}
    ${(focus || node) && html`
      <section class="live-preview stack">
        <div class="row">
          <span class="eyebrow">${node?"Selected step":running?"Current step":"Last step"}</span>
          ${focus?.lane && html`<button class="quiet push" type="button" ...${tip("runStep")}
            onClick=${()=>focus.lane==="main"?toChat():set({laneKey:focus.lane})}>Open chat <${Icon} name="right" size=${13}/></button>`}
        </div>
        <div class="row">
          ${focus?.model && focus.model !== "mix" && html`<${PlanetInfo} slug=${focus.model} size=${28} />`}
          <div><h3>${node?.name??focus?.name}</h3>
          ${focus?.model && html`<small class="muted">${modelName(focus.model)}${focus.model!=="mix"?" · "+hostName(focus.model.split("/")[0]):""}</small>`}</div>
        </div>
        ${sample ? html`<${OutputPreview} key=${run.runId + ":" + focus?.at + ":" + focus?.node} sample=${String(sample)} active=${running && focus?.status === "running"} />` :
          html`<p class="muted small">${focus ? (focus.status==="running"?"Waiting for output…":"No text output.") : running?"This step hasn’t started.":"This step didn’t run."}</p>`}
      </section>
    `}
    <section class="timeline stack">
      <h3>${node ? "Attempts" : "Run history"}</h3>
      ${!selected.length && html`<p class="muted small">${running ? "Steps appear here as they start." : "No steps recorded."}</p>`}
      ${selected.map((step,n)=> {
        const current=step.status==="running" && running;
        const status=current && pending?"waiting":!running && step.status==="running"?"stopped":step.status;
        return html`
          <button class=${"history-step "+status} type="button" key=${n} disabled=${!step.node} aria-label=${step.name+" · "+status} aria-pressed=${step===pinned} onClick=${()=>inspectStep(step)} ...${customTip(step.name,"Show this step on the graph.",step.note)}>
            <span class="history-state">${current ? html`<span class=${"dot "+status}></span>` : html`<${Icon} name=${status==="done"?"check":status==="failed"?"alert":"stop"} size=${14}/>`}</span>
            <span class="clip"><b>${step.name}</b><small>${[step.model&&modelName(step.model),step.model && step.model!=="mix"&&hostName(step.model.split("/")[0]),step.cost>0 && money(step.cost)].filter(Boolean).join(" · ")}</small></span>
            <small class="num muted">${current?duration(Math.max(0,now-step.at)):step.ms!=null?duration(step.ms):""}</small>
          </button>
        `;
      })}
    </section>
  `;
}

export const ManyChosen = ({ count, remove, copy }) => html`
  <h2>${count} steps</h2>
  <p class="muted">Drag one to move them all. Copy and paste works between flows, too.</p>
  <div class="row">
    <button type="button" class="button" onClick=${copy} ...${tip("copyStep")}>
      <${Icon} name="copies" />
      Duplicate
    </button>
    <button type="button" class="button danger" onClick=${remove} ...${tip("removeStep")}>
      <${Icon} name="trash" />
      Remove
    </button>
  </div>
`;

const LABELS = { model: "Model", helper: "Cheaper helper", partner: "Takes turns with", judge: "Judge" };

/**
 * Picks a model for a step. In a preset, the step has a role such as "Planner", and the choice
 * is the same one as in the Models menu.
 */
function ModelField({ name, node, patch, main, roles = [] }) {
  const role = roles.find(({ id }) => id === node.roles?.[name]);
  const isMain = !node[name] && ["model", "judge"].includes(name);
  const pick = () =>
    set({
      picking: {
        title: `${node.name}: ${LABELS[name].toLowerCase()}`,
        current: node[name] ?? (isMain ? main : undefined),
        optional: role ? role.id !== "main" : true,
        onPick: (slug) => patch({ [name]: slug }),
      },
    });
  return html`
    <div class="field" ...${role ? customTip(role.name, role.tip) : tip(`flow_${name}`)}>
      <span>${LABELS[name]}${role && html`<span class="muted small"> · ${role.name}</span>`}</span>
      <button type="button" class="menu-button field" onClick=${pick}>
        ${node[name] || (isMain && main)
          ? html`<${Planet} slug=${node[name] || main} size=${26} />`
          : html`<${Icon} name="layers" />`}
        <span class="clip" style=${{ flex: 1, textAlign: "left" }}>
          ${node[name] ? nameOf(node[name]) : isMain ? (nameOf(main) ?? "The main model") : "Nobody"}
          ${(node[name] || (isMain && main)) && html`<small class="model-provider">${hostName((node[name]||main).split("/")[0])}${isMain && !role?" · default":""}</small>`}
        </span>
        <${Icon} name="down" size=${13} />
      </button>
      ${modelOf(node[name]??(isMain&&main))?.tools===false && html`<small class="muted">Text only · works from the supplied context without tools.</small>`}
    </div>
  `;
}

const Choices = ({ name, table, value, onPick, title }) => html`
  <fieldset class="choices-list" ...${tip(`flow_${name}`)}>
    <legend>${title}</legend>
    ${Object.entries(table).map(([id, [label, text]]) => html`
      <label key=${id} class="check">
        <input type="radio" name=${name} checked=${value === id} onChange=${() => onPick(id)} />
        <span>${label}<br /><span class="muted small">${text}</span></span>
      </label>
    `)}
  </fieldset>
`;

/** Text field for instructions, with buttons that insert placeholders. */
function PromptField({ node, flow, patch, label, placeholder, rows = 7 }) {
  const box = useRef();
  const [all, setAll] = useState(false);
  // Only steps that have run by then have a result. The closest ones come first, they are the
  // most likely choice.
  const earlier = flow.nodes.filter(
    (other) =>
      other.id !== node.id &&
      !["start", "note", "end"].includes(other.kind) &&
      after(flow, other.id).has(node.id),
  );
  const near = (other) => Math.hypot(other.x - node.x, other.y - node.y);
  const steps = earlier.toSorted((a, b) => near(a) - near(b)).map((other) => other.name);
  const names = [
    ...Object.keys(VARIABLES).filter((name) => name !== "item" || node.kind === "each"),
    ...(all ? steps : steps.slice(0, 6)),
  ];
  const insert = (name) => {
    const { selectionStart: from, selectionEnd: to, value } = box.current;
    const text = `{{${name}}}`;
    if (value.length + text.length - (to - from) > LIMITS.text) return toast(`Instructions are limited to ${LIMITS.text} characters.`, "warn");
    patch({ prompt: value.slice(0, from) + text + value.slice(to) });
    requestAnimationFrame(
      () => (box.current?.focus(), box.current?.setSelectionRange(from + text.length, from + text.length)),
    );
  };
  return html`
    <div class="field">
      <label class="field" ...${tip("flow_prompt")}>
        <span>${label}</span>
        <textarea
          ref=${box}
          rows=${rows}
          maxlength=${LIMITS.text}
          placeholder=${placeholder}
          value=${node.prompt ?? ""}
          onInput=${(event) => patch({ prompt: event.target.value })}
        ></textarea>
      </label>
      ${node.kind !== "note" && html`
        <div class="places">
          ${names.map((name) => html`
            <button
              type="button"
              key=${name}
              class="chip"
              onClick=${() => insert(name)}
              ...${customTip(`{{${name}}}`, VARIABLES[name] ?? `What "${name}" said.`)}
            >${name}</button>
          `)}
          ${!all && steps.length > 6 && html`
            <button type="button" class="quiet" onClick=${() => setAll(true)}>
              ${steps.length - 6} more
            </button>
          `}
        </div>
      `}
    </div>
  `;
}

const PROMPTS = {
  model: ["What should it do?", "Leave it empty to pass on the request as it is."],
  each: ["What should it do with each item?", "{{item}} stands for the item."],
  race: ["Anything to add to the request?", "The racers get the request by themselves."],
  decide: ["What it should find out", "Did the tests pass?"],
  ask: ["What do you want to be asked?", "Shall it go on like this?"],
  end: ["A line for you at the end", "Leave it empty to just finish."],
  note: ["Your note", "Why this flow is built like this…"],
};
const SWITCHES = {
  clean: [
    "Start over from a clean folder",
    "Takes back what this request has changed so far, and forgets the conversation about it.",
  ],
  lock: ["Lock the files it writes", "Later steps can read them but not change them. Good for tests."],
  optional: ["Go on if it fails", "Adds a second way out for when this step fails."],
  expectFail: [
    "It should fail",
    'A failing command is then shown as expected, for example a test that proves a bug. The way out for it is still "failed".',
  ],
  retest: ["Attack fixed findings again", "Checks confirmed findings after a fix, instead of new ones."],
};

/** Shows where a step leads, and connects it without dragging an edge. */
function Ways({ node, flow, connect, cut, addAfter }) {
  const nameOf = (id) => flow.nodes.find((other) => other.id === id)?.name;
  const goals = flow.nodes.filter((other) => !["start", "note"].includes(other.kind));
  return html`
    <div class="field" ...${tip("flow_ways")}>
      <span>Goes on with</span>
      ${outsOf(node).map((out) => {
        const edges = waysFrom(flow, node.id, out);
        return html`
          <div key=${out} class="row wrap">
            ${outsOf(node).length > 1 && html`<span class="muted small">${out}:</span>`}
            ${edges.map((edge) => html`
              <span key=${edge.to} class="chip with-cross">
                ${nameOf(edge.to)}
                <${IconButton} icon="close" tipKey="removeLine" onClick=${() => cut(edge)} />
              </span>
            `)}
            <select
              class="connect"
              aria-label=${`Connect "${out}" to`}
              value=""
              onChange=${(event) => (connect(out, event.target.value), (event.target.value = ""))}
            >
              <option value="">Connect to…</option>
              ${goals.filter((goal) => !edges.some((edge) => edge.to === goal.id)).map((goal) => html`<option key=${goal.id} value=${goal.id}>${goal.name}</option>`)}
            </select>
            <${IconButton} icon="plus" tipKey="addStep" aria-label=${"Add after "+out} onClick=${()=>addAfter(out)} />
          </div>
        `;
      })}
    </div>
  `;
}

/** `work`: the way of working, `options`: those of the task, `run`: the last run of this graph */
export function Inspector({ node, flow, patch, connect, addAfter, cut, remove, copy, problems, work, options, run }) {
  const kind = KINDS[node.kind];
  const has = (name) => kind.fields.includes(name);
  const tool = node.kind === "tool" ? toolOf(node.tool) : undefined;
  const [main, roles] = [options.models.main, work.isOwn ? [] : work.mode?.roles];
  const last = (run?.steps ?? []).filter((step) => step.node === node.id);
  const switches = Object.keys(SWITCHES).filter(
    (name) => has(name) && !(name === "clean" && talkOf(node) !== "main"),
  );
  return html`
    <div class="row inspector-title">
      <${StepIcon} node=${node} main=${main} effort=${options.effort} info=${true} />
      <div><h2>${kind.name}</h2><p class="muted small">${kind.about}</p></div>
    </div>
    ${problems.map((problem) => html`
      <p key=${problem.text} class=${`problem ${problem.stops ? "bad" : ""}`}>
        <${Icon} name="alert" size=${14} />
        <span>${problem.text}</span>
      </p>
    `)}
    ${node.kind !== "start" && node.kind !== "note" && html`
      <label class="field" ...${tip("stepName")}>
        <span>Name</span>
        <${TextField} maxlength="60" value=${node.name} onSave=${(name) => (name ? patch({ name }) : false)} />
      </label>
    `}
    ${node.kind === "start" && html`
      <p>Everything starts with what you write below. {{request}} stands for it in later steps.</p>
    `}
    ${last.length > 0 && html`
      <section class="run"><${StepRows} run=${{ ...run, steps: last }} withOutput /></section>
    `}
    ${has("tool") && html`<${ToolField} node=${node} patch=${patch} />`}
    ${tool && html`
      <${Arguments}
        key=${tool.id}
        tool=${tool}
        args=${node.args}
        places
        onChange=${(args) => patch({ args })}
      />
    `}
    ${has("model") && html`<${ModelField} name="model" node=${node} patch=${patch} main=${main} roles=${roles} />`}
    ${has("models") && html`<${RacersField} node=${node} patch=${patch} />`}
    ${has("over") && html`
      <${Choices}
        name="over"
        title="For each what?"
        table=${state.windows ? { list: OVER.list, lines: OVER.lines, files: OVER.files } : OVER}
        value=${node.over ?? "list"}
        onPick=${(over) => patch({ over })}
      />
    `}
    ${has("lines") && node.over === "lines" && html`
      <label class="field" ...${tip("flow_lines")}>
        <span>The items, one per line</span>
        <textarea
          rows="4"
          maxlength=${LIMITS.text}
          value=${node.lines ?? ""}
          onInput=${(event) => patch({ lines: event.target.value })}
        ></textarea>
      </label>
    `}
    ${has("prompt") && html`
      <${PromptField}
        node=${node}
        flow=${flow}
        patch=${patch}
        label=${PROMPTS[node.kind][0]}
        placeholder=${PROMPTS[node.kind][1]}
        rows=${["ask", "end", "decide"].includes(node.kind) ? 4 : 8}
      />
    `}
    ${has("command") && html`
      <label class="field" ...${tip("flow_command")}>
        <span>Command</span>
        <input
          class="mono"
          maxlength="2000"
          placeholder=${options.check || "The task's check command"}
          value=${node.command ?? ""}
          onInput=${(event) => patch({ command: event.target.value })}
        />
      </label>
    `}
    ${has("answers") && html`<${AnswersField} node=${node} patch=${patch} />`}
    ${has("talk") && html`
      <${Choices}
        name="talk"
        title="Conversation"
        table=${TALK}
        value=${talkOf(node)}
        onPick=${(talk) => patch({ talk })}
      />
    `}
    ${has("files") && html`
      <${Choices}
        name="files"
        title="The project's files"
        table=${filesFor(node)}
        value=${filesOf(node)}
        onPick=${(files) => patch({ files })}
      />
    `}
    ${has("pick") && html`
      <${Choices}
        name="pick"
        title="Who wins?"
        table=${PICKS}
        value=${node.pick ?? "judge"}
        onPick=${(pick) => patch({ pick })}
      />
    `}
    ${has("judge") && node.pick !== "first" && html`<${ModelField} name="judge" node=${node} patch=${patch} main=${main} roles=${roles} />`}
    ${has("together") && html`
      <label class="field" ...${tip("flow_together")}>
        <span>At the same time</span>
        <input
          class="num-field"
          type="number"
          min="1"
          max=${LIMITS.side}
          placeholder=${filesOf(node) === "change" ? 1 : 4}
          value=${node.together ?? ""}
          onInput=${(event) => patch({ together: event.target.value ? Number(event.target.value) : undefined })}
        />
      </label>
    `}
    ${has("effort") && html`
      <div class="field step-thinking">
        <span>Thinking</span>
        <${ReasoningMenu} slug=${node.model ?? main} value=${node.effort} inherit=${true} inheritedEffort=${options.effort}
          onPick=${effort => patch({ effort })} />
      </div>
    `}
    ${(has("helper") || has("partner")) && html`
      <details class="step" open=${Boolean(node.helper || node.partner)}>
        <summary ...${tip("flow_team")}><${Icon} name="swap" />Work with a second model</summary>
        <div class="step-body">
          <${ModelField} name="helper" node=${node} patch=${patch} main=${main} roles=${roles} />
          <${ModelField} name="partner" node=${node} patch=${patch} main=${main} roles=${roles} />
        </div>
      </details>
    `}
    ${switches.map((name) => html`
      <label key=${name} class="check" ...${customTip(...SWITCHES[name])}>
        <input
          type="checkbox"
          checked=${Boolean(node[name])}
          onChange=${(event) => patch({ [name]: event.target.checked || undefined })}
        />
        <span>${SWITCHES[name][0]}<br /><span class="muted small">${SWITCHES[name][1]}</span></span>
      </label>
    `)}
    ${outsOf(node).length > 0 && html`<${Ways} node=${node} flow=${flow} connect=${connect} addAfter=${addAfter} cut=${cut} />`}
    ${node.kind !== "start" && html`
      <div class="row">
        <button type="button" class="button" onClick=${copy} ...${tip("copyStep")}>
          <${Icon} name="copies" />
          Duplicate
        </button>
        <button type="button" class="button danger push" onClick=${remove} ...${tip("removeStep")}>
          <${Icon} name="trash" />
          Remove
        </button>
      </div>
    `}
  `;
}

function ToolField({ node, patch }) {
  // A default name or the name of the previous tool is replaced along with the tool. A custom
  // name stays.
  const isGiven = [KINDS.tool.name, toolOf(node.tool)?.name].includes(node.name.replace(/ \d+$/, ""));
  return html`
    <label class="field" ...${tip("flow_tool")}>
      <span>Tool</span>
      <select
        value=${node.tool ?? ""}
        onChange=${(event) => patch({ tool: event.target.value || undefined, args: undefined, ...(isGiven && { name: toolOf(event.target.value)?.name ?? node.name }) })}
      >
        <option value="">Choose…</option>
        ${state.packs.map((pack) => html`
          <optgroup key=${pack.id} label=${pack.name}>
            ${pack.tools.filter((tool) => !tool.talk).map((tool) => html`<option key=${tool.id} value=${tool.id}>${tool.name}</option>`)}
          </optgroup>
        `)}
      </select>
      ${toolOf(node.tool) && html`<span class="muted small">${toolOf(node.tool).about}</span>`}
    </label>
  `;
}

function RacersField({ node, patch }) {
  const models = node.models ?? [];
  const pick = (n) =>
    set({
      picking: {
        title: `Racer ${n + 1}`,
        current: models[n],
        onPick: (slug) => patch({ models: n < models.length ? models.with(n, slug) : [...models, slug] }),
      },
    });
  return html`
    <div class="field" ...${tip("flow_models")}>
      <span>Racers</span>
      ${models.map((slug, n) => html`
        <div key=${n} class="row">
          <button type="button" class="menu-button field" style=${{ flex: 1 }} onClick=${() => pick(n)}>
            <${Icon} name="flag" />
            <span class="clip" style=${{ flex: 1, textAlign: "left" }}>${nameOf(slug)} · ${hostName(slug.split("/")[0])}</span>
          </button>
          <${IconButton}
            icon="close"
            tipKey="removeRacer"
            onClick=${() => patch({ models: models.filter((_, i) => i !== n) })}
          />
        </div>
      `)}
      ${models.length < 5 && html`
        <button type="button" class="button" onClick=${() => pick(models.length)}>
          <${Icon} name="plus" />
          Add a racer
        </button>
      `}
    </div>
  `;
}

/**
 * Each answer has its own edge, so renaming an answer has to update the edge. That is why a
 * new text is only applied once it is complete.
 */
function AnswersField({ node, patch }) {
  const answers = answersOf(node);
  const free = () => {
    for (let n = answers.length + 1; ; n++) if (!answers.includes(`answer ${n}`)) return `answer ${n}`;
  };
  const rename = (n, text) => {
    if (text === answers[n]) return;
    if (text && !answers.includes(text))
      return patch({ answers: answers.with(n, text) }, "answers", { from: answers[n], to: text });
    toast(
      text
        ? "There is this answer already. Each needs its own words."
        : "An answer cannot be empty. Remove it with the cross.",
      "warn",
    );
    return false;
  };
  return html`
    <div class="field" ...${tip("flow_answers")}>
      <span>Answers, each with its own way out</span>
      ${answers.map((answer, n) => html`
        <div key=${answer} class="row">
          <${TextField}
            maxlength="60"
            value=${answer}
            aria-label=${`Answer ${n + 1}`}
            onSave=${(text) => rename(n, text)}
          />
          ${answers.length > 1 && html`
            <${IconButton}
              icon="close"
              tipKey="removeAnswer"
              onClick=${() => patch({ answers: answers.filter((_, i) => i !== n) }, "answers")}
            />
          `}
        </div>
      `)}
      ${answers.length < 6 && html`
        <button
          type="button"
          class="button"
          onClick=${() => patch({ answers: [...answers, free()] }, "answers")}
        ><${Icon} name="plus" />Add an answer</button>
      `}
    </div>
  `;
}
