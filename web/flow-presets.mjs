// The built-in modes as graphs. Each graph shows what its mode does with the models that are
// chosen for it, and a graph that somebody has changed can be compared with them.
// No browser code in here: the server uses the same graphs and the same instructions.
import { tidy } from "./flow-layout.mjs";
import { FILES, KINDS, PICKS, TALK, filesOf, nodeOf, outsOf, readFlow, talkOf } from "./flow-rules.mjs";

/**
 * Draws a graph from its short form: steps by name, and lines such as "Plan > Build" or
 * "Check:failed > Build x3" (at most three times).
 */
export function draw({ id, name, about = "" }, steps, lines) {
  const slug = (title) =>
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  const nodes = [
    { id: "start", kind: "start", name: "Your request" },
    ...Object.entries(steps).map(([title, step]) => ({ id: slug(title), name: title, ...step })),
  ];
  const find = (title) => nodes.find((node) => node.name === title.trim());
  const edges = lines.flatMap((line) => {
    const stops = line.split(" > ");
    return stops.slice(1).map((stop, n) => {
      const [title, out] = stops[n].replace(/ x\d+$/, "").split(":");
      const [, goal, max] = stop.replace(/:.*$/, "").match(/^(.*?)(?: x(\d+))?$/);
      const node = title === "Request" ? nodes[0] : find(title);
      return {
        from: node.id,
        out: out ?? outsOf(node)[0],
        to: find(goal).id,
        ...(max && { max: Number(max) }),
      };
    });
  });
  return tidy(readFlow({ id, name, about, nodes, edges }));
}

/**
 * What the modes tell their models. {{places}} are filled in when a step starts. The graphs
 * show the same words, so what you read there is what is sent.
 */
export const TOLD = {
  lead: "You lead this work and have a cheaper helper, available through ask_helper. You own the plan, every decision, anything ambiguous, and the final review. Hand over searching, routine edits and test runs in as few, well-specified briefs as you can; do small or delicate things yourself. Check what the helper changed before you rely on it.",
  attempt:
    "The work counts as done when this command succeeds: `{{command}}`. The app runs it after each of your turns. Never weaken, skip or delete the check to make it pass.",
  repair:
    "The check still fails. Output of `{{command}}`:\n\n<output>\n{{check}}\n</output>\n\nFind the cause before changing anything, then fix it.",
  fresh:
    "Another model tried and failed; its changes were removed. The last output of the check, as a hint:\n\n<output>\n{{check}}\n</output>",
  plan: "Plan this request; someone else will carry it out. Read the project first. Reply with: the goal in one sentence; numbered steps naming the exact files to change and what changes in each; how to check the result with the project's own commands; anything unclear, and the assumption you made. Do not write the code.",
  build:
    "A planner has read the project and suggests this plan. Follow it, but trust the code over the plan where they disagree, and say so.",
  check:
    "Try to prove this finished work wrong. You did not write it, and this is a throwaway copy, so you may run anything and write files. Read the code around the changes, run the project's checks, and write a small reproducer for anything you suspect.\n\n<changes>\n{{changes}}\n</changes>\n\nLook for: parts of the request that are missing, bugs, broken callers, and things changed that nobody asked for. Ignore style. Only report problems you have shown or can point to in the code.",
  fix: "A reviewer checked the result and found these problems. Fix the ones that are real; if one is wrong, explain why.",
  tests:
    "Write tests for this request before anyone builds it. Read the project first and use its own test setup, so that `{{command}}` runs them. Test behavior a user could notice, including edge cases and errors, not how it is built. Create or change test files only. Do not build the feature: the tests must fail now because the feature is missing, not because of a typo. Finish with one line for every test, old and new, in plain language for someone who will not read the code.",
  locked:
    "Tests for this already exist and currently fail. They are read-only for you. If a test contradicts the request, stop and say so instead of working around it.",
  member:
    "Answer on your own; you can read the project but not change it. Give your answer first, then your reasons, then how sure you are and what would change your mind.",
  chair:
    'Other models answered this independently. Check what they say against the project where you can; a majority can be wrong. Write one answer for the user. Then add a section "Where they disagreed" with each real disagreement, who has the better argument and why. If they agreed, say so in one line.',
  scout:
    "Map what is worth testing in this engagement. Look at the project folder and, lightly, at the in-scope targets. Do not try to exploit anything yet. Pick up to 4 areas where a real weakness is most likely, for example access control, injection, session handling, secrets, unsafe deserialization, dependencies or configuration.",
  hunt: "Test one area of this engagement and nothing else.\n\n{{item}}\n\nRecord every issue you can demonstrate with report_finding. Finish with what you tested, what you found, and what you checked and found clean.",
  hunted:
    "The hunt is over. Write a short summary for the user: what was tested, what is confirmed and how bad it is, what was rejected and why, and what was not covered.",
  repairFinding:
    "Fix this confirmed security finding in the project.\n\n{{item}}\n\nFix the root cause, not just this one input, and look for the same mistake elsewhere. Add or update a test that fails without the fix.",
};

