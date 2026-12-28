// Where requests are written, with every choice that shapes how they run.
import { visible } from "./command.mjs";
import { api, attempt, openTask, set, state, toast } from "./store.mjs";
import { ToolsMenu } from "./tools.mjs";
import { hostName, modelName, modelOf } from "./transcript.mjs";
import { Icon, Menu, TextField, count, customTip, html, money, quietTip, tip, useEffect, useRef, useState } from "./ui.mjs";

export const ACCESS = {
  look: { name: "Look only", icon: "eye", text: "Reads the folder. Cannot change anything or go online." },
  edit: { name: "Edit folder", icon: "edit", text: "Changes files in this folder only. No internet. Asks before anything wider." },
  internet: { name: "Edit and internet", icon: "globe", text: "Also reaches public websites, for example to install packages. Your own local services stay blocked." },
  full: { name: "Everything", icon: "alert", text: "No sandbox at all. You approve every single command. Only for work that cannot run any other way." },
};
export const EFFORTS = { low: "Quick", medium: "Balanced", high: "Deep", max: "Maximum" };
const CAPS = [null, 0.25, 1, 5, 20];
const LAST = "last-choices";

/** What a new task starts with: whatever was used last. */
export function defaultOptions() {
  const last = JSON.parse(localStorage.getItem(LAST) ?? "{}");
  const ready = readyModels();
  const models = Object.fromEntries(Object.entries(last.models ?? {}).filter(([, slug]) => ready.some((model) => model.slug === slug)));
  models.main ??= suggestModel()?.slug;
  const mode = modesFor().some((entry) => entry.id === last.mode) ? last.mode : "solo"; // security modes need an engagement
  return { effort: "high", access: "edit", cap: null, private: false, trusted: false, check: "", cwd: state.suggestedFolder, ...last, mode, models, engagementId: undefined };
}

const readyModels = () =>
  state.models.filter((model) => model.tools !== false && (model.plan || state.hosts.find((host) => host.id === model.host)?.usable));

/** A sensible first pick among models the user can already pay for. */
function suggestModel() {
  const ready = readyModels();
  const favorite = ready.find((model) => state.settings.favorites?.includes(model.slug));
  const liked = [/^gpt-6\.\d+-(sol|astra)$/, /kimi-k3\.\d+-pro$/, /warlock/, /pingu/, /glm-5\.\d+$/, /./];
  return favorite ?? liked.map((pattern) => ready.find((model) => pattern.test(model.id))).find(Boolean);
}

/**
 * Gives every empty role a model, so a mode works with one click. Prefers a
 * model that is not used yet, because a second model has other blind spots,
 * and never one that costs far more than the user's own choice.
 */
export function fillRoles(modeId, models) {
  const filled = { ...models };
  const main = modelOf(models.main);
  const cost = (model) => (model.price ? model.price.in * 10 + model.price.out : 0);
  const fair = readyModels().filter((model) => !main?.price || cost(model) <= cost(main) * 2);
  const roles = state.modes.find((mode) => mode.id === modeId)?.roles ?? [];
  for (const role of roles) {
    if (filled[role.id] || role.optional || role.id === "stronger") continue;
    const used = roles.map((other) => filled[other.id]); // other modes' roles don't count
    const value = (model) => (used.includes(model.slug) ? -100 : 0) - (model.tested?.security === false && modeId === "sweep" ? 200 : 0) + (role.id === "hunter" && model.security ? 50 : 0) + (model.scores?.coding ?? 0) / 10 + (state.settings.favorites?.includes(model.slug) ? 20 : 0);
    filled[role.id] = fair.toSorted((a, b) => value(b) - value(a))[0]?.slug ?? models.main;
  }
  return filled;
}

export const remember = ({ mode, effort, access, cap, private: isPrivate, models, cwd }) =>
  localStorage.setItem(LAST, JSON.stringify({ mode, effort, access: access === "full" ? "edit" : access, cap, private: isPrivate, models, cwd }));

