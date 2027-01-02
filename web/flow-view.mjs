// How a flow looks: the steps as cards, with their status during a run, and the small picture
// of a whole flow for places where there is no room for text.
import {
  RACER,
  WIDTH,
  boundsOf,
  heightOf,
  namesOuts,
  portsOf,
  racersOf,
  routesOf,
  upright,
} from "./flow-layout.mjs";
import { KINDS, filesOf, talkOf } from "./flow-rules.mjs";
import { liveOf, trailOf } from "./flow-run.mjs";
import { toolOf } from "./results.mjs";
import { state } from "./store.mjs";
import { Planet, PlanetInfo } from "./reasoning.mjs";
import { Icon, customTip, duration, html, memo, money, useMemo } from "./ui.mjs";

export const nameOf = (slug) =>
  state.models.find((model) => model.slug === slug)?.name ?? slug?.split("/").at(-1);

/**
 * The second line of a card: who does it, and any special settings. `main` is the task's main
 * model, and `check` its check command.
 */
export const modelLabel = slug => {
  if(!slug) return;
  const provider=slug.split("/")[0];
  return `${nameOf(slug)} · ${provider==="chatgpt"?"ChatGPT":state.hosts.find(host=>host.id===provider)?.name??provider}`;
};
export function lineOf(node, main, check) {
  const who = modelLabel(node.model ?? main) ?? "Main model";
  switch (node.kind) {
    case "start":
      return "What you write below";
    case "model":
      return [
        node.partner ? `${who} and ${nameOf(node.partner)}` : who,
        node.helper && `helped by ${nameOf(node.helper)}`,
        { read: "only reads", copy: "in a copy" }[filesOf(node)],
        talkOf(node) === "new" && "starts fresh",
        node.lock && "its files get locked",
      ]
        .filter(Boolean)
        .join(" · ");
    case "each":
      return `${who} · ${{ list: "every item before it", lines: `${(node.lines ?? "").split("\n").filter((line) => line.trim()).length} items`, files: "changed files", open: "open findings", confirmed: "confirmed findings" }[node.over ?? "list"]}`;
    case "race":
      return { judge: "The judge's pick is kept", first: "The first that passes wins", me: "You pick the winner" }[
        node.pick ?? "judge"
      ];
    case "check":
      return node.command?.trim() || check || "The task's check command";
    case "decide":
      return [who, filesOf(node) === "copy" && "in a copy"].filter(Boolean).join(" · ");
    case "ask":
      return "Waits for you";
    case "tool":
      return toolOf(node.tool)?.name ?? node.tool ?? "Choose a tool";
    case "verify":
      return `${who} · ${node.retest ? "attacks fixed ones again" : "open findings"}`;
    default:
      return node.prompt?.trim() || KINDS[node.kind].name;
  }
}

/** The same planet follows a model through the builder, canvas and inspector. */
export function StepIcon({ node, main, effort, info, hint }) {
  const model = node.kind === "model" && (node.model ?? main);
  const icon = node.kind === "tool" ? (toolOf(node.tool)?.pack.icon ?? "gear") : KINDS[node.kind].icon;
  return html`
    <span class=${"ficon k-" + node.kind + (model ? " model-icon" : "")}
      ...${hint && model ? customTip(hint, "Click the planet or focus this step and press R.") : {}}>
      ${model ? html`<${info ? PlanetInfo : Planet} slug=${model} size=${30} effort=${node.effort ?? effort} />` : html`<${Icon} name=${icon} />`}
    </span>
  `;
}

const LOOKS = {
  running: html`<span class="dot running"></span>`,
  waiting: html`<${Icon} name="hand" size=${14} />`,
  done: html`<${Icon} name="check" size=${14} />`,
  failed: html`<${Icon} name="alert" size=${14} />`,
};

/** What a step has done so far: "3× · 41.2s · $0.01" */
const doneBy = ({ times, ms, cost }) =>
  [times > 1 && `${times}×`, ms > 0 && duration(ms), cost > 0 && money(cost)].filter(Boolean).join(" · ");

/**
 * `live`: { status, ms, cost, times } during and after a run. `problem`: an entry of
 * problemsOf(), in the editor.
 */
