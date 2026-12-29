// Saves and loads setups as small files: a preset or a whole graph, the models and the limits.
// No keys, no folders, no engagements. The contents of a file are shown before they are
// used, and a file can never raise the access level by itself.
import { visible } from "./command.mjs";
import { ACCESS, EFFORTS } from "./levels.mjs";
import { upright } from "./flow-layout.mjs";
import { FILES, KINDS, filesOf, readFlow } from "./flow-rules.mjs";
import { Miniature, nameOf } from "./flow-view.mjs";
import { fileName, openFile, saveFile } from "./native.mjs";
import { toolOf } from "./results.mjs";
import { SETTINGS } from "./segments.mjs";
import { keepFlow, saveFlows, set, state, toast } from "./store.mjs";
import { Dialog, Icon, customTip, html, tip, useMemo, useRef, useState } from "./ui.mjs";
import { flowOf, modeOf, newId } from "./work.mjs";

const last = (slug) => slug.split("/").at(-1).toLowerCase();
const isReady = (model) =>
  model &&
  model.tools !== false &&
  (model.plan || state.hosts.find((host) => host.id === model.host)?.usable);

/** -> the text of the file. A preset is saved by its name, a graph of the user's own completely. */
function writeSetup(options) {
  const flow = modeOf(options.mode)?.own && flowOf(options.mode, options.models);
  const kept = Object.fromEntries(
    ["effort", "access", "cap", "private", "check", "firstWins", "packs"]
      .filter((name) => options[name] != null && options[name] !== "" && options[name] !== false)
      .map((name) => [name, options[name]]),
  );
  const models = Object.fromEntries(Object.entries(options.models ?? {}).filter(([, slug]) => slug));
  return JSON.stringify(
    {
      manyrein: "setup",
      version: 1,
      name: flow?.name ?? modeOf(options.mode)?.name ?? "Setup",
      savedAt: new Date().toISOString().slice(0, 10),
      options: {
        ...(!flow && { mode: options.mode }),
        ...kept,
        ...(Object.keys(models).length && { models }),
      },
      ...(flow && {
        flow: {
          name: flow.name,
          about: flow.about,
          base: flow.base,
          down: true,
          nodes: flow.nodes,
          edges: flow.edges,
        },
      }),
    },
    null,
    1,
  );
}

const pick = (value, table) => (Object.hasOwn(table, value) ? value : undefined);

/** Parses a setup file and keeps only known fields. Throws errors that can be shown to the user. */
export function readSetup(text) {
  let given;
  try {
    given = JSON.parse(text);
  } catch {
    throw new Error("This file is not a setup: it cannot be read.");
  }
  if (Array.isArray(given?.nodes)) given = { manyrein: "setup", name: given.name, flow: given }; // a file with only a flow works, too
  if (given?.manyrein !== "setup") throw new Error("This file is not a setup of this app.");
  if (given.version > 1)
    throw new Error("This setup comes from a newer version of the app. Update the app first.");
  const { options = {}, flow } = given;
  const models = Object.fromEntries(
    Object.entries(options.models ?? {})
      .filter(([role, slug]) => /^[a-z]{1,20}$/i.test(role) && typeof slug === "string")
      .slice(0, 10)
      .map(([role, slug]) => [role, slug.slice(0, 200)]),
  );
  return {
    name: String(given.name ?? "Setup").slice(0, 60),
    flow: flow && upright({ ...readFlow(flow), id: undefined, down: flow.down === true }),
    options: {
      mode: typeof options.mode === "string" ? options.mode.slice(0, 60) : undefined,
      effort: pick(options.effort, EFFORTS),
      access: pick(options.access, ACCESS),
      cap: Number(options.cap) > 0 ? Number(options.cap) : undefined,
      private: options.private === true || undefined,
      check: typeof options.check === "string" ? options.check.slice(0, 2000) : undefined,
      firstWins: options.firstWins === true || undefined,
      packs: Object.fromEntries(
        Object.entries(options.packs ?? {}).filter(
          ([id, value]) =>
            state.packs.some((pack) => pack.id === id) && ["always", "needed", "off"].includes(value),
        ),
      ),
      models,
    },
  };
}

const textOf = (value) => (value == null || typeof value === "string" ? value : JSON.stringify(value)); // a file can contain any type
/** What a step will do, according to the file. -> [[label, text]] */
function factsOf(node) {
  const one = (label, value) => (value ? [[label, value]] : []);
  return [
    ...one(
      "Models",
      [...[node.model, node.helper, node.partner, node.judge].filter(Boolean), ...(node.models ?? [])]
        .map(last)
        .join(", "),
    ),
    ...one("Files", ["model", "each"].includes(node.kind) && FILES[filesOf(node)][0]),
    ...one("Thinking", EFFORTS[node.effort]),
    ...one("At the same time", node.together),
    ...one("Items", node.lines),
    ...one("Answers", node.answers?.join(", ")),
  ];
}

