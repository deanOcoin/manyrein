// Ways of working on a request. Each mode is a short script over lanes; the
// engine still does all the actual work inside them.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
// Racers may write to temporary folders, so their copies live elsewhere.
const COPIES = path.join(os.homedir(), process.platform === "darwin" ? "Library/Caches" : ".cache", "manyrein");
const MAX_ROUNDS = 6;
const CHECK_TIMEOUT = 10 * 60_000;

const MODES = [
  {
    id: "solo",
    name: "Solo",
    tagline: "One model works on it directly.",
    tip: "The model reads, edits and runs commands until it is done. Best for everyday requests, and the cheapest way to work.",
    cost: "1x",
    roles: [{ id: "main", name: "Model", tip: "Does the work." }],
  },
  {
    id: "relay",
    name: "Plan, build, check",
    tagline: "One model plans, one builds, a third checks the result.",
    tip: "A strong model writes the plan, a cheaper one can do the typing, and a model that has not seen the work compares the result with your request. Problems go back to the builder once. Good for changes across several files.",
    cost: "about 1.5x",
    roles: [
      { id: "planner", name: "Planner", tip: "Reads the project and writes the plan. Worth a strong model." },
      { id: "main", name: "Builder", tip: "Follows the plan and makes the changes. A cheaper model often does fine." },
      { id: "checker", name: "Checker", tip: "Starts fresh and looks for gaps. Pick a different model than the builder: it has different blind spots." },
    ],
  },
  {
    id: "loop",
    name: "Until it passes",
    tagline: "Repeats until your check command succeeds.",
    tip: "You give a command that proves the work is done, such as npm test. The app runs it, not the model, and sends failures back until it passes. After two failures the stronger model takes over in the same conversation.",
    cost: "1x to 6x",
    needsCheck: true,
    roles: [
      { id: "main", name: "First model", tip: "Starts the work. Cheap and fast is fine here." },
      { id: "stronger", name: "Steps in", tip: "Takes over after two failed checks. If you leave it empty, the first model keeps going." },
    ],
  },
  {
    id: "race",
    name: "Race",
    tagline: "Several models try it separately. You pick the best result.",
    tip: "Every model works in its own copy of the folder, so nothing touches your files until you choose. The app runs your check on each copy, and a judge compares the changes without knowing who made them. Good for hard or open-ended work.",
    cost: "1x per model, plus a judge",
    takesCheck: true,
    roles: [
      { id: "main", name: "Racer 1", tip: "Works in its own copy." },
      { id: "second", name: "Racer 2", tip: "Works in its own copy." },
      { id: "third", name: "Racer 3", tip: "Optional.", optional: true },
      { id: "judge", name: "Judge", tip: "Compares the results blind and recommends one. You decide." },
    ],
  },
  {
    id: "council",
    name: "Council",
    tagline: "Several models answer. One combines them and shows where they disagree.",
    tip: "Nobody can change files. Each model answers alone, then the chair writes one answer and lists the disagreements, which are usually the parts worth your attention. Good for decisions, reviews and explanations.",
    cost: "1x per model, plus the chair",
    roles: [
      { id: "main", name: "Chair", tip: "Reads every answer and writes the final one." },
      { id: "second", name: "Member 1", tip: "Answers independently." },
      { id: "third", name: "Member 2", tip: "Answers independently." },
      { id: "fourth", name: "Member 3", tip: "Optional.", optional: true },
    ],
  },
  {
    id: "sweep",
    name: "Security sweep",
    tagline: "Maps the target, hunts in parallel, then reproduces every finding.",
    tip: "A scout lists what is worth testing, hunters take one area each, and a different model has to reproduce every finding from its written steps before it counts as confirmed. Needs an engagement, which locks the network to your scope.",
    cost: "about 4x to 8x",
    security: true,
    roles: [
      { id: "main", name: "Scout", tip: "Maps the attack surface and writes the summary." },
      { id: "hunter", name: "Hunters", tip: "Test one area each. Security-tuned models fit well here." },
      { id: "verifier", name: "Verifier", tip: "Tries to disprove each finding. Use a different model than the hunters." },
    ],
  },
  {
    id: "fix",
    name: "Fix and retest",
    tagline: "Repairs confirmed findings, then attacks them again.",
    tip: "The defender patches each confirmed finding in your code. The verifier then repeats the original attack, and only a failed attack marks the finding as fixed.",
    cost: "about 2x per finding",
    security: true,
    roles: [
      { id: "main", name: "Defender", tip: "Writes the fixes." },
      { id: "verifier", name: "Verifier", tip: "Repeats the attack after the fix." },
    ],
  },
  {
    id: "verify",
    name: "Verify a finding",
    tagline: "A fresh model tries to reproduce one finding.",
    tip: "The verifier sees only the written steps, not the conversation that produced them, and looks for reasons the finding is not real. Pick a different model than the one that reported it.",
    cost: "1x",
    security: true,
    roles: [{ id: "main", name: "Verifier", tip: "Tries to reproduce the finding, or to disprove it." }],
  },
  {
    id: "opinion",
    name: "Second opinion",
    tip: "Another model read the conversation and the changes, and looked for mistakes.",
    hidden: true,
    roles: [],
  },
];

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

