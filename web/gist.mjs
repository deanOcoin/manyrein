// What a call of a tool was about, in a few words. Used by the page and by the
// server's activity log, so both say the same.
import { visible } from "./command.mjs";

const NAMES = [
  "title",
  "question",
  "need",
  "command",
  "query",
  "pattern",
  "url",
  "files",
  "file",
  "name",
  "symbol",
  "what",
  "path",
  "keys",
  "text",
  "host",
  "domain",
  "target",
  "scanner",
  "package",
  "id",
  "repo",
  "topic",
  "brief",
  "words",
  "menu",
  "app",
];
const flat = (value) =>
  visible(
    Array.isArray(value)
      ? value.map((entry) => (typeof entry === "object" ? JSON.stringify(entry) : entry)).join(", ")
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value),
  )
    .replace(/\s+/g, " ")
    .trim();

export function gist(tool, args) {
  if (!args || typeof args !== "object") return "";
  if (tool === "run_scanner") return `${args.scanner ?? ""} ${args.target ?? ""}`.trim();
  if (args.element != null)
    return [`number ${args.element}`, args.text && `"${flat(args.text)}"`]
      .filter(Boolean)
      .join(": ")
      .slice(0, 300);
  const name =
    NAMES.find((key) => args[key] != null && args[key] !== "") ??
    Object.keys(args).find((key) => ["string", "number"].includes(typeof args[key]));
  return name ? flat(args[name]).slice(0, 300) : "";
}
