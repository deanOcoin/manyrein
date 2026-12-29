// Runs a flow, the graph that you draw in the editor. Its steps use the same building blocks
// as the built-in modes in modes.mjs.
import {
  PLACE,
  VARIABLES,
  after,
  answersOf,
  filesOf,
  from,
  mentions,
  nodeOf,
  talkOf,
} from "../web/flow-rules.mjs";
import { MIX } from "./engine-home.mjs";
import { VERIFY_AT_ONCE } from "./security.mjs";
import { parseJson } from "./tuning.mjs";

const MOST_STEPS = 200; // more than this means the flow is going in circles
const PASSED_ON = 24_000; // characters of a result that are passed to the next step
const PASSED_ON_BY_ALL = 60_000; // for all items of a "For each" together
const MOST_ITEMS = 24;
const PICKS_THE_WAY = ["decide", "ask"];

const short = (text, limit) =>
  text.length <= limit
    ? text
    : `${text.slice(0, limit / 2)}\n… (${text.length - limit} characters left out) …\n${text.slice(-limit / 2)}`;
const tagged = (tag, text, more = "") => `<${tag}${more}>\n${text}\n</${tag}>`;

/** The first part of a sentence, as a short title in lists. */
function titleOf(text) {
  const [line] = text
    .replace(/[*_`#]+/g, "")
    .trim()
    .split("\n");
  const pause = line.slice(12).search(/ [–—-] |[.;:,] |\(/);
  return (pause < 0 ? line : line.slice(0, 12 + pause)).trim().slice(0, 60);
}

/** One list entry -> { text, title }: the text for a model, and a short title for you. */
function readItem(item) {
  if (typeof item !== "object" || !item) return { text: String(item), title: titleOf(String(item)) };
  const title =
    item.name ??
    item.title ??
    item.path ??
    item.id ??
    Object.values(item).find((value) => typeof value === "string") ??
    "Item";
  return {
    text: Object.entries(item)
      .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
      .join("\n"),
    title: String(title).slice(0, 60),
  };
}

/**
 * Extracts the list from a step's answer: "items" in its JSON as requested, else the longest
 * list there, else its bullet points. An empty list means there is nothing to do, undefined
 * that there is no list at all.
 */
export function listIn(text) {
  const found = parseJson(text);
  if (Array.isArray(found)) return found;
  if (Array.isArray(found?.items)) return found.items;
  const [best] = Object.values(found ?? {})
    .filter(Array.isArray)
    .sort((a, b) => b.length - a.length);
  if (best) return best;
  const points = [...text.matchAll(/^\s{0,3}(?:[-*]|\d{1,3}[.)])\s+(.+)$/gm)].map((match) => match[1]);
  return points.length ? points : undefined;
}

export class Flow {
  #run;
  #flow;
  #app;
  #rounds = new Map(); // edge -> how often it was taken
  #results = new Map(); // step id -> its output
  #sources = new Map(); // step id -> the steps that led to its last run
  #waiting = new Map(); // step id -> the finished steps that led to it
  #running = new Map(); // step id -> its promise
  #widths = new Map(); // step id -> number of parallel conversations, to share the budget
  #asked = false; // whether the main conversation has seen the request
  #check = "";
  #comment = "";
  #locked = []; // { id, files, at } for each step that locked its files
  #copies = 0;

  constructor(run, flow) {
    this.#run = run;
    this.#flow = flow;
    this.#app = run.app;
  }

  /**
   * Runs until no branch is left. A step that fails without a connection for failure stops the
   * other branches too.
   */
  async go() {
    const { signal } = this.#run;
    const halt = new AbortController();
    this.#run.signal = AbortSignal.any([signal, halt.signal]);
    let failure;
    let count = 0;
    const begin = (id) => {
      const node = nodeOf(this.#flow, id);
      const sources = [...this.#waiting.get(id)];
      this.#waiting.delete(id);
      this.#sources.set(id, sources);
      if (++count > MOST_STEPS)
        failure ??= new Error(`Stopped after ${MOST_STEPS} steps. The flow seems to go in circles.`);
      const work = failure ? Promise.resolve() : this.#perform(node, sources);
      const job = work
        .then((out) => out && this.#goOn(node, out))
        .catch((error) => {
          failure ??= error;
          halt.abort();
        });
      this.#running.set(
        id,
        job.finally(() => (this.#running.delete(id), this.#share(id, 0))),
      );
    };
    const start = this.#flow.nodes.find((node) => node.kind === "start");
    this.#goOn(start, "done");
    try {
      while (this.#running.size || (this.#waiting.size && !failure)) {
        const ready = failure ? [] : [...this.#waiting.keys()].filter((id) => !this.#isExpected(id));
        // Two steps that wait for each other would never start, so the first one goes ahead.
        for (const id of ready.length || this.#running.size || failure
          ? ready
          : [...this.#waiting.keys()].slice(0, 1))
          begin(id);
        await Promise.race(this.#running.values());
      }
    } finally {
      await this.#unlock(failure);
    }
    signal.throwIfAborted();
    if (failure) throw failure;
  }

  /** Whether another active branch can still reach this step, so it has to wait. */
  #isExpected(id) {
    if (this.#running.has(id)) return true;
    const others = [...this.#running.keys(), ...this.#waiting.keys()].filter((other) => other !== id);
    return others.some((other) => after(this.#flow, other, (edge) => this.#isOpen(edge), id).has(id));
  }

  #isOpen = (edge) => !edge.max || (this.#rounds.get(edge) ?? 0) < edge.max;

  /**
   * Follows the connections out of a step. Those with a limit come first while they have
   * rounds left, then the others.
   */
  #goOn(node, out) {
    let ways = from(this.#flow, node.id, out);
    // With "Go on if it fails" but no connection for failure, take the normal one. The step's
    // output says that it failed.
    if (!ways.length && out === "failed" && ["model", "tool"].includes(node.kind))
      ways = from(this.#flow, node.id, "done");
    const limited = ways.filter((edge) => edge.max);
    const back = limited.filter(this.#isOpen);
    const taken = back.length ? back : ways.filter((edge) => !edge.max);
    if (!taken.length && limited.length)
      this.#run.note(
        `"${node.name}" still says "${out}" after ${limited[0].max} ${limited[0].max === 1 ? "round" : "rounds"}, so the flow stopped trying.`,
        "warn",
      );
    for (const edge of taken) {
      this.#rounds.set(edge, (this.#rounds.get(edge) ?? 0) + 1);
      this.#waiting.set(edge.to, (this.#waiting.get(edge.to) ?? new Set()).add(node.id));
    }
  }

  #share(id, width) {
    width ? this.#widths.set(id, width) : this.#widths.delete(id);
    this.#run.width = [...this.#widths.values()].reduce((a, b) => a + b, 0);
  }

  // ----------------------------------------------------- what a step reads

  /**
   * The given steps, plus the ones before a step that only picks the way, because it passes on
   * their output.
   */
  #behind(sources, seen = new Set()) {
    for (const id of sources) {
      if (seen.has(id)) continue;
      if (PICKS_THE_WAY.includes(nodeOf(this.#flow, id).kind))
        this.#behind(this.#sources.get(id) ?? [], seen);
      seen.add(id);
    }
    return [...seen];
  }

  #said = (sources) =>
    this.#behind(sources)
      .map((id) => this.#results.get(id))
      .filter(Boolean)
      .join("\n\n");

  /**
   * Value of a {{variable}}. {{check}} is the output of the last check, and {{Check}} the step
   * with exactly that name.
   */
  async #valueOf(given, id, sources, item) {
    const named =
      !Object.hasOwn(VARIABLES, given) && this.#flow.nodes.find((node) => node.name.trim() === given);
    if (named) return this.#results.get(named.id) ?? "(this step has not run)";
    const name = given.toLowerCase();
    if (name === "request") return this.#run.text;
    if (name === "last") return this.#said(sources);
    if (name === "changes") return short(await this.#run.changes(), PASSED_ON) || "(nothing was changed)";
    if (name === "check") return this.#check || "(no check has run)";
    if (name === "command") return this.#commandAfter(id) || "(no check command is set)";
    if (name === "comment") return this.#comment || "(no comment)";
    if (name === "item") return item?.text ?? "";
    const step = this.#flow.nodes.find((node) => node.name.trim().toLowerCase() === name);
    return step && (this.#results.get(step.id) ?? "(this step has not run)");
  }

  async #fill(text, id, sources, item) {
    const values = new Map();
    for (const [, name] of text.matchAll(PLACE))
      if (!values.has(name)) values.set(name, await this.#valueOf(name, id, sources, item));
    return text.replace(PLACE, (all, name) => values.get(name) ?? all);
  }

  /**
   * Builds the prompt of a step. What its instructions do not mention is added to them: the
   * request, and the output of the previous steps, unless the conversation has it already.
   */
  async #compose(node, sources, { item, knows = false } = {}) {
    const prompt = node.prompt?.trim() ?? "";
    const said = mentions(prompt);
    const isMain = talkOf(node) === "main";
    const isListed = node.kind === "each" && (node.over ?? "list") === "list"; // the items were already taken from that output
    const passed = (isListed ? [] : this.#behind(sources))
      .map((id) => nodeOf(this.#flow, id))
      .filter(
        (source) =>
          this.#results.get(source.id) &&
          !said.has("last") &&
          !said.has(source.name.trim().toLowerCase()) &&
          !(source.kind === "check" && said.has("check")) &&
          !(isMain && talkOf(source) === "main"),
      );
    const parts = [
      !knows &&
        !said.has("request") &&
        this.#run.text &&
        (prompt || passed.length ? tagged("request", this.#run.text) : this.#run.text),
      ...passed.map((source) =>
        tagged(
          "from",
          short(this.#results.get(source.id), source.kind === "each" ? PASSED_ON_BY_ALL : PASSED_ON),
          ` step="${source.name.replaceAll('"', "'")}"`,
        ),
      ),
      item && !said.has("item") && tagged("item", item.text),
      await this.#fill(prompt, node.id, sources, item),
    ];
    return parts.filter(Boolean).join("\n\n");
  }

  // ---------------------------------------------------------- the steps

  /** Runs a step. -> the outcome, which decides the connection to follow */
  async #perform(node, sources) {
    this.#share(node.id, 1);
    if (node.kind !== "model" || !node.optional) return this[`_${node.kind}`](node, sources);
    return this._model(node, sources).catch((error) => {
      this.#run.signal.throwIfAborted();
      this.#results.set(node.id, `This step failed: ${error.message}`);
      return "failed";
    });
  }

  async _model(node, sources) {
    const run = this.#run;
    const { task } = run;
    const talk = talkOf(node);
    const files = filesOf(node);
    const model = node.partner ? MIX.slug : (node.model ?? task.models.main);
    const common = {
      model,
      node: node.id,
      effort: node.effort,
      readOnly: files === "read",
      helper: node.helper,
      mix: node.partner && [node.model ?? task.models.main, node.partner],
    };
    // Earlier attempts can also have been a race, or steps with a conversation of their own.
    if (
      node.clean &&
      talk === "main" &&
      (run.firstTurnId || (run.before && (await run.changedFiles("")).length))
    ) {
      const locked = this.#locked.flatMap((entry) => entry.files);
      await run.startOver(model, node.id, locked);
      this.#asked = false;
    }
    if (node.lock) await this.#release(node.id); // in another round, the step must be able to change its own files
    const before = node.lock && (await this.#moment());
    const text = [
      await this.#compose(node, sources, { knows: talk === "main" && this.#asked }),
      this.#feedsList(node.id) &&
        `End with JSON: {"items": ["…", "…"]}. One entry per item, each complete enough to be worked on alone, at most ${MOST_ITEMS}.`,
    ]
      .filter(Boolean)
      .join("\n\n");
    let result;
    if (talk === "main") {
      const images = this.#asked ? [] : run.images;
      this.#asked = true;
      result = await run.main(text, { name: node.name, images, ...common });
    } else {
      const cwd = files === "copy" ? await this.#copy() : undefined;
      result = await run.step(node.name, undefined, {
        text,
        images: run.images,
        from: talk === "copy" ? this.#mainNow() : undefined,
        cwd,
        ...common,
      });
    }
    this.#results.set(node.id, result.text);
    if (node.lock) await this.#lock(node.id, before);
    return "done";
  }

  /**
   * Creates a copy of the folder for one step only. The number keeps names unique when steps
   * run in parallel or repeat.
   */
  #copy = () => this.#run.copy(`copy-${++this.#copies}`);

  /** Whether a "For each" needs a list from this step, possibly after a decision. */
  #feedsList(id, seen = new Set()) {
    return from(this.#flow, id).some(({ to }) => {
      const next = nodeOf(this.#flow, to);
      if (next.kind === "each") return (next.over ?? "list") === "list";
      return PICKS_THE_WAY.includes(next.kind) && !seen.has(to) && this.#feedsList(to, seen.add(to));
    });
  }

  /** The main conversation, or its state before this request while another step is working in it. */
  #mainNow() {
    const { task, history } = this.#run;
    const main = task.lanes.find((lane) => lane.key === "main");
    const isBusy = [...this.#running.keys()].some((id) => talkOf(nodeOf(this.#flow, id)) === "main");
    return isBusy ? history : main;
  }

  async _each(node, sources) {
    const run = this.#run;
    const files = filesOf(node);
    const all = (await this.#itemsOf(node, sources)).map(readItem);
    const items = all.slice(0, MOST_ITEMS);
    const left = all.slice(MOST_ITEMS);
    if (left.length)
      run.note(
        `"${node.name}" did the first ${MOST_ITEMS} of ${all.length} items. Not done: ${left
          .map(({ title }) => title)
          .join(", ")
          .slice(0, 600)}`,
        "warn",
      );
    if (!items.length) {
      this.#results.set(node.id, "There was nothing to do.");
      return "done";
    }
    const together = Math.min(items.length, node.together ?? (files === "change" ? 1 : 4)); // parallel changes would touch the same files
    this.#share(node.id, together);
    const reports = [];
    const room = Math.min(PASSED_ON / 4, PASSED_ON_BY_ALL / items.length - 100); // every item gets a share, or the ones in the middle would be cut out
    const looked = items.map(({ title, text }) => ({
      area: { name: title, where: text === title ? "" : text.slice(0, 300) },
    }));
    let next = 0;
    const work = async () => {
      while (next < items.length) {
        const n = next++;
        const item = items[n];
        const cwd = files === "copy" ? await this.#copy() : undefined;
        const text = await this.#compose(node, sources, { item });
        const said = await run
          .step(`${node.name}: ${item.title}`, undefined, {
            text,
            cwd,
            model: node.model,
            node: node.id,
            effort: node.effort,
            readOnly: files === "read",
            optional: true,
          })
          .catch((error) => (run.signal.throwIfAborted(), { text: `Failed: ${error.message}` }));
        Object.assign(looked[n], said);
        reports[n] = `## ${item.title}\n${short(said.text || "It did not finish.", room)}`;
      }
    };
    try {
      await Promise.all(Array.from({ length: together }, work));
    } finally {
      // In an engagement, each item is a part of the target. Record what became of it for the
      // coverage, also after a stop.
      if (run.task.engagementId && !["open", "confirmed"].includes(node.over))
        this.#app.security.addCoverage(run.task, looked);
    }
    this.#results.set(
      node.id,
      [
        ...reports,
        ...(left.length
          ? [
              `## Not done\n${left.length} more items: ${left
                .map(({ title }) => title)
                .join(", ")
                .slice(0, 2000)}`,
            ]
          : []),
      ].join("\n\n"),
    );
    return "done";
  }

  /**
   * The engagement's findings with this status. A version of "Fix and retest" or "Verify a
   * finding" keeps to the one that the task was started for.
   */
  #findings(status) {
    const { engagementId, findingId } = this.#run.task;
    const only = ["fix", "verify"].includes(this.#flow.base) ? findingId : undefined;
    return this.#app.security
      .findings()
      .filter(
        (finding) =>
          finding.engagementId === engagementId &&
          finding.status === status &&
          (!only || finding.id === only),
      );
  }

  /** The command of the check that comes next after a step, because that one decides about its work. */
  #commandAfter(id) {
    const seen = new Set([id]);
    const next = [id];
    while (next.length) {
      for (const { to } of from(this.#flow, next.shift())) {
        const node = nodeOf(this.#flow, to);
        if (node.kind === "check") return node.command?.trim() || this.#run.task.check;
        if (!seen.has(to)) (seen.add(to), next.push(to));
      }
    }
    return this.#run.task.check;
  }

  async #itemsOf({ over = "list", lines = "" }, sources) {
    const findings = (status) =>
      this.#findings(status).map(({ id, title, target, severity, description, steps, remediation }) => ({
        title,
        id,
        target,
        severity,
        description,
        steps,
        remediation,
      }));
    if (over === "lines")
      return lines
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    if (over === "files") return this.#run.changedFiles();
    if (over === "open") return findings("unverified");
    if (over === "confirmed") return findings("confirmed");
    const before = this.#behind(sources)
      .map((id) => nodeOf(this.#flow, id))
      .filter(({ kind }) => !PICKS_THE_WAY.includes(kind));
    const lists = before
      .map(({ id, kind }) => listIn(kind === "start" ? this.#run.text : (this.#results.get(id) ?? "")))
      .filter(Boolean);
    if (!lists.length)
      throw new Error(
        before.some(({ kind }) => kind === "start")
          ? "Your request has no list to work on. Write one item per line, each with a dash in front."
          : "The step before did not give a list to work on.",
      );
    return lists.flat();
  }

  async _race(node, sources) {
    const run = this.#run;
    const models = node.models.filter(Boolean);
    this.#share(node.id, models.length);
    const text = await this.#compose(node, sources);
    const { finished, advice } = await this.#app.modes.race(run, {
      models,
      text,
      judge: node.judge ?? run.task.models.main,
      node: node.id,
      firstWins: node.pick === "first",
    });
    const passed = finished.filter((result) => result.check !== false);
    let pick = finished.find((result) => result.letter === advice?.best) ?? passed[0];
    if (node.pick === "me") {
      const about = finished
        .map(
          ({ letter, model, check, stats }) =>
            `${letter}: ${model}, ${stats.length} ${stats.length === 1 ? "file" : "files"}${check === undefined ? "" : check ? ", passes your check" : ", fails your check"}${advice?.notes?.[letter] ? `. ${advice.notes[letter]}` : ""}`,
        )
        .join("\n");
      const answer = await this.#question(
        node,
        "Which result should be used?",
        finished.map((result) => `Use ${result.letter}`),
        `${about}${advice?.why ? `\n\n${advice.why}` : ""}`,
      );
      pick = finished.find((result) => answer.startsWith(`Use ${result.letter}`));
    }
    if (!pick)
      throw new Error(`"${node.name}" has no result to keep: ${advice?.why ?? "nobody passed the check."}`);
    await this.#app.modes.adopt(run.task, pick);
    run.firstTurnId = pick.turnId; // so Undo and a fresh start also revert the winner's work
    this.#asked = true; // the winner's conversation is now the main one
    this.#results.set(node.id, `Kept result ${pick.letter} by ${pick.model}. ${advice?.why ?? ""}`.trim());
    return "done";
  }

  async _check(node) {
    const command = node.command?.trim() || this.#run.task.check;
    if (!command)
      throw new Error(
        `"${node.name}" has no command. Write one in the graph, or set "Done when this passes".`,
      );
    const { passed, output } = await this.#run.check({
      command,
      node: node.id,
      shouldFail: Boolean(node.expectFail),
    });
    this.#check = short(output, 8000);
    this.#results.set(node.id, `${passed ? "Passed" : "Failed"}: ${command}\n\n${this.#check}`);
    return passed ? "passed" : "failed";
  }

  async _decide(node, sources) {
    const answers = answersOf(node);
    const question = `${await this.#compose(node, sources)}\n\nLook for yourself where you can. End with JSON: {"answer": ${answers.map((answer) => JSON.stringify(answer)).join(" or ")}, "why": "one or two sentences"}`;
    const { answer, why, said } = await this.#run.judge(node.name, undefined, question, {
      model: node.model,
      node: node.id,
      cwd: filesOf(node) === "copy" ? await this.#copy() : undefined,
    });
    const out = answers.find((other) => other.toLowerCase() === String(answer).trim().toLowerCase());
    if (!out) throw new Error(`"${node.name}" gave no clear answer.`);
    // Whatever it wrote before the answer goes along, for example a list of problems to fix.
    const more = (said ?? "").replace(/(?:```(?:json)?\s*)?\{[^{}]*\}\s*(?:```)?\s*$/, "").trim();
    this.#results.set(node.id, [`${out}. ${why ?? ""}`.trim(), more].filter(Boolean).join("\n\n"));
    return out;
  }

  async #question(node, question, options, about) {
    const main = this.#run.task.lanes.find((lane) => lane.key === "main") ?? { key: "main" };
    const step = this.#run.begin(node.name, undefined, node.id);
    const answer = await this.#app.tasks.askYou(
      this.#run.task,
      main,
      { question, options, about: about?.slice(0, 20_000), choose: true },
      this.#run.signal,
      { lasting: true },
    );
    this.#run.show(step, {
      status: answer ? "done" : "failed",
      ms: Date.now() - step.at,
      note: answer ? answer.split("\n")[0] : "No answer",
    });
    this.#run.signal.throwIfAborted();
    if (!answer) throw new Error("You did not want to go on here.");
    return answer;
  }

  async _ask(node, sources) {
    const answers = answersOf(node);
    const answer = await this.#question(
      node,
      (await this.#fill(node.prompt ?? "", node.id, sources)) || "Go on?",
      answers,
      this.#said(sources),
    );
    const [choice, ...words] = answer.split("\n");
    this.#comment = words.join("\n").trim();
    this.#results.set(node.id, this.#comment && `The user adds: ${this.#comment}`);
    return answers.find((other) => other === choice) ?? answers.at(-1);
  }

  async _tool(node, sources) {
    const run = this.#run;
    const { task } = run;
    const args = {};
    for (const [name, value] of Object.entries(node.args ?? {}))
      args[name] = typeof value === "string" ? await this.#fill(value, node.id, sources) : value;
    const step = run.begin(node.name, undefined, node.id);
    const lane = task.lanes.find((entry) => entry.key === "main") ?? {
      key: "main",
      model: "the app",
      cwd: task.cwd,
    };
    try {
      const { text } = await this.#app.tools.call(task, { ...lane, model: "the app" }, node.tool, args, {
        signal: run.signal,
      });
      run.show(step, { status: "done", ms: Date.now() - step.at, output: text.slice(0, 4000) });
      this.#results.set(node.id, text);
      return "done";
    } catch (error) {
      run.signal.throwIfAborted();
      run.show(step, { status: "failed", ms: Date.now() - step.at, note: error.message });
      if (!node.optional) throw error;
      this.#results.set(node.id, `The tool failed: ${error.message}`);
      return "failed";
    }
  }

  async _verify(node) {
    const { modes, security } = this.#app;
    const { task, signal } = this.#run;
    const wanted = node.retest ? "confirmed" : "unverified";
    const open = this.#findings(wanted);
    const check = ({ id, status }) =>
      modes
        .verify(this.#run, security.finding(id), {
          retest: Boolean(node.retest),
          model: node.model ?? task.models.main,
          node: node.id,
        })
        .catch((error) => {
          signal.throwIfAborted();
          security.setFinding(id, {
            status,
            by: "the app",
            note: `Could not be checked: ${error.message}`,
          });
        });
    await this.#run.together(open, check, VERIFY_AT_ONCE);
    signal.throwIfAborted();
    this.#results.set(
      node.id,
      open
        .map(({ id }) => security.finding(id))
        .map(
          (finding) =>
            `- [${finding.status}] ${finding.severity}: ${finding.title} (${finding.target}). ${finding.history.at(-1).note}`,
        )
        .join("\n") || "There were no findings to check.",
    );
    return "done";
  }

  async _end(node, sources) {
    const text = await this.#fill(node.prompt ?? "", node.id, sources);
    if (text.trim()) this.#run.note(short(text.trim(), 1500));
  }

  // -------------------------------------------------------------- locks

  async #moment() {
    const { task } = this.#run;
    if (["full", "bypass"].includes(task.access))
      throw new Error("Files can only be locked inside the sandbox. Choose another access level.");
    if (!this.#run.before)
      throw new Error(`Locking files needs a checkpoint of the folder, and that failed: ${this.#run.noUndo}`);
    return this.#app.snapshots.take(task.cwd, this.#run.before);
  }

  /** Makes the files that a step wrote read-only for every later step. */
  async #lock(id, before) {
    const { snapshots, tasks } = this.#app;
    const { task } = this.#run;
    const now = await snapshots.take(task.cwd, before);
    const files = (
      await snapshots.diff(task.cwd, before, now, "--name-only", "--no-renames", "--diff-filter=d", "-z")
    )
      .split("\0")
      .filter(Boolean);
    if (!files.length) return;
    this.#locked.push({ id, files, at: now });
    await tasks.lock(
      task,
      this.#locked.flatMap((entry) => entry.files),
    );
  }

  async #release(id) {
    if (!this.#locked.some((entry) => entry.id === id)) return;
    this.#locked = this.#locked.filter((entry) => entry.id !== id);
    await this.#app.tasks.lock(
      this.#run.task,
      this.#locked.flatMap((entry) => entry.files),
    );
  }

  async #unlock(failure) {
    if (!this.#locked.length) return;
    const { snapshots, tasks } = this.#app;
    const { task } = this.#run;
    try {
      if (failure) return;
      for (const { files, at } of this.#locked) {
        const touched = await snapshots.diff(
          task.cwd,
          at,
          await snapshots.take(task.cwd, at),
          "--name-only",
          "--",
          ...files,
        );
        if (touched.trim())
          throw new Error(`Locked files changed anyway, so this result proves nothing: ${touched.trim()}`);
      }
    } finally {
      await tasks.lock(task, []);
    }
  }
}
