// The "Tools" menu: what a model can do here, whether that is proven to work with it, and
// how it went in this task.
import { ACCESS } from "./levels.mjs";
import { toolOf } from "./results.mjs";
import { api, attempt, set, state, toast } from "./store.mjs";
import { TOOLS, basicTools, serverId, toolsFor } from "./toolbox.mjs";
import { SETTINGS, without } from "./segments.mjs";
import { hostName, modelName, modelOf } from "./transcript.mjs";
import { Icon, Menu, ago, customTip, html, money, tip, useEffect } from "./ui.mjs";

const LOOKS = {
  works: ["ok", "check", "Works"],
  fails: ["bad", "close", "Does not work"],
  unknown: ["", "help", "Not checked"],
  unused: ["", "help", "Not used yet"],
  waiting: ["", "help", "Connecting…"],
  on: ["ok", "check", "On"],
  off: ["", "minus", "Off"],
};

/** -> [{ id, look, why }] for one model with these choices. */
function toolsOf(slug, { mode, engagementId, models }, task) {
  const model = modelOf(slug);
  const { context } = state.views[task?.id]?.lanes?.main ?? {};
  const sent = context?.model === slug && context.tools; // the tools that its last request included
  const checked = model.plan ? [] : basicTools(model); // the check does not cover the others, they are only proven in real use
  return toolsFor({ model, mode, engagementId, isMain: slug === models.main }).map(({ id, off }) => {
    const proof = state.toolbox[slug]?.[id];
    if (off) return { id, look: "off", why: off };
    if (proof?.missing) return { id, look: "off", why: proof.why };
    if (sent && !sent.includes(id))
      return {
        id,
        look: "off",
        why: "The last step went out without it: this host or this conversation does not support it.",
      };
    return {
      id,
      look: proof ? (proof.ok ? "works" : "fails") : checked.includes(id) ? "unknown" : "unused",
      why: proof?.why,
    };
  });
}

/** Status of the extra tool servers, as far as it is known. -> [{ id, look, why, tools }] */
const serversOf = ({ engagementId }) =>
  state.settings.servers.map(({ name }) => {
    if (engagementId)
      return { id: name, look: "off", why: "Extra tools are switched off in security engagements." };
    const now = state.servers?.find((entry) => entry.name === name);
    return {
      id: name,
      look: !now ? "waiting" : now.unknown ? "unknown" : now.error ? "fails" : "works",
      why: now?.error,
      tools: now?.tools,
    };
  });

export async function lookAtServers() {
  const { servers } = state.settings;
  if (!servers.length) return;
  // One server that does not answer blocks the status of all of them, so none is reported as
  // broken.
  const status = await api("serverStatus").catch(() =>
    servers.map(({ name }) => ({
      name,
      unknown: true,
      error: "One of the extra tool servers does not answer, so none of them could be checked.",
    })),
  );
  set({ servers: status });
}

/** -> [tone, words] for all of them together. */
function summary(tools) {
  const having = (...looks) => tools.filter(({ look }) => looks.includes(look)).length;
  const bad = having("fails");
  if (bad) return ["bad", `${bad} ${bad === 1 ? "tool fails" : "tools fail"}`];
  if (having("unknown")) return ["", "Check tools"];
  return having("works") ? ["ok", "Tools work"] : ["", "Tools"];
}

/** For the model list. Shows nothing until there are results. */
export function ToolChip({ slug }) {
  if (!state.toolbox[slug]) return null;
  const tools = toolsOf(slug, { models: {} });
  const [tone, words] = summary(tools);
  if (!tone) return null; // only some of them have been used so far
  return html`
    <span
      class=${`chip ${tone}`}
      ...${tip("toolChip", tools.map(({ id, look, why }) => `${TOOLS[id][0]}: ${LOOKS[look][2].toLowerCase()}${why ? ` (${why})` : ""}.`).join("\n"))}
    >${words}</span>
  `;
}

/** Estimated cost of a check: about 10,000 input and 1,500 output tokens. */
const costOf = ({ price }) => price && (price.in * 10_000 + price.out * 1500) / 1e6;

export async function checkTools(slug) {
  set({ checking: [...state.checking, slug] });
  const result = await attempt("testModel", { slug });
  set({ checking: state.checking.filter((other) => other !== slug) });
  if (!result) return;
  const failed = Object.entries(result.proofs).flatMap(([id, { ok }]) =>
    ok ? [] : [TOOLS[id][0].toLowerCase()],
  );
  toast(
    failed.length
      ? `${modelName(slug)} could not: ${failed.join(", ")}. The Tools menu says why.`
      : `All tools work with ${modelName(slug)}.`,
    failed.length ? "warn" : "ok",
  );
}

