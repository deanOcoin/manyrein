// A flow to look at: the steps as cards, with what is happening in each while it
// runs. The editor draws its steps with the same cards.
import { WIDTH, boundsOf, heightOf, lineBetween } from "./flow-layout.mjs";
import { KINDS, filesOf, outsOf, talkOf } from "./flow-rules.mjs";
import { Stage } from "./flow-stage.mjs";
import { toolOf } from "./results.mjs";
import { state } from "./store.mjs";
import {
  Icon,
  customTip,
  duration,
  html,
  memo,
  money,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "./ui.mjs";

const nameOf = (slug) => state.models.find((model) => model.slug === slug)?.name ?? slug?.split("/").at(-1);

/** The second line of a card: who does it, and what is special about it. */
export function lineOf(node) {
  const who = nameOf(node.model) ?? "Main model";
  switch (node.kind) {
    case "start":
      return "What you write in the task";
    case "model":
      return [
        node.partner ? `${who} and ${nameOf(node.partner)}` : who,
        { read: "only reads", copy: "in a copy" }[filesOf(node)],
        { new: "starts fresh", copy: "knows the talk" }[talkOf(node)],
      ]
        .filter(Boolean)
        .join(" · ");
    case "each":
      return `${who} · ${{ list: "every item before it", lines: `${(node.lines ?? "").split("\n").filter((line) => line.trim()).length} items`, files: "changed files", open: "open findings", confirmed: "confirmed findings" }[node.over ?? "list"]}`;
    case "race":
      return `${(node.models ?? []).length || "No"} models · ${{ judge: "judge suggests", first: "first one wins", me: "you choose" }[node.pick ?? "judge"]}`;
    case "check":
      return node.command?.trim() || "The task's check command";
    case "decide":
      return `${who} answers`;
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

const LOOKS = {
  running: html`<span class="dot running"></span>`,
  done: html`<${Icon} name="check" size=${14} />`,
  failed: html`<${Icon} name="alert" size=${14} />`,
};

/** `live`: { status, ms, cost, times } while and after a run. `problem`: what is wrong with it, in the editor. */
export const Card = memo(
  ({ node, chosen, live, problem, attach, editable }) => {
    const outs = outsOf(node);
    const several = outs.length > 1;
    return html`
      <div
        ref=${(element) => attach(node.id, element)}
        class=${`fnode k-${node.kind} ${chosen ? "chosen" : ""} ${live?.status ?? ""} ${problem ? (problem.stops ? "wrong" : "odd") : ""}`}
        style=${{ width: `${WIDTH}px`, height: `${heightOf(node)}px` }}
        data-node=${node.id}
        tabindex=${editable || live ? 0 : undefined}
        role=${editable || live ? "button" : undefined}
        aria-label=${`${KINDS[node.kind].name}: ${node.name}. ${lineOf(node)}${problem ? `. ${problem.text}` : ""}`}
        ...${problem ? customTip(problem.stops ? "This stops the flow" : "Worth a look", problem.text) : {}}
      >
        ${node.kind === "note"
          ? html`<p class="fnote">${node.prompt || "Write a note…"}</p>`
          : html`
            <div class="fhead">
              <span class="ficon">
                <${Icon}
                  name=${node.kind === "tool" ? (toolOf(node.tool)?.pack.icon ?? "gear") : KINDS[node.kind].icon}
                />
              </span>
              <span class="ftitle">
                <b>${node.name}</b>
                <small>
                  ${live?.status ? [live.times > 1 && `${live.times} times`, live.ms && duration(live.ms), live.cost > 0 && money(live.cost)].filter(Boolean).join(" · ") || lineOf(node) : lineOf(node)}
                </small>
              </span>
              ${live?.status ? html`<span class="fstate">${LOOKS[live.status]}</span>` : problem && html`<span class="fstate"><${Icon} name="alert" size=${14} /></span>`}
            </div>
            ${several && html`<div class="fouts">${outs.map((out) => html`<span key=${out}>${out}</span>`)}</div>`}
            ${node.kind !== "start" && html`<i class="port in" data-in="1"></i>`}
            ${outs.map((out, n) => html`
              <i
                key=${out}
                class=${`port out ${several ? "row" : ""} ${out === "failed" ? "bad" : ""}`}
                data-out=${out}
                style=${several ? { top: `${62 + (n + 0.5) * 24}px` } : undefined}
              ></i>
            `)}
          `}
      </div>
    `;
  },
  (a, b) =>
    a.node === b.node &&
    a.chosen === b.chosen &&
    a.problem?.text === b.problem?.text &&
    a.live?.status === b.live?.status &&
    a.live?.ms === b.live?.ms &&
    a.live?.times === b.live?.times,
);

/** What each step has done so far, from the steps of a run. */
export function liveOf(steps = [], running) {
  const live = new Map();
  for (const { node, status, ms = 0, cost = 0 } of steps) {
    if (!node) continue;
    const before = live.get(node) ?? { ms: 0, cost: 0, times: 0 };
    const now = status === "running" && !running ? "failed" : status; // it was stopped
    live.set(node, {
      status: now === "running" || before.status !== "running" ? now : before.status,
      ms: before.ms + ms,
      cost: before.cost + cost,
      times: before.times + 1,
    });
  }
  return live;
}

/** A flow inside a conversation: it shows itself whole, and a click opens what a step said. */
export function FlowView({ flow, steps, running, onOpen, height }) {
  const root = useRef();
  const stage = useRef();
  const live = useMemo(() => {
    const found = liveOf(steps, running);
    const start = flow.nodes.find((node) => node.kind === "start");
    return found.set(start?.id, { status: "done", ms: 0, times: 1 });
  }, [steps, running]);
  const attach = useMemo(() => (id, element) => stage.current?.attach(id, element), []);
  useLayoutEffect(() => {
    const now = new Stage(root.current);
    stage.current = now;
    for (const element of root.current.querySelectorAll("[data-node]"))
      now.attach(element.dataset.node, element);
    now.setFlow(flow);
    return () => now.close();
  }, [flow]);
  useEffect(() => {
    stage.current.states = new Map([...live].map(([id, { status }]) => [id, status]));
    stage.current.draw();
  }, [live]);
  const box = boundsOf(flow.nodes);
  const open = (event) => {
    const id = event.target.closest("[data-node]")?.dataset.node;
    if (id && (event.type === "click" || event.key === "Enter")) onOpen?.(id);
  };
  // As high as it needs to be at a readable size, within limits.
  return html`
    <div
      class="flow plain small-flow"
      ref=${root}
      style=${{ height: `${height ?? Math.round(Math.min(340, Math.max(130, (box?.height ?? 200) * Math.min(0.75, 700 / (box?.width ?? 700)) + 60)))}px` }}
      onClick=${open}
      onKeyDown=${open}
    >
      <canvas></canvas>
      <div class="flow-world">
        ${flow.nodes.map((node) => html`<${Card} key=${node.id} node=${node} live=${live.get(node.id)} attach=${attach} />`)}
      </div>
    </div>
  `;
}

/** A tiny picture of a flow, for lists. Drawn once; it has no parts to interact with. */
export function Miniature({ flow, width = 220, height = 92 }) {
  const box = boundsOf(flow.nodes.filter((node) => node.kind !== "note"));
  if (!box) return null;
  const k = Math.min((width - 12) / box.width, (height - 12) / box.height, 0.3);
  const [left, top] = [
    (width - box.width * k) / 2 - box.left * k,
    (height - box.height * k) / 2 - box.top * k,
  ];
  const at = (node) => ({ x: left + node.x * k, y: top + node.y * k });
  const steps = flow.nodes.filter((node) => node.kind !== "note");
  const nodeOf = (id) => flow.nodes.find((node) => node.id === id);
  const point = ({ x, y }) => `${(left + x * k).toFixed(1)} ${(top + y * k).toFixed(1)}`;
  const line = (edge) =>
    lineBetween(nodeOf(edge.from), edge.out, nodeOf(edge.to))
      .map(([a, b, c, d]) => `M${point(a)}C${point(b)} ${point(c)} ${point(d)}`)
      .join("");
  return html`
    <svg class="miniature" viewBox=${`0 0 ${width} ${height}`} aria-hidden="true">
      <path d=${flow.edges.map(line).join("")} />
      ${steps.map((node) => {
        const { x, y } = at(node);
        return html`
          <rect
            key=${node.id}
            class=${`k-${node.kind}`}
            x=${x}
            y=${y}
            width=${WIDTH * k}
            height=${heightOf(node) * k}
            rx=${Math.min(4, 10 * k)}
          />
        `;
      })}
    </svg>
  `;
}
