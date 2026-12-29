// A task is one piece of work in the sidebar. It owns lanes; each lane is one
// Codex thread with its own role and model. Every event worth keeping is
// logged in the same shape it streams in, so the browser rebuilds an old task
// with the code that renders a live one.
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { plainCommand } from "../web/command.mjs";
import { fingerprint, reviewCommand, staysInside } from "./checks.mjs";
import { checkClaims, isRefusal } from "./claims.mjs";
import { cleanEnv } from "./engine.mjs";
import { MIX, toolServer } from "./engine-home.mjs";
import {
  accessSettings,
  buildPolicy,
  checkWorkspace,
  checkpointsOf,
  describeLimits,
  helperProfile,
} from "./policy.mjs";
import { fileStats } from "./modes.mjs";
import { storeOf } from "./snapshots.mjs";
import { PRACTICE, readCalls, readEvents, tally } from "./toolcheck.mjs";
import { parse } from "./tuning.mjs";

const NATIVE = "chatgpt/"; // models billed to a ChatGPT plan, not to a key
const NEVER_USED = /no rollout/i; // what the engine says about a conversation that has not run a turn
const MAX_OUTPUT_LOGGED = 60_000;
const LOGGED = new Set([
  "turn/started",
  "item/completed",
  "turn/plan/updated",
  "turn/completed",
  "thread/compacted",
  "error",
]);

/** Steps that can change files. */
const STEPS = new Set(["commandExecution", "fileChange", "dynamicToolCall", "mcpToolCall"]);

const newId = () => randomBytes(6).toString("hex");
const textInput = (text) => ({ type: "text", text, text_elements: [] });

export class Tasks {
  #app;
  #tasks;
  #lanes = new Map(); // threadId -> { task, lane }
  #loaded = new Set(); // threads this engine process has open
  #turns = new Map(); // threadId -> the running turn
  #transcripts = new Map(); // threadId -> the file the engine writes it to
  #calls = new Set(); // tools that models are using right now: AbortControllers
  #requests = new Map(); // approvals waiting for the user
  #runs = new Map(); // taskId -> AbortController of the running mode
  #contexts = new Map(); // threadId -> what its last request was made of
  #edits = new Map(); // item id -> the changes a patch wants to make
  #allowed = new Map(); // task id -> commands the user allowed for the whole task
  #helpers = new Map(); // folder -> the profile our own git and cp use there
  #git; // the folder of the git program
  #cutOff = []; // tasks that were working when the app was closed

  constructor(app) {
    this.#app = app;
    this.#tasks = new Map(app.store.read("tasks.json", []).map((task) => [task.id, task]));
    for (const task of this.#tasks.values()) {
      if (task.exact) {
        this.#cutOff.push(task);
        continue;
      }
      task.background = []; // they ended with the engine
      for (const lane of task.lanes) this.#index(task, lane);
      if (task.status === "idle") continue;
      task.status = "idle";
      // Tests that were locked for a builder must not stay locked for good.
      task.locked = [];
      task.suffix = newId();
      this.#cutOff.push(task);
    }
  }

  /** The app was closed in the middle of these. Once the engine runs, their changes can be recorded. */
  closeCutOff() {
    return Promise.all(this.#cutOff.map((task) => (task.exact ? this.#endTrial(task) : this.#close(task))));
  }

  async #close(task) {
    const log = this.log(task.id);
    const later = log.slice(log.findLastIndex((event) => event.method === "run/started"));
    const { runId } = later[0]?.params ?? {};
    const own = later.filter((event) => event.params.runId === runId);
    if (!runId || own.some((event) => event.method === "run/finished")) return; // only a summary was cut off
    const before = own.find((event) => event.params.before)?.params.before;
    const after = before && (await this.#app.snapshots.take(task.cwd, before).catch(() => undefined));
    this.note(task, undefined, "run/finished", {
      runId,
      before,
      after,
      files: after && (await fileStats(this.#app.snapshots, task.cwd, before, after)),
      firstTurnId: later.find((event) => event.method === "turn/started" && event.lane === "main")?.params
        .turn.id,
      status: "stopped",
      error: "The app was closed while this was running. Send a message to continue.",
    });
  }

  // ------------------------------------------------------------- records

  list() {
    return [...this.#tasks.values()]
      .filter((task) => !task.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id) {
    const task = this.#tasks.get(id);
    if (!task) throw new Error("That task no longer exists.");
    return task;
  }

  log(id) {
    const live = this.get(id).lanes.flatMap((lane) => {
      const params = this.#contexts.get(lane.threadId);
      const { id: turnId, open = new Map() } = this.#turns.get(lane.threadId) ?? {};
      const unfinished = [...open.values()].map((item) => ({
        at: 0,
        lane: lane.key,
        method: "item/started",
        params: { turnId, item },
      }));
      return [...(params ? [{ at: 0, lane: lane.key, method: "context", params }] : []), ...unfinished];
    });
    return [...this.#app.store.lines(`tasks/${id}.jsonl`), ...live];
  }

  pending() {
    return [...this.#requests.values()].map(({ view }) => view);
  }

  taskFor(threadId) {
    return this.#lanes.get(threadId)?.task;
  }

  laneFor(threadId) {
    return this.#lanes.get(threadId)?.lane;
  }

  /** How many of a task's conversations are working at this moment. */
  parallel(task) {
    return task.lanes.filter((lane) => this.#turns.has(lane.threadId)).length;
  }

  create({ cwd, prompt, ...options }) {
    if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`"${cwd}" is not a folder on this computer.`);
    }
    const folder = fs.realpathSync(cwd);
    checkWorkspace(folder);
    const now = Date.now();
    const task = {
      id: newId(),
      title: prompt.trim().split("\n")[0].slice(0, 80) || "New task",
      cwd: folder,
      suffix: newId(),
      lanes: [],
      status: "idle",
      spent: 0,
      createdAt: now,
      updatedAt: now,
      mode: "solo",
      access: "edit",
      trusted: false,
      cap: null,
      ...options,
    };
    this.#tasks.set(task.id, task);
    this.save(task);
    if (["full", "bypass"].includes(task.access))
      this.#app.activity.add(task, undefined, {
        kind: "change",
        what: `Started with access "${task.access}"`,
        by: "you",
      });
    return task;
  }

  update(id, patch) {
    const task = this.get(id);
    if (patch.access && patch.access !== task.access)
      this.#app.activity.add(task, undefined, {
        kind: "change",
        what: `Access changed from "${task.access}" to "${patch.access}"`,
        by: "you",
      });
    const allowed = [
      "title",
      "models",
      "effort",
      "mode",
      "access",
      "cap",
      "check",
      "private",
      "archived",
      "findingId",
      "hunt",
      "firstWins",
      "packs",
    ];
    for (const key of allowed) if (key in patch) task[key] = patch[key];
    this.save(task);
    if (patch.archived)
      (this.stop(id), this.#app.browsers.close(task), this.#app.linux.forget(task).catch(() => {})); // out of sight must not mean still spending
    else if ("access" in patch && task.status !== "idle")
      this.#app.emit("toast", {
        tone: "warn",
        text: "This applies from the next step on. What is running now keeps its old access; press Stop to end it.",
      });
    // Raising the cap answers the question whether to go on.
    const asked =
      "cap" in patch && this.pending().find((view) => view.taskId === id && view.method === "app/budget");
    if (asked) this.answer(asked.key, "accept");
    return task;
  }

  save(task) {
    this.#app.store.write("tasks.json", [...this.#tasks.values()]);
    this.#app.emit("task", { task });
  }

  /** Something the user should see in the transcript, now and later. */
  note(task, lane, method, params) {
    const event = { at: Date.now(), lane: lane?.key ?? "main", method, params };
    this.#app.store.append(`tasks/${task.id}.jsonl`, event);
    this.#tell(task, event);
  }

  told = 0; // events so far, so that a page knows which ones the history it just got holds already
  #tell = (task, event) => this.#app.emit("event", { n: ++this.told, taskId: task.id, ...event });

  addCost(threadId, entry) {
    const running = this.#turns.get(threadId);
    running?.requests.push(entry);
    const { task } = this.#lanes.get(threadId) ?? {};
    if (!task || !entry.cost) return;
    task.spent += entry.cost;
    this.save(task);
  }

  /** Things only the gateway knows: what is in the context, and host changes. */
  fromGateway(type, { threadId, ...params }) {
    const { task, lane } = this.#lanes.get(threadId) ?? {};
    if (!task) return;
    if (type === "rerouted" && this.#turns.has(threadId)) this.#turns.get(threadId).rerouted = true;
    if (type !== "context") return this.note(task, lane, `app/${type}`, params);
    this.#contexts.set(threadId, params);
    this.#tell(task, { lane: lane.key, method: type, params });
  }

  // --------------------------------------------------------------- lanes

  #index(task, lane) {
    this.#lanes.set(lane.threadId, { task, lane });
  }

  #policy(task, cwd) {
    return buildPolicy({
      cwd,
      suffix: task.suffix,
      dataDir: this.#app.store.dir,
      trusted: task.trusted,
      engagement: this.#app.security.engagementOf(task),
      servers: Object.fromEntries(
        this.#app.settings.servers.map((server) => [server.name, toolServer(server)]),
      ),
      locked: task.locked,
    });
  }