const quote = (text, limit = 24_000) =>
  text.length <= limit ? text : `${text.slice(0, limit / 2)}\n… (${text.length - limit} characters left out) …\n${text.slice(-limit / 2)}`;

export class Modes {
  #app;

  constructor(app) {
    this.#app = app;
  }

  list() {
    return MODES;
  }

  async run(task, { text, images, signal, mode: id = task.mode }) {
    const mode = MODES.find((entry) => entry.id === id);
    if (mode.security && !task.engagementId) {
      throw new Error(`${mode.name} needs an engagement, so the network can be locked to your scope.`);
    }
    if (mode.needsCheck && !task.check) throw new Error("This mode needs a check command, such as npm test.");
    const run = new Run(this.#app, task, mode, { text, images, signal });
    await run.start();
    let status = "done";
    try {
      await this[`_${mode.id}`](run);
      if (run.choosing) status = "choosing";
    } catch (error) {
      status = signal.aborted ? "stopped" : "failed";
      if (!signal.aborted) run.error = error.message;
    } finally {
      await run.finish(status);
    }
  }

  // --------------------------------------------------------------- modes

  async _solo(run) {
    await run.main(run.text, { images: run.images });
  }

  async _relay(run) {
    const plan = await run.step("Plan", "planner", {
      readOnly: true,
      text: `Plan this request; someone else will carry it out. Read the project first.\n\n<request>\n${run.text}\n</request>\n\nReply with: the goal in one sentence; numbered steps naming the exact files to change and what changes in each; how to check the result with the project's own commands; anything unclear, and the assumption you made. Do not write the code.`,
      images: run.images,
    });
    await run.main(`${run.text}\n\nA planner has read the project and suggests this plan. Follow it, but trust the code over the plan where they disagree, and say so.\n\n<plan>\n${plan.text}\n</plan>`, { name: "Build", images: run.images });
    for (let round = 0; ; round++) {
      const verdict = await run.judge("Check", "checker", `Check finished work against the original request. You did not write it. Look at the current files and run the project's checks if you can.\n\n<request>\n${run.text}\n</request>\n\n<changes>\n${quote(await run.changes())}\n</changes>\n\nLook for: parts of the request that are missing, bugs, broken callers, and things changed that nobody asked for. Ignore style. Only report problems you can point to in the code.\n\nEnd with JSON: {"ok": true or false, "problems": ["file: what is wrong and what to do"]}`);
      if (verdict.ok || !verdict.problems?.length || round === 1) {
        run.note(verdict.ok ? "The checker found no problems." : `Still open after one round of fixes: ${verdict.problems.join(" · ")}`);
        return;
      }
      await run.main(`A reviewer checked the result and found these problems. Fix the ones that are real; if one is wrong, explain why.\n\n${verdict.problems.map((problem) => `- ${problem}`).join("\n")}`, { name: "Fix" });
    }
  }

  async _loop(run) {
    let text = `${run.text}\n\nThe work counts as done when this command succeeds: \`${run.task.check}\`. The app runs it after each of your turns. Never weaken, skip or delete the check to make it pass.`;
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      const stronger = round > 2 && run.task.models.stronger;
      await run.main(text, {
        name: `Attempt ${round}`,
        images: round === 1 ? run.images : [],
        model: stronger || undefined,
      });
      const check = await run.check();
      if (check.passed) return run.note(`The check passed after ${round} ${round === 1 ? "attempt" : "attempts"}.`);
      text = `The check still fails. Output of \`${run.task.check}\`:\n\n<output>\n${quote(check.output, 8000)}\n</output>\n\nFind the cause before changing anything, then fix it.`;
    }
    run.note(`Stopped after ${MAX_ROUNDS} attempts. The check still fails.`, "warn");
  }

