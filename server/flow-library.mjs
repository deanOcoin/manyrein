// The flows that come with the app, and your own.
import { randomBytes } from "node:crypto";
import { KINDS, nodeOf, outsOf, problemsOf, readFlow } from "../web/flow-rules.mjs";
import { tidy } from "../web/flow-layout.mjs";

/**
 * Short form for the flows below: steps by name, and connections such as "Plan > Build" or
 * "Check:failed > Build x3" (at most three times).
 */
function flow(id, group, name, about, steps, lines, more) {
  const nodes = [
    { id: "start", kind: "start", name: "Your request" },
    ...Object.entries(steps).map(([title, step], n) => ({ id: `s${n + 1}`, name: title, ...step })),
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
  return { ...tidy(readFlow({ id, name, about, nodes, edges })), group, ...more };
}

const model = (prompt, more) => ({ kind: "model", prompt, ...more });
const reader = (prompt, more) => model(prompt, { talk: "new", files: "read", ...more });
const CHECKER =
  'Try to prove this finished work wrong. You did not write it, and this is a throwaway copy, so you may run anything and write files. Read the code around the changes, run the project\'s checks, and write a small reproducer for anything you suspect.\n\n<changes>\n{{changes}}\n</changes>\n\nLook for: parts of the request that are missing, bugs, broken callers, and things changed that nobody asked for. Ignore style. List only problems you have shown or can point to in the code. If there are none, say "No problems".';
const HUNT =
  "Test one area of this engagement and nothing else:\n\n{{item}}\n\nUse the app's own tools first: they are quick, stay in scope and keep a record. Record every issue you can demonstrate with report_finding. Finish with what you tested, what you found, and what you checked and found clean.";

export const BUILT_IN = [
  // ------------------------------------------ the ways of working, as flows
  flow("solo", "The basics", "Solo", "One model works on it directly.", { Work: model("") }, [
    "Request > Work",
  ]),
  flow(
    "lead",
    "The basics",
    "Lead and helper",
    "A strong model decides and reviews. A cheaper one, set as its helper, does the legwork.",
    {
      Lead: model(
        "You lead this work and have a cheaper helper, available through ask_helper. You own the plan, every decision and the final review. Hand over searching, routine edits and test runs in few, well-specified briefs. Check what the helper changed before you rely on it.",
      ),
    },
    ["Request > Lead"],
  ),
  flow(
    "loop",
    "The basics",
    "Until it passes",
    "Repeats until your check succeeds. After two failures another model starts over from a clean copy.",
    {
      Attempt: model(
        "Do this. It counts as done when the check command succeeds; the app runs it after each of your turns. Never weaken, skip or delete the check to make it pass.",
      ),
      Check: { kind: "check" },
      "Fresh start": model(
        "Another model tried and failed; its changes were removed. Do it from the start. The last output of the check, as a hint:\n\n{{check}}",
        { clean: true },
      ),
      "Check again": { kind: "check" },
      Repair: model(
        "The check still fails. Find the cause before you change anything, then fix it.\n\n{{check}}",
      ),
    },
    [
      "Request > Attempt > Check",
      "Check:failed > Attempt x1",
      "Check:failed > Fresh start > Check again",
      "Check again:failed > Repair x3 > Check again",
    ],
    { needsCheck: true },
  ),
  flow(
    "relay",
    "The basics",
    "Plan, build, check",
    "One model plans, one builds, a third checks the result in its own copy.",
    {
      Plan: reader(
        "Plan this; someone else will carry it out. Read the project first. Reply with the goal in one sentence, numbered steps naming the exact files and what changes in each, how to check the result, and anything unclear with the assumption you made. Do not write the code.",
      ),
      Build: model("Follow the plan, but trust the code over the plan where they disagree, and say so."),
      Review: model(CHECKER, { talk: "new", files: "copy" }),
      "Is it good?": {
        kind: "decide",
        prompt: "Did the reviewer show a real problem that has to be fixed?",
        answers: ["yes", "no"],
      },
      Fix: model(
        "A reviewer checked the result. Fix the problems that are real; if one is wrong, explain why.",
      ),
    },
    ["Request > Plan > Build > Review > Is it good?", "Is it good?:yes > Fix x1 > Review"],
  ),
  flow(
    "tests",
    "The basics",
    "Tests first",
    "One model writes failing tests and you approve them. They are locked while another makes them pass.",
    {
      "Write tests": model(
        "Write tests for this before anyone builds it. Use the project's own test setup, so that the check command runs them. Test behavior a user could notice, including edge cases and errors. Create or change test files only: they must fail now because the feature is missing. Finish with one line for every test in plain language.",
        { talk: "new", lock: true },
      ),
      "Do they fail?": { kind: "check", expectFail: true },
      "Right tests?": {
        kind: "ask",
        prompt: "Are these the right tests? They are locked from now on.\n\n{{write tests}}",
        answers: ["Lock them and build", "Stop"],
      },
      Build: model(
        "Tests for this already exist and fail. They are read-only for you. Make them pass. If a test contradicts the request, stop and say so.",
      ),
      Check: { kind: "check" },
    },
    [
      "Request > Write tests > Do they fail?",
      "Do they fail?:failed > Right tests? > Build > Check",
      "Check:failed > Build x4",
    ],
    { needsCheck: true },
  ),
  flow(
    "race",
    "The basics",
    "Race",
    "Several models try it in private copies. The best result is kept.",
    { Race: { kind: "race", prompt: "", pick: "me" } },
    ["Request > Race"],
  ),
  flow(
    "council",
    "The basics",
    "Council",
    "Several models answer alone. One combines them and shows where they disagree.",
    {
      "Member 1": reader(
        "Answer on your own. Give your answer first, then your reasons, then how sure you are and what would change your mind.",
      ),
      "Member 2": reader(
        "Answer on your own. Give your answer first, then your reasons, then how sure you are and what would change your mind.",
      ),
      "Member 3": reader(
        "Answer on your own. Give your answer first, then your reasons, then how sure you are and what would change your mind.",
      ),
      Chair: model(
        'Other models answered this independently. Check what they say against the project where you can; a majority can be wrong. Write one answer for the user. Then add a section "Where they disagreed" with who has the better argument and why.',
        { files: "read" },
      ),
    },
    ["Request > Member 1 > Chair", "Request > Member 2 > Chair", "Request > Member 3 > Chair"],
  ),

  // --------------------------------------------------- more ways to build
  flow(
    "careful",
    "Build",
    "Careful change",
    "Three quick readers explore side by side, one plans, you approve, then it is built and reviewed twice.",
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
  ),
  flow(
    "bug",
    "Build",
    "Bug hunt",
    "First a test that shows the bug, then the fix, then proof that nothing else broke.",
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
  ),
  flow(
    "panel",
    "Build",
    "Review panel",
    "Three reviewers with different eyes read your changes. One sorts out what matters. Nothing is changed.",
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
  ),
  flow(
    "research",
    "Find out",
    "Research",
    "Splits a question into parts, looks each up on its own, writes the answer and checks its claims.",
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
  ),

  // ------------------------------------------------------------- security
  flow(
    "audit",
    "Security",
    "Code audit",
    "The app's scanners run first and cost nothing. Models then prove or drop each lead.",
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
  ),
  flow(
    "webtest",
    "Security",
    "Web app test",
    "Maps the site, shows you a plan, tests each area side by side, and reproduces every finding with another model.",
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
    { security: true },
  ),
  flow(
    "hardening",
    "Security",
    "Fix and retest",
    "Repairs every confirmed finding, then attacks each one again.",
    {
      Fix: {
        kind: "each",
        over: "confirmed",
        prompt:
          "Fix this confirmed security finding in the project:\n\n{{item}}\n\nFix the root cause, not just this one input, and look for the same mistake elsewhere. Add or update a test that fails without the fix.",
        files: "change",
        together: 1,
      },
      "Attack again": { kind: "verify", retest: true },
      Summary: model("Sum up for the user which findings are fixed, which are not, and what to do next.", {
        files: "read",
      }),
    },
    ["Request > Fix > Attack again > Summary"],
    { security: true },
  ),
  flow(
    "ctf",
    "Security",
    "Puzzle team",
    "Three solvers with different ideas work on a CTF task or a crash. The first good lead is followed up.",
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
  ),
];

const FILE = "flows.json";

export class Flows {
  #app;

  constructor(app) {
    this.#app = app;
  }

  own() {
    return this.#app.store.read(FILE, []);
  }

  /** Your flows first, then the built-in ones. */
  list() {
    return [...this.own().map((entry) => ({ ...entry, own: true, group: "Your flows" })), ...BUILT_IN];
  }

  get(id) {
    return this.list().find((entry) => entry.id === id);
  }

  save(given) {
    const saved = { ...readFlow(given), savedAt: Date.now() };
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
    this.#app.emit("patch", { patch: { flows: this.list(), modes: this.#app.modes.list() } });
  }

  /** Converts a flow to the format of a built-in mode, for the rest of the app. */
  asMode(entry) {
    const usesMain = entry.nodes.some(
      (node) => ["model", "decide", "each", "verify"].includes(node.kind) && !node.model,
    );
    return {
      id: `flow:${entry.id}`,
      flow: { name: entry.name, nodes: entry.nodes, edges: entry.edges },
      group: entry.group,
      name: entry.name,
      tagline: entry.about,
      tip: `${entry.about || "A flow of your own."} It has ${entry.nodes.length - 1} steps. Open it as a graph to see or change them.`,
      cost: "depends on its steps",
      security: entry.nodes.some(
        (node) => KINDS[node.kind].security || ["open", "confirmed"].includes(node.over),
      ),
      needsCheck: false, // problemsOf reports which step needs a check command
      takesCheck: entry.nodes.some(
        (node) => node.kind === "race" || (node.kind === "check" && !node.command?.trim()),
      ),
      roles: [
        {
          id: "main",
          name: "Main model",
          tip: "Does every step of the flow that has no model of its own.",
          optional: !usesMain,
        },
      ],
    };
  }

  /**
   * Flows that can be chosen in a task. "The basics" are left out, because they are built-in
   * modes already.
   */
  asModes() {
    return this.list()
      .filter((entry) => entry.group !== "The basics")
      .map((entry) => this.asMode(entry));
  }

  /** Throws the first problem that keeps a flow from running in this task. */
  assertRuns(entry, task) {
    const { hosts, tools } = this.#app;
    const world = {
      model: (slug) => slug.startsWith("chatgpt/") || hosts.model(slug),
      tool: (id) => tools.get(id),
      check: task.check,
      engagement: task.engagementId,
    };
    const [problem] = problemsOf(entry, world).filter(({ stops }) => stops);
    if (problem)
      throw new Error(`${problem.id ? `"${nodeOf(entry, problem.id).name}": ` : ""}${problem.text}`);
    if (["full", "bypass"].includes(task.access) && entry.nodes.some((node) => node.lock))
      throw new Error(
        "This flow locks files, which only works inside the sandbox. Choose another access level.",
      );
  }
}
