// The structure of a flow and the rules for a valid one. No browser code in here: the editor
// uses it for drawing, and the server for checking and running flows.
//
// A flow: { id, name, about, base, nodes, edges }
//   base: the preset it was made from
// A node: { id, kind, name, x, y, … the fields of its kind }
// An edge: { from, out, to, max }
//   out: one of the outputs of `from`
//   max: how often an edge that goes back can be taken, then the other edges are used

export const LIMITS = { nodes: 60, edges: 150, text: 8000, rounds: 20, side: 12 };

/** The kinds of steps. `fields` lists what the editor offers, in this order. */
export const KINDS = {
  start: {
    name: "Your request",
    icon: "send",
    about: "Where the flow begins: the message you write in the task.",
    fields: [],
  },
  model: {
    name: "Model step",
    icon: "layers",
    about: "One model does one piece of work.",
    fields: ["model", "prompt", "talk", "files", "effort", "helper", "partner", "clean", "lock", "optional"],
  },
  each: {
    name: "For each",
    icon: "steps",
    about: "Does the same for every item of a list, side by side.",
    fields: ["model", "over", "lines", "prompt", "files", "together", "effort"],
  },
  race: {
    name: "Race",
    icon: "flag",
    about: "Several models try the same in copies of the folder. The best result is kept.",
    fields: ["models", "prompt", "pick", "judge"],
  },
  check: {
    name: "Check",
    icon: "terminal",
    about: "Runs a command. Success and failure go different ways.",
    fields: ["command", "expectFail"],
  },
  decide: {
    name: "Decide",
    icon: "help",
    about: "A model looks into one question, and its answer picks the way.",
    fields: ["model", "prompt", "answers", "files"],
  },
  ask: {
    name: "Ask me",
    icon: "eye",
    about: "Waits for your decision, and passes on what you write.",
    fields: ["prompt", "answers"],
  },
  tool: {
    name: "Tool",
    icon: "gear",
    about: "Uses one of the app's tools directly. Costs no model time.",
    fields: ["tool", "args", "optional"],
  },
  verify: {
    name: "Reproduce findings",
    icon: "shield",
    about: "A fresh model tries to disprove every open finding of the engagement.",
    fields: ["model", "retest"],
    security: true,
  },
  end: {
    name: "Finish",
    icon: "check",
    about: "Ends this branch with a line for you. Not required.",
    fields: ["prompt"],
  },
  note: { name: "Note", icon: "file", about: "A note to yourself. It does nothing.", fields: ["prompt"] },
};

/**
 * Options of a model step: what it knows of the conversation (TALK) and what it may do with
 * the files (FILES).
 */
export const TALK = {
  main: [
    "Continues the conversation",
    "Works in the task's main conversation. Your next message goes on from there.",
  ],
  new: [
    "Starts fresh",
    "Sees only its instructions and what the steps before it pass on. Good for an unbiased look.",
  ],
  copy: [
    "Knows the conversation",
    "Gets a copy of the conversation so far, but what it says stays out of it.",
  ],
};
export const FILES = {
  change: ["Changes files", "Works in your folder, within the access you gave the task."],
  read: ["Only reads", "Cannot change anything."],
  copy: [
    "Works in a copy",
    "May run and change anything in a throwaway copy of the folder. Nothing of it is kept.",
  ],
};
export const OVER = {
  list: ["The list from the step before", "The app asks that step to end with a list."],
  lines: ["Items you write", "One per line."],
  files: ["Changed files", "Every file this request has changed so far."],
  open: ["Findings nobody has checked", "Security findings of the engagement that are not verified."],
  confirmed: ["Confirmed findings", "Security findings of the engagement that were reproduced."],
};
export const PICKS = {
  judge: [
    "A judge suggests, the best wins",
    "Results that fail your check are out. A judge compares the rest twice, in both orders.",
  ],
  first: [
    "The first that passes your check",
    "Stops the others as soon as one passes. Needs a check command.",
  ],
  me: ["I choose", "Shows you the results and waits."],
};

