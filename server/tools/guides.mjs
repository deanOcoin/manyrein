// Reference material for security work: short guides, checklists that remember what was
// done, and questions for a threat model. Nothing here touches a target.
import { createHash } from "node:crypto";
import { readWeakness } from "../cwe.mjs";
import { No } from "../reach.mjs";
import apps from "./guides-apps.mjs";
import build from "./guides-build.mjs";
import CHECKLISTS from "./guides-checklists.mjs";
import login from "./guides-login.mjs";
import server from "./guides-server.mjs";
import { threatQuestions } from "./guides-threats.mjs";
import web from "./guides-web.mjs";

export const PARTS = [
  ["Web pages and APIs", web],
  ["Signing in", login],
  ["Input on the server", server],
  ["Building and running", build],
  ["Apps, AI, low-level code and reports", apps],
];
export const GUIDES = PARTS.flatMap(([, guides]) => guides);

const plain = (text) =>
  String(text)
    .toLowerCase()
    .replace(/[^a-z0-9.$_]+/g, " ")
    .trim();
const namesOf = ({ id, name, also }) =>
  [id, name, ...name.split(/[(),]/), ...also.split(",")].map(plain).filter(Boolean);

/** Similarity of two words from 0 to 1, by the letter pairs they share, so that a typo matters little. */
function alike(a, b) {
  const pairs = (word) =>
    Array.from({ length: Math.max(0, word.length - 1) }, (_, i) => word.slice(i, i + 2));
  const [one, two] = [pairs(a), pairs(b)];
  const shared = one.filter((pair) => two.includes(pair)).length;
  return one.length && two.length ? (2 * shared) / (one.length + two.length) : Number(a === b);
}

const FILLING = new Set(
  "a an and at do for from how i in into is it my of on or the to with what test testing fix check find".split(
    " ",
  ),
);

/** Finds the guide for a topic, or the closest ones. -> { guide, near } */
export function findGuide(topic) {
  const wanted = plain(topic).slice(0, 200);
  const exact = GUIDES.find((guide) => namesOf(guide).includes(wanted));
  if (exact) return { guide: exact };
  const words = wanted
    .split(" ")
    .filter((word) => word.length > 1 && !FILLING.has(word))
    .slice(0, 12);
  const score = (guide) => {
    const names = namesOf(guide);
    const own = [...new Set(names.flatMap((name) => name.split(" ")))];
    const fits =
      words.reduce(
        (sum, word) =>
          sum + (own.includes(word) ? 2 : Math.max(0, ...own.map((other) => alike(word, other))) ** 3),
        0,
      ) / (words.length || 1);
    return fits + Math.max(...names.map((name) => alike(words.join(" "), name)));
  };
  const near = GUIDES.map((guide) => [score(guide), guide]).sort((a, b) => b[0] - a[0]);
  // Accept the best match only if it is clearly ahead: "sql injecton", "how do I test an
  // upload".
  return near[0][0] > 1.6 && near[0][0] > near[1][0] * 1.35
    ? { guide: near[0][1] }
    : { near: near.slice(0, 5).map(([, guide]) => guide) };
}

const weakness = (number) => {
  const { cwe, weakness: name, owasp } = readWeakness(String(number));
  return { text: `${cwe} ${name}`, owasp: owasp && `OWASP ${owasp}` };
};

function showGuide({ name, text, cwe, refs, tools }, app) {
  const kinds = cwe.map(weakness);
  const sources = [
    ...kinds.map((kind) => kind.text),
    ...new Set(kinds.map(({ owasp }) => owasp).filter(Boolean)),
    ...refs.map((ref) => (/^OWASP/.test(ref) ? ref : `OWASP ${ref}`)),
  ];
  const here = tools.filter((id) => app.tools?.get(id));
  return [
    name,
    text,
    ...(here.length ? [`Tools that help here: ${here.join(", ")}`] : []),
    `References: ${sources.join("; ")}`,
  ].join("\n\n");
}