/** `task` is undefined on the start screen. */
export function Composer({ task, options, change, text, setText }) {
  const [images, setImages] = useState([]);
  const [busy, setBusy] = useState(false);
  const input = useRef();
  const mode = state.modes.find((entry) => entry.id === options.mode);
  const running = task && task.status !== "idle";
  const fits = (role) => role.optional || options.models[role.id];
  const missing = mode?.roles.find((role) => !fits(role) && role.id !== "stronger");
  const blocked = !options.models.main ? "Choose a model first." : missing ? `Choose a model for "${missing.name}".` : mode?.needsCheck && !options.check ? "Add a check command first." : !task && !options.cwd ? "Choose a folder first." : undefined;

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
    const optionalText = mode?.security; // the engagement or the finding says what to do
    if (busy || (!text.trim() && !images.length && !optionalText)) return;
    if (blocked && !running) return toast(blocked, "warn");
    setBusy(true);
    setText(""); // sending can take seconds, and people go on typing
    setImages([]);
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
    if (!(await attempt("queue", { taskId: task.id, text, images }))) return;
    setText("");
    setImages([]);
  };
  const onKey = (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      running && (event.metaKey || event.ctrlKey) ? queue() : send();
    }
  };

  return html`
    ${task?.background?.length > 0 &&
    html`<div class="background" ...${tip("background")}>${task.background.map(({ processId, command }) => html`<div key=${processId} class="row"><span class="dot running"></span><span class="muted small">Still running</span><code class="clip">${visible(command)}</code><button type="button" class="quiet" data-always-works onClick=${() => attempt("endBackground", { taskId: task.id, processId })} ...${tip("background")}>End it</button></div>`)}</div>`}
    <div class="composer" onDragOver=${(event) => event.preventDefault()} onDrop=${(event) => (event.preventDefault(), addImages(event.dataTransfer.files))}>
      ${task?.queue?.length > 0 &&
      html`<ol class="queue" ...${tip("queued")}>${task.queue.map((message, n) => html`<li key=${n} class="row"><${Icon} name="steps" size=${13} /><span class="clip">${message.text || "Picture"}</span>
        ${!running && html`<button type="button" class="quiet" onClick=${async () => api("send", { taskId: task.id, ...(await api("unqueue", { taskId: task.id, n })) })} ...${tip("queued")}>Send now</button>`}
        <button type="button" class="quiet" onClick=${() => attempt("unqueue", { taskId: task.id, n })} ...${tip("unqueue")}>Remove</button></li>`)}</ol>`}
      ${images.length > 0 &&
      html`<div class="attachments">${images.map((url, n) => html`<button type="button" key=${n} aria-label="Remove picture" onClick=${() => setImages(images.filter((_, i) => i !== n))} ...${tip("removePicture")}><img src=${url} alt="" /></button>`)}</div>`}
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
      html`<label class="row" style=${{ padding: "0 14px 4px" }} ...${tip("check")}>
        <span class="small muted" style=${{ whiteSpace: "nowrap" }}>Done when this passes</span>
        <${TextField} class="mono" placeholder=${mode.needsCheck ? "npm test" : "npm test (optional)"} value=${options.check} onSave=${(check) => change({ check })} />
      </label>`}
      ${mode?.id === "race" && options.check && html`<label class="check" style=${{ padding: "0 14px 6px" }} ...${tip("firstWins")}><input type="checkbox" checked=${options.firstWins} onChange=${(event) => change({ firstWins: event.target.checked })} /><span class="small muted">Stop the others as soon as one passes</span></label>`}
      <div class="composer-tools">
        <${ModeMenu} task=${task} options=${options} change=${change} />
        <${ModelsMenu} mode=${mode} options=${options} change=${change} />
        <${ToolsMenu} task=${task} options=${options} roles=${mode?.roles ?? []} access=${ACCESS[options.access].name} />
        <${EffortMenu} options=${options} change=${change} />
        <${AccessMenu} options=${options} change=${change} />
        <${CapMenu} options=${options} change=${change} spent=${task?.spent} />
        <label class="icon-button" ...${tip("attach")}>
          <${Icon} name="image" />
          <input type="file" class="sr" accept="image/*" multiple aria-label="Add an image" onChange=${(event) => (addImages(event.target.files), (event.target.value = ""))} />
        </label>
        <span class="push row">
          ${running && html`<button type="button" class="menu-button" disabled=${!text.trim() && !images.length} onClick=${queue} ...${tip("queue")}>Do this next</button>`}
          ${running && html`<button type="button" class="send stop" data-always-works aria-label="Stop" onClick=${() => attempt("stop", { taskId: task.id })} ...${tip("stop")}><${Icon} name="stop" /></button>`}
          <button type="button" class="send" aria-label="Send" disabled=${busy} onClick=${send} ...${tip(running ? "steer" : "send")}><${Icon} name="send" /></button>
        </span>
      </div>
    </div>
    <${Hint} task=${task} options=${options} blocked=${running ? undefined : blocked} />
  `;
}