/** The outputs of a step. Each can lead to other steps. */
export function outsOf(node) {
  if (["end", "note"].includes(node.kind)) return [];
  if (node.kind === "check") return ["passed", "failed"];
  if (["decide", "ask"].includes(node.kind)) return answersOf(node);
  if (["model", "tool"].includes(node.kind) && node.optional) return ["done", "failed"];
  return ["done"];
}

export const answersOf = (node) => {
  const given = (node.answers ?? []).map((answer) => String(answer).trim()).filter(Boolean);
  return given.length ? [...new Set(given)] : node.kind === "ask" ? ["Go on", "Stop"] : ["yes", "no"];
};

/**
 * Model steps run in the task's main conversation by default. One that works in a copy of
 * the folder cannot, because the next step would rely on changes that are gone.
 */
export const talkOf = (node) => {
  if (node.kind !== "model") return "new";
  const talk = node.talk ?? "main";
  return talk === "main" && node.files === "copy" ? "copy" : talk;
};
export const filesOf = (node) => node.files ?? (node.kind === "model" ? "change" : "read");
/** What a step may do with the files, as offered in the editor. Only looking into a question changes nothing. */
export const filesFor = ({ kind }) =>
  Object.fromEntries(Object.entries(FILES).filter(([id]) => kind !== "decide" || id !== "change"));

const RESERVED = {
  request: "What you asked for",
  last: "What the steps before this one said",
  changes: "Everything that was changed in the folder since the request, as a diff",
  check: "What the last check printed",
  command: "The command of the next check",
  item: 'The item a "For each" step works on',
  comment: 'What you wrote at the last "Ask me"',
};
export const VARIABLES = RESERVED;
export const PLACE = /\{\{\s*([^{}]{1,80}?)\s*\}\}/g;

/** The step names that a text refers to, in lower case. */
export const mentions = (text = "") =>
  new Set([...String(text).matchAll(PLACE)].map(([, name]) => name.toLowerCase()));

export const nodeOf = (flow, id) => flow.nodes.find((node) => node.id === id);

// Every change of a flow makes new lists, so what was worked out for a list stays right.
const indexes = new WeakMap(); // the edges of a flow -> { from, to }, both Maps of step id to edges
function indexOf({ edges }) {
  if (!indexes.has(edges))
    indexes.set(edges, {
      from: Map.groupBy(edges, (edge) => edge.from),
      to: Map.groupBy(edges, (edge) => edge.to),
    });
  return indexes.get(edges);
}
export const from = (flow, id, out) => {
  const edges = indexOf(flow).from.get(id) ?? [];
  return out === undefined ? edges : edges.filter((edge) => edge.out === out);
};
export const into = (flow, id) => indexOf(flow).to.get(id) ?? [];

/** All steps that can come after `id`. `open(edge)` says whether an edge can still be taken. */
export function after(flow, id, open = () => true, until) {
  const seen = new Set();
  const next = [id];
  while (next.length) {
    for (const edge of from(flow, next.pop())) {
      if (seen.has(edge.to) || !open(edge)) continue;
      seen.add(edge.to);
      if (edge.to !== until) next.push(edge.to);
    }
  }
  return seen;
}

/** Whether an edge closes a loop. The editor then suggests a limit for it. */
export const closesLoop = (flow, edge) =>
  edge.from === edge.to ||
  after({ ...flow, edges: flow.edges.filter((other) => other !== edge) }, edge.to).has(edge.from);

/**
 * Pairs of steps that can run at the same time, because their branches do not wait for each
 * other. -> (a, b) => boolean
 */
