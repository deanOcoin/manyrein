// The app's own tools. Each pack is one file in this folder.
//
// The engine learns about all of them when a conversation starts, because it
// cannot add any later. The gateway then shows the model only those that are
// switched on, and `find_tools` lets the model switch on more by itself.
//
// A pack:  { id, name, icon, about, when, tools }
//   when(situation)  "always", "needed" or "off", unless the user chose.
//                    situation: { engagement, access, mode }
// A tool:  { id, name, about, description, input, required, reach, run, … }
//   about         one or two plain sentences for people
//   description   what a model must know to use it well; sent with every step
//   input         JSON schema of each argument; `required` lists the needed ones
//   reach         "none"    works only on its arguments
//                 "folder"  reads the project folder
//                 "lookup"  asks the public services in `asks`, and nobody else
//                 "web"     goes to the public internet
//                 "target"  goes to hosts in the scope of an engagement
//                 "browser" uses the app's browser; in an engagement, only for its scope
//                 "computer" uses your screen, mouse, keyboard and programs
//                 "linux"   runs in a Linux machine that has only the project folder
//   asks          the services of a "lookup" tool: ["api.osv.dev"]
//   sends         what leaves the computer, in plain words
//   costs         what one use costs, for people: "about $0.006 each"
//   needs         the host whose key it needs: "nanogpt"
//   writes        true if it changes files
//   rare          true: the model has to look it up with find_tools first
//   after         the tool (or one of those) that has to be used first; this one comes with it
//   passive       true: also allowed in a look-only engagement
//   shown(args)   one short line for the evidence log
//   risky(args, ctx) the same thing written as a command, if it should be checked first
//   talk          true: it only makes sense inside a conversation
//   sample        arguments for "Try it" and for the check of the tool itself.
//                 PRACTICE in it stands for the address of the practice target
//   before        calls that lead up to the sample: [["browser_open", { url: "PRACTICE/" }]]
//   expect        a pattern that the answer to the sample has to match
//   run(args, ctx) -> text, or { text, images: ["data:…"] }; throw `No` if the call was wrong
import { randomBytes } from "node:crypto";
import { gist } from "../../web/gist.mjs";
import { mapJson } from "../guards.mjs";
import { ACCESS, checkpointsOf } from "../policy.mjs";
import { Folder, No, Target, lookUp, openWeb } from "../reach.mjs";
import { fitArguments } from "./arguments.mjs";
import browser from "./browser.mjs";
import code from "./code.mjs";
import codesec from "./codesec.mjs";
import computer from "./computer.mjs";
import decode from "./decode.mjs";
import files from "./files.mjs";
import guides from "./guides.mjs";
import help from "./help.mjs";
import intel from "./intel.mjs";
import linux from "./linux.mjs";
import programs from "./programs.mjs";
import recon from "./recon.mjs";
import report from "./report.mjs";
import web from "./web.mjs";
import webapp from "./webapp.mjs";
import windows from "./windows.mjs";
import work from "./work.mjs";

const PACKS = [
  help,
  work,
  code,
  web,
  browser,
  computer,
  ...(process.platform === "win32" ? [windows] : []),
  linux,
  codesec,
  programs,
  decode,
  files,
  recon,
  webapp,
  intel,
  guides,
  report,
];

const LONGEST = 30_000; // max. characters in one answer; more only fills the conversation
const FOUND_AT_ONCE = 6;
const NAMED = 5; // max. tools per pack that are listed by name for the model
const NATIVE = "chatgpt/"; // requests of these models do not go through the gateway

