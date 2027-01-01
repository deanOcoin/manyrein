// Adjustments that each model family needs to work well as an agent. Codex is tuned for GPT
// models only.

import { createHash } from "node:crypto";

// Security models often do not say which model they are based on, so the base that the host
// reports is checked too. Some aliases change their base without notice.
const FAMILIES = [
  ["gpt-oss", /gpt-oss/],
  ["deepseek", /deepseek|orcacyber-flash-1/],
  ["kimi", /kimi|(?:^|[^a-z0-9])k3(?:[.-]|$)/],
  ["glm", /(?:^|[^a-z])glm/],
  ["minimax", /minimax/],
  ["qwen", /qwen|qwq/],
  ["mistral", /mistral|devstral|codestral|ministral|magistral|pixtral/],
];
export const familyOf = ({ id, basis = "" }) =>
  FAMILIES.find(([, pattern]) => pattern.test(`${id} ${basis}`.toLowerCase()))?.[0];

// Sampling settings recommended by the model makers. Other hosts often default to top_p 1.0:
// on the same Kimi server, 88 instead of 75 of 113 coding tasks were solved with these
// values (DeepSWE, p = 0.029). The makers' own APIs already use them.
const SAMPLING = {
  kimi: { temperature: 1, top_p: 0.95 },
  glm: { temperature: 1, top_p: 0.95 },
  deepseek: { temperature: 1, top_p: 0.95 },
  qwen: { temperature: 1, top_p: 0.95, top_k: 20 },
  minimax: { temperature: 1, top_p: 0.95, top_k: 40 },
};

// These reject a history in which the thinking field of an earlier message is missing.
const NEEDS_THINKING = ["kimi", "deepseek"];

// Text in a file can contain a model's control tokens. The host then rejects the request,
// and every later one too, because the history is sent again.
const CONTROL_TOKENS = {
  deepseek: [/<｜/g, "<|"],
  "gpt-oss": [/<\|(?=(?:start|end|message|channel|constrain|return|call)\|>)/g, "<\\|"],
};

/** Mistral rejects call ids that are not exactly nine letters or digits, including ids from other hosts. */
const shortId = (id) =>
  /^[a-z0-9]{9}$/i.test(id) ? id : createHash("sha256").update(id).digest("hex").slice(0, 9);
const shortIds = (message) => ({
  ...message,
  ...(message.tool_call_id && { tool_call_id: shortId(message.tool_call_id) }),
  ...(message.tool_calls && {
    tool_calls: message.tool_calls.map((call) => ({ ...call, id: shortId(call.id) })),
  }),
});

function tuneMessage(message, family, field) {
  const { reasoning_content: thinking, ...rest } = message;
  if (message.role === "assistant") {
    const kept = thinking ?? (NEEDS_THINKING.includes(family) ? "" : undefined);
    return {
      ...rest,
      content: rest.content ?? "",
      ...(field && kept !== undefined && { [field]: kept }),
    };
  }
  const [pattern, plain] = CONTROL_TOKENS[family] ?? [];
  const safe = pattern && message.role !== "system" && typeof message.content === "string";
  return safe ? { ...message, content: message.content.replace(pattern, plain) } : message;
}

/** Adapts a plain Chat Completions request to a model and its host. */
export function tune(request, { host, model, effort, maxOutput, session }) {
  const family = familyOf(model);
  const sampling = Object.entries(SAMPLING[family] ?? {}).filter(
    ([name]) => !host.maker && model.params?.includes(name),
  );
  return {
    ...request,
    model: model.id,
    messages: request.messages
      .map((message) => (family === "mistral" ? shortIds(message) : message))
      .map((message) =>
        tuneMessage(message, family, host.thinking === undefined ? "reasoning_content" : host.thinking),
      ),
    max_tokens: maxOutput,
    ...Object.fromEntries(sampling),
    ...(effort && model.efforts?.length && host.effort(pickEffort(effort, model.efforts))),
    // Routes a conversation to the server that already has it cached.
    ...(host.session && session && { [host.session]: session }),
  };
}

const SCHEMA_KEYS = [
  "type",
  "description",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "anyOf",
  "$ref",
  "$defs",
];

/**
 * Reduces a tool schema to the common subset. Extra tools use keywords that strict hosts
 * reject, and one rejected schema fails the whole request.
 */
export function portableSchema(schema) {
  if (!isObject(schema)) return schema;
  const { oneOf, const: only, type, definitions, ...rest } = schema;
  const source = { ...(definitions && { $defs: definitions }), ...rest, type };
  if (source.$ref) source.$ref = source.$ref.replace("#/definitions/", "#/$defs/");
  if (oneOf) source.anyOf = oneOf;
  if (only !== undefined) source.enum = [only];
  if (Array.isArray(type)) {
    const [first, ...others] = type.filter((name) => name !== "null");
    source.type = first;
    if (others.length)
      Object.assign(source, { type: undefined, anyOf: [first, ...others].map((name) => ({ type: name })) });
  }
  if (source.anyOf) delete source.type;
  const each = (map) =>
    Object.fromEntries(Object.entries(map).map(([key, value]) => [key, portableSchema(value)]));
  return Object.fromEntries(
    Object.entries(source)
      .filter(([key, value]) => SCHEMA_KEYS.includes(key) && value !== undefined)
      .map(([key, value]) => {
        if (key === "properties" || key === "$defs") return [key, each(value)];
        if (key === "anyOf") return [key, value.map(portableSchema)];
        if (key === "items" || key === "additionalProperties") return [key, portableSchema(value)];
        return [key, value];
      }),
  );
}

