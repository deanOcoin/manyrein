// What each model family needs to work well as an agent. Codex is tuned for
// GPT models only; these are the corrections other families need.

// Security models often hide what they are built on, so the base the host
// reports is checked too. Some aliases change their base without notice.
const FAMILIES = [
  ["gpt-oss", /gpt-oss/],
  ["deepseek", /deepseek|orcacyber-flash-1/],
  ["kimi", /kimi|(?:^|[^a-z0-9])k3(?:[.-]|$)/],
  ["glm", /(?:^|[^a-z])glm/],
  ["minimax", /minimax/],
  ["qwen", /qwen|qwq/],
];
export const familyOf = ({ id, basis = "" }) =>
  FAMILIES.find(([, pattern]) => pattern.test(`${id} ${basis}`.toLowerCase()))?.[0];

// The makers' own settings. Other hosts often default to top_p 1.0: on the
// same Kimi server, 88 instead of 75 of 113 coding tasks were solved with
// these values (DeepSWE, p = 0.029). The makers' own APIs already use them.
const SAMPLING = {
  kimi: { temperature: 1, top_p: 0.95 },
  glm: { temperature: 1, top_p: 0.95 },
  deepseek: { temperature: 1, top_p: 0.95 },
  qwen: { temperature: 1, top_p: 0.95, top_k: 20 },
  minimax: { temperature: 1, top_p: 0.95, top_k: 40 },
};

// These refuse a history in which an earlier thinking field is missing.
const NEEDS_THINKING = ["kimi", "deepseek"];

// Text in a file can spell a model's control tokens. The host then rejects the
// request, and every later one too, because the history is sent again.
const CONTROL_TOKENS = {
  deepseek: [/<｜/g, "<|"],
  "gpt-oss": [/<\|(?=(?:start|end|message|channel|constrain|return|call)\|>)/g, "<\\|"],
};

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

/** Turns a plain Chat Completions request into the one this model wants. */
export function tune(request, { host, model, effort, maxOutput, session }) {
  const family = familyOf(model);
  const sampling = Object.entries(SAMPLING[family] ?? {}).filter(
    ([name]) => !host.maker && model.params?.includes(name),
  );
  return {
    ...request,
    model: model.id,
    messages: request.messages.map((message) =>
      tuneMessage(message, family, host.thinking === undefined ? "reasoning_content" : host.thinking),
    ),
    max_tokens: maxOutput,
    ...Object.fromEntries(sampling),
    ...(effort && model.efforts?.length && host.effort(pickEffort(effort, model.efforts))),
    // Keeps a conversation on the machine that already has it cached.
    ...(host.session && session && { [host.session]: session }),
  };
}

const SCHEMA_KEYS = ["type", "description", "properties", "required", "additionalProperties", "items", "enum", "anyOf", "$ref", "$defs"];

/**
 * Extra tools bring schemas with keywords that strict hosts reject, and one
 * rejected schema fails the whole request. This keeps the common subset.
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
    if (others.length) Object.assign(source, { type: undefined, anyOf: [first, ...others].map((name) => ({ type: name })) });
  }
  if (source.anyOf) delete source.type;
  const each = (map) => Object.fromEntries(Object.entries(map).map(([key, value]) => [key, portableSchema(value)]));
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

/** The smallest step the model has at or above the wish, else its highest. */
export function pickEffort(wanted = "high", offered = []) {
  if (!offered.length || offered.includes(wanted)) return offered.length ? wanted : undefined;
  const steps = EFFORTS.filter((step) => offered.includes(step));
  return steps.find((step) => EFFORTS.indexOf(step) >= EFFORTS.indexOf(wanted)) ?? steps.at(-1) ?? offered.at(-1);
}

// ------------------------------------------------------------ tool calls