const words = (text) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
const urlsIn = (text) => String(text).match(/https?:\/\/[^\s<>"'`)\]}]+/g) ?? [];
const plainUrl = (url) =>
  url
    .replace(/#.*$/, "")
    .replace(/[.,;:!?]+$/, "")
    .replace(/\/$/, "");

/** Cuts the middle out of an answer that is too long, and says so. */
export const shorten = (text, limit = LONGEST) =>
  text.length <= limit
    ? text
    : `${text.slice(0, limit * 0.7)}\n\n… (${text.length - limit} characters left out; ask for a smaller part) …\n\n${text.slice(-limit * 0.3)}`;

/** Everything in a text that looks like the name of a tool. */
const namesIn = (text) => new Set(String(text).match(/\b[a-z]+(?:_[a-z0-9]+)+\b/g));

export class Tools {
  #app;
  #packs;
  #tools = new Map(); // id -> tool
  #found = new Map(); // thread id -> tools the model looked up in that thread
  #known = new Map(); // task id -> addresses named by the user, a search or a page
  #memory = new Map(); // task or engagement id -> what its tools remember
  #status;

  constructor(app, packs = PACKS) {
    this.#app = app;
    this.#packs = packs;
    this.#status = app.store.read("tool-status.json", {});
    for (const pack of this.#packs)
      for (const tool of pack.tools) this.#tools.set(tool.id, { ...tool, pack });
  }

  get(id) {
    return this.#tools.get(id);
  }

  /** The data for the browser: everything except the code. */
  view() {
    const usual = (when) => ({
      ...Object.fromEntries(ACCESS.map((access) => [access, when({ access, mode: "solo" })])),
      engagement: when({ engagement: {}, access: "edit", mode: "solo" }),
    });
    return this.#packs.map(({ id, name, icon, about, tools, when }) => ({
      id,
      name,
      icon,
      about,
      usual: usual(when), // the default for each kind of task, unless the user chose something else
      tools: tools.map((tool) => ({
        ...Object.fromEntries(
          [
            "id",
            "name",
            "about",
            "reach",
            "asks",
            "sends",
            "costs",
            "needs",
            "writes",
            "rare",
            "talk",
            "sample",
          ].map((key) => [key, tool[key]]),
        ),
        input: tool.input ?? {},
        required: tool.required ?? [],
        checks: Boolean(tool.expect),
        engagement: this.needsEngagement(tool.id),
      })),
    }));
  }

  /** Whether a tool only makes sense in a security engagement. */
  needsEngagement(id) {
    const { reach, only } = this.#tools.get(id);
    const fits = (engagementId) => {
      try {
        return !only || Boolean(only({ task: { engagementId }, lane: {}, app: this.#app }));
      } catch {
        return false;
      }
    };
    return reach === "target" || (!fits() && fits("any"));
  }

  // ------------------------------------------------------ who gets which

  /** What each pack is set to in a task: "always", "needed" or "off". */
  packsOf(task) {
    const engagement = this.#app.security.engagementOf(task);
    const situation = { engagement, access: task.access, mode: task.mode };
    return Object.fromEntries(
      this.#packs.map((pack) => [
        pack.id,
        task.packs?.[pack.id] ?? this.#app.settings.packs?.[pack.id] ?? pack.when(situation),
      ]),
    );
  }

  /** Returns why a tool cannot be used in this context, regardless of its setting. */
  #blocked(tool, task, lane) {
    const engagement = this.#app.security.engagementOf(task);
    if (tool.reach === "target" && !engagement)
      return "It needs a security engagement, which says what may be tested.";
    if (tool.reach === "computer" && engagement) return "It would get around the scope of the engagement.";
    if (["target", "browser", "linux"].includes(tool.reach) && engagement?.passive && !tool.passive)
      return "This engagement is look-only.";
    if (["lookup", "web"].includes(tool.reach) && engagement?.private)
      return "This engagement keeps its data away from other services.";
    if (tool.needs && !this.#app.hosts.key(this.#app.hosts.host(tool.needs)))
      return `It needs a key for ${this.#app.hosts.host(tool.needs).name}.`;
    if (tool.writes && (lane?.readOnly || task.access === "look")) return "This step may not change files.";
    if (tool.only && !tool.only({ task, lane, model: this.#app.hosts.model(lane?.model), app: this.#app }))
      return "It does not apply here.";
  }

  /** "always", "needed", "off" or "blocked" */
  modeOf(tool, task, lane, packs = this.packsOf(task)) {
    if (this.#blocked(tool, task, lane)) return "blocked";
    const own = this.#app.settings.tools?.[tool.id];
    if (own === "off" || packs[tool.pack.id] === "off") return "off";
    if (own) return own;
    return tool.rare ? "needed" : packs[tool.pack.id];
  }

  /** The ids of the tools that are sent with the next step of a conversation. */
  visible(task, lane) {
    const packs = this.packsOf(task);
    const found = this.#found.get(lane.threadId);
    const isFixed = lane.model.startsWith(NATIVE); // tools cannot be added later
    const having = (mode) =>
      [...this.#tools.values()].filter((tool) => this.modeOf(tool, task, lane, packs) === mode);
    const needed = having("needed").map((tool) => tool.id);
    const ids = new Set([
      ...having("always")
        .filter((tool) => !tool.after || isFixed || found?.has(tool.id))
        .map((tool) => tool.id),
      ...needed.filter((id) => found?.has(id)),
    ]);
    if (needed.every((id) => ids.has(id))) ids.delete("find_tools"); // nothing left to find
    return ids;
  }

  #spec({ id, description, input = {}, required = [] }) {
    return {
      type: "function",
      name: id,
      description,
      inputSchema: { type: "object", properties: input, required, additionalProperties: false },
    };
  }

  /** The tools the engine is told about when a conversation starts. */
  registry(task, lane) {
    const seen = lane.model.startsWith(NATIVE) && this.visible(task, lane);
    return [...this.#tools.values()]
      .filter((tool) => !seen || (seen.has(tool.id) && tool.id !== "find_tools"))
      .map((tool) => this.#spec(tool));
  }

  /** Called by the gateway for every step: keeps the engine's own tools and those of ours that are on. */
  pick(task, lane, specs) {
    if (!specs || !task || !lane) return specs;
    const ids = this.visible(task, lane);
    return specs
      .filter(({ name }) => !this.#tools.has(name) || ids.has(name))
      .map((spec) =>
        spec.name === "find_tools"
          ? { ...spec, description: `${spec.description}\n${this.#index(task, lane, ids)}` }
          : spec,
      );
  }

  /** One line per pack with the tools that can be found, so the model knows when to search. */
  #index(task, lane, ids) {
    const packs = this.packsOf(task);
    return this.#packs
      .flatMap((pack) => {
        const names = pack.tools
          .map((tool) => this.#tools.get(tool.id))
          .filter(
            (tool) => !ids.has(tool.id) && !tool.after && this.modeOf(tool, task, lane, packs) === "needed",
          )
          .map((tool) => tool.id);
        return names.length
          ? [
              `${pack.name}: ${names.length > NAMED ? `${names.slice(0, NAMED - 1).join(", ")} and ${names.length - NAMED + 1} more` : names.join(", ")}`,
            ]
          : [];
      })
      .join("\n");
  }

  /** Finds the best matches for a need in plain words. The model can use them from its next step on. */
  find(task, lane, need) {
    const packs = this.packsOf(task);
    const wanted = words(need);
    const score = (tool) => {
      const [name, about] = [
        words(`${tool.id} ${tool.name}`),
        words(`${tool.about} ${tool.description} ${tool.pack.name}`),
      ];
      const near = (list, word) =>
        list.some(
          (other) =>
            other === word ||
            (word.length > 3 &&
              other.length > 3 &&
              (other.startsWith(word.slice(0, 5)) || word.startsWith(other))),
        );
      return (
        wanted.reduce(
          (sum, word) => sum + (word.length < 3 ? 0 : near(name, word) ? 5 : near(about, word) ? 1 : 0),
          0,
        ) + (need.includes(tool.id) ? 50 : 0)
      );
    };
    const best = [...this.#tools.values()]
      .filter(
        (tool) =>
          tool.id !== "find_tools" && ["always", "needed"].includes(this.modeOf(tool, task, lane, packs)),
      )
      .map((tool) => [score(tool), tool])
      .filter(([points]) => points > 0)
      .sort((a, b) => b[0] - a[0])
      .slice(0, FOUND_AT_ONCE)
      .map(([, tool]) => tool);
    this.#open(
      lane,
      best.map((tool) => tool.id),
    );
    return best;
  }

  /** The tools that a need names and this conversation cannot have, each with the reason. */
  refused(task, lane, need) {
    const packs = this.packsOf(task);
    return [...namesIn(need)]
      .map((id) => this.#tools.get(id))
      .filter((tool) => tool && ["off", "blocked"].includes(this.modeOf(tool, task, lane, packs)))
      .map((tool) => `${tool.id}: ${this.#blocked(tool, task, lane) ?? "It is switched off here."}`);
  }

  /** Tools that a request mentions by name are switched on right away, without a lookup. */
  mentioned(lane, text) {
    this.#open(
      lane,
      [...namesIn(text)].filter((name) => this.#tools.has(name)),
    );
  }

  /** Switches tools on for a conversation, from the model's next step on. */
  #open(lane, ids) {
    if (ids.length)
      this.#found.set(lane.threadId, new Set([...(this.#found.get(lane.threadId) ?? []), ...ids]));
  }

  // ------------------------------------------------------------- running

  /**
   * Remembers addresses named by a person or a search. Without internet access, a task can
   * only read those.
   */
  learn(task, text) {
    const known = this.#known.get(task.id) ?? new Set();
    for (const url of urlsIn(text)) known.add(plainUrl(url));
    this.#known.set(task.id, known);
  }

  #isKnown(task, url) {
    if (!this.#known.get(task.id)?.has(plainUrl(url))) {
      // After a restart, the user's messages are still in the log of the task.
      for (const { method, params } of this.#app.tasks.log(task.id))
        if (["run/started", "user/steered"].includes(method)) this.learn(task, params.text ?? "");
    }
    return this.#known.get(task.id)?.has(plainUrl(url));
  }

  /** Shared memory for the tools of one engagement, or of one task if there is no engagement. */
  memory(task) {
    const id = task.engagementId ?? task.id;
    if (!this.#memory.has(id)) this.#memory.set(id, new Map());
    return this.#memory.get(id);
  }

  #context(tool, task, lane, signal, by) {
    const app = this.#app;
    const engagement = app.security.engagementOf(task);
    let folder;
    let target;
    const charge = (cost, what, host = "nanogpt") => {
      if (!(cost > 0)) return;
      const entry = {
        at: Date.now(),
        taskId: task.id,
        threadId: lane.threadId,
        host,
        model: `${host}/${what}`,
        input: 0,
        cached: 0,
        output: 0,
        cost,
        ms: 0,
      };
      app.store.append("ledger.jsonl", entry);
      app.tasks.addCost(lane.threadId, entry);
    };
    const context = {
      app,
      by,
      task,
      lane,
      signal,
      engagement,
      memory: this.memory(task),
      get folder() {
        return (folder ??= new Folder(lane.cwd, { denied: [app.store.dir, checkpointsOf(app.store.dir)] }));
      },
      get target() {
        return (target ??= new Target(engagement, { signal, ownPort: app.port }));
      },
      close: () => target?.close(),
      charge,
      /** Throws if the task's budget does not cover what a tool is about to spend. */
      affords(cost) {
        if (task.cap != null && task.spent + cost > task.cap)
          throw new No("The budget of this task does not cover that.");
      },
      lookUp: (url, options) => lookUp(tool.asks ?? [], url, { signal, ...options }),
      /** Opens any public page. Without internet access, only pages that somebody named. */
      openWeb: async (url, options) => {
        const open = by !== "work" || (["internet", "full", "bypass"].includes(task.access) && !engagement);
        if (!open && !this.#isKnown(task, url))
          throw new No(
            "This task has no internet access, so only addresses from the user, from search_web or from a page you read can be opened. Search for it first.",
          );
        const scope = engagement && new Target(engagement);
        const check = (host) => {
          if (scope?.includes(host)) throw new No("That host is part of the test. Use http_request for it.");
          if (scope?.excludes(host)) throw new No(`The engagement says never to touch ${host}.`);
        };
        return openWeb(url, { signal, check, ...options });
      },
      learn: (text) => this.learn(task, text),
      isKnown: (url) => this.#isKnown(task, url),
      /**
       * Asks the user before something happens outside the sandbox; see tasks.leave. Not needed
       * when the user runs the tool by hand.
       */
      leave: async (question) => by !== "work" || app.tasks.leave(task, lane, question, signal),
      /**
       * Checks whether an action on a target is allowed; the action is written as a command. When
       * the user runs the tool by hand it is their own decision, within the scope.
       */
      mayRun: async (what) =>
        by === "work"
          ? app.tasks.mayRun(task, what, lane.cwd, signal)
          : { decision: "allow", reason: "You used it yourself.", by: "you" },
      /** Asks a model one question outside the conversation. The cost counts towards the same budget. */
      ask: (question) =>
        app.ask({ threadId: lane.threadId, signal: signal ?? AbortSignal.timeout(180_000), ...question }),
      askYou: (question) => app.tasks.askYou(task, lane, question, signal),
      /**
       * Runs a command in the sandbox with the same permissions the model has. In an engagement it
       * is checked first.
       */
      run: async (command, options) => {
        if (
          task.access === "full" &&
          !(await context.leave({ key: `run ${command}`, title: "May I run this?", detail: command }))
        )
          throw new No("The user did not allow that command.");
        return app.security.run(task, command, {
          quiet: true,
          ask: by === "work",
          byHand: by !== "work",
          cwd: lane.cwd,
          signal,
          access: lane.readOnly ? "look" : task.access,
          ...options,
        });
      },
      find: (need) => this.find(task, lane, need),
      refused: (need) => this.refused(task, lane, need),
      describe: (found) => found.map((entry) => this.#spec(entry)),
    };
    return context;
  }

  /**
   * Runs a tool once. Every call from a model, a flow or the user goes through here, so the
   * same limits apply to all of them. -> { text, images }
   */
  async call(task, lane, id, args, { signal = this.#app.tasks.signalOf(task), by = "work" } = {}) {
    const tool = this.#tools.get(id);
    if (!tool) throw new No(`There is no tool "${id}".`);
    const { security } = this.#app;
    security.assertActive(task);
    const why = this.#blocked(tool, task, lane);
    if (why) throw new No(why);
    if (by === "work" && this.modeOf(tool, task, lane) === "off")
      throw new No("The user switched this tool off.");
    let ignored;
    ({ args, ignored } = fitArguments(tool, args));
    // Hidden passwords are put back into commands, but not into web requests: a search for the
    // placeholder must not send the real value.
    if (by === "work" && ["web", "lookup"].includes(tool.reach))
      args = JSON.parse(mapJson(JSON.stringify(args), (text) => this.#app.shield.mask(text)));

    const context = this.#context(tool, task, lane, signal, by);
    const isTarget =
      tool.reach === "target" || (["browser", "linux"].includes(tool.reach) && Boolean(task.engagementId));
    let check;
    if (isTarget) {
      const engagement = security.engagementOf(task);
      const what =
        tool.risky?.(args, context) ??
        (engagement.check === "all" && `${id} ${tool.shown?.(args) ?? JSON.stringify(args)}`);
      if (what) {
        check = await context.mayRun(what);
        if (check.decision !== "allow")
          throw new No(
            `The app did not do that: ${check.reason} Do not look for another way to do the same thing.`,
          );
      }
    }
    if (task.access === "full" && !isTarget) await this.#askForAll(tool, args, context);
    const started = Date.now();
    const said = tool.shown?.(args) ?? JSON.stringify(args).slice(0, 300);
    const log = (output, exitCode) => {
      if (isTarget) security.logTool(task, lane, { command: `${id} ${said}`, exitCode, output, check });
      // Tools that only work on their arguments change nothing on this computer, so they are not
      // logged.
      if (by === "check" || (tool.reach === "none" && !tool.writes)) return;
      const kind = tool.writes ? "edit" : ["browser", "computer"].includes(tool.reach) ? "outside" : "tool";
      // For clicks, log the name of the element and not its number. The first line of the tool's
      // output has it.
      const did =
        kind === "outside" &&
        !exitCode &&
        /^(?:Clicked|Typed|Pressed|Chose|Filled|Scrolled|Dragged|Opened)\b[^\n]{0,300}/.exec(output)?.[0];
      this.#app.activity.add(task, lane, {
        kind,
        what: did || `${tool.name}: ${tool.shown?.(args) ?? gist(id, args)}`,
        ok: !exitCode,
        ms: Date.now() - started,
        by: by === "you" ? "you" : lane.model,
        where: tool.reach,
        ...(exitCode && { why: output }),
        ...(check && { allowedBy: check.by === "rule" ? "a fixed rule" : check.by }),
      });
    };
    try {
      const answer = await tool.run(args, context);
      let { text, images = [] } = typeof answer === "string" ? { text: answer } : answer;
      if (ignored.length)
        text += `\n(${ignored.map((name) => `"${name}"`).join(", ")} ${ignored.length === 1 ? "is not an argument" : "are not arguments"} of this tool and did nothing. It takes: ${Object.keys(tool.input ?? {}).join(", ") || "nothing"}.)`;
      this.#saw(id, { ok: true, ms: Date.now() - started, by });
      this.#open(
        lane,
        [...this.#tools.values()]
          .filter((other) => [other.after].flat().includes(id))
          .map((other) => other.id),
      );
      log(text, 0);
      return { text: shorten(text), images };
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof No))
        this.#saw(id, { ok: false, ms: Date.now() - started, by, why: error.message.slice(0, 300) });
      log(error.message, 1);
      throw error;
    } finally {
      context.close();
    }
  }

  /**
   * Access mode "Everything, ask me": changes, commands and websites need the user's approval.
   * The browser and computer tools ask by themselves.
   */
  async #askForAll(tool, args, { leave }) {
    const what = args.file ?? tool.shown?.(args) ?? gist(tool.id, args);
    const host = URL.parse(args.url ?? "")?.host;
    const question =
      (tool.writes && { key: "change files", title: "May I change files in this folder?" }) ||
      (tool.reach === "linux" &&
        (args.command || args.packages || args.scanner) && {
          key: `linux ${tool.id} ${what}`,
          title: "May I run this in Linux?",
        }) ||
      (tool.reach === "web" && {
        key: `web ${host ?? tool.id}`,
        title: host ? `May I read ${host}?` : `May I ${tool.name.toLowerCase()}?`,
      }) ||
      (tool.reach === "lookup" && { key: `web ${tool.asks[0]}`, title: `May I ask ${tool.asks[0]}?` });
    if (question && !(await leave({ ...question, detail: `${tool.name}: ${what}` })))
      throw new No("The user did not allow that.");
  }

  /** Records the result of the last use of a tool, no matter who used it. */
  #saw(id, result) {
    const before = this.#status[id];
    this.#status[id] = { ...result, at: Date.now(), uses: (before?.uses ?? 0) + 1 };
    // Saving every use would mean many writes. A changed result is saved immediately, anything
    // else at most every five seconds.
    if (before?.ok === result.ok && Date.now() - before.at < 5000) return;
    this.#app.store.write("tool-status.json", this.#status);
    this.#app.emit("patch", { patch: { toolStatus: { ...this.#status } } });
  }

  status() {
    return this.#status;
  }

  // ------------------------------------------------------------- by hand

  /** Runs a tool for the user: in a folder, or in an engagement for tools that touch a target. */
  async tryOut(id, args, { cwd, engagementId, by = "you", as = "by-hand", signal }) {
    const { talk, reach, writes } = this.#tools.get(id) ?? {};
    if (talk) throw new No("This tool only makes sense inside a conversation.");
    if (!cwd && (reach === "folder" || (reach === "linux" && id !== "linux_machines") || writes))
      throw new No("Choose a folder first.");
    const task = {
      id: `${as}-${engagementId ?? "none"}`,
      suffix: randomBytes(6).toString("hex"),
      cwd,
      access: "internet",
      mode: "solo",
      engagementId,
      spent: 0,
      cap: null,
      models: {},
      lanes: [],
      title: "By hand",
    };
    const lane = { key: "main", label: "You", model: "you", cwd, threadId: undefined };
    const minutes = reach === "linux" ? 45 : 2; // the first use of a machine downloads and sets it up
    return this.call(task, lane, id, args, {
      signal: signal ?? AbortSignal.timeout(minutes * 60_000),
      by,
    }).catch((error) => {
      throw error.name === "TimeoutError" && !signal
        ? new No(`This took longer than ${minutes} minutes, so it was stopped.`)
        : error;
    });
  }

  /** Whether the check of a tool needs the practice target. */
  usesPractice(id) {
    const { sample, before } = this.#tools.get(id);
    return this.needsEngagement(id) || JSON.stringify([sample, before]).includes("PRACTICE");
  }

  /**
   * Runs a tool with its own sample arguments and checks the answer. `before` lists calls that
   * have to run first. PRACTICE is replaced by the address of the practice target.
   * -> { ok, why }
   */
  async check(id, { practice, ...place }) {
    const { sample, expect, before = [], reach } = this.#tools.get(id);
    const machine =
      reach === "linux" && sample.machine
        ? (await this.#app.linux.status()).machines.find(({ ready }) => ready)?.id
        : undefined; // a check never downloads a machine
    const as = `check-${id}`; // a separate browser, because several checks run at once
    const use = (tool, args) =>
      this.tryOut(tool, JSON.parse(JSON.stringify(args).replaceAll("PRACTICE", practice ?? "")), {
        ...place,
        by: "check",
        as,
      });
    try {
      for (const [tool, args] of before) await use(tool, args);
      const { text, images } = await use(id, { ...sample, ...(machine && { machine }) });
      const ok = expect.test(text) || (expect.source === "picture" && images.length > 0);
      if (!ok)
        this.#saw(id, {
          ok: false,
          ms: 0,
          by: "check",
          why: `It gave an unexpected answer: ${text.slice(0, 200)}`,
        });
      return { ok, why: ok ? undefined : this.#status[id].why };
    } catch (error) {
      this.#saw(id, { ok: false, ms: 0, by: "check", why: error.message.slice(0, 300) });
      return { ok: false, why: error.message };
    } finally {
      const task = { id: `${as}-${place.engagementId ?? "none"}` };
      this.#app.browsers?.close(task);
      if (reach === "linux") await this.#app.linux?.forget(task);
    }
  }

  /** Drops the looked-up tools of a conversation that is gone. */
  forgetLane(threadId) {
    this.#found.delete(threadId);
    this.#app.recall.forget(threadId);
  }
}
