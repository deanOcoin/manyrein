// Validates the arguments a model sends against the tool's own schema. A near miss with only
// one possible meaning is corrected. For anything else the model gets one error message that
// lists everything to change, instead of one error per attempt.
import { No } from "../reach.mjs";

const KIND = {
  string: "a text",
  integer: "a whole number",
  number: "a number",
  boolean: "true or false",
  array: "a list",
  object: "an object",
};

/** Argument names that models mix up because other harnesses use them. */
const SAME = [
  ["file", "path", "filename", "file_path", "filepath", "file_name"],
  ["files", "paths", "file_paths"],
  ["folder", "dir", "directory", "in"],
  ["command", "cmd", "shell_command", "script", "code"],
  ["query", "q", "search", "search_query", "pattern", "regex", "term", "need"],
  ["url", "address", "link", "uri", "href"],
  ["text", "content", "contents", "value", "input", "body", "data"],
  ["host", "hostname", "domain", "target", "server"],
  ["old", "old_string", "old_str", "old_text", "find"],
  ["new", "new_string", "new_str", "new_text", "replace", "replacement"],
  ["start", "offset", "from", "start_line", "line_start"],
  ["end", "to", "end_line", "line_end"],
  ["n", "number", "ref", "element", "element_id", "index"],
  ["question", "prompt", "message"],
];

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
const plain = (text) =>
  String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const shown = (value) => {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
};

/** Converts a value to the type in the schema, or returns undefined if that is not possible. */
function fit(value, schema) {
  const { type, enum: options, items = {} } = schema;
  if (options)
    return options.includes(value) ? value : options.find((option) => plain(option) === plain(value));
  switch (type) {
    case "string":
      return typeof value === "string"
        ? value
        : typeof value === "object"
          ? JSON.stringify(value, null, 2)
          : String(value);
    case "integer":
    case "number": {
      const number =
        typeof value === "string" && value.trim()
          ? Number(value.trim().replace(/^(\d{1,3})(?:,\d{3})+$/, (all) => all.replaceAll(",", "")))
          : value;
      return typeof number === "number" &&
        Number.isFinite(number) &&
        (type === "number" || Number.isInteger(number))
        ? number
        : undefined;
    }
    case "boolean":
      if (typeof value === "boolean") return value;
      return /^(?:true|yes|1)$/i.test(value) ? true : /^(?:false|no|0)$/i.test(value) ? false : undefined;
    case "array": {
      const list = Array.isArray(value)
        ? value
        : typeof value === "string" && Array.isArray(parse(value))
          ? parse(value)
          : [value];
      const each = list.map((entry) => (items.type || items.enum ? fit(entry, items) : entry));
      return each.includes(undefined) ? undefined : each;
    }
    case "object": {
      const object = typeof value === "string" ? parse(value) : value;
      if (!isObject(object)) return undefined;
      return schema.properties
        ? Object.fromEntries(
            Object.entries(object).map(([key, entry]) => [
              key,
              schema.properties[key] ? (fit(entry, schema.properties[key]) ?? entry) : entry,
            ]),
          )
        : object;
    }
    default:
      return value;
  }
}

/**
 * -> { args, ignored }, or throws an error that lists what the model should change.
 * `ignored` holds the argument names this tool does not have.
 */
export function fitArguments({ input = {}, required = [] }, given) {
  const sent = isObject(given) ? given : (isObject(parse(given)) && parse(given)) || {};
  const args = {};
  const unknown = [];
  const problems = [];
  const take = (name, value) => {
    // An empty string can be intended, for example to delete a line. null and undefined count as
    // missing.
    if (value == null) return;
    const fitted = fit(value, input[name]);
    if (fitted !== undefined) args[name] = fitted;
    else
      problems.push(
        `"${name}" has to be ${input[name].enum ? `one of ${input[name].enum.map((option) => `"${option}"`).join(", ")}` : KIND[input[name].type]}, not ${shown(value)}.`,
      );
  };
  for (const [name, value] of Object.entries(sent)) if (Object.hasOwn(input, name)) take(name, value);
  for (const [name, value] of Object.entries(sent)) {
    if (Object.hasOwn(input, name)) continue;
    const meant = SAME.filter((group) => group.includes(name)).flatMap((group) =>
      group.filter((other) => Object.hasOwn(input, other) && !(other in sent)),
    );
    if (meant.length === 1) take(meant[0], value);
    else unknown.push(name);
  }
  const missing = required
    .filter((name) => !(name in args) || (args[name] === "" && input[name]?.enum))
    .filter((name) => !problems.some((text) => text.startsWith(`"${name}"`)));
  for (const name of missing)
    problems.push(
      `"${name}" is missing${input[name]?.description ? ` (${input[name].description})` : input[name]?.type ? `: ${KIND[input[name].type]}` : ""}.`,
    );
  if (problems.length) {
    const names = Object.keys(input)
      .map((name) => (required.includes(name) ? name : `${name}?`))
      .join(", ");
    throw new No(
      `${problems.join(" ")}${unknown.length ? ` There is no ${unknown.map((name) => `"${name}"`).join(" or ")} here.` : ""} This tool takes: ${names || "nothing"}.`,
    );
  }
  return { args, ignored: unknown };
}