function parse(text) {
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

/**
 * Codex ignores argument names it does not know, so {"cmd": "rm -rf build",
 * "cwd": "tmp"} would run in the project folder without any error. It also
 * refuses null, "1000" and other near misses that models send often.
 */
export function repairArguments(name, json, schema = {}) {
  let args = parse(json || "{}");
  if (typeof args === "string") args = parse(args); // encoded twice
  if (!isObject(args)) return json || "{}"; // Codex explains this to the model
  for (const [wrong, right] of Object.entries(RENAMES[name] ?? {})) {
    if (wrong in args && !(right in args)) args[right] = args[wrong];
    if (wrong in args) delete args[wrong];
  }
  if (name === "exec_command") {
    if (Array.isArray(args.cmd)) args.cmd = /^-l?c$/.test(args.cmd[1]) ? args.cmd[2] : args.cmd.map((word) => (/[\s"'`$;&|<>()*?#\\]/.test(word) ? `'${word.replaceAll("'", `'\\''`)}'` : word)).join(" ");
    if (!args.sandbox_permissions) delete args.justification; // refused on its own
  }
  for (const [key, value] of Object.entries(args)) {
    const { type } = schema.properties?.[key] ?? {};
    if (value === null && !schema.required?.includes(key)) delete args[key];
    if (typeof value !== "string") continue;
    if ((type === "number" || type === "integer") && value.trim() && !Number.isNaN(+value)) args[key] = +value;
    if (type === "boolean" && /^(?:true|false)$/.test(value)) args[key] = value === "true";
    if (type === "array" && Array.isArray(parse(value))) args[key] = parse(value);
  }
  // Unchanged arguments go through as sent: re-writing them rounds long numbers.
  return JSON.stringify(args) === JSON.stringify(parse(json)) ? json : JSON.stringify(args);
}

/**
 * The patch text out of whatever a model wrapped it in, without the habits
 * Codex refuses: line numbers in "@@" headers, context lines that lost their
 * leading space, and decorated markers. Old lines must still match the file,
 * so a wrong guess fails instead of damaging anything.
 */
export function repairPatch(args) {
  const parsed = parse(args);
  const isPatch = (value) => typeof value === "string" && value.includes("*** Begin Patch");
  const text = typeof parsed === "string" ? parsed : (isObject(parsed) && (Object.values(parsed).find(isPatch) ?? parsed.input)) || args;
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

/** Reads <name>value</name> style arguments; `isText` keeps strings as they are. */
function pairs(text, pattern, isText) {
  const args = {};
  for (const [, key, kind, value] of text.matchAll(pattern)) {
    args[key] = isText(key, kind) ? value : (parse(value) ?? value);
  }
  return args;
}

const FORMATS = [
  // Kimi K2
  [/<\|tool_call_begin\|>\s*(?:functions\.)?([\w-]+?)(?::\d+)?\s*<\|tool_call_argument_begin\|>\s*([\s\S]*?)\s*<\|tool_call_end\|>/g, parse],
  // Kimi K3
  [/<\|open\|>call tool="([^"]+)"[^<]*<\|sep\|>([\s\S]*?)<\|close\|>call<\|sep\|>/g, (body) => pairs(body, /<\|open\|>argument key="([^"]+)" type="([^"]+)"<\|sep\|>([\s\S]*?)<\|close\|>argument<\|sep\|>/g, (_key, type) => type === "string")],
  // DeepSeek V4
  [/<｜DSML｜ ?invoke name="([^"]+)">([\s\S]*?)<\/｜DSML｜ ?invoke>/g, (body) => pairs(body, /<｜DSML｜ ?parameter name="([^"]+)" string="(true|false)">([\s\S]*?)<\/｜DSML｜ ?parameter>/g, (_key, type) => type === "true")],
  // GLM
  [/<tool_call>\s*([\w.-]+)\s*(<arg_key>[\s\S]*?)<\/tool_call>/g, (body, isText) => pairs(body, /<arg_key>([\s\S]*?)<\/arg_key>\s*<arg_value>()([\s\S]*?)<\/arg_value>/g, isText)],
  // Qwen and Hermes
  [/<tool_call>\s*()(\{[\s\S]*?\})\s*<\/tool_call>/g, parse],
];
export const LEAKED_CALL = /<\|(?:tool_calls?_(?:section_)?begin|open)\|>|<｜DSML｜|<tool_call>/;

/**
 * Calls a host failed to separate from the text. A file or web page can contain
 * exactly this markup to make a model repeat it, so nothing is run if the call
 * already appears anywhere in `history`.
 */
export function recoverCalls(text, schemas, history = "") {
  for (const [pattern, read] of FORMATS) {
    const calls = [];
    const found = [...text.matchAll(pattern)];
    // A leaked call ends the answer. Text after it means the model is quoting.
    const rest = found.length ? text.slice(found.at(-1).index + found.at(-1)[0].length) : "";
    if (rest.replace(/<[^<>]*>|\s/g, "")) continue;
    for (const [raw, name, body] of found) {
      let args = read(body, (key) => (schemas.get(name)?.properties?.[key]?.type ?? "string") === "string");
      const tool = name || args?.name;
      if (!name) args = args?.arguments ?? args?.parameters;
      const known = schemas.get(tool);
      const complete = isObject(args) && known && (known.required ?? []).every((key) => key in args);
      if (!complete || bare(history).includes(bare(raw))) return [];
      calls.push({ name: tool, arguments: JSON.stringify(args) });
    }
    if (calls.length) return calls;
  }
  return [];
}

/** A page and a quote of it differ in escapes and spacing; letters and digits stay. */
const bare = (text) => text.replace(/&(?:\w+|#\w+);|\\+(?:u[0-9a-f]{4}|[nrt])|[^\p{L}\p{N}]/giu, "");

/** How an answer ended, in the hosts' many words for it. */
export function readFinish(reason) {
  if (/^(?:length|max_tokens|model_length)$/.test(reason)) return "length";
  if (/^(?:content_filter|sensitive)$/.test(reason)) return "filter";
  if (reason === "model_context_window_exceeded") return "overflow";
  if (/^(?:repeat|repetition|error|network_error|aborted|insufficient_system_resource)/.test(reason)) return "broken";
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
 * Codex's own summary request drops the tool list. Tools come first in the
 * prompt, so the host would have to read the whole history again at full
 * price. This keeps everything in place and only adds one message at the end.
 */
export const spellOutCompaction = (input) =>
  input.map((item) => {
    if (item.type === "compaction_trigger") return userMessage(SUMMARY_REQUEST);
    if (item.type === "compaction") return userMessage(SUMMARY_INTRO + item.encrypted_content);
    return item;
  });

/** Collects a summary and hands it to Codex as the single item it expects. */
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

/** Models wrap JSON in prose or fences; take the last complete object. */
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