const model = (prompt, more) => ({ kind: "model", prompt, ...more });
/** `role`: whose model does it. Without one, it is the main model. */
const by = (role) => ({ roles: { model: role } });

/** Attempts and checks in turns. A stronger model, if there is one, starts over after two failures. */
const attempts = (first, stronger) => ({
  steps: {
    [first]: model(TOLD.attempt),
    Check: { kind: "check" },
    Repair: model(TOLD.repair),
    ...(stronger && {
      "Fresh start": model(`${TOLD.attempt}\n\n${TOLD.fresh}`, { clean: true, ...by("stronger") }),
      "Check again": { kind: "check" },
      "Repair again": model(TOLD.repair, by("stronger")),
    }),
  },
  lines: [
    `${first} > Check`,
    `Check:failed > Repair x${stronger ? 1 : 5} > Check`,
    ...(stronger
      ? ["Check:failed > Fresh start > Check again", "Check again:failed > Repair again x3 > Check again"]
      : []),
  ],
});

/** The graph of each mode, by its id. `models` are the ones chosen for its roles. */
const GRAPHS = {
  solo: () => ({ steps: { Work: model("") }, lines: ["Request > Work"] }),
  lead: () => ({
    steps: { Lead: model(TOLD.lead, { roles: { helper: "helper" } }) },
    lines: ["Request > Lead"],
  }),
  loop({ stronger }) {
    const { steps, lines } = attempts("Attempt", stronger);
    return { steps, lines: ["Request > Attempt", ...lines] };
  },
  relay: () => ({
    steps: {
      Plan: model(TOLD.plan, { talk: "copy", files: "read", ...by("planner") }),
      Build: model(TOLD.build),
      Check: {
        kind: "decide",
        prompt: TOLD.check,
        files: "copy",
        answers: ["problems", "fine"],
        ...by("checker"),
      },
      Fix: model(TOLD.fix),
    },
    lines: ["Request > Plan > Build > Check", "Check:problems > Fix x1 > Check"],
  }),
  tests({ stronger }) {
    const { steps, lines } = attempts("Build", stronger);
    return {
      steps: {
        "Write tests": model(TOLD.tests, { talk: "copy", lock: true, ...by("tester") }),
        "Do they fail?": { kind: "check", expectFail: true },
        "Right tests?": {
          kind: "ask",
          prompt: "Are these the right tests? They are locked from now on.\n\n{{write tests}}",
          answers: ["Lock them and build", "Stop"],
        },
        "No use": {
          kind: "end",
          prompt:
            "The new tests already pass, so they would prove nothing. Say more precisely what should change.",
        },
        ...steps,
        Build: model(`${TOLD.locked}\n\n${TOLD.attempt}`),
      },
      lines: [
        "Request > Write tests > Do they fail?",
        "Do they fail?:failed > Right tests? > Build",
        "Do they fail?:passed > No use",
        ...lines,
      ],
    };
  },
  race: ({ racer3 }) => ({
    steps: {
      Race: {
        kind: "race",
        prompt: "",
        pick: "me",
        roles: { models: ["main", "second", ...(racer3 ? ["racer3"] : [])], judge: "judge" },
      },
    },
    lines: ["Request > Race"],
  }),
  council: ({ fourth }) => {
    const members = ["second", "third", ...(fourth ? ["fourth"] : [])];
    return {
      steps: {
        ...Object.fromEntries(
          members.map((role, n) => [
            `Member ${n + 1}`,
            model(TOLD.member, { talk: "copy", files: "read", optional: true, ...by(role) }),
          ]),
        ),
        Chair: model(TOLD.chair, { files: "read" }),
      },
      lines: members.map((_, n) => `Request > Member ${n + 1} > Chair`),
    };
  },
  mix: () => ({
    steps: { Work: model("", { roles: { partner: "second" } }) },
    lines: ["Request > Work"],
  }),
  sweep: () => ({
    steps: {
      Scout: model(TOLD.scout),
      "Which areas?": {
        kind: "ask",
        prompt: "Shall these areas be tested? Leave some out, or add your own.",
        answers: ["Start testing", "Stop"],
      },
      Hunt: { kind: "each", prompt: TOLD.hunt, files: "change", together: 4, ...by("hunter") },
      Reproduce: { kind: "verify", ...by("verifier") },
      Summary: model(TOLD.hunted),
    },
    lines: ["Request > Scout > Which areas? > Hunt > Reproduce > Summary"],
  }),
  fix: () => ({
    steps: {
      Fix: { kind: "each", over: "confirmed", prompt: TOLD.repairFinding, files: "change", together: 1 },
      "Attack again": { kind: "verify", retest: true, ...by("verifier") },
    },
    lines: ["Request > Fix > Attack again"],
  }),
  verify: () => ({ steps: { Reproduce: { kind: "verify" } }, lines: ["Request > Reproduce"] }),
};
export const GRAPHED = Object.keys(GRAPHS);

