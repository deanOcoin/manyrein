// The bigger flows that come with the app, and your own. The built-in modes have their graphs in
// web/flow-presets.mjs.
import { randomBytes } from "node:crypto";
import { upright } from "../web/flow-layout.mjs";
import { apps } from "./recipes/apps.mjs";
import { coding } from "./recipes/coding.mjs";
import { defenseWorkflows } from "./recipes/defense.mjs";
import { research } from "./recipes/research.mjs";
import { model, reader } from "./recipes/steps.mjs";
import { OWN, asMode, draw } from "../web/flow-presets.mjs";
import { nodeOf, problemsOf, readFlow } from "../web/flow-rules.mjs";

/** A flow of the library. See draw() for the short form of its steps and lines. */
const flow = (id, group, name, about, steps, lines, more) => ({
  ...draw({ id, name, about }, steps, lines),
  group,
  ...more,
});

const CHECKER =
  'Try to prove this finished work wrong. You did not write it, and this is a throwaway copy, so you may run anything and write files. Read the code around the changes, run the project\'s checks, and write a small reproducer for anything you suspect.\n\n<changes>\n{{changes}}\n</changes>\n\nLook for: parts of the request that are missing, bugs, broken callers, and things changed that nobody asked for. Ignore style. List only problems you have shown or can point to in the code. If there are none, say "No problems".';
const HUNT =
  "Test one area of this engagement and nothing else:\n\n{{item}}\n\nUse the app's own tools first: they are quick, stay in scope and keep a record. Record every issue you can demonstrate with report_finding. Finish with what you tested, what you found, and what you checked and found clean.";