/**
 * How often each tool was used in this task, from the receipts of finished steps. Models
 * that take turns are counted together.
 */
function usedHere(task, slugs) {
  const sum = {};
  for (const lane of Object.values(state.views[task?.id]?.lanes ?? {})) {
    for (const { receipt } of lane.turns) {
      if (slugs && !slugs.includes(receipt?.model)) continue;
      for (const [id, { used, failed, why }] of Object.entries(receipt?.tools ?? {})) {
        const now = (sum[id] ??= { used: 0, failed: 0 });
        Object.assign(now, { used: now.used + used, failed: now.failed + failed, why: why ?? now.why });
      }
    }
  }
  return sum;
}

const times = (n) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);
const inThisTask = (use, who = "") =>
  use &&
  `Used ${times(use.used)} in this task${who}${use.failed ? `, failed ${times(use.failed)}: ${use.why}` : ""}`;

const Tool = ({ name, about, look, words, details }) => {
  const [tone, icon, said] = LOOKS[look];
  return html`
    <li class=${`tool ${look}`} ...${customTip(name, about)}>
      <span style=${{ color: `var(--${tone || "muted"})` }}><${Icon} name=${icon} /></span>
      <b>${name}</b>
      <span class="muted small">${words ?? said}</span>
      ${details.filter(Boolean).map((text) => html`<small key=${text}>${text}</small>`)}
    </li>
  `;
};

function ModelTools({ slug, task, options, access }) {
  const model = modelOf(slug);
  const inTurns = options.mode === "mix";
  const used = usedHere(task, inTurns ? [slug, "mix"] : [slug]);
  const busy = state.checking.includes(slug);
  const cost = costOf(model);
  const checkedAt = Math.max(
    0,
    ...Object.values(state.toolbox[slug] ?? {}).map(({ at, by }) => (by === "check" ? at : 0)),
  );
  const invented = Object.keys(used).filter(
    (id) => !TOOLS[id] && !toolOf(id) && !/^mcp__|mcp_resource/.test(id),
  );
  const asks = options.engagementId
    ? []
    : ({ look: ["apply_patch"], full: ["exec_command", "apply_patch"] }[options.access] ?? []);
  return html`
    <section>
      <header class="row">
        <span class="clip">
          <b>${model.name}</b> <span class="muted small">${hostName(model.host)}</span>
        </span>
        ${!model.plan && html`
          <button
            type="button"
            class=${`button push ${checkedAt ? "" : "primary"}`}
            disabled=${busy}
            onClick=${() => checkTools(slug)}
            ...${tip("testModel")}
          >${busy ? "Checking…" : checkedAt ? "Check again" : "Check now"}</button>
        `}
      </header>
      <p class="muted small" role="status">
        ${model.plan
          ? "Runs on your ChatGPT plan, past this app. A tool is confirmed as soon as the model has used it."
          : busy
            ? "It uses every tool once in a practice folder. That takes up to a minute, or longer with a slow model."
            : `${checkedAt ? `Checked ${ago(checkedAt)}.` : "Not checked yet."} A check uses every tool once${cost == null ? "" : cost ? ` and costs about ${money(cost)}` : " and is free"}.`}
      </p>
      <ul>
        ${toolsOf(slug, options, task).map(({ id, look, why }) => html`
          <${Tool}
            key=${id}
            name=${TOOLS[id][0]}
            about=${`${TOOLS[id][1]} Codex calls it ${id}.`}
            look=${look}
            words=${look === "unused" && used[id] ? "Used" : undefined}
            details=${[why, look !== "off" && asks.includes(id) && `Asks you first each time, because access is set to "${access}".`, inThisTask(used[id], inTurns ? " by the two models" : "")]}
          />
        `)}
        ${invented.map((id) => html`
          <${Tool}
            key=${id}
            name=${id}
            about="No such tool exists here. Models trained elsewhere sometimes ask for one; the app then tells them what to use instead."
            look="off"
            words="Does not exist"
            details=${[`The model asked for it ${times(used[id].used)} in this task.`]}
          />
        `)}
      </ul>
    </section>
  `;
}

const NEXT = { always: "needed", needed: "off", off: "always" };