const listed = ({ id, about }) => `- ${id}: ${about}`;

// ------------------------------------------------------------ checklists

const AREAS = Object.keys(CHECKLISTS);
const RESULTS = ["clean", "found", "not applicable", "open"];
/** One file per engagement or project folder. */
const placeOf = ({ engagementId, cwd = "" }) =>
  `checklists/${engagementId ?? createHash("sha256").update(cwd).digest("hex").slice(0, 16)}.json`;
const itemsOf = (area) => CHECKLISTS[area].groups.flatMap(([, items]) => items);

/** Checklist progress for the app's screens: { area: { item: { result, note, at, by } } } */
export const checklistOf = (store, task) => store.read(placeOf(task), {});

function readArea(value) {
  const wanted = plain(value);
  const area =
    AREAS.find((name) => name === wanted) ??
    AREAS.find((name) => wanted && (name.startsWith(wanted) || wanted.startsWith(name))) ??
    { __proto__: null, ai: "llm", "web application": "web", code: "code review", app: "mobile", apis: "api" }[
      wanted
    ];
  if (!area)
    throw new No(`There is no checklist "${String(value).slice(0, 60)}". There are: ${AREAS.join(", ")}.`);
  return area;
}

const isDone = (mark) => Boolean(mark) && mark.result !== "open";
const counted = (area, marks = {}) => {
  const items = itemsOf(area);
  const found = items.filter(([id]) => marks[id]?.result === "found").length;
  const done = items.filter(([id]) => isDone(marks[id])).length;
  return `${done} of ${items.length} done${found ? `, ${found} with a finding` : ""}`;
};

/** Lists the open items with their advice, and the finished ones in short. */
function showChecklist(area, marks = {}) {
  const { name, groups } = CHECKLISTS[area];
  const open = groups
    .map(([title, items]) => [title, items.filter(([id]) => !isDone(marks[id]))])
    .filter(([, items]) => items.length);
  const done = itemsOf(area).filter(([id]) => isDone(marks[id]));
  const noteOf = (id) => (marks[id]?.note ? ` (${marks[id].note})` : "");
  return [
    `${name}: ${counted(area, marks)}`,
    ...(done.length
      ? [`Done:\n${done.map(([id, what]) => `- ${id} ${what}: ${marks[id].result}${noteOf(id)}`).join("\n")}`]
      : []),
    ...open.map(
      ([title, items]) =>
        `${title}\n${items.map(([id, what, how]) => `- ${id} ${what}: ${how}${noteOf(id)}`).join("\n")}`,
    ),
    open.length
      ? "Mark each point with set_checklist when you have looked at it. Points that stay open go into the report as not tested."
      : "Everything on this list was looked at.",
  ].join("\n\n");
}

// ----------------------------------------------------------------- tools

