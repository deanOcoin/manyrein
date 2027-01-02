// The input for requests, with all the options that control how they run.
import { fillRoles, readyModels, suggestModel, suggestions } from "./choices.mjs";
import { matching, profile } from "./workflow-library.mjs";
import { visible } from "./command.mjs";
import { assignModel, usesModel } from "./flow-compose.mjs";
import { OWN, inWords } from "./flow-presets.mjs";
import { ACCESS } from "./levels.mjs";
import { keys } from "./native.mjs";
import { Planet, ReasoningMenu, StepReasoningMenu } from "./reasoning.mjs";
import { api, attempt, changed, openTask, saveFlows, set, state, toast, useDraft } from "./store.mjs";
import { ToolsMenu } from "./tools.mjs";
import { hostName, modelName, modelOf } from "./transcript.mjs";
import {
  Icon,
  Menu,
  TextField,
  count,
  customTip,
  html,
  money,
  quietTip,
  tip,
  useLayoutEffect,
  useRef,
  useState,
} from "./ui.mjs";
import { flowOf, modeOf, problemsIn } from "./work.mjs";

const CAPS = [null, 0.25, 1, 5, 20];
const NONE = [];
const submitting = new Set();
const LAST = "last-choices";

let unsent; // options of a new task that was not started yet
export const keepOptions = (options) => (unsent = options);

/** The version that was chosen may have been deleted since. */
export const withMode = (options) => (modeOf(options.mode) ? options : { ...options, mode: "solo" });

/** Options for a new task: the ones that are set already, or else the ones used last. */
export function startOptions() {
  if (unsent) return withMode(unsent);
  let last;
  try {
    last = JSON.parse(localStorage.getItem(LAST));
  } catch { /* A corrupt preference must not block new tasks. */ }
  if (!last || typeof last !== "object" || Array.isArray(last)) last = {};
  if (!Object.hasOwn(ACCESS, last.access) || ["full", "bypass"].includes(last.access)) delete last.access;
  const ready = readyModels();
  const models = Object.fromEntries(
    Object.entries(last.models ?? {}).filter(([, slug]) => ready.some((model) => model.slug === slug)),
  );
  models.main ??= suggestModel()?.slug;
  const known = modeOf(last.mode);
  const mode = known && !known.hidden && !known.security ? last.mode : "solo"; // security modes need an engagement
  return {
    effort: "high",
    access: "edit",
    cap: null,
    private: false,
    trusted: false,
    check: "",
    cwd: state.suggestedFolder,
    ...last,
    mode,
    models,
    engagementId: undefined,
  };
}

/**
 * Stores the options for the next task. Running without the sandbox is a decision for one
 * task, so it is never remembered.
 */
export const remember = ({ mode, effort, access, cap, private: isPrivate, models, cwd }) =>
  localStorage.setItem(
    LAST,
    JSON.stringify({
      mode,
      effort,
      access: ["full", "bypass"].includes(access) ? "edit" : access,
      cap,
      private: isPrivate,
      models,
      cwd,
    }),
  );

/** What is missing before a request can start with these options, or undefined */
function missingFor(options, mode, task) {
  if (!options.models.main && !mode?.flow) return "Choose a model first.";
  const role = mode?.roles.find(({ id, optional }) => !optional && id !== "stronger" && !options.models[id]);
  if (role) return `Choose a model for "${role.name}".`;
  if (mode?.security && !options.engagementId) return `${mode.name} needs an engagement first`;
  if (mode?.needsCheck && !options.check) return "Add a check command first.";
  if (!task && !options.cwd) return "Choose a folder first.";
  const flow = flowOf(options.mode, options.models);
  if(!flow) return;
  const problem = problemsIn(flow, options).find(({ stops }) => stops);
  const step = flow.nodes.find((node) => node.id === problem?.id);
  return problem && `${step ? `"${step.name}": ` : ""}${problem.text}`;
}