/** The app's own tools, pack by pack, for this task only. */
function Packs({ task, options, change }) {
  const used = usedHere(task);
  const where = options.engagementId ? "engagement" : options.access;
  return html`
    <section>
      <header class="row">
        <b>The app's own tools</b>
        <button
          type="button"
          class="quiet push"
          onClick=${() => set({ page: "tools", taskId: null })}
          ...${tip("navTools")}
        >All tools</button>
      </header>
      <ul>
        ${state.packs.map((pack) => {
          const usual = state.settings.packs?.[pack.id] ?? pack.usual[where];
          const now = options.packs?.[pack.id] ?? usual;
          const uses = pack.tools.reduce((sum, tool) => sum + (used[tool.id]?.used ?? 0), 0);
          const next = NEXT[now];
          return html`
            <li
              key=${pack.id}
              class=${`tool ${now === "off" ? "off" : ""}`}
              ...${customTip(pack.name, `${pack.about} ${SETTINGS[now][1]}`)}
            >
              <span class="muted"><${Icon} name=${pack.icon} /></span>
              <b>${pack.name}</b>
              <button
                type="button"
                class=${`chip pick ${now === "always" ? "accent" : ""}`}
                onClick=${() => change({ packs: without(options.packs, pack.id, next === usual ? undefined : next) })}
                aria-label=${`${pack.name}: ${SETTINGS[now][0]}. Click for ${SETTINGS[next][0]}`}
              >${SETTINGS[now][0]}</button>
              ${uses > 0 && html`<small>Used ${times(uses)} in this task</small>`}
            </li>
          `;
        })}
      </ul>
      <p class="muted small">This holds for this task only. On the Tools page you set it for all.</p>
    </section>
  `;
}

/** Tools that do not depend on the model: the internet and extra tool servers. */
function SharedTools({ task, options, access }) {
  const { servers } = state.settings;
  useEffect(() => void (options.engagementId || lookAtServers()), [servers]);
  const scoped = Boolean(options.engagementId);
  const online = scoped || ["internet", "full", "bypass"].includes(options.access);
  const used = usedHere(task);
  return html`
    <section>
      <header><b>For every model</b></header>
      <ul>
        <${Tool}
          name="Internet for commands"
          about="Commands such as curl or npm can reach websites. Searching the web and reading pages is a tool of the app and works without it."
          look=${online ? "on" : "off"}
          details=${[scoped ? "Only the hosts in the scope of this engagement." : online ? undefined : `Access is set to "${access}". Choose "Edit and internet" to open it.`]}
        />
        ${serversOf(options).map(({ id, look, why, tools }) => html`
          <${Tool}
            key=${id}
            name=${id}
            about=${tools?.length ? `Extra tools: ${tools.join(", ")}` : "Extra tools you connected in Settings."}
            look=${look}
            words=${look === "works" ? `${tools.length} ${tools.length === 1 ? "tool" : "tools"} connected` : undefined}
            details=${[why, inThisTask(used[serverId(id)])]}
          />
        `)}
      </ul>
      <button
        type="button"
        class="quiet"
        onClick=${() => set({ page: "tools", taskId: null })}
        ...${tip("servers")}
      >${servers.length ? "Change extra tools" : "Connect extra tools"}</button>
    </section>
  `;
}

export function ToolsMenu({ task, options, roles, change }) {
  const access = ACCESS[options.access].name;
  const slugs = [...new Set(roles.map((role) => options.models[role.id]))].filter(modelOf);
  if (!slugs.length) return null;
  // Show a broken extra tool on the button as soon as it is known.
  const [tone, words] = summary([
    ...slugs.flatMap((slug) => toolsOf(slug, options, task)),
    ...serversOf(options).filter(({ look }) => look === "fails"),
  ]);
  const busy = slugs.some((slug) => state.checking.includes(slug));
  return html`
    <${Menu}
      width=${430}
      label=${html`
        <span style=${{ color: `var(--${tone || "muted"})`, display: "flex" }}>
          <${Icon} name=${{ ok: "check", bad: "alert" }[tone] ?? "gear"} />
        </span>
        ${busy ? "Checking…" : words}
      `}
      ...${tip("tools")}
    >
      ${() => html`
        <div class="tools">
          <${Packs} task=${task} options=${options} change=${change} />
          ${slugs.map((slug) => html`
            <${ModelTools} key=${slug} slug=${slug} task=${task} options=${options} access=${access} />
          `)}
          <${SharedTools} task=${task} options=${options} access=${access} />
        </div>
      `}
    </ />
  `;
}