  async _race(run) {
    const racers = ["main", "second", "third"].filter((role) => run.task.models[role]);
    const results = await Promise.all(racers.map((role, n) => run.racer(role, n)));
    const finished = results.filter((result) => result.diff);
    if (!finished.length) throw new Error("No racer changed any files.");
    if (finished.length > 1) {
      const shown = finished.map((result) => `<candidate name="${result.letter}">\nCheck command: ${result.check === undefined ? "not run" : result.check ? "passed" : "failed"}\n${quote(result.diff, 20_000)}\n</candidate>`).join("\n\n");
      const verdict = await run.judge("Judge", "judge", `Compare candidate changes for the same request. The project is in the current folder, without any of the changes.\n\n<request>\n${run.text}\n</request>\n\n${shown}\n\nJudge by: does it do everything asked, is it correct, does it break anything, is it simple. A failed check counts heavily against a candidate. Longer is not better.\n\nEnd with JSON: {"best": "A", "why": "one or two sentences", "notes": {"A": "main strength and weakness", "B": "..."}}`);
      run.advice = { best: verdict.best, why: verdict.why, notes: verdict.notes ?? {} };
    }
    run.choosing = true;
    run.candidates = finished.map(({ letter, lane, check, dir, before, after, stats }) => ({ letter, lane, check, dir, before, after, stats }));
  }

  async _council(run) {
    const members = ["second", "third", "fourth"].filter((role) => run.task.models[role]);
    const answers = await Promise.all(
      members.map((role, n) =>
        run.step(`Member ${n + 1}`, role, {
          readOnly: true,
          text: `${run.text}\n\nAnswer on your own; you can read the project but not change it. Give your answer first, then your reasons, then how sure you are and what would change your mind.`,
          images: run.images,
          optional: true,
        }),
      ),
    );
    const heard = answers.filter((answer) => answer.text);
    if (!heard.length) throw new Error("No member gave an answer.");
    await run.main(
      `${run.text}\n\nOther models answered this independently. Check what they say against the project where you can; a majority can be wrong.\n\n${heard.map((answer, n) => `<answer number="${n + 1}">\n${quote(answer.text, 16_000)}\n</answer>`).join("\n\n")}\n\nWrite one answer for the user. Then add a section "Where they disagreed" with each real disagreement, who has the better argument and why. If they agreed, say so in one line.`,
      { name: "Chair", images: run.images, readOnly: true },
    );
  }