function sideBySide(flow) {
  const later = new Map(flow.nodes.map(({ id }) => [id, after(flow, id)]));
  const reaches = (edge, id) => edge.to === id || later.get(edge.to)?.has(id);
  // Limited return paths take priority over ordinary paths. A choice can
  // fork along several edges of one result, never along different results.
  const forks = flow.nodes.flatMap((node) =>
    outsOf(node).flatMap((out) => {
      const edges = from(flow, node.id, out);
      return [edges.filter(edge => edge.max), edges.filter(edge => !edge.max)]
        .filter(group => group.length > 1);
    }),
  );
  // After a join, only one copy of the following decision runs. A fork
  // before that join cannot make two mutually exclusive answers concurrent.
  // Cache the reachable set with each possible join blocked, per fork.
  const bypass = new Map();
  function separate(edges, a, b) {
    if (!edges.some(one => reaches(one, a) && edges.some(other => other !== one && reaches(other, b))))
      return false;
    const origin = edges[0].from;
    if (!bypass.has(edges)) bypass.set(edges, new Map());
    const routes = bypass.get(edges);
    for (const [id, descendants] of later) {
      if (id === origin || !descendants.has(a) || !descendants.has(b)) continue;
      if (!routes.has(id))
        routes.set(id, after(flow, origin, edge => edge.from !== origin || edges.includes(edge), id));
      const without = routes.get(id);
      if (!without.has(a) && !without.has(b)) return false;
    }
    return true;
  }
  return (a, b) =>
    a !== b &&
    !later.get(a.id).has(b.id) &&
    !later.get(b.id).has(a.id) &&
    forks.some(edges => separate(edges, a.id, b.id));
}

/**
 * Finds what is wrong with a flow: [{ id, text, stops }]. `id` is the step it is about,
 * `text` is shown to the user, and `stops` means that the flow cannot run like this.
 * `world`: { model(slug), tool(id), check, engagement } as far as they are known.
 */
