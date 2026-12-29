// How the app's own tools show up in a conversation: what was done in a few
// words, and the result in the form that fits it.
import { visible } from "./command.mjs";
import { Diff } from "./markdown.mjs";
import { state } from "./store.mjs";
import { Icon, customTip, duration, html } from "./ui.mjs";

/** The tool and its pack, from what the server says about them. */
export function toolOf(id) {
  for (const pack of state.packs) {
    const tool = pack.tools.find((entry) => entry.id === id);
    if (tool) return { ...tool, pack };
  }
}

const NAMES = ["title", "question", "need", "command", "query", "pattern", "url", "files", "file", "name", "symbol", "what", "path", "keys", "text", "host", "target", "scanner", "repo", "topic", "brief", "words", "menu", "app"];
const flat = (value) => visible(Array.isArray(value) ? value.map((entry) => (typeof entry === "object" ? JSON.stringify(entry) : entry)).join(", ") : typeof value === "object" ? JSON.stringify(value) : String(value)).replace(/\s+/g, " ").trim();

/** What a call was about, in a few words. */
export function gist({ tool, arguments: args = {} }) {
  if (tool === "run_scanner") return `${args.scanner ?? ""} ${args.target ?? ""}`.trim();
  if (args.element != null) return [`number ${args.element}`, args.text && `"${flat(args.text)}"`].filter(Boolean).join(": ");
  const name = NAMES.find((key) => args[key] != null && args[key] !== "") ?? Object.keys(args).find((key) => typeof args[key] === "string");
  return name ? flat(args[name]).slice(0, 300) : "";
}

const partsOf = (item) => item.contentItems ?? [];
const textOf = (item) => partsOf(item).map((part) => part.text ?? "").filter(Boolean).join("\n");
const picturesOf = (item) => partsOf(item).map((part) => part.imageUrl).filter((url) => /^data:image\/(?:png|jpeg|webp|gif);base64,/.test(url ?? ""));

const lines = (text, mark) => String(text ?? "").replace(/\n$/, "").split("\n").map((line) => mark + line);
/** The change an editing tool was asked for, as a diff. */
function changeOf({ tool, arguments: args = {} }) {
  if (tool === "write_file") return lines(args.content, "+");
  if (tool !== "edit_file" || !Array.isArray(args.edits)) return undefined;
  return args.edits.flatMap(({ old, new: next }, n) => [...(n ? ["@@"] : []), ...lines(old, "-"), ...(next ? lines(next, "+") : [])]);
}

/** Tools that only look: several in a row are folded into one line. */
export const isLooking = (item) => {
  if (item.type !== "dynamicToolCall" || item.success !== true) return false;
  const tool = toolOf(item.tool);
  return Boolean(tool) && !tool.writes && tool.reach === "folder" && !["run_tests", "check_code"].includes(item.tool);
};

export function ToolCall({ item }) {
  const tool = toolOf(item.tool);
  const running = item.status === "inProgress" || item.success == null;
  const failed = item.success === false;
  const change = !failed && changeOf(item);
  const text = textOf(item);
  const pictures = picturesOf(item);
  return html`
    <details class="step" open=${pictures.length > 0 && item.tool !== "browser_picture" && item.tool !== "computer_picture"}>
      <summary ...${customTip(tool?.name ?? item.tool, tool?.about ?? "A tool of this app.")}>
        <${Icon} name=${tool?.pack.icon ?? "gear"} />
        <span class="what">${tool?.name ?? item.tool}</span><code class="clip about">${gist(item)}</code>
        <span class="push row small muted num">
          ${running && html`<span class="dot running"></span>`}
          ${failed && html`<span class="chip warn">Did not work</span>`}
          ${item.durationMs > 1500 && duration(item.durationMs)}
        </span>
      </summary>
      <div class="step-body">
        ${change && html`<${Diff} lines=${change} />`}
        ${pictures.map((url) => html`<img class="result-picture" src=${url} alt=${`Result of ${tool?.name ?? item.tool}`} loading="lazy" />`)}
        ${running && !text ? html`<p class="muted">Working…</p>` : text && !(change && !failed) && html`<pre class="output">${visible(text)}</pre>`}
      </div>
    </details>
  `;
}