export const BUILT_IN = [
  // --------------------------------------------------------------- build
  flow(
    "careful",
    "Build",
    "Careful change",
    "Explore, plan, ask you, build, review twice.",
    {
      "How it works now": reader(
        "Find out how the parts of this project that the request touches work today: files, functions, data, callers. Report facts with file and line. Do not suggest changes.",
        { effort: "low" },
      ),
      "Who depends on it": reader(
        "Find everything that depends on what the request will change: callers, tests, configuration, documentation, stored data. Report facts with file and line. Do not suggest changes.",
        { effort: "low" },
      ),
      "How it is done here": reader(
        "Find how this project already solves similar things: helpers, patterns, tests, conventions to follow. Report facts with file and line. Do not suggest changes.",
        { effort: "low" },
      ),
      Plan: reader(
        "Write a plan from these reports. Check the important claims in the code yourself. Numbered steps with exact files, how each is verified, the risks, and what you decided not to do. Do not write the code.",
      ),
      "Go ahead?": {
        kind: "ask",
        prompt: "Shall I build it like this? You can add what should be different.",
        answers: ["Build it", "Change the plan", "Stop"],
      },
      Build: model("Build it according to the plan."),
      "Look for bugs": model(CHECKER, { talk: "new", files: "copy" }),
      "Look for excess": reader(
        "Review these changes for what should not be there: things nobody asked for, code that exists already in the project, needless complexity, tests that prove nothing. Name file and line.\n\n<changes>\n{{changes}}\n</changes>",
      ),
      Finish: model(
        "Two reviewers looked at your work. Fix what is real, leave what is not, run the project's checks, and sum up what you did.",
      ),
    },
    [
      "Request > How it works now > Plan",
      "Request > Who depends on it > Plan",
      "Request > How it is done here > Plan > Go ahead? > Build > Look for bugs > Finish",
      "Go ahead?:Change the plan > Plan x5",
      "Build > Look for excess > Finish",
    ],
    {
      tip: "Three quick readers explore the project side by side and one model plans. You approve the plan or change it. Then it is built, and two reviewers go over the result. For changes where a mistake would be expensive.",
      cost: "about 3x to 5x",
    },
  ),
  flow(
    "bug",
    "Build",
    "Bug hunt",
    "Shows the bug first, then fixes and proves it.",
    {
      Reproduce: model(
        "Reproduce this bug first. Write the smallest test or script that fails because of it, run it, and show the output. Do not fix anything yet. If you cannot reproduce it, say what is missing.",
      ),
      "Is it shown?": {
        kind: "decide",
        prompt: "Did the step before really show the bug with output from a run?",
        answers: ["yes", "no"],
      },
      "Tell me more": {
        kind: "ask",
        prompt: "I could not reproduce it. What do I need to know?",
        answers: ["Try again", "Stop"],
      },
      Fix: model(
        "Find the root cause and fix it there, not at the symptom. Look for the same mistake elsewhere. Run the reproduction again, then the project's tests, and show both results.",
      ),
      Doubt: model(CHECKER, { talk: "new", files: "copy" }),
      Close: model(
        "A reviewer tried to break the fix. Handle what is real. Finish with the cause in one sentence, the fix, and how it was proven.",
      ),
    },
    [
      "Request > Reproduce > Is it shown?",
      "Is it shown?:yes > Fix > Doubt > Close",
      "Is it shown?:no > Tell me more > Reproduce x3",
    ],
    {
      tip: "First a test that fails because of the bug, then the fix at its cause, then a reviewer who tries to break it. If the bug cannot be reproduced, you are asked instead of getting a guess.",
      cost: "about 2x to 3x",
    },
  ),
  flow(
    "panel",
    "Build",
    "Review panel",
    "Three reviewers read your uncommitted changes.",
    {
      Correctness: model(
        "Review the uncommitted changes in this project (git diff HEAD) for bugs: wrong logic, missing cases, broken callers, races, error handling. Prove each with a line or a run. This is a throwaway copy.",
        { talk: "new", files: "copy" },
      ),
      Security: model(
        "Review the uncommitted changes in this project (git diff HEAD) for security problems: untrusted input, access checks, secrets, unsafe defaults. Use scan_code and read the surrounding code. Name the path from input to harm.",
        { talk: "new", files: "copy" },
      ),
      Upkeep: reader(
        "Review the uncommitted changes in this project (git diff HEAD) as the person who will maintain them: needless complexity, duplicates of existing code, unclear names, missing or empty tests.",
      ),
      Verdict: model(
        "Three reviewers read the same changes. Check each point in the code, drop what is wrong or trivial, and give one list, most important first: file and line, what is wrong, why it matters, what to do. End with whether it is ready.",
        { files: "read" },
      ),
    },
    ["Request > Correctness > Verdict", "Request > Security > Verdict", "Request > Upkeep > Verdict"],
    {
      tip: "One looks for bugs, one for security problems, one for needless complexity. A fourth checks each point in the code and gives you one list, most important first. Nothing in your folder is changed.",
      cost: "about 3x to 4x",
    },
  ),
  flow(
    "research",
    "Find out",
    "Research",
    "Looks up each part and checks the claims.",
    {
      Questions: reader(
        "Split this into the separate questions that have to be answered, each on its own line and complete in itself.",
        { effort: "low" },
      ),
      "Look up": {
        kind: "each",
        prompt:
          "Answer this one question with search_web and read_page:\n\n{{item}}\n\nPrefer first-hand sources. Give the answer, the exact facts and numbers with the address of the page each came from, and what you could not find.",
        files: "read",
        together: 4,
      },
      Write: model(
        "Write the answer from these reports. Every claim needs the address it came from. Say where sources disagree and what is unknown.",
        { files: "read" },
      ),
      "Check claims": reader(
        "Pick the five claims in this answer that matter most or sound least likely. Open their sources with read_page and check whether they really say that. List what is wrong or not supported.\n\n{{write}}",
      ),
      Correct: model("Someone checked your claims. Correct the answer and give the final version in full.", {
        files: "read",
      }),
    },
    ["Request > Questions > Look up > Write > Check claims > Correct"],
    {
      tip: "Splits a question into parts, looks each one up on its own, and writes an answer with sources. Then a fresh model opens the sources of the least likely claims and corrects what they do not support.",
      cost: "2x to 4x, plus web searches",
    },
  ),

  // ------------------------------------------------------------- security
  flow(
    "audit",
    "Security",
    "Code audit",
    "Scanners first, then models prove the leads.",
    {
      "Scan code": { kind: "tool", tool: "scan_code", args: {}, optional: true },
      "Scan secrets": { kind: "tool", tool: "scan_secrets", args: {}, optional: true },
      "Check packages": { kind: "tool", tool: "check_dependencies", args: {}, optional: true },
      "Check settings": { kind: "tool", tool: "check_config", args: {}, optional: true },
      Sort: reader(
        "Scanners gave these leads. Most are false alarms. Read the project: what does it do, where does untrusted input enter, what would hurt most? Choose what is worth proving, and add what scanners cannot see, above all missing access checks and broken business rules. Each entry needs the files, the suspicion and how to test it.",
      ),
      Prove: {
        kind: "each",
        prompt:
          'Work on this one lead:\n\n{{item}}\n\nFollow the data from where it enters to where it does harm. Read read_guide for the kind of weakness if you are unsure. Say "real", "not real" or "unclear", with file and line, a proof as small as possible, and the fix. Try to disprove yourself before you answer.',
        files: "copy",
        together: 4,
      },
      Report: model(
        "Write the audit report from these results: a summary for the owner, then every real issue with severity, place, proof and fix, worst first, then what was checked and found clean, and what was not looked at. Leave out what was not proven, or mark it clearly.",
        { files: "read" },
      ),
    },
    [
      "Request > Scan code > Sort",
      "Request > Scan secrets > Sort",
      "Request > Check packages > Sort",
      "Request > Check settings > Sort > Prove > Report",
    ],
    {
      tip: "The app's own scanners run first and cost nothing. A model sorts out false alarms and adds what scanners cannot see. Then each lead is proven or dropped in a copy of the folder, and only what was proven gets into the report.",
      cost: "about 3x to 8x",
    },
  ),
  flow(
    "webtest",
    "Security",
    "Web app test",
    "Maps a site, tests it, reproduces findings.",
    {
      Map: model(
        "Map what this engagement offers, lightly and without attacking anything: crawl_site, check_headers, detect_technology and find_paths on the web hosts in scope, and read_api_docs where there are some. If the rules name test accounts, sign in with set_session. Read the project folder too if it holds the code. Sum up entry points, roles, parameters that take ids, and what looks unusual.",
      ),
      Plan: reader(
        "Choose what is worth testing in this engagement, most likely weaknesses first. Every entry needs an area, the exact pages or parameters, why it is suspicious, and how to test it with the smallest harmless proof.",
      ),
      "Good plan?": {
        kind: "ask",
        prompt: "Shall these areas be tested? You know the system best: say what is missing or off limits.",
        answers: ["Start testing", "Plan again", "Stop"],
      },
      Test: { kind: "each", prompt: `${HUNT}\n\nThe user adds: {{comment}}`, files: "change", together: 3 },
      Reproduce: { kind: "verify" },
      Report: model(
        "The test is over. Call list_findings first: it holds everything on record, also what earlier runs found and this one met again. Then write a short summary: what was tested, what is confirmed and how bad it is, what was rejected and why, and what was not covered.",
      ),
    },
    ["Request > Map > Plan > Good plan? > Test > Reproduce > Report", "Good plan?:Plan again > Plan x5"],
    {
      tip: "Maps the site and shows you a plan. Each area you approve is tested on its own, side by side, and another model has to reproduce every finding before it counts.",
      cost: "about 4x to 10x",
      security: true,
    },
  ),
  flow(
    "ctf",
    "Security",
    "Puzzle team",
    "Three solvers with different ideas.",
    {
      "By the book": model(
        "Solve this challenge. Start with identify_text, inspect_file and the other tools for files and encodings, and work step by step.",
        { talk: "new", files: "copy" },
      ),
      "By the odd": model(
        "Solve this challenge. Assume the obvious way is a decoy: look for what does not fit, what is hidden or unusual, and question what the task seems to say.",
        { talk: "new", files: "copy" },
      ),
      "By the code": model(
        "Solve this challenge by writing small programs: brute-force small spaces, script the protocol, or rebuild the algorithm and run it backwards.",
        { talk: "new", files: "copy" },
      ),
      Combine: model(
        "Three solvers worked on this alone. Take the best lead, finish it, and prove the answer by running it. Give the solution and the steps that lead to it.",
      ),
    },
    ["Request > By the book > Combine", "Request > By the odd > Combine", "Request > By the code > Combine"],
    {
      tip: "Three solvers work on a CTF task or a crash with different ideas, each in a copy of the folder. The best lead is finished, and the answer is proven by running it.",
      cost: "about 4x",
    },
  ),
  ...coding,
  ...apps,
  ...research,
  ...defenseWorkflows,
];