export function problemsOf(flow, world = {}) {
  const found = [];
  const say = (node, text, stops = true) => found.push({ id: node?.id, text, stops });
  const starts = flow.nodes.filter((node) => node.kind === "start");
  if (starts.length !== 1) say(starts[1], 'A graph needs exactly one "Your request".');
  if (!starts.length) return found;
  if (!from(flow, starts[0].id).length) say(starts[0], "Connect your request to a first step.");
  const reached = after(flow, starts[0].id);
  const names = new Map();
  for (const node of flow.nodes) {
    if (["start", "note"].includes(node.kind)) continue;
    const kind = KINDS[node.kind];
    if (!reached.has(node.id)) {
      say(node, "Nothing leads to this step, so it never runs.", false);
      continue;
    }
    const name = node.name.trim().toLowerCase();
    if (names.has(name)) say(node, `Two steps are called "${node.name}". Give each its own name.`, false);
    if (Object.hasOwn(RESERVED, node.name.trim()))
      say(
        node,
        `{{${node.name.trim()}}} already stands for something else: ${RESERVED[node.name.trim()].toLowerCase()}. Give this step another name.`,
        false,
      );
    names.set(name, node);
    const needs = kind.fields.includes("model") || (node.kind==="race" && node.pick!=="first");
    const primary = (node.kind==="race" ? node.judge : node.model) ?? world.main;
    if (needs && !primary && "main" in world) say(node,"Choose a model for this step.");
    const models = [needs && primary, node.helper, node.partner, ...(node.models ?? [])].filter(Boolean);
    for (const slug of new Set(models)) {
      if (world.model && !world.model(slug))
        say(node, `"${slug}" is not available. Add a key for its host or choose another model.`);
      else for (const issue of world.compatibility?.(slug) ?? []) say(node,issue.text,issue.stops);
    }
    if (node.kind === "race" && (node.models ?? []).filter(Boolean).length < 2)
      say(node, "Choose at least two models for the race.");
    if (node.kind === "race" && node.pick === "first" && "check" in world && !world.check)
      say(node, '"The first that passes" needs a check command.');
    if (node.kind === "check" && !node.command?.trim() && "check" in world && !world.check)
      say(node, 'Write the command here, or set "Done when this passes" in the task.');
    if (node.kind === "decide" && !node.prompt?.trim())
      say(node, "Write the question that the model has to answer.");
    if (node.kind === "each" && node.over === "lines" && !node.lines?.trim())
      say(node, "Write the items, one per line.");
    if (
      node.kind === "each" &&
      (node.over ?? "list") === "list" &&
      into(flow, node.id).some((edge) => edge.from === starts[0].id)
    )
      say(
        node,
        "This works on a list in your request, so write one there: one item per line, each with a dash in front.",
        false,
      );
    if (node.kind === "each" && !node.prompt?.trim())
      say(node, "Say what to do with each item. {{item}} stands for it.");
    if (node.kind === "tool" && !node.tool) say(node, "Choose a tool.");
    if (node.kind === "tool" && node.tool && world.tool && !world.tool(node.tool))
      say(node, `There is no tool "${node.tool}" here.`);
    const needsScope =
      kind.security ||
      ["open", "confirmed"].includes(node.over) ||
      world.tool?.(node.tool)?.reach === "target";
    if (needsScope && "engagement" in world && !world.engagement)
      say(node, "This step needs a security engagement.");
    if (["decide", "ask"].includes(node.kind) || node.kind === "check") {
      for (const out of outsOf(node))
        if (
          !from(flow, node.id, out).length &&
          !(node.kind === "check" && out === "passed") &&
          !/^(?:stop|no|fine|ok|done)$/i.test(out)
        )
          say(node, `Nothing comes after "${out}", so the flow ends there.`, false);
    }
    const known = new Set([
      ...Object.keys(RESERVED),
      ...flow.nodes.map((other) => other.name?.trim().toLowerCase()),
    ]);
    for (const text of [node.prompt, ...Object.values(node.args ?? {})])
      for (const word of mentions(text))
        if (!known.has(word)) say(node, `{{${word}}} stands for nothing. Use the name of a step.`, false);
  }
  // A loop is fine as long as one of its edges has a limit.
  const free = { ...flow, edges: flow.edges.filter((edge) => !edge.max) };
  for (const edge of free.edges)
    if (edge.from === edge.to || after(free, edge.to).has(edge.from)) {
      say(nodeOf(flow, edge.from), "This loop could go on forever. Set how often the way back may be taken.");
      break;
    }
  const atOnce = sideBySide(flow);
  const writers = flow.nodes.filter(
    (node) => reached.has(node.id) && ["model", "each"].includes(node.kind) && filesOf(node) === "change",
  );
  for (const [i, a] of writers.entries())
    for (const b of writers.slice(i + 1))
      if (atOnce(a, b))
        say(
          b,
          `"${a.name}" and "${b.name}" can change the same files at the same time. Let one of them only read, or put one after the other.`,
          false,
        );
  // The winner of a race takes over the main conversation.
  const talkers = flow.nodes.filter(
    (node) => reached.has(node.id) && (talkOf(node) === "main" || node.kind === "race"),
  );
  for (const [i, a] of talkers.entries())
    for (const b of talkers.slice(i + 1))
      if (atOnce(a, b))
        say(
          b,
          `"${a.name}" and "${b.name}" cannot both use the main conversation at the same time. Let one of them start fresh.`,
        );
  return found;
}

// ---------------------------------------------------------------- reading

const text = (value, limit = LIMITS.text) => (value == null ? undefined : String(value).slice(0, limit));
const oneOf = (value, table) => (Object.hasOwn(table, value) ? value : undefined);
const whole = (value, low, high) =>
  Number.isFinite(+value) && value !== "" && value != null
    ? Math.min(high, Math.max(low, Math.round(+value)))
    : undefined;

