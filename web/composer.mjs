// The input for requests, with all the options that control how they run.
import { fillRoles, readyModels, suggestModel, suggestions } from "./choices.mjs";
import { visible } from "./command.mjs";
import { openFlow } from "./flow-editor.mjs";
import { ACCESS, EFFORTS } from "./levels.mjs";
import { api, attempt, openTask, set, state, toast, useDraft } from "./store.mjs";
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
  useEffect,
  useRef,
  useState,
} from "./ui.mjs";

const CAPS = [null, 0.25, 1, 5, 20];
const NONE = [];
const LAST = "last-choices";

/** Options for a new task: the ones used last. */
export function defaultOptions() {
  const last = JSON.parse(localStorage.getItem(LAST) ?? "{}");
  const ready = readyModels();
  const models = Object.fromEntries(
    Object.entries(last.models ?? {}).filter(([, slug]) => ready.some((model) => model.slug === slug)),
  );
  models.main ??= suggestModel()?.slug;
  const mode = modesFor().some((entry) => entry.id === last.mode) ? last.mode : "solo"; // security modes need an engagement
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

/** `task` is undefined on the start screen. */
export function Composer({ task, options, change, text, setText }) {
  const [images, setImages] = useDraft(`pictures of ${task?.id ?? "a new task"}`, NONE);
  const [busy, setBusy] = useState(false);
  const input = useRef();
  const mode = state.modes.find((entry) => entry.id === options.mode);
  const running = task && task.status !== "idle";
  const fits = (role) => role.optional || options.models[role.id];
  const missing = mode?.roles.find((role) => !fits(role) && role.id !== "stronger");
  const blocked = !options.models.main
    ? "Choose a model first."
    : missing
      ? `Choose a model for "${missing.name}".`
      : mode?.needsCheck && !options.check
        ? "Add a check command first."
        : !task && !options.cwd
          ? "Choose a folder first."
          : undefined;

  useEffect(() => input.current.focus(), [task?.id]);
  useEffect(() => {
    input.current.style.height = "auto";
    input.current.style.height = `${input.current.scrollHeight + 2}px`;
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
    if (busy || (!text.trim() && !images.length && !optionalText)) return;
    if (blocked && !running) return toast(blocked, "warn");
    setBusy(true);
    setText(""); // sending can take seconds, and the user may keep typing
    setImages(NONE);
    try {
      if (task) await api("send", { taskId: task.id, text, images, options: running ? undefined : options });
      else {
        remember(options);
        const created = await api("newTask", { ...options, prompt: text || mode.name, images });
        openTask(created.id);
      }
    } catch (error) {
      setText([text, input.current?.value].filter(Boolean).join("\n"));
      setImages(images);
      toast(error.message, "bad");
    }
    setBusy(false);
  };
  const queue = async () => {
    if (!text.trim() && !images.length) return;
    setText("");
    setImages(NONE);
    if (await attempt("queue", { taskId: task.id, text, images })) return;
    setText([text, input.current?.value].filter(Boolean).join("\n"));
    setImages(images);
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
      onDrop=${(event) => (event.preventDefault(), addImages(event.dataTransfer.files))}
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
        onInput=${(event) => setText(event.target.value)}
        onKeyDown=${onKey}
        onPaste=${(event) => event.clipboardData.files.length && (event.preventDefault(), addImages(event.clipboardData.files))}
      ></textarea>
      ${(mode?.needsCheck || mode?.takesCheck) &&
      html`
        <label class="row" style=${{ padding: "0 14px 4px" }} ...${tip("check")}>
          <span class="small muted" style=${{ whiteSpace: "nowrap" }}>Done when this passes</span>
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
        <${ModeMenu} task=${task} options=${options} change=${change} />
        <${ModelsMenu} mode=${mode} options=${options} change=${change} />
        <${ToolsMenu} task=${task} options=${options} change=${change} roles=${mode?.roles ?? []} />
        <${EffortMenu} options=${options} change=${change} />
        <${AccessMenu} options=${options} change=${change} />
        <${CapMenu} options=${options} change=${change} spent=${task?.spent} />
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
        <span class="push row">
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
          <button
            type="button"
            class="send"
            aria-label="Send"
            disabled=${busy}
            onClick=${send}
            ...${tip(running ? "steer" : "send")}
          ><${Icon} name="send" /></button>
        </span>
      </div>
    </div>
    <${Hint} task=${task} options=${options} blocked=${running ? undefined : blocked} />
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

function Hint({ task, options, blocked }) {
  const model = modelOf(options.models.main);
  const main = task && state.views[task.id]?.lanes?.main;
  const context = main?.context;
  const tokens = context ? Object.values(context.parts).reduce((a, b) => a + b, 0) : 1600;
  const last = main?.turns.findLast((turn) => turn.receipt)?.receipt.model;
  const isNew = !context || (last && last !== options.models.main && options.mode !== "mix"); // nothing is cached yet at this model's host
  const price = model?.price;
  const step = price && (tokens * (isNew ? price.in : (price.cached ?? price.in)) + 800 * price.out) / 1e6;
  const usual = !task && usualCost(options);
  const roles = state.modes.find((mode) => mode.id === options.mode)?.roles ?? [];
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
  return html`
    <p class="composer-hint">
      ${blocked ? html`<span style=${{ color: "var(--warn)" }}>${blocked}</span>` : unpriced ? html`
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
      <span class="push">Enter to send, Shift+Enter for a new line</span>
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

/** Security modes only appear once an engagement sets the scope. */
export const modesFor = (engagementId) =>
  state.modes.filter((mode) => !mode.hidden && (!mode.security || engagementId));

/** The modes by group: [["Spend less", [mode, …]], …] */
export const groupsFor = (engagementId) => [...Map.groupBy(modesFor(engagementId), (mode) => mode.group)];

function ModeMenu({ task, options, change }) {
  const mode = state.modes.find((entry) => entry.id === options.mode);
  const main = task?.lanes.find((lane) => lane.key === "main");
  return html`
    <${Menu} width=${420} label=${html`<${Icon} name="steps" />${mode?.name}`} ...${tip("mode")}>
      ${(close) =>
        html`
          ${groupsFor(options.engagementId).map(
            ([group, modes]) => html`
              <div key=${group} role="group" aria-label=${group}>
                <div class="nav-heading">${group}</div>
                ${modes.map((entry) => {
                  const tooLate = entry.id === "lead" && main && !main.hasHelper; // tools are fixed once a conversation starts
                  return html`
                    <${Option}
                      key=${entry.id}
                      on=${entry.id === options.mode}
                      disabled=${tooLate}
                      name=${entry.name}
                      text=${entry.tagline}
                      words=${customTip(entry.name, entry.tip)}
                      note=${tooLate ? "new tasks only" : entry.flow ? `${entry.flow.nodes.length - 1} steps` : entry.cost}
                      onClick=${() => (change({ mode: entry.id, models: fillRoles(entry.id, options.models) }), close())}
                    />
                  `;
                })}
              </div>
            `,
          )}
          <button
            type="button"
            class="option"
            onClick=${() => (close(), openFlow(flowIdOf(options.mode)))}
            ...${tip("openAsFlow")}
          >
            <${Icon} name="graph" />
            <b>Open as a graph</b>
            <span></span>
            <small>See every step, change it, and keep it as your own.</small>
          </button>
        `}
    </ />
  `;
}

/** -> id of the flow that shows how a mode works */
const flowIdOf = (mode) =>
  mode.startsWith("flow:")
    ? mode.slice(5)
    : state.flows.some((flow) => flow.id === mode)
      ? mode
      : { sweep: "webtest", verify: "webtest", fix: "hardening" }[mode];

function ModelsMenu({ mode, options, change }) {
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
  if (roles.length === 1) {
    return html`
      <button type="button" class="menu-button" onClick=${() => pick(roles[0])} ...${tip("models")}>
        <${Icon} name="layers" />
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

const EffortMenu = ({ options, change }) => {
  const efforts = modelOf(options.models.main)?.efforts ?? [];
  if (!efforts.length) return null;
  return html`
    <${Menu}
      width=${300}
      label=${EFFORTS[options.effort] ?? "Thinking"}
      ...${tip("effort", `This model offers: ${efforts.join(", ")}.`)}
    >
      ${(close) =>
        Object.entries(EFFORTS).map(
          ([id, name]) =>
            html`
              <${Option}
                key=${id}
                on=${id === options.effort}
                name=${name}
                text=${{ low: "Fast and cheap. Good for small, clear jobs.", medium: "A bit of thinking before acting.", high: "Thinks problems through. A good default for real work.", max: "As long as it needs. Slow and dear; for the hardest problems." }[id]}
                onClick=${() => (change({ effort: id }), close())}
              />
            `,
        )}
    </ />
  `;
};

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
      class=${options.access === "bypass" ? "alarm" : ""}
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