const COMMANDS = {
  run_tests: "command",
  linux_run: "command",
  run_applescript: "script",
  browser_run: "code",
};
/** All commands in a setup that would run on this computer. -> [[where, command]] */
function commandsIn({ options, flow }) {
  const nodes = flow?.nodes ?? [];
  return [
    ...(options.check ? [["Done when this passes", options.check]] : []),
    ...nodes
      .filter((node) => node.kind === "check" && node.command?.trim())
      .map((node) => [node.name, node.command]),
    ...nodes
      .filter((node) => node.kind === "tool")
      .map((node) => [
        node.name,
        textOf(node.args?.[COMMANDS[node.tool]]) ??
          `${toolOf(node.tool)?.name ?? node.tool} ${node.args ? JSON.stringify(node.args) : ""}`,
      ]),
  ];
}

/** -> slug of the model, or of the same model at the cheapest other host, or undefined */
function nearest(slug) {
  const same = state.models.find((model) => model.slug === slug);
  if (isReady(same)) return slug;
  return state.models
    .filter((model) => last(model.id) === last(slug) && isReady(model))
    .sort((a, b) => (a.price?.in ?? 0) - (b.price?.in ?? 0))[0]?.slug;
}

/** Replaces the models of a setup with ones that work here. -> { ready, changed: [[wanted, instead]] } */
function fitModels(setup) {
  const changed = new Map();
  const fit = (slug) => {
    if (!slug) return slug;
    const found = nearest(slug);
    if (found !== slug) changed.set(slug, found);
    return found;
  };
  const step = (node) => ({
    ...node,
    ...Object.fromEntries(
      ["model", "helper", "partner", "judge"]
        .filter((name) => node[name])
        .map((name) => [name, fit(node[name])]),
    ),
    ...(node.models && { models: node.models.map(fit).filter(Boolean) }),
  });
  const models = Object.fromEntries(
    Object.entries(setup.options.models)
      .map(([role, slug]) => [role, fit(slug)])
      .filter(([, slug]) => slug),
  );
  return {
    ready: {
      ...setup,
      options: { ...setup.options, models },
      flow: setup.flow && { ...setup.flow, nodes: setup.flow.nodes.map(step) },
    },
    changed: [...changed],
  };
}

export const saveSetup = (options) => {
  const text = writeSetup(options);
  return saveFile(`${fileName(JSON.parse(text).name)}.manyrein`, text);
};
export async function importSetup(file) {
  const given = file ?? (await openFile(".manyrein,.json,application/json"));
  if (!given) return;
  try {
    set({ setup: readSetup(given.text) });
  } catch (error) {
    toast(error.message, "bad");
  }
}

export const SetupButtons = ({ options }) => html`
  <span class="pair" role="group" aria-label="Setup">
    <button type="button" class="button" onClick=${() => saveSetup(options)} ...${tip("saveSetup")}>
      <${Icon} name="export" size=${15} />
      Save
    </button>
    <button type="button" class="button" onClick=${() => importSetup()} ...${tip("importSetup")}>
      <${Icon} name="import" size=${15} />
      Import
    </button>
  </span>
`;