export default {
  id: "guides",
  name: "Security know-how",
  icon: "flag",
  about:
    "Short guides on how to test and repair each kind of weakness, checklists that remember what was done, and questions for a threat model.",
  when: () => "needed",
  tools: [
    {
      id: "read_guide",
      name: "Read a guide",
      about:
        "Explains one kind of weakness: where it hides, how to show it without harm, how to rule out a false alarm, and how to repair it.",
      description:
        "A short practical guide on one weakness, for testing and for fixing: where it hides, smallest harmless proof with example requests, real case or false alarm, what makes it worse, the fix, CWE and OWASP. Read it before you test or repair something you do not do every day. Without a topic: the list of all guides.",
      input: {
        topic: {
          type: "string",
          description:
            "For example: idor, sql injection, jwt, file upload, kubernetes, prompt injection, report writing",
        },
      },
      reach: "none",
      sample: { topic: "idor" },
      expect: /Access to other people's records[\s\S]*How to fix[\s\S]*CWE-639/,
      run({ topic }, { app }) {
        if (!topic || !plain(topic))
          return `${PARTS.map(([title, guides]) => `${title}\n${guides.map(listed).join("\n")}`).join("\n\n")}\n\nRead one with its name as topic.`;
        const { guide, near } = findGuide(topic);
        return guide
          ? showGuide(guide, app)
          : `There is no guide on "${String(topic).slice(0, 100)}". These come closest:\n${near.map(listed).join("\n")}`;
      },
    },
    {
      id: "testing_checklist",
      name: "Testing checklist",
      about:
        "Shows what to look at in a web application, API, AI application, mobile app, cloud account, code or network, and what is still open.",
      description:
        "A checklist with one line on how to test each point, and the marks set so far in this engagement. Use it to plan and to see what is still open. Without an area: the progress of all lists.",
      input: { area: { type: "string", enum: AREAS } },
      reach: "none",
      sample: { area: "api" },
      expect: /API1:2023 Broken Object Level Authorization[\s\S]*api1-1/,
      run({ area }, { app, task }) {
        const marks = checklistOf(app.store, task);
        if (area) return showChecklist(readArea(area), marks[readArea(area)]);
        return `${AREAS.map((name) => `- ${name}: ${counted(name, marks[name])}`).join("\n")}\n\nCall it with one of these as area.`;
      },
    },
    {
      id: "set_checklist",
      name: "Mark a point",
      about:
        "Notes what came out of one point of a checklist, so that everybody on the job sees what is done and what is not.",
      description:
        "Mark one point of a checklist after you looked at it: clean (tested, nothing found), found, not applicable, or open. Only mark what you really tested, and say in the note how.",
      input: {
        area: { type: "string", enum: AREAS },
        item: { type: "string", description: "The id of the point, for example authz-1" },
        result: { type: "string", enum: RESULTS },
        note: { type: "string", description: "One sentence: what you did and what came out" },
      },
      required: ["area", "item", "result"],
      reach: "none",
      sample: { area: "web", item: "info-1", result: "open" },
      expect: /info-1[^\n]*: open/,
      run({ area: given, item, result, note }, { app, task, lane }) {
        const area = readArea(given);
        const point = itemsOf(area).find(([id]) => id === plain(item).replaceAll(" ", "-"));
        if (!point)
          throw new No(
            `The checklist "${area}" has no point "${String(item).slice(0, 60)}". Its points: ${itemsOf(area)
              .map(([id]) => id)
              .join(", ")}.`,
          );
        const outcome = RESULTS.find((one) => one === plain(result));
        if (!outcome) throw new No(`"result" is one of: ${RESULTS.join(", ")}.`);
        const all = checklistOf(app.store, task);
        const [id, what] = point;
        const mark = {
          result: outcome,
          note: app.shield
            .mask(String(note ?? ""))
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 500),
          at: Date.now(),
          by: lane?.model ?? "you",
        };
        const marks = { ...all[area], [id]: mark };
        app.store.write(placeOf(task), { ...all, [area]: marks });
        return `${id} ${what}: ${outcome}. ${CHECKLISTS[area].name}: ${counted(area, marks)}.`;
      },
    },
    {
      id: "plan_threats",
      name: "Plan against threats",
      about:
        "Asks the right questions about a system you describe, so that weak points are found on paper before anybody writes or attacks code.",
      description:
        "Get the questions of a threat model (STRIDE) for a described system: web application, API, mobile app, desktop program, cloud, AI agent, device, payments, several customers. You answer them yourself and end with a ranked table. Good before building something new or at the start of a review.",
      input: {
        system: { type: "string", description: "What it does, its parts, who uses it, which data it holds" },
      },
      required: ["system"],
      reach: "none",
      rare: true,
      sample: { system: "A web shop with a REST API, a mobile app and card payments" },
      expect:
        /Understood as: web application, API, mobile app, payments[\s\S]*Spoofing[\s\S]*Elevation of privilege/,
      run: ({ system }) => threatQuestions(String(system).replace(/\s+/g, " ").trim().slice(0, 1500)),
    },
  ],
};