const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];

/** The lowest effort level the model offers at or above the wanted one, else its highest. */
export function pickEffort(wanted = "high", offered = []) {
  if (!offered.length || offered.includes(wanted)) return offered.length ? wanted : undefined;
  const steps = EFFORTS.filter((step) => offered.includes(step));
  return (
    steps.find((step) => EFFORTS.indexOf(step) >= EFFORTS.indexOf(wanted)) ?? steps.at(-1) ?? offered.at(-1)
  );
}

// ------------------------------------------------------------ tool calls

export function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const RENAMES = {
  exec_command: { command: "cmd", cwd: "workdir", working_directory: "workdir" },
  write_stdin: { input: "chars" },
};

/** Converts a command given as a list of words to one shell line. */
function commandOf(words) {
  if (words.length === 1) return words[0];
  if (/^(?:\/\S*\/)?(?:ba|z|da)?sh$/.test(words[0]) && /^-l?c$/.test(words[1])) return words[2];
  return words
    .map((word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`))
    .join(" ");
}

/**
 * Corrects common mistakes in tool arguments. Codex ignores argument names it does not know,
 * so {"cmd": "rm -rf build", "cwd": "tmp"} would run in the project folder without any
 * error. It also rejects null, "1000" and other near misses that models send often.
 */
export function repairArguments(name, json, schema = {}) {
  let args = parse(json || "{}");
  if (typeof args === "string") args = parse(args); // JSON encoded twice
  if (!isObject(args)) return json || "{}"; // Codex explains the error to the model
  for (const [wrong, right] of Object.entries(RENAMES[name] ?? {})) {
    if (wrong in args && !(right in args)) args[right] = args[wrong];
    if (wrong in args) delete args[wrong];
  }
  if (name === "exec_command") {
    if (Array.isArray(args.cmd)) args.cmd = commandOf(args.cmd.map(String));
    if (!args.sandbox_permissions) delete args.justification; // Codex rejects it without sandbox_permissions
  }
  for (const [key, value] of Object.entries(args)) {
    const { type } = schema.properties?.[key] ?? {};
    if (value === null && !schema.required?.includes(key)) delete args[key];
    if (typeof value !== "string") continue;
    if ((type === "number" || type === "integer") && value.trim() && !Number.isNaN(+value))
      args[key] = +value;
    if (type === "boolean" && /^(?:true|false)$/.test(value)) args[key] = value === "true";
    if (type === "array" && Array.isArray(parse(value))) args[key] = parse(value);
  }
  // Return unchanged arguments as they were sent, because serializing them again rounds long
  // numbers. But some hosts write whole numbers as 300.0, which Codex always rejects.
  const asSent = JSON.stringify(args) === JSON.stringify(parse(json)) && !/\d\.0+\s*[,}\]]/.test(json);
  return asSent ? json : JSON.stringify(args);
}

/**
 * Extracts the patch text from whatever a model wrapped it in, and fixes habits that Codex
 * rejects: line numbers in "@@" headers, context lines without their leading space, and
 * decorated markers. Old lines must still match the file, so a wrong guess fails instead of
 * damaging anything.
 */
export function repairPatch(args) {
  const parsed = parse(args);
  const isPatch = (value) => typeof value === "string" && value.includes("*** Begin Patch");
  const text =
    typeof parsed === "string"
      ? parsed
      : (isObject(parsed) && (Object.values(parsed).find(isPatch) ?? parsed.input)) || args;
  let updating = false;
  return String(text)
    .replace(/^\s*```[^\n]*\n([\s\S]*?)\n?```\s*$/, "$1")
    .split("\n")
    .map((line) => {
      if (line.startsWith("*** ")) {
        updating = line.startsWith("*** Update File: ") || (updating && line.startsWith("*** Move to: "));
        return line.replace(/^(\*\*\* (?:Begin|End) Patch) \*+\s*$/, "$1");
      }
      if (!updating || !line) return line;
      const header = line.match(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@ ?(.*)$/);
      if (header) return `@@ ${header[1]}`.trim();
      return /^(?:[ +-]|@@(?: |$))/.test(line) ? line : ` ${line}`;
    })
    .join("\n");
}

// ----------------------------------------------- tool calls sent as text

/** Markers of tool calls that some hosts occasionally send as part of the text. */
export const LEAKED_CALL = /<\|(?:tool_calls?_(?:section_)?begin|open)\|>|<｜DSML｜|<tool_call>/;
const CALL_END =
  /(?:<\|tool_calls?_(?:section_)?end\|>|<\|close\|>\w*<\|sep\|>|<\/｜DSML｜[^<>]*>|<\/tool_call>)\s*$/;

/**
 * Whether an answer ends in such a call. It is never run, because a page that the model read
 * may have planted it. If text follows, or the same call is in `history`, the model is only
 * quoting it.
 */
export function endsInCall(text, tools, history) {
  const at = text.search(LEAKED_CALL);
  const call = text.slice(at);
  return (
    at >= 0 &&
    CALL_END.test(call) &&
    tools.some((name) => call.includes(name)) &&
    !bare(history).includes(bare(call))
  );
}

/** Keeps only letters and digits, because a page and a quote of it differ in escapes and spacing. */
const bare = (text) => text.replace(/&(?:\w+|#\w+);|\\+(?:u[0-9a-f]{4}|[nrt])|[^\p{L}\p{N}]/giu, "");

/** Normalizes the finish reason, for which hosts use many different words. */
export function readFinish(reason) {
  if (
    /^(?:length|max_tokens|max_output_tokens|max_completion_tokens|model_length|token_limit|model_context_window_exceeded|context_length_exceeded)$/i.test(
      reason,
    )
  )
    return "length";
  if (/^(?:content_filter|sensitive|refusal|safety|blocked|recitation)$/i.test(reason)) return "filter";
  if (/^(?:repeat|repetition|error|network_error|aborted|insufficient_system_resource)/.test(reason))
    return "broken";
  return "stop";
}

// ------------------------------------------------------------- compaction

const userMessage = (text) => ({ type: "message", role: "user", content: [{ type: "input_text", text }] });

const SUMMARY_REQUEST = `The context is nearly full. Write a handoff summary for the model that continues this task. Do not call tools or answer earlier questions. The next step sees only recent user messages and this summary. In the language of the conversation, state:
- the current request, and every rule in force: scope, targets, limits, refused actions, preferences
- what was done, with exact commands, paths, names and the key output or error of each
- findings with their evidence, marked verified or not verified
- what is still unknown
- the next steps in order, starting with the exact next command
Never call something tested or fixed unless a result above shows it.`;
const SUMMARY_INTRO =
  "Earlier parts of this conversation were summarized to save space. This is your own summary. Continue from it, do not redo finished work, and check again whatever it marks as not verified.\n\n";

export const isCompaction = (input) => input.at(-1)?.type === "compaction_trigger";

/**
 * Replaces Codex's own summary request, which leaves out the tool list. Tools come first in
 * the prompt, so the host's cache would not match and the whole history would be billed at
 * full price. This keeps everything in place and only adds one message at the end.
 */
export const spellOutCompaction = (input) =>
  input.map((item) => {
    if (item.type === "compaction_trigger") return userMessage(SUMMARY_REQUEST);
    if (item.type === "compaction") return userMessage(SUMMARY_INTRO + item.encrypted_content);
    return item;
  });

/** Collects the text of a summary and passes it to Codex as the single item it expects. */
export function compactionSink(send) {
  let text = "";
  return (event) => {
    if (event.type === "response.output_text.delta") text += event.delta;
    if (event.type === "response.completed") {
      if (!text.trim()) throw new Error("The model returned an empty summary.");
      send({ type: "response.output_item.done", item: { type: "compaction", encrypted_content: text } });
    }
    if (!/output|reasoning/.test(event.type)) send(event);
  };
}

/** Shortens command output, for a conversation that has outgrown the context window. */
export const shortenResults = (input, limit) => {
  const short = (text) =>
    text.length > limit
      ? `${text.slice(0, limit / 2)}\n… (cut, the conversation is too long) …\n${text.slice(-limit / 2)}`
      : text;
  return input.map((item) =>
    typeof item.output === "string"
      ? { ...item, output: short(item.output) }
      : Array.isArray(item.output)
        ? {
            ...item,
            output: item.output.map((part) => (part.text ? { ...part, text: short(part.text) } : part)),
          }
        : item,
  );
};

const UNSEEN = { type: "input_text", text: "(There is a picture here, but this model cannot see pictures.)" };
const unseen = (parts) =>
  Array.isArray(parts) ? parts.map((part) => (part.type === "input_image" ? UNSEEN : part)) : parts;

/**
 * Adapts a request for a model without vision: removes the tool that opens images, which
 * would only fail, and images that another model has seen.
 */
export const withoutPictures = ({ tools, input, ...body }) => ({
  ...body,
  tools: tools?.filter(({ name }) => name !== "view_image"),
  input: input.map((item) => ({
    ...item,
    ...(item.content && { content: unseen(item.content) }),
    ...(item.output && { output: unseen(item.output) }),
  })),
});

/** Codex forgets that the context window was full, so report a token count that makes it summarize. */
export const askForSummary = (send) => (event) =>
  send(
    event.type === "response.completed"
      ? { ...event, response: { ...event.response, usage: { ...event.response.usage, total_tokens: 1e9 } } }
      : event,
  );

/** Models wrap JSON in text or code fences, so take the last complete object. */
export function parseJson(text) {
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((match) => match[1]);
  const from = text.indexOf("{");
  const candidates = [...fenced.reverse(), text.slice(from, text.lastIndexOf("}") + 1)];
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value === "object") return value;
    } catch {
      // Try the next one.
    }
  }
}