const drawn = new Map();
/**
 * The graph of a built-in mode with its models filled in. In `roles`, a step remembers which
 * of its models belong to a role of the mode: { model: "planner" }.
 */
export function graphOf(id, models = {}) {
  const key = JSON.stringify([id, models]);
  if (drawn.has(key)) return drawn.get(key);
  const { steps, lines } = GRAPHS[id](models);
  const flow = draw({ id, name: id }, steps, lines);
  const pick = (role) => (Array.isArray(role) ? role.map(pick).filter(Boolean) : models[role]);
  const named = new Map(Object.entries(steps));
  const graph = {
    ...flow,
    down: true,
    nodes: flow.nodes.map((node) => {
      const roles = named.get(node.name)?.roles;
      const chosen = Object.fromEntries(
        Object.entries(roles ?? {}).map(([field, role]) => [field, pick(role)]),
      );
      return {
        ...node,
        ...Object.fromEntries(Object.entries(chosen).filter(([, value]) => value?.length)),
        roles: { ...(KINDS[node.kind].fields.includes("model") && { model: "main" }), ...roles },
      };
    }),
  };
  const { nodes } = tidy(graph); // a race is as high as it has racers
  if (drawn.size > 60) drawn.delete(drawn.keys().next().value);
  drawn.set(key, { ...graph, nodes });
  return drawn.get(key);
}

/** A flow in the format of a built-in mode, for the rest of the app. */
export function asMode(entry) {
  const usesMain = entry.nodes.some(
    (node) => ["model", "decide", "each", "verify"].includes(node.kind) && !node.model,
  );
  return {
    id: `flow:${entry.id}`,
    flow: { name: entry.name, base: entry.base, down: true, nodes: entry.nodes, edges: entry.edges },
    own: entry.own,
    base: entry.base,
    group: entry.group,
    name: entry.name,
    tagline: entry.about,
    tip: entry.tip ?? (entry.about || "A graph of your own."),
    cost: entry.cost,
    example: entry.own ? undefined : entry.example,
    security: entry.nodes.some(
      (node) => KINDS[node.kind].security || ["open", "confirmed"].includes(node.over),
    ),
    needsCheck: !entry.own && entry.nodes.some((node) => node.kind === "check" && !node.command?.trim()),
    takesCheck: entry.nodes.some(
      (node) => node.kind === "race" || (node.kind === "check" && !node.command?.trim()),
    ),
    roles: [
      {
        id: "main",
        name: "Main model",
        tip: "Does every step that has no model of its own.",
        optional: !usesMain,
      },
    ],
  };
}