export const Card = memo(
  ({ node, main, effort, check, request, chosen, live, problem, attach, editable }) => {
    const line = (node.kind === "start" && request) || lineOf(node, main, check);
    const stats=live && doneBy(live);
    // Keep the provider legible. The longer description is in the tip and inspector.
    const said = ["model", "each", "decide"].includes(node.kind) && (live || node.kind === "model")
      ? modelLabel(node.model ?? main) ?? line
      : line;
    const text = [
      node.kind !== "note" && KINDS[node.kind].about,
      stats,
      problem?.text,
      node.optional && "If it fails, the flow goes on.",
    ];
    return html`
      <div
        ref=${(element) => attach(node.id, element)}
        class=${`fnode k-${node.kind} ${chosen ? "chosen" : ""} ${live?.status ?? ""} ${problem ? (problem.stops ? "wrong" : "odd") : ""}`}
        style=${{ width: `${WIDTH}px`, height: `${heightOf(node)}px` }}
        data-node=${node.id}
        tabindex="0"
        role="button"
        aria-pressed=${chosen}
        aria-keyshortcuts=${node.kind === "model" && (node.model ?? main) ? "R" : undefined}
        aria-label=${[KINDS[node.kind].name, node.name, line, live?.status, stats, problem?.text].filter(Boolean).join(". ")}
        ...${node.kind === "note" ? {} : customTip(node.name, text.filter(Boolean).join("\n"), line)}
      >
        ${node.kind === "note"
          ? html`<p class="fnote">${node.prompt || "Write a note…"}</p>`
          : html`
            <div class="fhead">
              <${StepIcon} node=${node} main=${main} effort=${effort}
                hint=${editable ? "Choose reasoning" : "Inspect this step"} />
              <span class="ftitle">
                <span class="node-line"><b>${node.name}</b>
                  ${!live && node.kind === "model" && html`
                    <span class="node-access" aria-hidden="true">
                      <${Icon} name=${{read: "eye", copy:"copies", change:"edit"}[filesOf(node)]} size=${13} />
                    </span>
                  `}
                  ${stats && html`<span class="node-time num">${live.times>1 ? live.times+"×" : duration(live.ms ?? 0)}</span>`}
                </span>
                <small>${said}</small>
              </span>
              ${live?.status ? html`<span class="fstate">${LOOKS[live.status]}</span>` : problem && html`<span class="fstate"><${Icon} name="alert" size=${14} /></span>`}
            </div>
            ${racersOf(node).map((slug, n) => html`
              <div key=${n} class="fracer" style=${{ height: `${RACER}px` }}>
                <i>${"ABCDE"[n]}</i><span>${modelLabel(slug)}</span>
              </div>
            `)}
            ${namesOuts(node) && html`
              <div class="fouts">
                ${portsOf(node).map(({ out, width }) => html`<span key=${out} style=${{ width: `${width}px` }}>${out}</span>`)}
              </div>
            `}
            ${portsOf(node).map(({ out, x }) => html`
              <i
                key=${out}
                class=${`port ${out === "failed" ? "bad" : ""} ${editable ? "" : "still"}`}
                data-out=${out}
                style=${{ left: `${x}px` }}
              ></i>
            `)}
          `}
      </div>
    `;
  },
  (a, b) =>
    a.node === b.node &&
    a.main === b.main &&
    a.effort === b.effort &&
    a.check === b.check &&
    a.request === b.request &&
    a.world === b.world &&
    a.chosen === b.chosen &&
    a.editable === b.editable &&
    a.problem?.text === b.problem?.text &&
    a.problem?.stops === b.problem?.stops &&
    a.live?.status === b.live?.status &&
    a.live?.ms === b.live?.ms &&
    a.live?.cost === b.live?.cost &&
    a.live?.times === b.live?.times,
);

/** A small picture of a flow without any text, for lists and the side panel. */
export function Miniature({ flow, run, width = 220, height = 92 }) {
  const live = run && liveOf(run);
  const { used } = trailOf(run);
  const { steps, routes, box } = useMemo(() => {
    const { nodes, edges } = upright(flow);
    const steps = nodes.filter((node) => node.kind !== "note");
    const routes = [...routesOf({ nodes, edges })];
    const all = routes.flatMap(([, points]) => points);
    const frame = boundsOf(steps);
    if (!frame) return { steps: [] };
    const left = Math.min(frame.left, ...all.map(({ x }) => x));
    const right = Math.max(frame.left + frame.width, ...all.map(({ x }) => x));
    const bottom = Math.max(frame.top + frame.height, ...all.map(({ y }) => y));
    return { steps, routes, box: { left, top: frame.top, width: right - left, height: bottom - frame.top } };
  }, [flow]);
  if (!box) return null;
  const k = Math.min((width - 16) / box.width, (height - 16) / box.height, 0.3);
  const left = (width - box.width * k) / 2 - box.left * k;
  const top = (height - box.height * k) / 2 - box.top * k;
  const isUsed = ({ from, to }) => used.has(`${from} ${to}`);
  const lines = (list) =>
    list
      .map(([, points]) => points.map(({ x, y }, n) => `${n ? "L" : "M"}${(left + x * k).toFixed(1)} ${(top + y * k).toFixed(1)}`).join(""))
      .join("");
  return html`
    <svg class="miniature" viewBox=${`0 0 ${width} ${height}`} aria-hidden="true">
      <path d=${lines(routes.filter(([edge]) => !isUsed(edge)))} />
      <path class="used" d=${lines(routes.filter(([edge]) => isUsed(edge)))} />
      ${steps.map((node) => html`
        <rect
          key=${node.id}
          class=${`k-${node.kind} ${live ? (live.get(node.id)?.status ?? "ahead") : ""}`}
          x=${left + node.x * k}
          y=${top + node.y * k}
          width=${WIDTH * k}
          height=${heightOf(node) * k}
          rx=${Math.min(4, 12 * k)}
        />
      `)}
    </svg>
  `;
}
