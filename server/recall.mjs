// A long conversation includes every old tool result, and pays for it again at every step.
// Old results are shortened here, and the model can request the full text of one.
//
// Any change of the history invalidates the host's prompt cache from that point on, so
// everything after it costs the full price again. So this happens rarely and for many
// results at once, and what is shortened depends only on the history: the same history
// always gives the same bytes, also after a restart.
import { roughTokens } from "./guards.mjs";

const LONG = 2400; // characters; shortening smaller results saves little
const START = 900; // characters that are kept
const END = 500;
const WORTH = 6000; // minimum tokens a batch has to save, or it waits for the next one
const PICTURE = 1200; // rough tokens

/** Number of new tokens after which the next batch is due. The newest half of a batch is never shortened. */
const batchFor = (window) => Math.min(96_000, Math.max(32_000, (window || 200_000) * 0.25));

const isOutput = ({ type }) => type === "function_call_output" || type === "custom_tool_call_output";
const partsOf = (output) =>
  typeof output === "string" ? [{ type: "input_text", text: output }] : (output ?? []);
const sizeOf = (output) =>
  partsOf(output).reduce(
    (sum, part) => sum + (part.type === "input_image" ? PICTURE : roughTokens(part.text ?? "")),
    0,
  );

function shorten(output, id) {
  const parts = partsOf(output);
  const text = parts
    .map((part) => part.text ?? "")
    .filter(Boolean)
    .join("\n");
  const pictures = parts.filter((part) => part.type === "input_image").length;
  const left = [
    text.length > LONG && `${(text.length - START - END).toLocaleString("en")} characters`,
    pictures && (pictures === 1 ? "a picture" : `${pictures} pictures`),
  ]
    .filter(Boolean)
    .join(" and ");
  if (!left) return undefined;
  const note = `[Old result, shortened to save room: ${left} left out. recall_output with id "${id}" shows it again.]`;
  return text.length > LONG
    ? `${text.slice(0, START)}\n…\n${note}\n…\n${text.slice(-END)}`
    : `${text}\n${note}`;
}

/**
 * Shortens old results in a history. -> { input, folded, saved }: the new history, the
 * original results by id, and roughly how many tokens this saves at every step.
 */
export function foldOld(input, { window } = {}) {
  const batch = batchFor(window);
  const folded = new Map();
  const outputs = [];
  let total = 0;
  for (const [at, item] of input.entries()) {
    if (isOutput(item)) {
      const size = sizeOf(item.output);
      total += size;
      outputs.push({ at, end: total, size, id: `r${outputs.length + 1}` });
    } else total += roughTokens(JSON.stringify(item.content ?? item.arguments ?? item.input ?? ""));
  }
  if (total < batch) return { input, folded, saved: 0 };
  const next = [...input];
  let saved = 0;
  let waiting = [];
  for (let due = batch, seen = 0; due <= total; due += batch) {
    for (; seen < outputs.length && outputs[seen].end <= due - batch / 2; seen++) {
      const output = shorten(input[outputs[seen].at].output, outputs[seen].id);
      if (output !== undefined)
        waiting.push({ ...outputs[seen], output, win: outputs[seen].size - roughTokens(output) });
    }
    const win = waiting.reduce((sum, entry) => sum + entry.win, 0);
    if (win < WORTH) continue;
    for (const { at, id, output } of waiting) {
      folded.set(id, input[at].output);
      next[at] = { ...input[at], output };
    }
    saved += win;
    waiting = [];
  }
  return { input: next, folded, saved: Math.round(saved) };
}

/** Keeps the original results of each conversation, as of its latest step. */
export class Recall {
  #folded = new Map(); // thread id -> Map of result id -> full result

  keep(threadId, folded) {
    if (folded.size) this.#folded.set(threadId, folded);
    else this.#folded.delete(threadId);
  }

  /** -> { text, images } or undefined */
  get(threadId, id) {
    const output = this.#folded.get(threadId)?.get(id);
    if (output === undefined) return undefined;
    const parts = partsOf(output);
    return {
      text: parts
        .map((part) => part.text ?? "")
        .filter(Boolean)
        .join("\n"),
      images: parts.filter((part) => part.type === "input_image").map((part) => part.image_url),
    };
  }

  ids(threadId) {
    return [...(this.#folded.get(threadId)?.keys() ?? [])];
  }

  forget(threadId) {
    this.#folded.delete(threadId);
  }
}