export const OWN = "Yours"; // the group of the user's own versions

// -------------------------------------------------------------- comparing

const PLACES = ["id", "x", "y", "roles"];
const settings = (node) =>
  JSON.stringify(
    Object.entries(node)
      .filter(([key]) => !PLACES.includes(key))
      .sort(),
  );
const lineKey = (edge) => `${edge.from} ${edge.out} ${edge.to} ${edge.max ?? ""}`;

/** Whether two graphs do the same. Where the steps are drawn makes no difference. */
export function sameWork(a, b) {
  if (a.nodes.length !== b.nodes.length || a.edges.length !== b.edges.length) return false;
  const lines = new Set(b.edges.map(lineKey));
  return (
    a.nodes.every((node) => {
      const other = nodeOf(b, node.id);
      return other && settings(node) === settings(other);
    }) && a.edges.every((edge) => lines.has(lineKey(edge)))
  );
}

const isStep = (node) => !["start", "note"].includes(node.kind);
/** Pairs the steps of two graphs: by id, or else by kind and name. -> Map of step to step */
function pairs(before, after) {
  const free = new Set(after.nodes.filter(isStep));
  const found = new Map();
  const match = (fits) => {
    for (const node of before.nodes.filter(isStep)) {
      if (found.has(node)) continue;
      const other = [...free].find((candidate) => candidate.kind === node.kind && fits(node, candidate));
      if (other) (found.set(node, other), free.delete(other));
    }
  };
  match((a, b) => a.id === b.id);
  match((a, b) => a.name.toLowerCase() === b.name.toLowerCase());
  return found;
}

/** How much of two graphs is the same, from 0 to 1. */
function likeness(a, b) {
  const same = pairs(a, b);
  const count = a.nodes.filter(isStep).length + b.nodes.filter(isStep).length;
  const ids = new Map([...same].map(([one, other]) => [one.id, other.id]));
  const lines = new Set(b.edges.map((edge) => `${edge.from} ${edge.to}`));
  const kept = a.edges.filter((edge) =>
    lines.has(`${ids.get(edge.from) ?? edge.from} ${ids.get(edge.to) ?? edge.to}`),
  );
  return count ? (same.size * 2) / count - 0.001 * (a.edges.length + b.edges.length - kept.length * 2) : 0;
}

/**
 * The preset that a graph resembles most, or undefined if none is close. `presets` is
 * [{ id, flow }]. A graph that was made from a preset stays with it while it is still close.
 */
export function closest(flow, presets) {
  const rated = presets
    .map((preset) => ({
      ...preset,
      points: likeness(preset.flow, flow) + (preset.id === flow.base ? 0.25 : 0),
    }))
    .sort((a, b) => b.points - a.points);
  return rated[0]?.points >= 0.5 ? rated[0] : undefined;
}

const LABELS = {
  helper: "helper",
  partner: "partner",
  judge: "judge",
  models: "racers",
  model: "model",
};
/** Stands for a model that nobody has chosen yet, so any model is as good as the preset. */
export const ANY = "*";