  /** Told at the start, and again whenever any of it changes. */
  #limits(task, lane) {
    const { security } = this.#app;
    const limits = describeLimits({
      cwd: lane.cwd,
      access: task.access,
      readOnly: lane.readOnly,
      engagement: security.engagementOf(task),
    });
    return [limits, security.instructionsFor(task)].filter(Boolean).join("\n\n");
  }

  #threadParams(task, lane) {
    const engagement = this.#app.security.engagementOf(task);
    const policy = this.#policy(task, lane.cwd);
    const native = lane.model.startsWith(NATIVE);
    return {
      cwd: lane.cwd,
      model: native ? lane.model.slice(NATIVE.length) : lane.model,
      modelProvider: native ? "openai" : "gw",
      config: policy.config,
      developerInstructions: this.#limits(task, lane),
      ...accessSettings({
        access: task.access,
        readOnly: lane.readOnly,
        engagement,
        name: policy.name,
        locked: task.locked?.length > 0,
      }),
    };
  }

  /**
   * Opens a lane. With `from`, it starts as a copy of that lane's
   * conversation, which also works across different model hosts.
   * `beforeTurnId` leaves out that turn and everything after it.
   */
  async openLane(task, { key, label, model, cwd = task.cwd, from, beforeTurnId, readOnly, helper, mix }) {
    await this.#app.engineUp();
    const lane = { key, label, model, cwd, readOnly, helper, mix };
    // OpenAI refuses sealed thinking and summaries that it did not write.
    const cannotFork = from && model.startsWith(NATIVE) && !from.model.startsWith(NATIVE);
    if (cannotFork) {
      lane.news = this.#retell(task, beforeTurnId);
      from = undefined;
    }
    const params = this.#threadParams(task, lane);
    const dynamicTools = this.#app.tools.registry(task, lane);
    const start = () => this.#app.engine.call("thread/start", { ...params, dynamicTools });
    const copy = () =>
      this.#fork(from, { ...params, beforeTurnId }).catch((error) => {
        if (!NEVER_USED.test(error.message)) throw error;
        lane.news = this.#retell(task, beforeTurnId);
        from = undefined;
        return start();
      });
    const { thread } = await (from ? copy() : start());
    lane.hasHelper = from ? from.hasHelper : dynamicTools.some(({ name }) => name === "ask_helper");
    lane.threadId = thread.id;
    this.#transcripts.set(thread.id, thread.path);
    // A copied conversation still holds the limits of the one it came from.
    lane.toldLimits = from ? null : this.#limits(task, lane);
    this.#loaded.add(thread.id);
    lane.openedAt = Date.now();
    this.#index(task, lane);
    task.lanes = [...task.lanes.filter((other) => other.key !== key), lane];
    this.save(task);
    return lane;
  }

  /** The main conversation as plain text, for a model that cannot take it over as it is. */
  #retell(task, beforeTurnId) {
    const told = [];
    for (const { lane, method, params } of this.log(task.id)) {
      if (lane !== "main") continue;
      const { item } = params;
      if (method === "turn/started" && params.turn.id === beforeTurnId) {
        told.pop(); // the request itself, which is sent again
        break;
      }
      const undone = method === "app/undone" ? told.findIndex((entry) => entry.runId === params.runId) : -1;
      if (undone >= 0) told.length = undone;
      if (method === "run/started" && params.text)
        told.push({ runId: params.runId, text: `User: ${params.text}` });
      if (method !== "item/completed") continue;
      if (item.type === "agentMessage") told.push({ text: `Assistant: ${item.text}` });
      if (item.type === "commandExecution")
        told.push({ text: `Ran (exit code ${item.exitCode}): ${plainCommand(item.command)}` });
      if (item.type === "fileChange")
        told.push({ text: `Changed: ${item.changes.map((change) => change.path).join(", ")}` });
    }
    return told.length
      ? `Another model worked on this before you. What happened so far:\n${told
          .map((entry) => entry.text)
          .join("\n")
          .slice(-40_000)}`
      : undefined;
  }

  async #fork(from, params) {
    await this.#load(this.#lanes.get(from.threadId).task, from);
    return this.#app.engine.call("thread/fork", {
      threadId: from.threadId,
      ...params,
    });
  }

  async #load(task, lane) {
    if (this.#loaded.has(lane.threadId)) return;
    const { engine, tools } = this.#app;
    const params = this.#threadParams(task, lane);
    const resume = (tries) =>
      engine.call("thread/resume", { threadId: lane.threadId, ...params }).catch(async (error) => {
        // Right after a restart, the engine from before can still be busy writing its last lines.
        if (!tries || !/active writer/i.test(error.message)) throw error;
        await sleep(300);
        return resume(tries - 1);
      });
    try {
      const { thread } = await resume(20);
      this.#transcripts.set(lane.threadId, thread.path);
    } catch (error) {
      if (!NEVER_USED.test(error.message)) throw error;
      // It was closed before its first turn, so there is nothing to go on from.
      const { thread } = await engine.call("thread/start", {
        ...params,
        dynamicTools: tools.registry(task, lane),
      });
      this.#lanes.delete(lane.threadId);
      lane.threadId = thread.id;
      this.#transcripts.set(thread.id, thread.path);
      this.#index(task, lane);
    }
    this.#loaded.add(lane.threadId);
  }

  /** Changes model. A different billing route needs a copy of the thread. */
  async #switchModel(task, lane, model) {
    if (lane.model === model) return lane;
    this.#assertSignedIn(model); // before the conversation is copied for it
    // An open conversation keeps the model list it started with.
    const moved =
      lane.model.startsWith(NATIVE) !== model.startsWith(NATIVE) ||
      !(lane.openedAt > this.#app.hosts.listedAt);
    if (moved) return this.openLane(task, { ...lane, model, from: lane });
    lane.model = model;
    return lane;
  }

  /** The engine would retry for a while and then show a raw HTTP error. */
  #assertSignedIn(model) {
    if (model.startsWith(NATIVE) && !this.#app.signedIn())
      throw new Error("Sign in with your ChatGPT plan under Settings, or choose another model.");
  }

  // --------------------------------------------------------------- turns

  /** Runs one turn and resolves with its outcome; it never rejects on model errors. */
  async turn(task, lane, { text, images = [], effort = task.effort, signal }) {
    this.#app.security.assertActive(task);
    this.#assertSignedIn(lane.model);
    await this.#app.engineUp();
    await this.#load(task, lane);
    signal?.throwIfAborted();
    this.#app.tools.mentioned(lane, text);
    const finished = new Promise((resolve) => {
      this.#turns.set(lane.threadId, {
        resolve,
        requests: [],
        items: [],
        plans: [],
        open: new Map(),
        startedAt: Date.now(),
        from: this.#transcriptSize(lane),
      });
    });
    this.#setStatus(task);
    const { cwd, model, permissions, approvalPolicy, approvalsReviewer } = this.#threadParams(task, lane);
    const stop = () => this.#interrupt(lane.threadId);
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    // Said at the start, and again whenever the user changes the access level.
    const limits = this.#limits(task, lane);
    const news = limits !== lane.toldLimits || lane.news;
    try {
      const { turn } = await this.#app.engine.call("turn/start", {
        threadId: lane.threadId,
        input: [textInput(text), ...images.map((url) => ({ type: "image", url }))],
        cwd,
        model,
        permissions,
        approvalPolicy,
        approvalsReviewer,
        effort: this.#app.hosts.effortFor(lane.model, effort),
        ...(news && {
          additionalContext: {
            limits: { value: [limits, lane.news].filter(Boolean).join("\n"), kind: "application" },
          },
        }),
      });
      lane.toldLimits = limits;
      delete lane.news;
      const running = this.#turns.get(lane.threadId);
      if (running) running.id = turn.id;
      return await finished;
    } catch (error) {
      this.#turns.delete(lane.threadId);
      throw error;
    } finally {
      signal?.removeEventListener("abort", stop);
      this.#setStatus(task);
    }
  }

  /** The engine keeps its own record of a conversation, from the first turn on. */
  #transcriptSize = ({ threadId }) =>
    fs.statSync(this.#transcripts.get(threadId) ?? "", { throwIfNoEntry: false })?.size ?? 0;

  /** The tool calls that were added to it since it had `from` bytes. */
  #callsSince(lane, from, items) {
    if (!this.#transcriptSize(lane)) return [];
    return readCalls(fs.readFileSync(this.#transcripts.get(lane.threadId)).subarray(from).toString(), items);
  }

  /** One turn in a folder of its own, to see what a model does. No list shows it, and nothing of it stays but its cost. */
  async trial({ model, cwd, text, signal }) {
    const task = this.create({
      cwd,
      prompt: "Tool check",
      models: { main: model },
      effort: "low",
      archived: true,
      exact: true,
    });
    try {
      const lane = await this.openLane(task, { key: "main", label: "Main", model });
      return {
        ...(await this.turn(task, lane, { text, signal })),
        tools: this.#contexts.get(lane.threadId)?.tools,
      };
    } finally {
      await this.#endTrial(task);
    }
  }

  async #endTrial(task) {
    for (const lane of task.lanes) {
      await this.cleanLane(lane);
      await this.#app.engine.call("thread/delete", { threadId: lane.threadId }).catch(() => {});
      for (const map of [this.#lanes, this.#loaded, this.#contexts, this.#transcripts])
        map.delete(lane.threadId);
      this.#app.tools.forgetLane(lane.threadId);
    }
    this.#tasks.delete(task.id);
    this.#app.store.remove(`tasks/${task.id}.jsonl`);
    if (task.cwd.startsWith(PRACTICE) && this.#cutOff.includes(task))
      fs.rmSync(task.cwd, { recursive: true, force: true }); // otherwise the check still reads it
    this.save(task); // writes the others
  }

  /** Summarizes the main conversation now instead of when it is nearly full. */
  async compact(id) {
    const task = this.get(id);
    const main = task.lanes.find((lane) => lane.key === "main");
    if (!main || task.status !== "idle")
      throw new Error("Wait until the task has finished its current work.");
    await this.#load(task, main);
    const finished = new Promise((resolve) => {
      this.#turns.set(main.threadId, {
        resolve,
        requests: [],
        items: [],
        plans: [],
        open: new Map(),
        startedAt: Date.now(),
        summary: true,
      });
    });
    this.#setStatus(task);
    try {
      await this.#app.engine.call("thread/compact/start", { threadId: main.threadId });
      await finished;
    } finally {
      this.#turns.delete(main.threadId);
      this.#setStatus(task);
      this.sendNext(task);
    }
  }

  /** The engine drops an interrupt that arrives while a turn is only starting, so insist. */
  async #interrupt(threadId) {
    const running = this.#turns.get(threadId);
    if (!running || running.stopping) return;
    running.stopping = true;
    while (this.#turns.get(threadId) === running) {
      if (running.id)
        await this.#app.engine.call("turn/interrupt", { threadId, turnId: running.id }).catch(() => {});
      await sleep(200);
    }
  }

  /** The user's message: starts the chosen mode, or steers what is running. */
  async send(id, { text, images = [], mode }) {
    const task = this.get(id);
    const mainLane = () => task.lanes.find((lane) => lane.key === "main");
    const mainTurn = () => this.#turns.get(mainLane()?.threadId);
    const busy = this.#runs.get(id);
    const next = busy?.signal.aborted; // written after Stop, so it is a new request
    // A turn that is still starting can be steered in a moment. Steps in other conversations never can.
    const starting = () => !mainTurn()?.id && (mainTurn() || !this.parallel(task));
    for (let i = 0; i < 50 && this.#runs.has(id) && (next || starting()); i++) await sleep(100);
    if (busy?.signal.aborted && !next) throw new Error("The task was stopped, so this message was not sent.");
    this.#app.tools.learn(task, text); // addresses you name may be read, also without internet access
    const main = mainLane();
    const running = mainTurn();
    if (running?.summary) return this.queue(id, { text, images });
    if (running?.id) {
      await this.#app.engine.call("turn/steer", {
        threadId: main.threadId,
        expectedTurnId: running.id,
        input: [textInput(text), ...images.map((url) => ({ type: "image", url }))],
      });
      return this.note(task, main, "user/steered", { text });
    }
    if (this.#runs.has(id)) {
      if (mode) throw new Error("This task is still working. Wait for it to finish, or stop it first.");
      this.#app.emit("toast", {
        tone: "ok",
        text: "This step cannot be steered, so your message runs next.",
      });
      return this.queue(id, { text, images });
    }
    this.#app.modes.assertCanRun(task, mode);
    const run = new AbortController();
    this.#runs.set(id, run);
    this.#setStatus(task);
    this.#app.modes
      .run(task, { text, images, mode, signal: run.signal })
      .catch((error) => {
        if (!run.signal.aborted) this.note(task, main, "run/failed", { message: error.message });
      })
      .finally(() => {
        this.#runs.delete(id);
        this.#app.computer.release(task);
        this.#app.browsers.rest(task);
        this.#setStatus(task);
        this.#findBackground(task);
        if (!run.signal.aborted) this.sendNext(task);
      });
  }

  /** The first of the messages that wait for their turn. */
  sendNext(task) {
    if (!task.queue?.length || task.status !== "idle" || task.yourTurn) return; // your choice comes first
    this.sendWaiting(task.id, task.queue[0].id).catch((error) =>
      this.note(task, undefined, "run/failed", {
        message: `Your next message still waits, because it could not be sent. ${error.message}`,
      }),
    );
  }

  /** Sends one of the messages that wait. It leaves the list only for good if it was taken. */
  async sendWaiting(id, messageId) {
    const task = this.get(id);
    const at = task.queue?.findIndex((message) => message.id === messageId) ?? -1;
    if (at < 0) return; // a second click
    const [message] = task.queue.splice(at, 1);
    this.save(task);
    try {
      await this.send(id, message);
    } catch (error) {
      task.queue.splice(at, 0, message);
      this.save(task);
      throw error;
    }
  }

  /** Aborted when the user stops what this task is doing. */
  signalOf(task) {
    return this.#runs.get(task.id)?.signal;
  }

  /** Putting files back would pull them away under a task that works on them. */
  assertFolderFree(task) {
    const other = this.list().find((entry) => entry.cwd === task.cwd && entry.status !== "idle");
    if (other)
      throw new Error(
        other === task
          ? "Stop the task first."
          : `"${other.title}" is working in the same folder. Wait for it, or stop it first.`,
      );
  }

  /** Messages that wait until the current work is done. */
  queue(id, message) {
    const task = this.get(id);
    if (task.status === "idle") return this.send(id, message);
    task.queue = [...(task.queue ?? []), { id: newId(), ...message }];
    this.save(task);
  }

  unqueue(id, messageId) {
    const task = this.get(id);
    const message = task.queue?.find((entry) => entry.id === messageId);
    task.queue = task.queue?.filter((entry) => entry !== message);
    this.save(task);
    return message;
  }

  /** What a model left running in the main conversation, such as a development server. */
  async #findBackground(task) {
    const main = task.lanes.find((lane) => lane.key === "main");
    const known = this.#loaded.has(main?.threadId);
    const { data } = known
      ? await this.#app.engine
          .call("thread/backgroundTerminals/list", { threadId: main.threadId })
          .catch(() => ({ data: [] }))
      : { data: [] };
    if (known && !data.length && !this.#turns.has(main.threadId)) this.#cutOffNetwork(main);
    if (!data.length && !task.background?.length) return;
    task.background = data.map(({ processId, command }) => ({ processId, command: plainCommand(command) }));
    this.save(task);
  }

  async endBackground(id, processId) {
    const task = this.get(id);
    const main = task.lanes.find((lane) => lane.key === "main");
    await this.#app.engine.call("thread/backgroundTerminals/terminate", {
      threadId: main.threadId,
      processId,
    });
    await this.#findBackground(task);
  }

  /**
   * A program that detached itself is in no list and cannot be ended. But the
   * network is open to a conversation, not to a program, so it can be closed
   * here. Every turn sets the access again.
   */
  #cutOffNetwork({ threadId }) {
    this.#app.engine
      .call("thread/settings/update", { threadId, permissions: `look_${this.taskFor(threadId).suffix}` })
      .catch(() => {});
  }

  /** Nothing a step started may outlive it, except in the main conversation. */
  cleanLane(lane) {
    if (!this.#loaded.has(lane.threadId)) return undefined;
    this.#cutOffNetwork(lane);
    return this.#app.engine
      .call("thread/backgroundTerminals/clean", { threadId: lane.threadId })
      .catch(() => {});
  }

  /** The lane follow-up questions go to, created or moved to `model` if needed. */
  async mainLane(task, model, more) {
    const main = task.lanes.find((lane) => lane.key === "main");
    if (main) return this.#switchModel(task, main, model);
    return this.openLane(task, { key: "main", label: "Main", model, ...more });
  }

  stop(id) {
    const task = this.get(id);
    this.#runs.get(id)?.abort();
    for (const lane of task.lanes) {
      this.#interrupt(lane.threadId);
      this.cleanLane(lane);
    }
    this.#findBackground(task);
    for (const [key, request] of this.#requests) {
      if (request.view.taskId === id) this.answer(key, "cancel");
    }
  }

  #setStatus(task) {
    const busy = this.#runs.has(task.id) || task.lanes.some((lane) => this.#turns.has(lane.threadId));
    const asking = this.pending().some((view) => view.taskId === task.id);
    const status = asking ? "waiting" : busy ? "running" : "idle";
    if (status === task.status) return;
    task.status = status;
    task.updatedAt = Date.now();
    this.save(task);
  }

  // ------------------------------------------------------- engine events

  onNotification({ method, params }) {
    const found = this.#lanes.get(params?.threadId);
    if (!found) return;
    const { task, lane } = found;
    const running = this.#turns.get(lane.threadId);
    if (method === "turn/started" && running) running.id = params.turn.id;
    if (method === "item/started") running?.open.set(params.item.id, { ...params.item, since: Date.now() });
    if (method === "turn/plan/updated") running?.plans.push({ type: "plan" });
    const field = {
      "item/agentMessage/delta": "text",
      "item/commandExecution/outputDelta": "aggregatedOutput",
    }[method];
    const growing = field && running?.open.get(params.itemId);
    if (growing) growing[field] = (growing[field] ?? "") + params.delta; // so a page opened now shows it too
    if (method === "item/started" && params.item.type === "fileChange")
      this.#edits.set(params.item.id, params.item.changes);
    if (method === "item/completed") {
      const { item } = params;
      this.#edits.delete(item.id);
      running?.open.delete(item.id);
      if (item.aggregatedOutput?.length > MAX_OUTPUT_LOGGED) {
        item.aggregatedOutput = item.aggregatedOutput.slice(0, MAX_OUTPUT_LOGGED) + "\n… (cut here)";
      }
      running?.items.push(item);
      this.#app.security.onItem(task, lane, item);
      this.#app.activity.onItem(task, lane, item);
      // Later changes of the limits may not have survived the summary.
      if (item.type === "contextCompaction") lane.toldLimits = null;
    }
    if (method === "item/completed" && !running) this.#findBackground(task);
    if (LOGGED.has(method)) this.note(task, lane, method, params);
    else this.#tell(task, { lane: lane.key, method, params });
    if (method === "turn/completed" && running) this.#finishTurn(task, lane, running, params.turn);
  }

  #finishTurn(task, lane, running, turn) {
    this.#turns.delete(lane.threadId);
    // Questions about this turn are pointless now. One about a check that the app runs beside it is not.
    for (const [key, request] of this.#requests)
      if (request.view.taskId === task.id && request.view.lane === lane.key && !request.lasting)
        this.#drop(key);
    this.#app.security.onTurnEnd(
      task,
      lane,
      [...running.open.values()].filter((item) => item.type === "commandExecution"),
    );
    const said = running.items.filter((item) => item.type === "agentMessage" && item.text);
    const text = said.at(-1)?.text ?? "";
    const isPlan = lane.model.startsWith(NATIVE);
    const calls = running.summary
      ? []
      : isPlan
        ? readEvents([...running.items, ...running.plans])
        : this.#callsSince(lane, running.from, running.items);
    const tools = tally(calls);
    // Two models in turn, or a spare host, prove nothing about this one.
    if (lane.model !== MIX.slug && !running.rerouted) this.#app.toolbox.used(lane.model, tools);
    const sum = (key) => running.requests.reduce((total, entry) => total + (entry[key] ?? 0), 0);
    this.note(task, lane, "turn/receipt", {
      turnId: turn.id,
      model: lane.model,
      cost: running.requests.some((entry) => entry.cost != null) ? sum("cost") : null,
      estimated: running.requests.some((entry) => entry.estimated),
      input: sum("input"),
      cached: sum("cached"),
      output: sum("output"),
      requests: running.requests.length,
      hosts: [...new Set(running.requests.map((entry) => entry.host))],
      ms: Date.now() - running.startedAt,
      tools,
      claims: turn.status === "completed" ? checkClaims(text, running.items) : [],
      declined: Boolean(task.engagementId) && isRefusal(text, running.items),
    });
    running.resolve({
      turnId: turn.id,
      status: turn.status,
      error: turn.error?.message,
      text,
      calls,
      cost: sum("cost"),
    });
  }

  async onRequest({ id, method, params }) {
    const { engine, security } = this.#app;
    const { task, lane } = this.#lanes.get(params.threadId) ?? {};
    if (!task) return engine.refuse(id, "Unknown task.");
    if (method === "item/tool/call") {
      const say = (success, { text, images = [] }) =>
        engine.reply(id, {
          success,
          contentItems: [
            { type: "inputText", text },
            ...images.map((imageUrl) => ({ type: "inputImage", imageUrl })),
          ],
        });
      const stop = new AbortController();
      this.#calls.add(stop);
      const signal = AbortSignal.any([stop.signal, this.signalOf(task)].filter(Boolean));
      return this.#app.tools
        .call(task, lane, params.tool, params.arguments, { signal })
        .then(
          (answer) => say(true, answer),
          (error) => say(false, { text: error.message }),
        )
        .finally(() => this.#calls.delete(stop));
    }
    const isTool = params._meta?.codex_approval_kind === "mcp_tool_call";
    if (!method.endsWith("/requestApproval") && !isTool) {
      return engine.refuse(id, "This app does not support that kind of question.");
    }
    let check;
    const isOver = () => !this.#turns.has(lane.threadId) || this.#turns.get(lane.threadId).stopping;
    if (isOver())
      return engine.reply(id, isTool ? { action: "cancel", content: null } : { decision: "cancel" });
    if (lane.model.startsWith(NATIVE) && !isTool) await this.#lookUpCall(lane, params.itemId);
    if (security.engagementOf(task)) {
      check = await this.#review(task, lane, method, params);
      if (isOver()) return; // stopped in the meantime
      if (check.decision !== "ask") return this.#settle(task, lane, id, params, check);
    }
    // A judge or adviser only reads. Asking whether it may write would hold up the run for nothing.
    if (lane.readOnly && !isTool) return engine.reply(id, { decision: "decline" });
    if (task.archived)
      return engine.reply(id, isTool ? { action: "decline", content: null } : { decision: "decline" }); // nobody sees it
    if (
      params.command &&
      !this.#app.escalated.has(params.itemId) &&
      this.#allowed.get(task.id)?.has(this.#fingerprint(lane, params))
    ) {
      this.#app.activity.allowed(params.itemId, "you, for this task");
      return engine.reply(id, { decision: "accept" });
    }
    const key = randomUUID();
    const view = {
      key,
      taskId: task.id,
      lane: lane.key,
      method,
      params,
      // The engine does not say so itself, but an approval like this one means
      // the command runs with more access than the task normally has.
      escalated: this.#app.escalated.has(params.itemId) || Boolean(params.approvalId),
      changes: this.#edits.get(params.itemId),
      check,
    };
    this.#requests.set(key, { id, view });
    this.#app.emit("request", view);
    this.#setStatus(task);
  }

  /** A plan model's traffic skips the gateway, so what it asked for is read from the engine's own transcript. */
  async #lookUpCall({ threadId }, itemId) {
    const { thread } = await this.#app.engine.call("thread/read", { threadId });
    const lines = fs
      .readFileSync(thread.path, "utf8")
      .split("\n")
      .filter((text) => text.includes(itemId));
    const call = lines
      .map((text) => parse(text)?.payload)
      .find((item) => item?.call_id === itemId && /_call$/.test(item.type));
    this.#app.sawCall(call ?? { call_id: itemId, arguments: '{"sandbox_permissions": "unknown"}' });
  }

  /** In an engagement nothing may leave the scope, and no command runs unseen. */
  async #review(task, lane, method, params) {
    const no = (reason) => ({ decision: "deny", reason, by: "rule" });
    try {
      this.#app.security.assertActive(task); // the last day can pass while a task works
    } catch (error) {
      return no(error.message);
    }
    if (method === "item/fileChange/requestApproval") {
      const inside = staysInside(lane.cwd, this.#edits.get(params.itemId) ?? []);
      return inside && !lane.readOnly
        ? { decision: "allow", reason: "It only changes files in this folder.", by: "rule" }
        : no("Only files inside this folder can be changed.");
    }
    const wider = this.#app.escalated.has(params.itemId);
    if (method !== "item/commandExecution/requestApproval" || !params.command || params.approvalId || wider) {
      return no("Nothing in an engagement may run outside its limits. Leave out sandbox_permissions.");
    }
    if (lane.readOnly)
      return { decision: "allow", reason: "This step is offline and cannot change files.", by: "rule" };
    const command = plainCommand(params.command);
    if (this.#allowed.get(task.id)?.has(this.#fingerprint(lane, params)))
      return { decision: "allow", reason: "You allowed it for this task.", by: "you" };
    return this.reviewCommand(task, lane, command, params.cwd ?? undefined);
  }

  #fingerprint = (lane, { command, cwd }) => fingerprint(plainCommand(command), cwd ?? lane.cwd, lane.cwd);

  /** Whether a command may run in this task's engagement; see checks.mjs. */
  reviewCommand(task, lane, command, cwd = lane.cwd) {
    const engagement = this.#app.security.engagementOf(task);
    const model =
      [engagement.checker, task.models.verifier, lane.model, task.models.main].find(
        (slug) => slug && !slug.startsWith(NATIVE),
      ) ?? lane.model;
    return reviewCommand({
      command,
      cwd,
      folder: lane.cwd,
      engagement,
      model,
      ask: (question) => this.#app.ask({ ...question, model, threadId: lane.threadId }),
    });
  }

  /** Whether the app itself may run a command of this task. You are asked wherever a model's command would ask you. */
  async mayRun(task, command, cwd, signal) {
    // A flow can begin with a check or a tool, before any model has been asked.
    const lane = task.lanes.find((entry) => entry.key === "main") ??
      task.lanes[0] ?? { key: "main", cwd: task.cwd, model: task.models.main ?? "" };
    const params = { command, cwd };
    if (this.#allowed.get(task.id)?.has(this.#fingerprint(lane, params)))
      return { decision: "allow", reason: "You allowed it for this task.", by: "you" };
    const check = await this.reviewCommand(task, { ...lane, cwd }, command);
    if (check.decision !== "ask") return check;
    const yes = await this.#askUser(
      task,
      lane,
      { method: "item/commandExecution/requestApproval", params, check },
      signal,
      { lasting: true },
    );
    return {
      decision: yes ? "allow" : "deny",
      reason: yes ? `You allowed it. ${check.reason}` : "You did not allow it.",
      by: "you",
    };
  }

  /**
   * A question of the app itself, shown like those of the engine. -> whether you
   * agree, or your own words. `lasting`: it does not end with the model's turn.
   */
  #askUser(
    task,
    lane,
    question,
    signal,
    {
      lasting,
      open = { lasting, view: { key: randomUUID(), taskId: task.id, lane: lane.key, ...question } },
    } = {},
  ) {
    const { key } = open.view;
    if (!open.answer) {
      open.answer = new Promise((resolve) => (open.decide = resolve));
      this.#requests.set(key, open);
      this.#app.emit("request", open.view);
      this.#setStatus(task);
    }
    signal?.addEventListener("abort", () => this.#drop(key), { once: true });
    if (signal?.aborted) this.#drop(key);
    return open.answer;
  }

  /** Takes a question back that nobody has to answer any more. */
  #drop(key) {
    const request = this.#requests.get(key);
    if (!request) return;
    this.#requests.delete(key);
    request.decide?.(false);
    this.#app.emit("answered", { key });
    this.#setStatus(this.get(request.view.taskId));
  }

  /**
   * Something outside the sandbox, such as clicking on a website or in another
   * program. `key` is what "Allow for this task" covers; with `once`, there is no
   * such answer. With the access level "bypass", nobody is asked. -> whether it may
   */
  async leave(task, lane, { key, title, detail, once }, signal) {
    if (task.archived) return false;
    if (task.access === "bypass" || (key && this.#allowed.get(task.id)?.has(key))) return true;
    return this.#askUser(task, lane, { method: "app/leave", params: { key, title, detail, once } }, signal);
  }

  /** A model asks you something, with answers to click or words of your own. -> your answer, or false */
  askYou(task, lane, question, signal, options) {
    if (task.archived) return false; // nobody would see it
    return this.#askUser(task, lane, { method: "app/question", params: question }, signal, options);
  }

  #settle(task, lane, id, params, check) {
    const by = check.by === "rule" ? "a fixed rule" : check.by;
    if (check.decision === "allow") this.#app.activity.allowed(params.itemId, by);
    else
      this.#app.activity.add(task, lane, {
        kind: "decision",
        what: params.command ? plainCommand(params.command) : "A change of files",
        ok: false,
        by,
        why: check.reason,
      });
    this.#app.security.checked(params.itemId, check);
    this.note(task, lane, "app/checked", { itemId: params.itemId, ...check });
    this.#app.engine.reply(id, { decision: check.decision === "allow" ? "accept" : "decline" });
    if (check.decision === "allow") return;
    // The engine only tells the model "rejected", so say why.
    this.#app.engine
      .call("turn/steer", {
        threadId: lane.threadId,
        expectedTurnId: params.turnId,
        input: [
          textInput(
            `The app did not run that: ${check.reason} Do not look for another way to do the same thing.`,
          ),
        ],
      })
      .catch(() => {});
  }

  answer(key, decision, text) {
    const request = this.#requests.get(key);
    if (!request) return;
    if (!["accept", "acceptForSession", "decline", "cancel"].includes(decision)) {
      throw new Error("Unknown answer.");
    }
    this.#requests.delete(key);
    const { view } = request;
    // A script or file can change after you saw it, so wider access is given one time only.
    if (decision === "acceptForSession" && (view.escalated || view.changes)) decision = "accept";
    const allow = decision.startsWith("accept");
    const task = this.get(view.taskId);
    const lane = task.lanes.find((entry) => entry.key === view.lane);
    // The engine would remember the words of a command. What its scripts say now is part of it, too.
    if (decision === "acceptForSession" && view.params.command) {
      this.#allowed.set(
        task.id,
        new Set(this.#allowed.get(task.id)).add(this.#fingerprint(lane, view.params)),
      );
      decision = "accept";
    }
    if (view.method === "app/leave" && decision === "acceptForSession" && !view.params.once) {
      const { key: what } = view.params;
      this.#allowed.set(task.id, new Set(this.#allowed.get(task.id)).add(what));
      // Steps side by side ask the same thing at the same moment; one answer is enough.
      for (const [other, waiting] of [...this.#requests])
        if (
          waiting.view.method === "app/leave" &&
          waiting.view.taskId === task.id &&
          waiting.view.params.key === what
        )
          this.answer(other, "accept");
    }
    this.#log(task, lane, view, allow);
    if (request.decide) {
      request.decide(allow && view.method === "app/question" ? String(text ?? "").trim() || "Yes" : allow);
      this.#app.emit("answered", { key });
      return this.#setStatus(task);
    }
    if (view.check) {
      this.#settle(task, lane, request.id, view.params, {
        decision: allow ? "allow" : "deny",
        reason: allow ? `You allowed it. ${view.check.reason}` : "The user does not want this.",
        by: "you",
      });
      this.#app.emit("answered", { key });
      return this.#setStatus(task);
    }
    const isTool = view.method === "mcpServer/elicitation/request";
    this.#app.engine.reply(
      request.id,
      isTool
        ? {
            action: allow ? "accept" : decision,
            content: null,
            _meta: decision === "acceptForSession" ? { persist: "session" } : null,
          }
        : { decision },
    );
    this.#app.emit("answered", { key });
    this.#setStatus(this.get(view.taskId));
  }

  /** Your answer, for the list of what happened. What the safety check asked about is logged where it is settled. */
  #log(task, lane, { method, params, changes, check }, allow) {
    const { activity } = this.#app;
    if (check || ["app/question", "app/budget"].includes(method)) return;
    if (allow && params.itemId) return activity.allowed(params.itemId, "you"); // the thing itself is logged when it is done
    const tool = params._meta?.tool_name;
    const what =
      method === "app/leave"
        ? `${params.title} ${params.detail ?? ""}`.trim()
        : params.command
          ? plainCommand(params.command)
          : tool
            ? `${params.serverName}: ${tool}`
            : `Change ${(changes ?? []).map((change) => change.path).join(", ") || "files"}`;
    activity.add(task, lane, { kind: "decision", what, ok: allow, by: "you" });
  }

  /** The engine died: finish what was open so nothing waits forever. */
  onEngineExit(reason) {
    this.#loaded.clear();
    this.#helpers.clear(); // a new engine starts with a fresh config
    for (const stop of this.#calls) stop.abort(new Error("The engine stopped.")); // nobody waits for what these tools find
    for (const [key, { lasting }] of this.#requests) if (!lasting) this.#drop(key);
    for (const [threadId, running] of this.#turns) {
      this.#turns.delete(threadId);
      const { task, lane } = this.#lanes.get(threadId);
      this.#cutSteps(task, lane, running);
      this.note(task, lane, "run/failed", { message: `The engine stopped: ${reason}` });
      running.resolve({ status: "failed", error: reason, text: "" });
    }
    for (const task of this.#tasks.values()) this.#setStatus(task);
  }

  /** Steps under way are recorded as far as they got: an undo has to know what they may have changed, and the log what ran. */
  #cutSteps(task, lane, running) {
    for (const { since, ...item } of running.open.values()) {
      if (!STEPS.has(item.type)) continue;
      const cut = { ...item, status: "failed", durationMs: Date.now() - since };
      this.#app.activity.onItem(task, lane, cut);
      this.note(task, lane, "item/completed", { turnId: running.id, item: cut });
    }
    running.open.clear();
  }

  /** The app closes. */
  close() {
    for (const [threadId, running] of this.#turns) {
      const { task, lane } = this.#lanes.get(threadId);
      this.#cutSteps(task, lane, running);
    }
  }

  /** The engine only finds profiles by name once they are in its config. */
  async #publish(task) {
    const { permissions } = this.#policy(task, task.cwd).config;
    await this.#app.engine.call("config/batchWrite", {
      edits: Object.entries(permissions).map(([name, value]) => ({
        keyPath: `permissions.${name}`,
        value,
        mergeStrategy: "replace",
      })),
      reloadUserConfig: true,
    });
  }

  /** Makes files read-only for every command and patch in this task. */
  async lock(task, files) {
    task.locked = files;
    task.suffix = newId(); // a profile that is defined again merges with the old one
    await this.#publish(task);
    this.save(task);
  }

  /**
   * Too little budget is left: the model's request stays open while the user
   * decides, so nothing is lost. -> whether to go on
   */
  askForBudget(threadId, signal) {
    const { task, lane } = this.#lanes.get(threadId) ?? {};
    if (!task || signal.aborted) return false;
    // Racers run out of money together; one question is enough.
    const open = [...this.#requests.values()].find(
      ({ view }) => view.taskId === task.id && view.method === "app/budget",
    );
    return this.#askUser(task, lane, { method: "app/budget", params: {} }, signal, open && { open });
  }

  /** Those of `files` that this task's patches and commands name, from a request on. The others are yours, or another task's. */
  touched(task, runId, files) {
    const log = this.log(task.id);
    const items = log
      .slice(log.findIndex((event) => event.params.runId === runId))
      .flatMap(({ method, params }) => (method === "item/completed" ? [params.item] : []));
    // The engine tells reading, listing and searching apart from commands that can do more.
    const said = items
      .flatMap((item) => [
        ...(item.changes ?? []).map((change) => change.path),
        ...(item.type === "dynamicToolCall" && item.arguments?.file ? [item.arguments.file] : []),
        ...(item.commandActions ?? [])
          .filter((action) => action.type === "unknown")
          .map((action) => action.command),
      ])
      .join("\n");
    return files.filter((file) => said.includes(path.basename(file)));
  }

  /**
   * Files that changed while nothing of this task ran, and that it never named:
   * most likely you worked on them yourself.
   */
  #yours(task, runId, files) {
    const log = this.log(task.id);
    const spans = log
      .slice(log.findIndex((event) => event.params.runId === runId))
      .flatMap(({ method, at, params }) =>
        method === "item/completed" && STEPS.has(params.item?.type)
          ? [[at - (params.item.durationMs ?? 0) - 2000, at + 2000]]
          : [],
      );
    const named = new Set(
      this.touched(
        task,
        runId,
        files.map((file) => file.path),
      ),
    );
    return files
      .filter(
        ({ path: name, at }) => at && !named.has(name) && !spans.some(([from, to]) => at >= from && at <= to),
      )
      .map((file) => file.path);
  }

  /** Files and conversation go back to before a request; later ones go with it. */
  async undo(id, runId) {
    const task = this.get(id);
    this.assertFolderFree(task);
    const finished = new Map(
      this.log(id)
        .filter((event) => event.method === "run/finished")
        .map(({ params }) => [params.runId, params]),
    );
    const run = finished.get(runId);
    if (!run?.before) throw new Error("There is no checkpoint for that request.");
    // Only what this request and later ones of this task changed; your own edits elsewhere stay.
    const undone = [...finished.values()].slice([...finished.keys()].indexOf(runId));
    const since = this.log(id).find((event) => event.params.runId === runId).at;
    const isShared = [...this.#tasks.values()].some(
      (other) => other !== task && other.cwd === task.cwd && other.updatedAt > since,
    );
    let only = undone.every((entry) => entry.after)
      ? undone.map(({ before, after }) => [before, after])
      : undefined;
    // Another task's work can be in these checkpoints too.
    const files = undone.every((entry) => entry.files) && undone.flatMap((entry) => entry.files);
    if (isShared && files)
      only = this.touched(
        task,
        runId,
        files.map((file) => file.path),
      );
    const left = !isShared && files ? this.#yours(task, runId, files) : [];
    if (left.length) only = files.map((file) => file.path).filter((name) => !left.includes(name));
    await this.alone(task, () => this.#rewind(task, run, only, left));
  }

  /** Keeps a task busy meanwhile: a second press would save the new state over the one to come back to. */
  async alone(task, job) {
    this.#runs.set(task.id, new AbortController());
    this.#setStatus(task);
    try {
      await job();
    } finally {
      this.#runs.delete(task.id);
      this.#setStatus(task);
    }
  }

  async #rewind(task, run, only, left = []) {
    const { runId } = run;
    const saved = await this.#app.snapshots.take(task.cwd);
    await this.#app.snapshots.restore(task.cwd, run.before, only);
    const main = task.lanes.find((lane) => lane.key === "main");
    if (main && run.firstTurnId) {
      await this.openLane(task, { ...main, from: main, beforeTurnId: run.firstTurnId }).catch(() => {
        // Then the model at least has to know that its work is gone.
        main.news = "The user undid your last changes. The files are as they were before them.";
      });
    }
    this.#app.modes.remember({ id: runId, undone: true });
    task.yourTurn = false; // a plan that waited for an answer is gone too
    delete task.build;
    this.save(task);
    this.#app.activity.add(task, undefined, {
      kind: "change",
      what: `Undid a request${only ? ` (${only.length} ${only.length === 1 ? "part" : "parts"})` : ""}`,
      by: "you",
    });
    this.note(task, undefined, "app/undone", {
      runId,
      saved,
      only,
      ...(left.length && { left, before: run.before }),
    });
  }

  /** Brings back a state of the folder that was set aside. */
  async restoreFiles(id, checkpoint, only) {
    const task = this.get(id);
    this.assertFolderFree(task);
    await this.alone(task, async () => {
      const saved = await this.#app.snapshots.take(task.cwd);
      await this.#app.snapshots.restore(task.cwd, checkpoint, only);
      this.#app.activity.add(task, undefined, {
        kind: "change",
        what: "Brought back an earlier state of the files",
        by: "you",
      });
      this.note(task, undefined, "app/restored", { saved });
    });
  }

  /** A scope edit takes effect on the next turn, under new profile names. */
  async refreshScope(engagementId) {
    for (const task of this.#tasks.values()) {
      if (task.engagementId !== engagementId || task.archived) continue;
      task.suffix = newId();
      await this.#publish(task);
      this.save(task);
    }
  }

  /** Runs our own git and cp inside walls; see helperProfile. -> its output */
  async helper(cwd, command, { timeoutMs = 90_000, read = [], write = [] } = {}) {
    const { engine, store, modes } = this.#app;
    await this.#app.engineUp();
    if (!this.#git) {
      // The real git: Apple's stand-in for it takes seconds to find it from inside walls.
      const { stdout } = await promisify(execFile)("git", ["--exec-path"], {
        cwd: store.dir,
        env: cleanEnv(process.env),
      }).catch((error) => {
        throw error.code === "ENOENT" ? new Error("git is not installed") : error;
      });
      this.#git = path.resolve(stdout.trim(), "../../bin");
    }
    const tight =
      cwd.startsWith(modes.copies) ||
      [...this.#tasks.values()].some((task) => task.engagementId && task.cwd === cwd);
    const key = JSON.stringify([tight, cwd, read, write]);
    if (!this.#helpers.has(key)) {
      const name = `helper_${newId()}`;
      const node = fs.realpathSync(process.execPath);
      const programs = [
        path.dirname(this.#git),
        node.match(/^.*?\.app(?=\/)/)?.[0] ?? path.resolve(node, "../.."),
        import.meta.dirname,
      ]; // a Mac app needs all of itself to run
      // Only this folder's own checkpoints: git runs hooks that lie in a store.
      const value = helperProfile({
        cwd,
        dataDir: store.dir,
        tight,
        read: [...programs, ...read],
        write: [storeOf(checkpointsOf(store.dir), cwd), ...write],
      });
      await engine.call("config/batchWrite", {
        edits: [{ keyPath: `permissions.${name}`, value, mergeStrategy: "replace" }],
        reloadUserConfig: true,
      });
      this.#helpers.set(key, name);
    }
    const { exitCode, stdout, stderr } = await engine.call("command/exec", {
      command,
      cwd,
      permissionProfile: this.#helpers.get(key),
      env: {
        PATH: `${this.#git}:${process.env.PATH}`,
        ...(process.versions.electron && { ELECTRON_RUN_AS_NODE: "1" }),
      },
      timeoutMs,
      disableOutputCap: true,
    });
    if (exitCode)
      throw Object.assign(
        new Error(stderr.trim() || (exitCode === 124 ? "it took too long" : `exit code ${exitCode}`)),
        { stderr },
      );
    return stdout;
  }

  /**
   * A program that stays, such as a language server, inside the same walls.
   * -> { write(bytes), end(), done, complaint() }; `hear(bytes)` gets what it prints
   */
  async stream(task, command, { cwd = task.cwd, hear }) {
    this.#app.security.assertActive(task);
    await this.#publish(task);
    const { permissions } = accessSettings({
      access: ["look", "edit"].includes(task.access) ? task.access : "edit",
      readOnly: task.access === "look",
      engagement: this.#app.security.engagementOf(task),
      name: this.#policy(task, cwd).name,
    });
    const { engine } = this.#app;
    const processId = newId();
    let complaints = "";
    const listen = ({ method, params }) => {
      if (method !== "command/exec/outputDelta" || params.processId !== processId) return;
      const bytes = Buffer.from(params.deltaBase64, "base64");
      if (params.stream === "stdout") hear(bytes);
      else complaints = (complaints + bytes.toString("utf8")).slice(-600);
    };
    engine.on("notification", listen);
    const done = engine
      .call(
        "command/exec",
        {
          processId,
          command,
          cwd,
          permissionProfile: permissions,
          streamStdin: true,
          streamStdoutStderr: true,
          disableTimeout: true,
          disableOutputCap: true,
          env: {
            XDG_CACHE_HOME: path.join(os.tmpdir(), "manyrein-cache"),
            GOCACHE: path.join(os.tmpdir(), "manyrein-cache/go"),
          },
        },
        { lasting: true },
      )
      .finally(() => engine.off("notification", listen));
    done.catch(() => {});
    return {
      done,
      complaint: () => complaints.trim().split("\n").at(-1),
      write: (bytes) =>
        engine
          .call("command/exec/write", { processId, deltaBase64: bytes.toString("base64") })
          .catch(() => {}),
      end: () => engine.call("command/exec/terminate", { processId }).catch(() => {}),
    };
  }

  /** Runs one command ourselves, inside the same walls the model works in. */
  async exec(
    task,
    command,
    {
      cwd = task.cwd,
      timeoutMs = 60_000,
      signal,
      access = task.access === "look" ? "edit" : task.access,
    } = {},
  ) {
    this.#app.security.assertActive(task);
    await this.#publish(task);
    const { permissions } = accessSettings({
      access,
      readOnly: access === "look", // an engagement has access of its own, so it has to be said
      engagement: this.#app.security.engagementOf(task),
      name: this.#policy(task, cwd).name,
    });
    signal?.throwIfAborted();
    const { engine } = this.#app;
    const processId = newId();
    const end = () => engine.call("command/exec/terminate", { processId }).catch(() => {});
    signal?.addEventListener("abort", end, { once: true });
    try {
      return await engine.call("command/exec", {
        processId,
        command: [process.env.SHELL ?? "/bin/sh", "-c", command],
        cwd,
        permissionProfile: permissions,
        timeoutMs,
      });
    } finally {
      signal?.removeEventListener("abort", end);
      signal?.throwIfAborted();
    }
  }
}