/** Shows what is in a setup file before anything of it is used. */
export function SetupDialog() {
  const kept = useRef();
  kept.current = state.setup ?? kept.current; // the state is already cleared while the dialog closes
  const setup = kept.current;
  const { ready, changed } = useMemo(() => fitModels(setup), [setup, state.models]);
  const { name, flow, options } = ready;
  const [busy, setBusy] = useState(false);
  const close = () => set({ setup: undefined });
  const commands = commandsIn(ready);
  const mode = modeOf(options.mode);
  const wants =
    options.access && !["look", "edit"].includes(options.access) ? ACCESS[options.access] : undefined;
  const hostOf = (slug) => state.hosts.find((host) => host.id === slug.split("/")[0])?.name ?? "another host";
  const use = async (alsoStart) => {
    setBusy(true);
    try {
      const saved = flow && { ...flow, id: newId() + newId(), name: flow.name || name };
      if (saved) {
        keepFlow(saved);
        if (!(await saveFlows())) return setBusy(false);
        if (!alsoStart) toast(`"${saved.name}" is under "Yours" on the start page now.`);
      }
      const { access, models, ...rest } = options;
      // A file can only lower the access. Raising it is up to the user, in the task.
      const draft = {
        ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)),
        ...(access === "look" && { access }),
        models,
        mode: saved ? `flow:${saved.id}` : mode ? options.mode : "solo",
      };
      close();
      if (alsoStart) set({ page: "task", taskId: null, draft });
    } catch (error) {
      toast(error.message, "bad");
      setBusy(false);
    }
  };
  return html`
    <${Dialog} title=${`Import "${name}"`} onClose=${close}>
      ${flow
        ? html`
          <section class="card">
            <div class="row">
              <div style=${{ flex: 1 }}>
                <b>${flow.name}</b>
                <p class="muted small">
                  ${flow.about || "A graph without a description."} ${flow.nodes.filter((node) => !["start", "note"].includes(node.kind)).length} steps.
                </p>
              </div>
              <${Miniature} flow=${flow} width=${190} height=${84} />
            </div>
          </section>
        `
        : html`
          <p>
            Way of working: <b>${mode?.name ?? "Solo"}</b>
            . <span class="muted">
              ${mode?.tagline ?? (options.mode ? "This app has no such way of working, so Solo takes its place." : "")}
            </span>
          </p>
        `}
      <dl class="facts">
        ${Object.entries(options.models).map(([role, slug]) => html`
          <dt key=${role}>
            ${mode?.roles.find((entry) => entry.id === role)?.name ?? (role === "main" ? "Main model" : role)}
          </dt>
          <dd>${nameOf(slug)}</dd>
        `)}
        ${options.effort && html`<dt>Thinking</dt><dd>${EFFORTS[options.effort]}</dd>`}
        ${options.cap && html`<dt>Budget cap</dt><dd>$${options.cap}</dd>`}
        ${options.private && html`<dt>Private routing</dt><dd>On</dd>`}
        ${Object.entries(options.packs).map(([id, value]) => html`
          <dt key=${id}>${state.packs.find((pack) => pack.id === id).name}</dt>
          <dd>${SETTINGS[value][0]}</dd>
        `)}
      </dl>
      ${changed.length > 0 && html`
        <div class="notice">
          <${Icon} name="swap" />
          <div>
            ${changed.map(([wanted, instead]) => html`
              <span key=${wanted}>
                <b>${last(wanted)}</b> ${instead ? `runs at ${hostOf(instead)} here, where you have a key.` : "is not available here, so your main model takes its place."}
              </span>
            `)}
          </div>
        </div>
      `}
      ${commands.length > 0 &&
      html`
        <div class="notice warn">
          <${Icon} name="terminal" />
          <div>
            <b>It runs these on your computer when you use it. Read them first.</b>
            ${commands.map(([where, command]) => html`
              <div key=${where + command}>
                <span class="muted small">${where}</span>
                <pre class="output">${visible(command)}</pre>
              </div>
            `)}
          </div>
        </div>
      `}
      ${wants && html`
        <div class="notice" ...${customTip(wants.name, wants.text)}>
          <${Icon} name="alert" />
          <div>
            It was saved with the access "
            ${wants.name}
            ". A file never changes the access you have chosen; do that yourself if you want it.
          </div>
        </div>
      `}
      ${flow &&
      html`
        <details class="step">
          <summary ...${tip("setupSteps")}><${Icon} name="steps" />Read what each step is told</summary>
          <div class="step-body stack">
            ${flow.nodes
              .filter((node) => node.kind !== "start")
              .map(
                (
                  node,
                ) => html`
                  <div key=${node.id} class="setup-step">
                    <b>${visible(node.name)}</b> <span class="muted small">${KINDS[node.kind].name}</span>
                    ${node.prompt?.trim() && html`<pre class="output">${visible(node.prompt)}</pre>`}
                    ${factsOf(node).map(([label, text]) => html`<p key=${label} class="muted small">${label}: ${visible(String(text))}</p>`)}
                  </div>
                `,
              )}
          </div>
        </details>
        ${flow.nodes.some((node) => KINDS[node.kind].security) && html`<p class="muted small">Some steps need a security engagement.</p>`}
      `}
      <div class="row wrap dialog-actions">
        <button
          type="button"
          class="button primary"
          disabled=${busy}
          onClick=${() => use(true)}
          ...${tip("setupUse")}
        >Import and use</button>
        ${flow && html`
          <button
            type="button"
            class="button"
            disabled=${busy}
            onClick=${() => use(false)}
            ...${tip("setupKeep")}
          >Only keep the graph</button>
        `}
        <button type="button" class="button push" onClick=${close}>Cancel</button>
      </div>
    </ />
  `;
}