/** `task` is undefined on the start screen. `runs`: the button starts work and says so. */
export function Composer({ task, work, options, change, text, setText, position, runs = !task }) {
  const [images, setImages] = useDraft(`pictures of ${task?.id ?? "a new task"}`, NONE, task?.id);
  const draftId = task?.id ?? "new";
  const busy = submitting.has(draftId);
  const [isEmpty, setEmpty] = useState(false); // somebody pressed Run without a request
  const input = useRef();
  const mode = modeOf(options.mode);
  const running = task && task.status !== "idle";
  const blocked = missingFor(options, mode, task);

  // Before the page is shown: later it could take the cursor from someone who has clicked elsewhere.
  useLayoutEffect(() => {
    const field = input.current;
    field.focus({ preventScroll: true });
    if (!position) return;
    const saved = position.current;
    if (saved?.value === field.value) {
      field.setSelectionRange(saved.start, saved.end, saved.direction);
      field.scrollTop = saved.scroll;
    }
    return () => {
      position.current = {
        value: field.value,
        start: field.selectionStart,
        end: field.selectionEnd,
        direction: field.selectionDirection,
        scroll: field.scrollTop,
      };
    };
  }, [task?.id, position]);
  useLayoutEffect(() => {
    const el=input.current;
    const top=el.scrollTop;
    const end=el.selectionEnd===el.value.length;
    // Chromium grows this field natively, including on resize and font changes.
    if (!CSS.supports("field-sizing", "content")) {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight + 2}px`;
    }
    if (end) el.scrollTop = el.scrollHeight;
    else el.scrollTop = top;
  }, [text]);

  const addImages = (files) => {
    for (const file of files) {
      if (!file.type.startsWith("image/")) continue;
      const reader = new FileReader();
      reader.onload = () => setImages((list) => [...list, reader.result]);
      reader.readAsDataURL(file);
    }
  };
  const send = async () => {
    const optionalText = mode?.security; // the instructions come from the engagement or the finding
    if (submitting.has(draftId)) return;
    if (!text.trim() && !images.length && !optionalText) return (setEmpty(true), input.current.focus());
    if (blocked && !running) return toast(blocked, "warn");
    submitting.add(draftId);
    changed();
    setText(""); // sending can take seconds, and the user may keep typing
    setImages(NONE);
    try {
      if (mode?.own && !(await saveFlows())) throw new Error("The graph could not be saved, so nothing was started.");
      if (task) await api("send", { taskId: task.id, text, images, options: running ? undefined : options });
      else {
        const { lent, settledFor, ...given } = options; // only of use to this page
        const created = await api("newTask", { ...given, prompt: text || mode.name, images });
        try { remember(options); } catch { /* Local storage can be disabled. */ }
        if (state.page === "task" && !state.taskId) {
          unsent = undefined;
          openTask(created.id, "main", { graph: state.view === "graph" });
        }
      }
    } catch (error) {
      setText(current => [text, current].filter(Boolean).join("\n"));
      setImages(current => [...images, ...current]);
      toast(error.message, "bad");
    } finally {
      submitting.delete(draftId);
      changed();
    }
  };
  const queue = async () => {
    if (!text.trim() && !images.length) return;
    setText("");
    setImages(NONE);
    if (await attempt("queue", { taskId: task.id, text, images })) return;
    setText(current => [text, current].filter(Boolean).join("\n"));
    setImages(current => [...images, ...current]);
  };
  const onKey = (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      running && (event.metaKey || event.ctrlKey) ? queue() : send();
    }
  };

  return html`
    ${task?.background?.length > 0 &&
    html`
      <div class="background" ...${tip("background")}>
        ${task.background.map(({ processId, command }) => html`
          <div key=${processId} class="row">
            <span class="dot running"></span>
            <span class="muted small">Still running</span>
            <code class="clip">${visible(command)}</code>
            <button
              type="button"
              class="quiet"
              data-always-works
              onClick=${() => attempt("endBackground", { taskId: task.id, processId })}
              ...${tip("background")}
            >End it</button>
          </div>
        `)}
      </div>
    `}
    ${options.access === "bypass" && !options.engagementId && html`
      <p class="bypass" ...${tip("bypass")}>
        <${Icon} name="bolt" size=${14} />
        Bypass is on: this model can change anything on this computer without asking.
      </p>
    `}
    <div
      class="composer"
      onDragOver=${(event) => event.preventDefault()}
      onDrop=${(event) => {
        const files = [...event.dataTransfer.files];
        if (files.some(file => /\.manyrein$/i.test(file.name))) return;
        event.preventDefault();
        addImages(files);
      }}
    >
      ${task?.queue?.length > 0 &&
      html`
        <ol class="queue" ...${tip("queued")}>
          ${task.queue.map(
            (
              message,
            ) => html`
              <li key=${message.id} class="row">
                <${Icon} name="steps" size=${13} />
                <span class="clip">${message.text || "Picture"}</span>
                ${!running && html`
                  <button
                    type="button"
                    class="quiet"
                    onClick=${() => attempt("sendWaiting", { taskId: task.id, id: message.id })}
                    ...${tip("queued")}
                  >Send now</button>
                `}
                <button
                  type="button"
                  class="quiet"
                  onClick=${() => attempt("unqueue", { taskId: task.id, id: message.id })}
                  ...${tip("unqueue")}
                >Remove</button>
              </li>
            `,
          )}
        </ol>
      `}
      ${images.length > 0 &&
      html`
        <div class="attachments">
          ${images.map((url, n) => html`
            <button
              type="button"
              key=${n}
              aria-label="Remove picture"
              onClick=${() => setImages(images.filter((_, i) => i !== n))}
              ...${tip("removePicture")}
            ><img src=${url} alt="" /></button>
          `)}
        </div>
      `}
      <textarea
        ref=${input}
        rows="1"
        ...${quietTip(running ? "steer" : "request")}
        aria-label="Your request"
        placeholder=${running ? "Steer the running task…" : task ? "Ask for the next thing…" : "What should be done?"}
        value=${text}
        onInput=${(event) => (setText(event.target.value), setEmpty(false))}
        onKeyDown=${onKey}
        onPaste=${(event) => event.clipboardData.files.length && (event.preventDefault(), addImages(event.clipboardData.files))}
      ></textarea>
      ${!task && mode?.example && !text.trim() && html`
        <button type="button" class="example-prompt" ...${customTip("Use example", mode.example, "You can edit the request before running it.")}
          onClick=${()=>{
            setEmpty(false);
            setText(mode.example);
            input.current.focus();
          }}>
          <${Icon} name="edit" size=${14} />
          <span>Use example</span><span class="clip">${mode.example}</span>
        </button>
      `}
      ${(mode?.needsCheck || mode?.takesCheck) &&
      html`
        <label class="row task-check" ...${tip("check")}>
          <span class="small muted">Done when this passes</span>
          <${TextField}
            class="mono"
            placeholder=${mode.needsCheck ? "npm test" : "npm test (optional)"}
            value=${options.check}
            onSave=${(check) => change({ check })}
          />
        </label>
      `}
      ${mode?.id === "race" && options.check && html`
        <label class="check" style=${{ padding: "0 14px 6px" }} ...${tip("firstWins")}>
          <input
            type="checkbox"
            checked=${options.firstWins}
            onChange=${(event) => change({ firstWins: event.target.checked })}
          />
          <span class="small muted">Stop the others as soon as one passes</span>
        </label>
      `}
      <div class="composer-tools">
        ${running ? html`<span class="steering clip" role="status"><span class="dot running"></span>${mode?.name ?? "Running"}</span>` : html`
        ${task && html`<${ModeMenu} task=${task} options=${options} change=${change} />`}
        <${ModelsMenu} work=${work} mode=${mode} options=${options} change=${change} />
        <${ToolsMenu} task=${task} options=${options} change=${change} roles=${mode?.roles ?? []} />
        <${EffortMenu} work=${work} options=${options} change=${change} />
        `}
        <${AccessMenu} options=${options} change=${change} />
        <${CapMenu} options=${options} change=${change} spent=${task?.spent} />
        <span class="push row">
          <label class="icon-button" ...${tip("attach")}>
            <${Icon} name="image" />
            <input
              type="file"
              class="sr"
              accept="image/*"
              multiple
              aria-label="Add an image"
              onChange=${(event) => (addImages(event.target.files), (event.target.value = ""))}
            />
          </label>
          ${running && html`
            <button
              type="button"
              class="menu-button"
              disabled=${!text.trim() && !images.length}
              onClick=${queue}
              ...${tip("queue")}
            >Do this next</button>
          `}
          ${running && html`
            <button
              type="button"
              class="send stop"
              data-always-works
              aria-label="Stop"
              onClick=${() => attempt("stop", { taskId: task.id })}
              ...${tip("stop")}
            ><${Icon} name="stop" /></button>
          `}
          ${runs && !running ? html`
            <button type="button" class="send runs" disabled=${busy} onClick=${send} ...${tip("run")}>
              <${Icon} name="play" />
              Run
            </button>
          ` : html`
            <button
              type="button"
              class="send"
              aria-label="Send"
              disabled=${busy}
              onClick=${send}
              ...${tip(running ? "steer" : "send")}
            ><${Icon} name="send" /></button>
          `}
        </span>
      </div>
    </div>
    <${Hint}
      task=${task}
      options=${options}
      blocked=${running ? undefined : isEmpty && !text.trim() && !images.length ? "Say what should be done, then press Run." : blocked}
      runs=${runs && !running}
      change=${change}
    />
  `;
}

/** -> [lower quartile, upper quartile] of what similar requests cost, or undefined if there are too few */
function usualCost({ mode, models }) {
  const costs = state.runs
    .filter((run) => run.mode === mode && run.main === models.main && run.cost > 0)
    .map((run) => run.cost)
    .sort((a, b) => a - b);
  return costs.length >= 5
    ? [costs[Math.floor(costs.length / 4)], costs[Math.floor((costs.length * 3) / 4)]]
    : undefined;
}

function Hint({ task, options, blocked, runs, change }) {
  const model = modelOf(options.models.main);
  const main = task && state.views[task.id]?.lanes?.main;
  const context = main?.context;
  const tokens = context ? Object.values(context.parts).reduce((a, b) => a + b, 0) : 1600;
  const last = main?.turns.findLast((turn) => turn.receipt)?.receipt.model;
  const isNew = !context || (last && last !== options.models.main && options.mode !== "mix"); // nothing is cached yet at this model's host
  const price = model?.price;
  const step = price && (tokens * (isNew ? price.in : (price.cached ?? price.in)) + 800 * price.out) / 1e6;
  const usual = !task && usualCost(options);
  const roles = modeOf(options.mode)?.roles ?? [];
  const unpriced =
    options.cap != null &&
    roles
      .map((role) => modelOf(options.models[role.id]))
      .find((entry) => entry && !entry.price && !entry.plan);
  const estimate = () => {
    if (price.in === 0 && price.out === 0)
      return html`<span ...${tip("nextStep")}>This model is free to use</span>`;
    if (usual)
      return html`<span ...${tip("usualCost")}>Usually ${money(usual[0])} to ${money(usual[1])}</span>`;
    if (context && isNew)
      return html`
        <span ...${tip("switchCost")}>
          Switching sends all ${count(tokens)} tokens again, about ${money(step)}
        </span>
      `;
    return html`<span ...${tip("nextStep")}>About ${money(step)} for the next step</span>`;
  };
  const isUnbound = !task && modeOf(options.mode)?.security && !options.engagementId;
  const practice = async () => {
    const started = await attempt("practice", {});
    if (started) change({ engagementId: started.engagementId, lent: true });
  };
  return html`
    <p class="composer-hint">
      ${task && task.status!=="idle" ? html`<span ...${tip("queue")}>Enter to steer · ${keys("Mod+Enter")} to queue</span>` : blocked ? html`
        <span style=${{ color: "var(--warn)" }}>${blocked}</span>
        ${isUnbound && html`
          <span>
            <button
              type="button"
              class="link"
              onClick=${() => set({ page: "security" })}
              ...${tip("engagement")}
            >Create one</button> or <button type="button" class="link" onClick=${practice} ...${tip("practice")}>use the practice target</button>
          </span>
        `}
      ` : unpriced ? html`
        <span style=${{ color: "var(--warn)" }} ...${tip("cap")}>
          ${unpriced.name} has no listed price, so a cap cannot work. Remove the cap or choose another model.
        </span>
      ` : price ? estimate() : model?.plan ? html`<span ...${tip("chatgpt")}>Uses your ChatGPT plan</span>` : null}
      ${(options.private || state.engagements.find((entry) => entry.id === options.engagementId)?.private) && html`
        <span class="row" style=${{ gap: "4px" }} ...${tip("private")}>
          <${Icon} name="lock" size=${12} />
          Private routing
        </span>
      `}
      <span class="push">${task && task.status!=="idle" ? "" : runs ? "Enter to run, " : "Enter to send, "}Shift+Enter for a new line</span>
    </p>
  `;
}

// ------------------------------------------------------------------ menus

const Option = ({ on, icon, name, text, note, onClick, disabled, words }) => html`
  <button
    type="button"
    class="option"
    role="menuitemradio"
    aria-checked=${on}
    disabled=${disabled}
    onClick=${onClick}
    ...${words}
  >
    ${on ? html`<${Icon} name="check" />` : icon ? html`<${Icon} name=${icon} />` : html`<span></span>`}
    <b>${name}</b>
    <span class="muted small">${note}</span>
    <small>${text}</small>
  </button>
`;

const ORDER = ["Just do it", "Spend less", "Find out", "Be sure", "Get more ideas", "Build", OWN, "Coding workflows", "Research workflows", "Defense", "Security"];

/** The ways of working by group: [["Spend less", [mode, …]], …]. Verifying needs a finding to verify. */
export function groupsFor({ findingId }) {
  const shown = state.modes.filter((mode) => !mode.hidden && (mode.id !== "verify" || findingId));
  return [...Map.groupBy(shown, mode => mode.example && mode.group !== "Defense"
    ? (mode.group === "Build" ? "Coding workflows" : "Research workflows")
    : mode.group)].sort(
    ([a], [b]) => ORDER.indexOf(a) - ORDER.indexOf(b),
  );
}

/**
 * Chooses a way of working, with models for its roles. One that needs an engagement brings the
 * latest one along, and `lent` remembers that: it goes away again with the next choice, or
 * ordinary work would be locked to that scope.
 */
export function chooseMode(id, options, change) {
  const { security } = modeOf(id);
  const [engagement] = security && !options.engagementId ? state.engagements : [];
  change({
    mode: id,
    models: fillRoles(id, options.models),
    ...(engagement && { engagementId: engagement.id, lent: true }),
    ...(!security && options.lent && { engagementId: undefined, lent: undefined }),
    ...(options.findingId && !["fix", "verify"].includes(id) && { findingId: undefined }),
  });
}

/** What a way of working is about, for resting the pointer on it. */
export function modeTip(mode, options) {
  const flow = flowOf(mode.id, options.models);
  const facts = [
    mode.example && profile(mode).labels.join(" · "),
    mode.cost && `Costs ${mode.cost}.`,
    flow && flow.nodes.length > 2 && inWords(flow),
    mode.needsCheck && "Needs a check command.",
    mode.security && !options.engagementId && "Needs an engagement.",
  ];
  return customTip(mode.name, mode.tip, facts.filter(Boolean).join("\n"));
}

function ModeChoices({task, options, change, close}) {
  const [query, search] = useState("");
  const main = task?.lanes.find(lane => lane.key === "main");
  const reasonFor = ({ id, security }) =>
    id === "lead" && main && !main.hasHelper
      ? "new tasks only"
      : security && task && !task.engagementId
        ? "needs an engagement"
        : undefined;
  const select = id => { chooseMode(id, options, change); close(); };
  const match = matching(query);
  const groups = groupsFor(options).map(([group,modes])=>[group,modes.filter(match)]).filter(([,modes])=>modes.length);
  const onKey = event => {
    if (event.isComposing) return;
    const panel = event.currentTarget.closest(".menu");
    if (event.key === "Escape" && query) {
      event.preventDefault();
      event.stopPropagation();
      search("");
    } else if (["ArrowDown","ArrowUp","Enter"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      const items = panel.querySelectorAll(".option:enabled");
      const next = items[event.key === "ArrowUp" ? items.length-1 : 0];
      if (event.key === "Enter") next?.click();
      else next?.focus();
    }
  };
  return html`
    <label class="workflow-search row">
      <${Icon} name="search" size=${15} />
      <input type="search" aria-label="Filter workflows" data-menu-search placeholder="Find a workflow or step"
        value=${query} onInput=${event=>{
          event.currentTarget.closest(".menu").scrollTop = 0;
          search(event.currentTarget.value);
        }} onKeyDown=${onKey} />
    </label>
    ${groups.map(([group,modes])=>html`
      <div key=${group} role="group" aria-label=${group}>
        <div class="nav-heading">${group}</div>
        ${modes.map(entry=>html`
          <${Option} key=${entry.id} on=${entry.id===options.mode} disabled=${Boolean(reasonFor(entry))}
            name=${entry.name} text=${entry.tagline} words=${modeTip(entry,options)}
            note=${reasonFor(entry)} onClick=${()=>select(entry.id)} />
        `)}
      </div>
    `)}
    ${!groups.length && html`<p class="empty" role="status">No matching workflows</p>`}
  `;
}

/** The menu with all ways of working. In a task, some of them are not possible any more. */
export function ModeMenu({ task, options, change }) {
  const mode = modeOf(options.mode);
  return html`
    <${Menu} panelRole="menu" panelClass="mode-picker" width=${372}
      label=${html`<${Icon} name="steps" /><span class="clip">${mode?.name}</span>`} ...${tip("mode")}>
      ${close=>html`<${ModeChoices} task=${task} options=${options} change=${change} close=${close} />`}
    <//>
  `;
}

function ModelsMenu({ work, mode, options, change }) {
  const roles = mode?.roles ?? [];
  const chosen = roles.filter((role) => options.models[role.id]).length;
  const needed = roles.filter((role) => !role.optional && role.id !== "stronger").length;
  const pick = (role) =>
    set({
      picking: {
        title: `${role.name}: choose a model`,
        current: options.models[role.id],
        optional: role.optional || role.id === "stronger",
        onPick: (slug) => change({ models: { ...options.models, [role.id]: slug } }),
      },
    });
  if(work?.isOwn) {
    const nodes=work.flow.nodes.filter(usesModel);
    const main=options.models.main;
    const slugs=new Set(nodes.map(node=>node.model??main).filter(Boolean));
    const label=slug=>slug ? modelName(slug)+" · "+hostName(slug.split("/")[0]) : "Choose a model";
    const assign=node=>set({picking:{
      title:node.name, current:node.model??main, optional:Boolean(node.model),
      onPick:slug=>work.edit(before=>assignModel(before,new Set([node.id]),slug)),
    }});
    if(nodes.length) return html`
      <${Menu} width=${380} label=${html`<${Icon} name="layers" /><span class="clip">${slugs.size===1 ? modelName([...slugs][0]) : slugs.size+" models"}</span>`} ...${tip("models")}>
        ${close=>html`
          ${nodes.map(node=>html`
            <button class="option" type="button" key=${node.id} onClick=${()=>{close();assign(node);}}>
              <${Icon} name="layers" size=${14}/><b>${node.name}</b>
              <span class="small muted">${label(node.model??main)}</span>
            </button>
          `)}
          ${roles[0] && html`<button type="button" class="option" onClick=${()=>{close();pick(roles[0]);}}>
            <${Icon} name="gear" size=${14}/><b>Default</b><span class="small muted">${label(main)}</span>
          </button>`}
        `}
      </${Menu}>
    `;
  }
  if (roles.length === 1) {
    return html`
      <button type="button" class="menu-button" onClick=${() => pick(roles[0])} ...${tip("models")}>
        <${Planet} slug=${options.models.main} size=${21} effort="low" />
        <span class="clip">${options.models.main ? modelName(options.models.main) : "Choose a model"}</span>
        <${Icon} name="down" size=${13} />
      </button>
    `;
  }
  return html`
    <${Menu}
      width=${380}
      label=${html`
        <${Icon} name="layers" />
        ${chosen < needed ? `${chosen} of ${needed} models` : `${chosen} models`}
      `}
      ...${tip("models")}
    >
      ${(close) => html`
        <div class="row wrap" style=${{ padding: "6px 9px" }}>
          ${suggestions().map(({ id, name, about, model }) => html`
            <button
              type="button"
              key=${id}
              class="chip pick"
              onClick=${() => change({ models: fillRoles(options.mode, { ...options.models, main: model.slug }, { fresh: true }) })}
              ...${customTip(name, `${about} Sets every role around ${model.name}.`)}
            >${name}</button>
          `)}
        </div>
        ${roles.map(
          (role) => html`
            <button type="button" key=${role.id} class="option" onClick=${() => (close(), pick(role))}>
              <span></span>
              <b>${role.name}</b>
              <span class="muted small">
                ${options.models[role.id] ? `${modelName(options.models[role.id])} · ${hostName(modelOf(options.models[role.id])?.host)}` : role.optional ? "Optional" : "Choose…"}
              </span>
              <small>${role.tip}</small>
            </button>
          `,
        )}
      `}
    </ />
  `;
}

// A saved graph can assign every step to a different model. Use a step that
// actually inherits the task setting for previews and capability hints.
export function reasoningOf(work, options) {
  const main = options.models.main;
  const steps = work?.isOwn ? work.flow.nodes.filter(step => usesModel(step) || step.kind === "race") : [];
  const inherited = steps.filter(step => !step.effort);
  // A race inherits the task preference even when all other steps have an override.
  const slugFor = step => step?.model ?? step?.models?.find(Boolean) ?? main;
  const sample = inherited.find(step => modelOf(slugFor(step))?.efforts?.length) ?? inherited[0] ?? steps[0];
  return {
    slug: slugFor(sample),
    effort: sample?.effort ?? options.effort,
    fixed: steps.length > 0 && !inherited.length,
    overrides: steps.length - inherited.length,
    steps,
  };
}

export function EffortMenu({work, options, change, banner = false}) {
  const {slug, effort, fixed, overrides, steps} = reasoningOf(work, options);
  if (!slug) return banner ? html`
    <button type="button" class="sky-choice" onClick=${()=>set({page:"models"})}>
      <span class="sky-label">Choose a model <${Icon} name="right" size=${12}/></span>
    </button>` : null;
  if (fixed) return html`<${StepReasoningMenu} slug=${slug} effort=${effort} main=${options.models.main}
    steps=${steps} banner=${banner} inheritedEffort=${options.effort} onPick=${(step, level) => {
      if (step.effort === level) return;
      work.edit(flow => ({...flow, nodes: flow.nodes.map(node =>
        node.id === step.id ? {...node, effort: level} : node)}));
    }}/>`;
  return html`<${ReasoningMenu} slug=${slug} value=${effort} overrides=${overrides}
    banner=${banner} onPick=${effort=>change({effort})}/>`;
}

const BYPASS =
  "Turn on Bypass for this task?\n\nThe model can then run any command, change any of your files and use your programs without asking. A mistake, or a page that tricks it, can do real damage. Passwords and keys in protected folders are no longer walled off either.\n\nStop ends it at any time, and the Activity page lists everything it did.";

function AccessMenu({ options, change }) {
  if (options.engagementId) {
    const engagement = state.engagements.find((entry) => entry.id === options.engagementId);
    return html`
      <button type="button" class="menu-button" onClick=${() => set({ page: "security" })} ...${tip("scope")}>
        <${Icon} name="target" />
        <span class="clip" style=${{ maxWidth: "110px" }}>${engagement?.name}</span>
      </button>
    `;
  }
  const current = ACCESS[options.access];
  return html`
    <${Menu}
      width=${380}
      panelRole="menu" class=${options.access === "bypass" ? "alarm" : ""}
      label=${html`<${Icon} name=${current.icon} />${current.name}`}
      ...${tip("access")}
    >
      ${(close) => html`
        ${Object.entries(ACCESS).map(([id, entry]) => html`
          <${Option}
            key=${id}
            on=${id === options.access}
            icon=${entry.icon}
            name=${entry.name}
            text=${entry.text}
            onClick=${() => (close(), (id !== "bypass" || options.access === "bypass" || confirm(BYPASS)) && change({ access: id }))}
          />
        `)}
        <hr style=${{ margin: "6px 0" }} />
        <${Option}
          on=${options.private}
          icon="lock"
          name="Private routing"
          text="Only hosts that promise to keep nothing, enforced by the host."
          note=${options.private ? "On" : "Off"}
          onClick=${() => change({ private: !options.private })}
        />
      `}
    </ />
  `;
}

function CapMenu({ options, change, spent }) {
  const [own, setOwn] = useState("");
  const label = options.cap == null ? "No cap" : `Cap ${money(options.cap)}`;
  return html`
    <${Menu}
      width=${260}
      label=${html`<${Icon} name="coin" />${label}`}
      ...${tip("cap", spent ? `Spent so far: ${money(spent)}.` : "")}
    >
      ${(close) => html`
        ${CAPS.map((cap) => html`
          <${Option}
            key=${cap}
            on=${cap === options.cap}
            name=${cap == null ? "No cap" : money(cap)}
            text=${cap == null ? "Runs until the work is done." : "Stops before going over."}
            onClick=${() => (change({ cap }), close())}
          />
        `)}
        <form
          class="row"
          style=${{ padding: "8px" }}
          onSubmit=${(event) => (event.preventDefault(), Number(own) > 0 && (change({ cap: Number(own) }), close()))}
        >
          <input
            type="number"
            min="0.01"
            step="0.01"
            placeholder="Other amount in $"
            aria-label="Other amount in dollars"
            value=${own}
            onInput=${(event) => setOwn(event.target.value)}
          />
          <button class="button">Set</button>
        </form>
      `}
    </ />
  `;
}