/** The middle half of what requests like this one have cost before. */
function usualCost({ mode, models }) {
  const costs = state.runs.filter((run) => run.mode === mode && run.main === models.main && run.cost > 0).map((run) => run.cost).sort((a, b) => a - b);
  return costs.length >= 5 ? [costs[Math.floor(costs.length / 4)], costs[Math.floor((costs.length * 3) / 4)]] : undefined;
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
  const unpriced = options.cap != null && roles.map((role) => modelOf(options.models[role.id])).find((entry) => entry && !entry.price && !entry.plan);
  const estimate = () => {
    if (price.in === 0 && price.out === 0) return html`<span ...${tip("nextStep")}>This model is free to use</span>`;
    if (usual) return html`<span ...${tip("usualCost")}>Usually ${money(usual[0])} to ${money(usual[1])}</span>`;
    if (context && isNew) return html`<span ...${tip("switchCost")}>Switching sends all ${count(tokens)} tokens again, about ${money(step)}</span>`;
    return html`<span ...${tip("nextStep")}>About ${money(step)} for the next step</span>`;
  };
  return html`
    <p class="composer-hint">
      ${blocked ? html`<span style=${{ color: "var(--warn)" }}>${blocked}</span>` : unpriced ? html`<span style=${{ color: "var(--warn)" }} ...${tip("cap")}>${unpriced.name} has no listed price, so a cap cannot work. Remove the cap or choose another model.</span>` : price ? estimate() : model?.plan ? html`<span ...${tip("chatgpt")}>Uses your ChatGPT plan</span>` : null}
      ${(options.private || state.engagements.find((entry) => entry.id === options.engagementId)?.private) && html`<span class="row" style=${{ gap: "4px" }} ...${tip("private")}><${Icon} name="lock" size=${12} />Private routing</span>`}
      <span class="push">Enter to send, Shift+Enter for a new line</span>
    </p>
  `;
}

// ------------------------------------------------------------------ menus

/** One choice in a menu: a name and one plain sentence. */
const Option = ({ on, icon, name, text, note, onClick, disabled, words }) => html`
  <button type="button" class="option" role="menuitemradio" aria-checked=${on} disabled=${disabled} onClick=${onClick} ...${words}>
    ${on ? html`<${Icon} name="check" />` : icon ? html`<${Icon} name=${icon} />` : html`<span></span>`}
    <b>${name}</b><span class="muted small">${note}</span><small>${text}</small>
  </button>
`;

/** Security modes only appear once an engagement sets the scope. */
export const modesFor = (engagementId) => state.modes.filter((mode) => !mode.hidden && (!mode.security || engagementId));

/** The ways of working, by what matters to you: [["Spend less", [mode, …]], …] */
export const groupsFor = (engagementId) => [...Map.groupBy(modesFor(engagementId), (mode) => mode.group)];

function ModeMenu({ task, options, change }) {
  const mode = state.modes.find((entry) => entry.id === options.mode);
  const main = task?.lanes.find((lane) => lane.key === "main");
  return html`
    <${Menu} width=${420} label=${html`<${Icon} name="steps" />${mode?.name}`} ...${tip("mode")}>
      ${(close) =>
        groupsFor(options.engagementId).map(([group, modes]) => html`
          <div key=${group} role="group" aria-label=${group}>
            <div class="nav-heading">${group}</div>
            ${modes.map((entry) => {
              const tooLate = entry.id === "lead" && main && !main.hasHelper; // tools are fixed once a conversation starts
              return html`<${Option} key=${entry.id} on=${entry.id === options.mode} disabled=${tooLate} name=${entry.name} text=${entry.tagline} words=${customTip(entry.name, entry.tip)} note=${tooLate ? "new tasks only" : entry.cost} onClick=${() => (change({ mode: entry.id, models: fillRoles(entry.id, options.models) }), close())} />`;
            })}
          </div>`)}
    <//>
  `;
}