/** What was changed in a preset, in plain words. `nameOf` turns the slug of a model into its name. */
export function changesOf(before, after, nameOf = (slug) => slug) {
  const same = pairs(before, after);
  const found = [];
  for (const node of before.nodes.filter(isStep))
    if (!same.has(node)) found.push({ text: `"${node.name}" is gone.` });
  const added = after.nodes.filter((node) => isStep(node) && ![...same.values()].includes(node));
  for (const node of added)
    found.push({ id: node.id, text: `"${node.name}" is new: ${KINDS[node.kind].name}.` });
  for (const [old, now] of same) {
    const say = (text) => found.push({ id: now.id, text });
    const differs = (field) =>
      ![old[field]].flat().includes(ANY) && JSON.stringify(old[field]) !== JSON.stringify(now[field]);
    if (old.name !== now.name) say(`"${old.name}" is called "${now.name}" now.`);
    for (const [field, label] of Object.entries(LABELS)) {
      if (!differs(field)) continue;
      const names = [now[field] ?? []].flat().map(nameOf).join(", ");
      if (field === "model")
        say(names ? `"${now.name}" uses ${names}.` : `"${now.name}" uses the main model.`);
      else
        say(
          names ? `"${now.name}" has another ${label}: ${names}.` : `"${now.name}" has no ${label} any more.`,
        );
    }
    if (differs("prompt")) say(`"${now.name}" has other instructions.`);
    if (differs("command"))
      say(`"${now.name}" runs ${now.command ? `\`${now.command}\`` : "the task's check command"}.`);
    if (differs("tool") || differs("args")) say(`"${now.name}" uses its tool differently.`);
    if (now.kind === "model" && talkOf(old) !== talkOf(now))
      say(`"${now.name}": ${TALK[talkOf(now)][0].toLowerCase()}.`);
    if (filesOf(old) !== filesOf(now)) say(`"${now.name}": ${FILES[filesOf(now)][0].toLowerCase()}.`);
    if (differs("pick")) say(`"${now.name}": ${PICKS[now.pick ?? "judge"][0].toLowerCase()}.`);
    const rest = [
      "effort",
      "answers",
      "over",
      "lines",
      "together",
      "clean",
      "lock",
      "optional",
      "expectFail",
      "retest",
    ];
    if (rest.some(differs)) say(`"${now.name}" has other settings.`);
  }
  // Lines between steps that are in both. What changed around a new or missing step is clear anyway.
  const ids = new Map([["start", "start"], ...[...same].map(([old, now]) => [old.id, now.id])]);
  const moved = new Set([
    ...before.edges
      .filter((edge) => !ids.has(edge.from) || !ids.has(edge.to))
      .flatMap(({ from, to }) => [ids.get(from), ids.get(to)]),
    ...after.edges
      .filter(({ from, to }) => added.some(({ id }) => id === from || id === to))
      .flatMap(({ from, to }) => [from, to]),
  ]);
  const key = (edge) => `${edge.from} ${edge.out} ${edge.to}`;
  const old = new Map(
    before.edges
      .filter((edge) => ids.has(edge.from) && ids.has(edge.to))
      .map((edge) => ({ ...edge, from: ids.get(edge.from), to: ids.get(edge.to) }))
      .map((edge) => [key(edge), edge]),
  );
  const nameNow = (id) => nodeOf(after, id)?.name;
  for (const edge of after.edges) {
    const was = old.get(key(edge));
    old.delete(key(edge));
    if (was && was.max !== edge.max)
      found.push({
        id: edge.from,
        text: `"${nameNow(edge.from)}" leads to "${nameNow(edge.to)}" ${edge.max ? `at most ${edge.max} ${edge.max === 1 ? "time" : "times"}` : "without a limit"}.`,
      });
    else if (!was && !moved.has(edge.from) && !moved.has(edge.to))
      found.push({ id: edge.from, text: `"${nameNow(edge.from)}" now leads to "${nameNow(edge.to)}".` });
  }
  for (const edge of old.values())
    if (!moved.has(edge.from) && !moved.has(edge.to))
      found.push({
        id: edge.from,
        text: `"${nameNow(edge.from)}" no longer leads to "${nameNow(edge.to)}".`,
      });
  return found;
}

/** The steps in a line of text: "Plan → Build → Check". Steps side by side share a place. */
export function inWords(flow) {
  const rows = Map.groupBy(
    flow.nodes.filter((node) => isStep(node) && node.kind !== "end"),
    (node) => node.y,
  );
  return [...rows]
    .sort(([a], [b]) => a - b)
    .map(([, nodes]) => nodes.map((node) => node.name).join(" + "))
    .join(" → ");
}
