// Codex only speaks the Responses API; most hosts only speak Chat Completions.
// toChat() converts a request, ChatStream converts the streamed answer back.
import { createHash, randomUUID } from "node:crypto";
import {
  LEAKED_CALL,
  portableSchema,
  readFinish,
  endsInCall,
  repairArguments,
  repairPatch,
} from "./tuning.mjs";

const newId = (prefix) => `${prefix}_${randomUUID().replaceAll("-", "")}`;

const PATCH_HELP = `Edit files by applying a patch. Put the patch in "input", in exactly this format:
*** Begin Patch
*** Update File: src/app.py
@@ def greet():
 unchanged line
-old line
+new line
 unchanged line
*** Add File: docs/new.md
+every line of a new file starts with +
*** Delete File: old.txt
*** End Patch
Use paths relative to the working directory. Copy about 3 unchanged lines (each starting with one space) around every change so the location is unambiguous. Add another @@ section for each separate place you change.`;

/** Name of a tool for chat hosts, which have no namespaces and allow at most 64 characters. */
export function chatToolName(namespace, name) {
  const full = namespace ? `${namespace}__${name}` : name;
  if (full.length <= 64) return full;
  const hash = createHash("sha256").update(full).digest("hex").slice(0, 8);
  return `${full.slice(0, 55)}_${hash}`;
}

/** Maps the tool name that the model sees to Codex's own definition of the tool. */
function flattenTools(specs, namespace, found = new Map()) {
  for (const spec of specs ?? []) {
    if (spec.type === "namespace") flattenTools(spec.tools, spec.name, found);
    // Hosted tools such as web_search only exist on OpenAI's servers.
    if (spec.type !== "function" && spec.type !== "custom") continue;
    found.set(chatToolName(namespace, spec.name), { spec, namespace });
  }
  return found;
}

export const toolNames = (specs) => [...flattenTools(specs).keys()];

function chatTool([name, { spec }]) {
  const custom = spec.type === "custom";
  return {
    type: "function",
    function: {
      name,
      description: spec.name === "apply_patch" && custom ? PATCH_HELP : spec.description,
      parameters: custom
        ? {
            type: "object",
            properties: { input: { type: "string" } },
            required: ["input"],
          }
        : { type: "object", properties: {}, ...portableSchema(spec.parameters) },
    },
  };
}

const textOf = (content) =>
  typeof content === "string"
    ? content
    : (content ?? [])
        .map((part) => part.text ?? "")
        .filter(Boolean)
        .join("\n");

const imagesOf = (content) =>
  (Array.isArray(content) ? content : [])
    .filter((part) => part.type === "input_image" && part.image_url)
    .map((part) => ({ type: "image_url", image_url: { url: part.image_url } }));

/** Plain text stays a string, because some hosts reject content arrays. */
function userContent(content) {
  const images = imagesOf(content);
  const text = textOf(content);
  if (!images.length) return text;
  return [...(text ? [{ type: "text", text }] : []), ...images];
}

/**
 * Codex needs call ids that are unique within the whole task, but some hosts start again at
 * "functions.shell:0" in every reply and expect that id back.
 */
const engineCallId = (id) => `${id || "call"}~${randomUUID().slice(0, 8)}`;
const hostCallId = (id) => id.replace(/~[0-9a-f]{8}$/, "");

/** Marks which model wrote the thinking, because hosts reject or misread another model's. */
const thinkingTag = (model) => `gw1:${model}`;

/** Signed thinking (Claude, Gemini, GPT) must be sent back unchanged. */
const packDetails = (model, details) => `${thinkingTag(model)}\n${JSON.stringify(details)}`;