  async _sweep(run) {
    const before = new Set(this.#app.security.findings().map((finding) => finding.id));
    const map = await run.judge("Scout", "main", `Map what is worth testing in this engagement. Look at the project folder and, lightly, at the in-scope targets. Do not try to exploit anything yet.\n\n<request>\n${run.text || "Assess everything in scope."}\n</request>\n\nPick up to 4 areas where a real weakness is most likely, for example access control, injection, session handling, secrets, unsafe deserialization, dependencies or configuration.\n\nEnd with JSON: {"areas": [{"name": "short name", "where": "files, hosts or endpoints", "why": "what makes it worth testing", "how": "how to test it safely"}]}`, { onMain: true });
    const areas = (map.areas ?? []).slice(0, 4);
    if (!areas.length) throw new Error("The scout found nothing to test.");
    await Promise.all(
      areas.map((area) =>
        run.step(`Hunt: ${area.name}`, "hunter", {
          text: `Test one area of this engagement and nothing else.\n\nArea: ${area.name}\nWhere: ${area.where}\nWhy: ${area.why}\nApproach: ${area.how}\n\nRecord every issue you can demonstrate with report_finding. Finish with what you tested, what you found, and what you checked and found clean.`,
          optional: true,
        }),
      ),
    );
    const found = this.#app.security.findings().filter((finding) => !before.has(finding.id) && finding.engagementId === run.task.engagementId);
    for (const finding of found) await this.verify(run, finding);
    await run.main(`The hunt is over. These are the recorded findings and their status after an independent agent tried to reproduce them:\n\n${this.#app.security.findings().filter((finding) => found.some((other) => other.id === finding.id)).map((finding) => `- [${finding.status}] ${finding.severity}: ${finding.title} (${finding.target}). ${finding.history.at(-1).note}`).join("\n") || "- none"}\n\nWrite a short summary for the user: what was tested, what is confirmed and how bad it is, what was rejected and why, and what was not covered.`, { name: "Summary" });
  }

  async _fix(run) {
    const open = this.#app.security.findings().filter((finding) => finding.engagementId === run.task.engagementId && finding.status === "confirmed" && (!run.task.findingId || finding.id === run.task.findingId));
    if (!open.length) throw new Error("There are no confirmed findings to fix. Verify one first.");
    for (const finding of open) {
      await run.main(`Fix this confirmed security finding in the project.\n\nTitle: ${finding.title}\nTarget: ${finding.target}\nWhat is wrong: ${finding.description}\nHow it is reproduced: ${finding.steps}\nSuggested fix: ${finding.remediation}\n\nFix the root cause, not just this one input, and look for the same mistake elsewhere. Add or update a test that fails without the fix. ${run.text}`, { name: `Fix: ${finding.title}` });
      await this.verify(run, finding, { retest: true });
    }
  }

  async _verify(run) {
    if (!run.task.findingId) throw new Error("Choose a finding on the Security page first.");
    await this.verify(run, this.#app.security.finding(run.task.findingId), { role: "main" });
  }

  async _opinion(run) {
    const main = run.task.lanes.find((lane) => lane.key === "main");
    const { text } = await run.step("Second opinion", "opinion", {
      from: main,
      model: run.task.opinion,
      readOnly: true,
      text: "You are a different model, asked for a second opinion. Another model wrote everything above. Check its last answer and changes against the actual files. Say what is right, what is wrong or risky, and what it missed, most important first. If it is good, say so briefly. Do not change anything.",
    });
    run.message = { text, tone: "opinion", model: run.task.opinion };
  }

  /** A fresh agent repeats a finding from its written steps alone. */
  async verify(run, finding, { retest = false, role = "verifier" } = {}) {
    const { security } = this.#app;
    const verdict = await run.judge(`${retest ? "Retest" : "Verify"}: ${finding.title}`, role, `${retest ? "A fix was just made for the security issue below. Repeat the original attack and close variations of it." : "Someone reported the security issue below. Try to reproduce it, and look for reasons why it is not real."} Work only from what you observe yourself; the report may be wrong.\n\nTitle: ${finding.title}\nTarget: ${finding.target}\nClaim: ${finding.description}\nSteps: ${finding.steps}\n\nDo not record new findings. If you cannot reach the target or run the steps, the result is "unclear", not a pass.\n\nEnd with JSON: {"result": "reproduced", "not reproduced" or "unclear", "evidence": "the exact output that decided it", "note": "one sentence"}`);
    const status = {
      reproduced: "confirmed",
      "not reproduced": retest ? "fixed" : "rejected",
    }[verdict.result];
    const note = [verdict.note, verdict.evidence && `Evidence: ${String(verdict.evidence).slice(0, 600)}`].filter(Boolean).join(" ");
    security.setFinding(finding.id, { status: status ?? finding.status, by: run.task.models[role], note: note || "The verifier gave no clear result." });
  }

  /** The user chose a racer: bring its changes into the real folder. */
  async choose(taskId, runId, letter) {
    const { tasks, snapshots } = this.#app;
    const task = tasks.get(taskId);
    const event = tasks.log(taskId).findLast((entry) => entry.method === "run/finished" && entry.params.runId === runId);
    const pick = event?.params.candidates?.find((candidate) => candidate.letter === letter);
    if (!pick) throw new Error("That result is no longer available.");
    const before = await snapshots.take(task.cwd);
    const patch = await snapshots.diff(pick.dir, pick.before, pick.after, "--binary");
    const file = path.join(os.tmpdir(), `${runId}.patch`);
    fs.writeFileSync(file, patch, { mode: 0o600 });
    try {
      await exec("git", ["apply", "--whitespace=nowarn", file], { cwd: task.cwd });
    } catch (error) {
      throw new Error(`Your folder changed since the race started, so the result no longer fits. ${error.stderr ?? ""}`.trim());
    } finally {
      fs.rmSync(file, { force: true });
    }
    // Follow-up questions continue the winner's own conversation.
    const winner = task.lanes.find((lane) => lane.key === pick.lane);
    if (winner) {
      await tasks.openLane(task, { key: "main", label: "Main", model: winner.model, cwd: task.cwd, from: winner });
    }
    const after = await snapshots.take(task.cwd);
    tasks.note(task, undefined, "run/finished", { ...event.params, status: "done", chosen: letter, before, after, files: await fileStats(snapshots, task.cwd, before, after) });
    for (const candidate of event.params.candidates) fs.rmSync(candidate.dir, { recursive: true, force: true });
  }
}

/** Changed files with line counts, for the "Changes" panel. */
export async function fileStats(snapshots, cwd, before, after) {
  const text = await snapshots.diff(cwd, before, after, "--numstat");
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [added, removed, ...name] = line.split("\t");
      return { path: name.join("\t"), added: +added || 0, removed: +removed || 0 };
    });
}