const FILE = "flows.json";

export class Flows {
  #app;

  constructor(app) {
    this.#app = app;
  }

  own() {
    return this.#app.store.read(FILE, []).map(upright);
  }

  /** Your own first, then the built-in ones. */
  list() {
    const builtIn =
      process.platform === "win32" ? BUILT_IN.filter(({ group }) => group !== "Security") : BUILT_IN;
    return [...this.own().map((entry) => ({ ...entry, own: true, group: OWN })), ...builtIn];
  }

  get(id) {
    return this.list().find((entry) => entry.id === id);
  }

  save(given) {
    const saved = { ...readFlow(given), down: true, savedAt: Date.now() };
    const others = this.own();
    if (!saved.id || BUILT_IN.some(({ id }) => id === saved.id)) saved.id = randomBytes(5).toString("hex");
    const at = others.findIndex(({ id }) => id === saved.id);
    this.#write(at < 0 ? [saved, ...others] : others.with(at, saved));
    return saved;
  }

  remove(id) {
    this.#write(this.own().filter((entry) => entry.id !== id));
  }

  #write(flows) {
    this.#app.store.write(FILE, flows);
    // Only personal graphs change on save. Re-sending every bundled graph
    // twice (flows and modes) would make a single edit nearly a megabyte.
    this.#app.emit("patch", { patch: { ownFlows: flows.map(upright) } });
  }

  /** The flows as ways of working that can be chosen in a task. */
  asModes() {
    return this.list().map(asMode);
  }

  /** Throws the first problem that keeps a flow from running in this task. */
  assertRuns(entry, task) {
    const { hosts, tools } = this.#app;
    const world = {
      main: task.models?.main,
      model: (slug) =>
        slug.startsWith("chatgpt/") ? this.#app.signedIn() : hosts.routes(slug, task).length > 0,
      tool: (id) => tools.get(id),
      check: task.check,
      engagement: task.engagementId,
    };
    const [problem] = problemsOf(entry, world).filter(({ stops }) => stops);
    if (problem)
      throw new Error(`${problem.id ? `"${nodeOf(entry, problem.id).name}": ` : ""}${problem.text}`);
    if (["full", "bypass"].includes(task.access) && entry.nodes.some((node) => node.lock))
      throw new Error(
        "This graph locks files, which only works inside the sandbox. Choose another access level.",
      );
  }
}