function ModelsMenu({ mode, options, change }) {
  const roles = mode?.roles ?? [];
  const chosen = roles.filter((role) => options.models[role.id]).length;
  const needed = roles.filter((role) => !role.optional && role.id !== "stronger").length;
  const pick = (role) => set({ picking: { title: `${role.name}: choose a model`, current: options.models[role.id], optional: role.optional || role.id === "stronger", onPick: (slug) => change({ models: { ...options.models, [role.id]: slug } }) } });
  if (roles.length === 1) {
    return html`<button type="button" class="menu-button" onClick=${() => pick(roles[0])} ...${tip("models")}><${Icon} name="layers" /><span class="clip">${options.models.main ? modelName(options.models.main) : "Choose a model"}</span><${Icon} name="down" size=${13} /></button>`;
  }
  return html`
    <${Menu} width=${380} label=${html`<${Icon} name="layers" />${chosen < needed ? `${chosen} of ${needed} models` : `${chosen} models`}`} ...${tip("models")}>
      ${(close) =>
        roles.map(
          (role) => html`
            <button type="button" key=${role.id} class="option" onClick=${() => (close(), pick(role))}>
              <span></span><b>${role.name}</b><span class="muted small">${options.models[role.id] ? `${modelName(options.models[role.id])} · ${hostName(modelOf(options.models[role.id])?.host)}` : role.optional ? "Optional" : "Choose…"}</span><small>${role.tip}</small>
            </button>
          `,
        )}
    <//>
  `;
}

const EffortMenu = ({ options, change }) => {
  const efforts = modelOf(options.models.main)?.efforts ?? [];
  if (!efforts.length) return null;
  return html`
    <${Menu} width=${300} label=${EFFORTS[options.effort]} ...${tip("effort", `This model offers: ${efforts.join(", ")}.`)}>
      ${(close) =>
        Object.entries(EFFORTS).map(
          ([id, name]) => html`<${Option} key=${id} on=${id === options.effort} name=${name} text=${{ low: "Fast and cheap. Good for small, clear jobs.", medium: "A bit of thinking before acting.", high: "Thinks problems through. A good default for real work.", max: "As long as it needs. Slow and dear; for the hardest problems." }[id]} onClick=${() => (change({ effort: id }), close())} />`,
        )}
    <//>
  `;
};

function AccessMenu({ options, change }) {
  if (options.engagementId) {
    const engagement = state.engagements.find((entry) => entry.id === options.engagementId);
    return html`<button type="button" class="menu-button" onClick=${() => set({ page: "security" })} ...${tip("scope")}><${Icon} name="target" /><span class="clip" style=${{ maxWidth: "110px" }}>${engagement?.name}</span></button>`;
  }
  const current = ACCESS[options.access];
  return html`
    <${Menu} width=${360} label=${html`<${Icon} name=${current.icon} />${current.name}`} ...${tip("access")}>
      ${(close) => html`
        ${Object.entries(ACCESS).map(([id, entry]) => html`<${Option} key=${id} on=${id === options.access} icon=${entry.icon} name=${entry.name} text=${entry.text} onClick=${() => (change({ access: id }), close())} />`)}
        <hr style=${{ margin: "6px 0" }} />
        <${Option} on=${options.private} icon="lock" name="Private routing" text="Only hosts that promise to keep nothing, enforced by the host." note=${options.private ? "On" : "Off"} onClick=${() => change({ private: !options.private })} />
      `}
    <//>
  `;
}

function CapMenu({ options, change, spent }) {
  const [own, setOwn] = useState("");
  const label = options.cap == null ? "No cap" : `Cap ${money(options.cap)}`;
  return html`
    <${Menu} width=${260} label=${html`<${Icon} name="coin" />${label}`} ...${tip("cap", spent ? `Spent so far: ${money(spent)}.` : "")}>
      ${(close) => html`
        ${CAPS.map((cap) => html`<${Option} key=${cap} on=${cap === options.cap} name=${cap == null ? "No cap" : money(cap)} text=${cap == null ? "Runs until the work is done." : "Stops before going over."} onClick=${() => (change({ cap }), close())} />`)}
        <form class="row" style=${{ padding: "8px" }} onSubmit=${(event) => (event.preventDefault(), Number(own) > 0 && (change({ cap: Number(own) }), close()))}>
          <input type="number" min="0.01" step="0.01" placeholder="Other amount in $" aria-label="Other amount in dollars" value=${own} onInput=${(event) => setOwn(event.target.value)} />
          <button class="button">Set</button>
        </form>
      `}
    <//>
  `;
}