/** One request being worked on: keeps the step list the user watches. */
class Run {
  id = randomBytes(5).toString("hex");
  steps = [];

  constructor(app, task, mode, { text, images, signal }) {
    Object.assign(this, { app, task, mode, text, images, signal });
  }

  async start() {
    this.before = await this.#snapshot(this.task.cwd);
    this.#emit("run/started", { text: this.text, images: this.images, mode: this.mode.id, before: this.before, status: "running" });
  }

  /** Very large folders can be too slow to checkpoint; work goes on without. */
  #snapshot(cwd) {
    return this.app.snapshots.take(cwd).catch(() => undefined);
  }

  #emit(method, params) {
    this.app.tasks.note(this.task, undefined, method, { runId: this.id, ...params });
  }

  async finish(status) {
    const after = this.before && (await this.#snapshot(this.task.cwd));
    this.#emit("run/finished", {
      status,
      after,
      files: after ? await fileStats(this.app.snapshots, this.task.cwd, this.before, after) : undefined,
      error: this.error,
      message: this.message,
      candidates: this.candidates,
      advice: this.advice,
    });
  }

  /** One line shown under the finished run. */
  note(text, tone = "ok") {
    this.message = { text, tone };
  }

  async changes() {
    const now = this.before && (await this.#snapshot(this.task.cwd));
    return now ? this.app.snapshots.diff(this.task.cwd, this.before, now) : "(the folder is too large to compare)";
  }

  #show(step, patch) {
    Object.assign(step, patch);
    this.#emit("run/step", { steps: this.steps });
  }

  /** Listed as soon as it is planned, so parallel steps keep their order. */
  #begin(name, model) {
    const step = { name, model, status: "running", at: Date.now() };
    this.steps.push(step);
    this.#show(step);
    return step;
  }

  async #turn(lane, name, options, step = this.#begin(name, lane.model)) {
    this.#show(step, { lane: lane.key });
    const result = await this.app.tasks.turn(this.task, lane, { ...options, signal: this.signal });
    const ok = result.status === "completed";
    this.#show(step, { status: ok ? "done" : "failed", ms: Date.now() - step.at, cost: result.cost, note: result.error });
    this.signal.throwIfAborted();
    if (!ok && !options.optional) throw new Error(result.error ?? "The model stopped early.");
    return result;
  }

  /** A turn in the main conversation, which follow-up questions continue. */
  async main(text, { name = "Work", model = this.task.models.main, readOnly = false, ...options } = {}) {
    const lane = await this.app.tasks.mainLane(this.task, model);
    lane.readOnly = readOnly;
    return this.#turn(lane, name, { text, ...options });
  }

  /** A turn by a fresh agent that has not seen the main conversation. */
  async step(name, role, { readOnly, cwd, from, model, ...options }) {
    const chosen = model ?? this.task.models[role] ?? this.task.models.main;
    const step = this.#begin(name, chosen);
    const lane = await this.app.tasks.openLane(this.task, {
      key: `${this.id}-${this.steps.length}-${randomBytes(2).toString("hex")}`,
      label: name,
      model: chosen,
      readOnly,
      from,
      ...(cwd && { cwd }),
    });
    return { lane, ...(await this.#turn(lane, name, options, step)) };
  }

  /** A turn that must end in JSON; asks once more if it does not. */
  async judge(name, role, text, { onMain } = {}) {
    if (onMain) {
      const said = await this.main(text, { name });
      return parseJson(said.text) ?? parseJson((await this.main("Reply with only the JSON object you were asked for.", { name })).text) ?? {};
    }
    const readOnly = !/^(Verify|Retest)/.test(name); // reproducing may need scratch files
    const { lane, text: said } = await this.step(name, role, { readOnly, text });
    return parseJson(said) ?? parseJson((await this.#turn(lane, name, { text: "Reply with only the JSON object you were asked for." })).text) ?? {};
  }

  /** Runs the user's check ourselves; a model's word for it is not enough. */
  async check(cwd = this.task.cwd, whose = "") {
    const step = this.#begin(`Check${whose && ` ${whose}`}: ${this.task.check}`);
    const { exitCode, stdout, stderr } = await this.app.tasks.exec(this.task, this.task.check, { cwd, timeoutMs: CHECK_TIMEOUT });
    const output = `${stdout}\n${stderr}`.trim();
    this.#show(step, { status: exitCode === 0 ? "done" : "failed", ms: Date.now() - step.at, note: exitCode === 0 ? "Passed" : `Failed with exit code ${exitCode}`, output: output.slice(-4000) });
    return { passed: exitCode === 0, output };
  }

  /** Works in a private copy that the other racers cannot change. */
  async racer(role, n) {
    const letter = "ABC"[n];
    const dir = path.join(COPIES, this.id, letter, path.basename(this.task.cwd));
    fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
    // On macOS "-c" clones instantly and takes no extra disk space.
    const flags = process.platform === "darwin" ? ["-cRp"] : ["-a", "--reflink=auto"];
    await exec("cp", [...flags, this.task.cwd, dir]);
    const before = await this.#snapshot(dir);
    if (!before) throw new Error("This folder is too large to race in.");
    const { lane } = await this.step(`Racer ${letter}`, role, { cwd: dir, text: this.text, images: this.images, optional: true });
    const after = await this.app.snapshots.take(dir);
    const diff = await this.app.snapshots.diff(dir, before, after);
    const check = diff && this.task.check ? (await this.check(dir, letter)).passed : undefined;
    return { letter, lane: lane.key, dir, before, after, diff, check, stats: await fileStats(this.app.snapshots, dir, before, after) };
  }
}
