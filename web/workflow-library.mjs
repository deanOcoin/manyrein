// Both pickers and the command palette use the same index. A category is a
// browsing aid. Only a graph that requires an engagement sets mode.security.
import { filesOf } from "./flow-rules.mjs";

export const collections = ["All", "Coding", "Research", "Security", "Yours"];
export function category(mode) {
  if (mode.own) return "Yours";
  if (mode.security || ["Security", "Defense"].includes(mode.group)) return "Security";
  if (mode.group === "Find out" || ["council", "mix"].includes(mode.id)) return "Research";
  return "Coding";
}

export function section(mode) {
  if (mode.own) return "Yours";
  if (!mode.example) return "Essentials";
  return mode.group === "Defense" ? "Security and resilience" : category(mode);
}

const details = new WeakMap();
export function profile(mode) {
  if (details.has(mode)) return details.get(mode);
  const nodes = mode.flow?.nodes?.filter((node) => !["start", "note"].includes(node.kind)) ?? [];
  const count = nodes.length;
  const kinds = new Set(nodes.map((node) => node.kind));
  const asks = kinds.has("ask");
  const checks = mode.needsCheck || nodes.some((n) => n.kind === "check" && !n.command?.trim());
  const reads =
    count > 0 &&
    nodes.every(
      (n) =>
        ["ask", "end"].includes(n.kind) ||
        (["model", "decide", "each"].includes(n.kind) && filesOf(n) === "read"),
    );
  const icon = checks
    ? "terminal"
    : mode.group === "Defense"
      ? "shield"
      : category(mode) === "Research"
        ? kinds.has("each")
          ? "layers"
          : "search"
        : asks
          ? "steps"
          : reads
            ? "eye"
            : "graph";
  const labels = [
    count && (count === 1 ? "1 step" : count + " steps"),
    reads && "Read only",
    checks && "Needs a check",
    asks && "Asks you",
  ].filter(Boolean);
  const words = [
    mode.name,
    mode.tagline,
    mode.group,
    category(mode),
    mode.tip,
    mode.example,
    ...labels,
    ...nodes.map((n) => n.name),
  ]
    .filter(Boolean)
    .join(" ");
  const result = { labels, icon, index: normalize(words) };
  details.set(mode, result);
  return result;
}

const normalize = (value) =>
  value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export const workflowTerms = (query) => normalize(query).split(" ").filter(Boolean);

export function matching(query, filter = "All") {
  const terms = workflowTerms(query);
  return (mode) =>
    (filter === "All" || category(mode) === filter) &&
    terms.every((term) => profile(mode).index.includes(term));
}