export function toChatMessages(input, model) {
  const system = [];
  const messages = [];
  let step; // the assistant message being assembled
  const pending = new Map(); // calls without a result so far
  let held = []; // messages to add later, because chat hosts want results directly after their calls

  const say = (message) => {
    if (pending.size) return held.push(message);
    step = undefined;
    messages.push(message);
  };
  const assistant = () => {
    if (!step) messages.push((step = { role: "assistant", content: null }));
    return step;
  };
  const call = (item, args) => {
    let id = hostCallId(item.call_id);
    const taken = assistant().tool_calls?.some((other) => other.id === id);
    if (taken) id = item.call_id;
    (step.tool_calls ??= []).push({
      id,
      type: "function",
      function: { name: chatToolName(item.namespace, item.name), arguments: args },
    });
    pending.set(item.call_id, id);
  };

  for (const item of input) {
    switch (item.type) {
      case "message":
        if (item.role === "assistant") {
          if (step?.content != null || step?.tool_calls) step = undefined;
          assistant().content = textOf(item.content);
        } else if (item.role === "user") {
          say({ role: "user", content: userContent(item.content) });
        } else if (!messages.length) {
          system.push(textOf(item.content));
        } else {
          // Many chat templates reject a system message after the first turn.
          say({
            role: "user",
            content: `<system_note>\n${textOf(item.content)}\n</system_note>`,
          });
        }
        break;
      case "reasoning": {
        const [tag, details] = (item.encrypted_content ?? "").split("\n");
        if (tag && tag !== thinkingTag(model)) break;
        if (details) {
          if (step?.tool_calls) step = undefined;
          assistant().reasoning_details = JSON.parse(details);
          delete step.reasoning_content; // the same thinking without a signature
          break;
        }
        const text = (item.content ?? []).map((part) => part.text).join("");
        if (!text) break;
        step = undefined;
        assistant().reasoning_content = text;
        break;
      }
      case "function_call":
        // One malformed call in the history would make strict hosts reject
        // every later request.
        call(
          item,
          isJson(item.arguments)
            ? item.arguments
            : JSON.stringify(item.arguments ? { invalid: item.arguments } : {}),
        );
        break;
      case "custom_tool_call":
        call(item, JSON.stringify({ input: item.input }));
        break;
      case "function_call_output":
      case "custom_tool_call_output": {
        let text = textOf(item.output) || "(no output)";
        // Models trained for other agents ask for tools like "read_file".
        if (/^unsupported (?:custom tool )?call: /.test(text)) {
          text +=
            "\nUse only the tools you were given. Read files with exec_command, for example: sed -n '1,200p' path";
        }
        const id = pending.get(item.call_id);
        if (!id) {
          say({ role: "user", content: `<tool_output>\n${text}\n</tool_output>` });
          break;
        }
        step = undefined;
        pending.delete(item.call_id);
        messages.push({ role: "tool", tool_call_id: id, content: text });
        const images = imagesOf(item.output); // images go into a separate message, because tool messages are text-only
        if (images.length) held.push({ role: "user", content: images });
        if (!pending.size) {
          messages.push(...held);
          held = [];
        }
        break;
      }
    }
  }
  if (system.length) {
    messages.unshift({ role: "system", content: system.join("\n\n") });
  }
  return messages;
}

export function toChat(body) {
  const tools = flattenTools(body.tools);
  const format = body.text?.format;
  const request = {
    model: body.model,
    messages: toChatMessages(body.input, body.model),
    stream: true,
    stream_options: { include_usage: true },
  };
  if (tools.size) {
    request.tools = [...tools].map(chatTool);
    request.tool_choice = "auto";
  }
  if (format?.type === "json_schema") {
    const { name, schema, strict } = format;
    request.response_format = {
      type: "json_schema",
      json_schema: { name, schema, strict },
    };
  }
  return { request, tools };
}

/** Converts the usage data to the format Codex expects, because hosts report it in different fields. */
export function toUsage(usage = {}) {
  const input = usage.prompt_tokens ?? 0;
  // xAI does not include thinking in completion_tokens; only the total has both.
  const output = Math.max(usage.completion_tokens ?? 0, (usage.total_tokens ?? 0) - input);
  return {
    input_tokens: input,
    input_tokens_details: {
      cached_tokens:
        usage.prompt_tokens_details?.cached_tokens ??
        usage.cached_tokens ?? // Moonshot
        usage.prompt_cache_hit_tokens ?? // DeepSeek
        0,
    },
    output_tokens: output,
    output_tokens_details: {
      reasoning_tokens: usage.completion_tokens_details?.reasoning_tokens ?? 0,
    },
    total_tokens: usage.total_tokens ?? input + output,
  };
}

// Some hosts leave a model's internal thinking tags in the text.
const OPEN_THINK = "<think>";
const CLOSE_THINK = "</think>";

/** Takes Chat Completions chunks and emits the events that Codex understands. */
export class ChatStream {
  usage;
  finishReason;
  #emit;
  #tools;
  #model;
  #history;
  #id = newId("resp");
  #open; // the reasoning or message item being streamed
  #calls = new Map();
  #lastCall = "first";
  #details = []; // signed thinking, by index
  #pending = ""; // text held back because it might be the start of a tag
  #thinking = false;
  #spoke = false;
  #continuing;