/** Reads one field of a step and drops invalid values. */
const READ = {
  model: (value) => text(value, 200),
  helper: (value) => text(value, 200),
  partner: (value) => text(value, 200),
  judge: (value) => text(value, 200),
  models: (value) =>
    Array.isArray(value)
      ? value
          .map((slug) => text(slug, 200))
          .filter(Boolean)
          .slice(0, 5)
      : undefined,
  prompt: (value) => text(value),
  lines: (value) => text(value),
  command: (value) => text(value, 2000),
  tool: (value) => text(value, 60),
  args: (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : undefined),
  answers: (value) =>
    Array.isArray(value)
      ? value
          .map((answer) => text(answer, 60)?.trim())
          .filter(Boolean)
          .slice(0, 6)
      : undefined,
  effort: (value) => oneOf(value, { low: 1, medium: 1, high: 1, max: 1 }),
  talk: (value) => oneOf(value, TALK),
  files: (value) => oneOf(value, FILES),
  over: (value) => oneOf(value, OVER),
  pick: (value) => oneOf(value, PICKS),
  together: (value) => whole(value, 1, LIMITS.side),
  clean: Boolean,
  lock: Boolean,
  optional: Boolean,
  expectFail: Boolean,
  retest: Boolean,
};

/**
 * Reads a flow from a file or from the browser and keeps only known fields. Throws errors
 * that can be shown to the user.
 */
export function readFlow(given) {
  if (!Array.isArray(given?.nodes) || !Array.isArray(given?.edges))
    throw new Error("This is not a graph of this app.");
  if (given.nodes.length > LIMITS.nodes || given.edges.length > LIMITS.edges)
    throw new Error(`A graph can have at most ${LIMITS.nodes} steps.`);
  const ids = new Set();
  const nodes = given.nodes.map((node) => {
    if (!Object.hasOwn(KINDS, node?.kind))
      throw new Error(`There is no kind of step called "${text(node?.kind, 40)}".`);
    const id = text(node.id, 40);
    if (!id || ids.has(id) || /[/\\"'<>\0-\x1f]/.test(id)) throw new Error("Every step needs its own id.");
    ids.add(id);
    const fields = KINDS[node.kind].fields
      .map((name) => [name, READ[name](node[name])])
      .filter(([, value]) => value !== undefined && value !== false && value !== "")
      .filter(([name, value]) => name !== "files" || Object.hasOwn(filesFor(node), value));
    return {
      id,
      kind: node.kind,
      name: text(node.name, 60)?.trim() || KINDS[node.kind].name,
      x: whole(node.x, -1e5, 1e5) ?? 0,
      y: whole(node.y, -1e5, 1e5) ?? 0,
      ...Object.fromEntries(fields),
    };
  });
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const seen = new Set();
  const edges = given.edges.flatMap((edge) => {
    const start = byId.get(edge?.from);
    const end = byId.get(edge?.to);
    if (!start || !end || ["start", "note"].includes(end.kind)) return [];
    const outputs = outsOf(start);
    if (!outputs.length) return [];
    // Older graphs omit "done" on ordinary steps. Never guess which branch
    // was intended for a question or a check when an answer is missing.
    const out = outputs.includes(edge.out)
      ? edge.out
      : outputs.length === 1 && outputs[0] === "done" ? "done" : undefined;
    if (!out)
      throw new Error(`The step "${start.name}" needs a valid output. Choose one of ${outputs.join(", ")}.`);
    const key = JSON.stringify([start.id, out, end.id]);
    if (seen.has(key)) return [];
    seen.add(key);
    const max = whole(edge.max, 1, LIMITS.rounds);
    return [{ from: start.id, out, to: end.id, ...(max && { max }) }];
  });
  return {
    id: text(given.id, 40),
    name: text(given.name, 60)?.trim() || "My flow",
    about: text(given.about, 300) ?? "",
    ...(typeof given.base === "string" && { base: text(given.base, 40) }),
    nodes,
    edges,
  };
}