  /** `history` is the request that was sent, to tell a leaked call from a quoted one. */
  constructor(emit, { tools = new Map(), model, history = "", continuing = false } = {}) {
    this.#continuing = continuing;
    this.#emit = emit;
    this.#tools = tools;
    this.#model = model;
    this.#history = history;
    emit({ type: "response.created", response: { id: this.#id } });
  }

  push(chunk) {
    const choice = chunk.choices?.[0];
    this.usage = chunk.usage ?? choice?.usage ?? this.usage;
    if (!choice || this.finishReason) return;
    const delta = choice.delta ?? choice.message ?? {};
    const reasoning = delta.reasoning_content ?? delta.reasoning;
    if (typeof reasoning === "string") this.#write("reasoning", reasoning);
    for (const part of delta.reasoning_details ?? []) this.#detail(part);
    if (typeof delta.content === "string") this.#text(delta.content);
    // Mistral sends thinking, and the first words of the answer, as content parts.
    for (const part of Array.isArray(delta.content) ? delta.content : []) {
      if (part.type === "thinking") this.#write("reasoning", textOf(part.thinking));
      else if (part.text) this.#text(part.text);
    }
    for (const call of delta.tool_calls ?? []) this.#call(call);
    if (choice.finish_reason) {
      this.finishReason = readFinish(choice.finish_reason);
      this.#finishItems(); // do not make tools wait for the usage chunk
    }
  }

  /**
   * Emits the final event. Throws if the answer is unusable and should be retried. `estimate`
   * is used when a host does not report usage, because Codex needs it to know when to compact.
   */
  end(estimate) {
    if (!this.finishReason) this.#finishItems();
    const usage = this.usage ? toUsage(this.usage) : estimate;
    const response = { id: this.#id, usage };
    const ended = {
      filter: ["The host's content filter blocked this answer.", "content_policy_violation"],
      overflow: ["The conversation no longer fits this model.", "context_length_exceeded"],
      broken: ["The host broke off the answer."],
    }[this.finishReason];
    if (ended) throw Object.assign(new Error(ended[0]), { code: ended[1] ?? "server_error" });
    if (this.finishReason === "length") {
      response.incomplete_details = { reason: "max_output_tokens" };
      return this.#emit({ type: "response.incomplete", response });
    }
    // Codex would treat an empty answer as "done" and end the turn without a message.
    if (!this.#spoke && !this.#calls.size) throw new Error("The model sent an empty answer.");
    this.#emit({ type: "response.completed", response });
  }

  #finishItems() {
    this.#flushText();
    const calls = [...this.#calls.values()].filter(
      // A call from an answer that was cut off or broken is not safe to run.
      () => this.finishReason === "stop",
    );
    this.#close(calls.length ? "commentary" : "final_answer");
    const signed = this.#details.filter((part) => part?.signature || part?.data);
    if (signed.length) {
      this.#done({
        type: "reasoning",
        id: newId("rs"),
        summary: [],
        encrypted_content: packDetails(this.#model, this.#details.filter(Boolean)),
      });
    }
    for (const call of calls) this.#emitCall(call);
  }

  /** Joins the pieces of a streamed block, which share an index. */
  #detail(part) {
    const at = part.index ?? this.#details.length;
    const whole = (this.#details[at] ??= {});
    for (const [key, value] of Object.entries(part)) {
      const grows = ["text", "summary", "data", "signature"].includes(key);
      whole[key] = grows ? (whole[key] ?? "") + (value ?? "") : value;
    }
  }

  #call(delta) {
    // Some hosts leave out the index, others give every call the same one.
    const key = delta.index ?? (delta.id || this.#lastCall);
    let call = this.#calls.get(key);
    const isOther = delta.id && call?.id ? delta.id !== call.id : isJson(call?.arguments);
    if (!call || (delta.function?.name && call.name && isOther)) {
      if (call) (this.#calls.set(newId("done"), call), this.#calls.delete(key));
      this.#calls.set(key, (call = { name: "", arguments: "" }));
    }
    this.#lastCall = key;
    call.id ??= delta.id;
    call.name ||= delta.function?.name ?? "";
    const args = delta.function?.arguments;
    if (args) call.arguments += typeof args === "string" ? args : JSON.stringify(args);
  }

  #emitCall({ id, name, arguments: args }) {
    const known = this.#tools.get(name);
    const base = { call_id: engineCallId(id), name: known?.spec.name ?? name };
    if (known?.namespace) base.namespace = known.namespace;
    this.#done(
      known?.spec.type === "custom"
        ? { type: "custom_tool_call", id: newId("ctc"), ...base, input: repairPatch(args) }
        : {
            type: "function_call",
            id: newId("fc"),
            ...base,
            arguments: repairArguments(name, args, known?.spec.parameters),
          },
    );
  }

  /** Separates <think> blocks from the answer, and holds back leaked tool calls. */
  #text(delta) {
    this.#pending += delta;
    for (;;) {
      const marker = this.#thinking ? CLOSE_THINK : OPEN_THINK;
      const at = this.#pending.indexOf(marker);
      // Only a <think> at the beginning is a tag; later ones are part of the text.
      const leading = !this.#spoke && !this.#pending.slice(0, at).trim();
      if (at >= 0 && (this.#thinking || leading)) {
        this.#write(this.#kind(), this.#pending.slice(0, at));
        this.#pending = this.#pending.slice(at + marker.length);
        this.#thinking = !this.#thinking;
        continue;
      }
      if (!this.#thinking && LEAKED_CALL.test(this.#pending)) return; // #flushText decides what to do with it
      // Hold back a tail that could still become a tag.
      const tail = this.#pending.match(/<[^<>\s]{0,28}$/)?.[0].length ?? 0;
      const ready = this.#pending.length - tail;
      this.#write(this.#kind(), this.#pending.slice(0, ready));
      this.#pending = this.#pending.slice(ready);
      return;
    }
  }

  #flushText() {
    const text = this.#pending;
    this.#pending = "";
    if (endsInCall(text, [...this.#tools.keys()], this.#history)) {
      throw new Error(
        "The host sent a tool call as plain text, so it was not run. If this keeps happening, turn on tool calling on that host.",
      );
    }
    this.#write(this.#kind(), text);
  }

  #kind() {
    return this.#thinking ? "reasoning" : "message";
  }

  #write(kind, delta) {
    if (!delta) return;
    if (this.#open?.kind !== kind) {
      if (kind === "message" && !this.#continuing && !delta.trim()) return; // stray newline
      this.#close("commentary");
      this.#open = { kind, id: newId(kind === "message" ? "msg" : "rs"), text: "" };
      if (kind === "message") this.#spoke = true;
      this.#emit({ type: "response.output_item.added", item: this.#item() });
    }
    this.#open.text += delta;
    this.#emit({
      type: kind === "message" ? "response.output_text.delta" : "response.reasoning_text.delta",
      item_id: this.#open.id,
      content_index: 0,
      delta,
    });
  }

  #item(phase) {
    const { kind, id, text } = this.#open;
    return kind === "message"
      ? {
          type: "message",
          id,
          role: "assistant",
          content: text ? [{ type: "output_text", text }] : [],
          phase,
        }
      : {
          type: "reasoning",
          id,
          summary: [],
          content: text ? [{ type: "reasoning_text", text }] : [],
          encrypted_content: thinkingTag(this.#model),
        };
  }

  #close(phase) {
    if (!this.#open) return;
    const item = this.#item(phase);
    this.#open = undefined;
    this.#done(item);
  }

  #done(item) {
    this.#emit({ type: "response.output_item.done", item });
  }
}

function isJson(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** No model is silent for this long, so the connection must be dead. */
export const SILENCE_MS = 30 * 60_000;

/** Parses a server-sent event stream into JSON payloads. Closes the connection if only keep-alives arrive. */
export async function* readEvents(stream) {
  const decoder = new TextDecoder();
  const silence = setTimeout(() => stream.destroy(), SILENCE_MS);
  let buffer = "";
  try {
    for await (const bytes of stream) {
      buffer += decoder.decode(bytes, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop();
      for (const block of blocks) {
        const event = parseBlock(block);
        if (event === DONE) return;
        if (event) yield (silence.refresh(), event);
      }
    }
  } catch (error) {
    if (!stream.destroyed) throw error; // otherwise we closed it ourselves
  } finally {
    clearTimeout(silence);
  }
  const last = parseBlock(buffer);
  if (last && last !== DONE) yield last;
}

const DONE = Symbol("done");

function parseBlock(block) {
  const data = block
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  if (data === "[DONE]") return DONE;
  try {
    return data ? JSON.parse(data) : undefined;
  } catch {
    return undefined; // keep-alives and comments are not JSON
  }
}
