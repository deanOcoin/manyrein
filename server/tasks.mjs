// A task is one piece of work in the sidebar. It has one or more lanes; each lane is a Codex
// thread with its own role and model. Events worth keeping are logged in the same format in
// which they are streamed, so the browser can render an old task with the same code as a
// live one.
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
import { gitForWindows } from "./git.mjs";
import { MIX, modelShell, shellCommand, toolServer } from "./engine-home.mjs";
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
import { bashEnv, makeCurl } from "./windows-curl.mjs";
import { guarded, introduce, proxyPlace, spellOut, unlock } from "./windows.mjs";

const NATIVE = "chatgpt/"; // models billed to a ChatGPT plan, not to a key
export const isOutputLimit = (text) =>
  /max[_ ](?:output|completion)[_ ]tokens|(?:maximum|exceeded).{0,16}output (?:length|token|limit)|output token limit|context_length_exceeded/i.test(
    text ?? "",
  );
const NEVER_USED = /no rollout/i; // the engine's error for a conversation that has not run a turn yet
const MAX_OUTPUT_LOGGED = 60_000;
const LOGGED = new Set([
  "turn/started",
  "item/completed",
  "turn/plan/updated",
  "turn/completed",
  "thread/compacted",
  "error",
]);

/** Item types that can change files. */
const STEPS = new Set(["commandExecution", "fileChange", "dynamicToolCall", "mcpToolCall"]);

const newId = () => randomBytes(6).toString("hex");
const textInput = (text) => ({ type: "text", text, text_elements: [] });

/** The first line of a request, cut between two words if it is long. */
function titleOf(prompt) {
  const [line] = prompt.trim().split("\n");
  if (line.length <= 80) return line;
  const cut = line.slice(0, 80);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 50)).replace(/[\s,.;:-]+$/, "")}…`;
}

export class Tasks {
  #app;
  #tasks;
  #lanes = new Map(); // threadId -> { task, lane }
  #loaded = new Set(); // threads this engine process has open
  #turns = new Map(); // threadId -> the running turn
  #transcripts = new Map(); // threadId -> path of the engine's transcript file
  #calls = new Set(); // AbortControllers of the tool calls in progress
  #requests = new Map(); // approvals waiting for the user
  #runs = new Map(); // taskId -> AbortController of the running mode
  #contexts = new Map(); // threadId -> what the context of its last request consists of
  #edits = new Map(); // item id -> the changes of a proposed patch
  #allowed = new Map(); // task id -> commands the user allowed for the whole task
  #helpers = new Map(); // folder -> profile name for our own git and cp
  #git; // the folder of the git program
  #noGit = new Set(); // folders that had no .git before a command ran in them; see #tidyGit
  #cutOff = []; // tasks that were working when the app was closed
  #stillLocked = []; // files that were locked for them

  constructor(app) {
    this.#app = app;
    this.#tasks = new Map(app.store.read("tasks.json", []).map((task) => [task.id, task]));
    for (const task of this.#tasks.values()) {
      if (task.exact) {
        this.#cutOff.push(task);
        continue;
      }
      task.background = []; // background processes ended with the engine
      for (const lane of task.lanes) this.#index(task, lane);
      if (task.status === "idle") continue;
      task.status = "idle";
      // Unlock tests that were locked for a builder, or they would stay locked for good.
      this.#stillLocked.push(...(task.locked ?? []).map((file) => path.join(task.cwd, file)));
      task.locked = [];
      task.suffix = newId();
      this.#cutOff.push(task);
      this.#noGit.add(task.cwd); // an empty one may be left
    }
  }

  /** Records the changes of requests that were cut off when the app was closed. Needs a running engine. */
  async closeCutOff() {
    await unlock(this.#stillLocked);
    await Promise.all(this.#cutOff.map((task) => (task.exact ? this.#endTrial(task) : this.#close(task))));
    for (const { cwd } of this.#cutOff) this.#tidyGit(cwd);
  }

  async #close(task) {
    const log = this.log(task.id);
    const later = log.slice(log.findLastIndex((event) => event.method === "run/started"));
    const { runId } = later[0]?.params ?? {};
    const own = later.filter((event) => event.params.runId === runId);
    if (!runId || own.some((event) => event.method === "run/finished")) return; // only a context summary was cut off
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

  list({ includeArchived = false } = {}) {
    return [...this.#tasks.values()]
      .filter((task) => includeArchived || !task.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  archived() {
    return [...this.#tasks.values()]
      .filter((task) => task.archived && !task.exact)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(({ id, title, updatedAt, status }) => ({ id, title, updatedAt, status, archived: true }));
  }

  /** Only an idle task can be deleted. Never use a project path as a deletion target. */
  async delete(id) {
    const task = this.get(id);
    if (task.exact || !/^[a-f0-9]{12}$/.test(id)) throw new Error("That task cannot be deleted.");
    if (task.status !== "idle" || this.#runs.has(id) || this.parallel(task))
      throw new Error("Stop this task and wait for it to finish before deleting it.");
    const { store, engine, tools, modes, browsers, linux, computer } = this.#app;
    const threads = new Set([...task.lanes.map((lane) => lane.threadId), ...(task.previousThreads ?? [])]);
    for (const [threadId, entry] of this.#lanes) if (entry.task === task) threads.add(threadId);

    // Commit the change before yielding. A late engine event must not recreate the transcript.
    store.write(
      "tasks.json",
      [...this.#tasks.values()].filter((other) => other !== task),
    );
    this.#tasks.delete(id);
    this.#allowed.delete(id);
    this.#cutOff = this.#cutOff.filter((other) => other !== task);
    this.#app.emit("taskDeleted", { taskId: id });
    const cleanup = [];
    for (const threadId of threads) {
      cleanup.push(this.cleanLane({ threadId }));
      for (const map of [this.#lanes, this.#loaded, this.#contexts, this.#transcripts]) map.delete(threadId);
      tools.forgetLane(threadId);
      this.#app.recall.keep(threadId, new Map());
    }
    // Each resource has its own cleanup path. A failure with one of them should
    // still allow the other resources and engine threads to be removed.
    const removed = await Promise.allSettled([
      ...cleanup,
      ...[
        () => store.remove(`tasks/${id}.jsonl`),
        () => {
          for (const name of store.names("training"))
            if (name.startsWith(id + "-") && name.endsWith(".json")) store.remove(`training/${name}`);
        },
        () => modes.discardCopies(task),
        () => computer.release(task),
        () => browsers.close(task),
        () => linux.forget(task),
      ].map(async (remove) => remove()),
    ]);
    const results = await Promise.allSettled(
      [...threads].map((threadId) => engine.call("thread/delete", { threadId })),
    );
    const missed = results.filter(
      ({ status, reason }) => status === "rejected" && !NEVER_USED.test(reason.message),
    );
    return {
      deleted: true,
      missed: missed.length + removed.filter((result) => result.status === "rejected").length,
    };
  }

  get(id) {
    const task = this.#tasks.get(id);
    if (!task) throw new Error("That task no longer exists.");
    return task;
  }

  #active(id) {
    const task = this.get(id);
    if (task.archived) throw new Error("Restore this archived task first.");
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

  /** Number of conversations of a task that are working right now. */
  parallel(task) {
    return task.lanes.filter((lane) => this.#turns.has(lane.threadId)).length;
  }

  create({ cwd, prompt, ...options }) {
    if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`"${cwd}" is not a folder on this computer.`);
    }
    const folder = spellOut(fs.realpathSync(cwd));
    checkWorkspace(folder);
    const now = Date.now();
    const task = {
      title: titleOf(prompt) || "New task",
      cwd: folder,
      suffix: newId(),
      spent: 0,
      createdAt: now,
      updatedAt: now,
      mode: "solo",
      access: "edit",
      trusted: false,
      cap: null,
      ...options,
      lanes: [],
      previousThreads: [],
      races: [],
      status: "idle",
      id: newId(),
    };
    // A later save writes the whole list, so never add a task whose first write failed.
    this.#app.store.write("tasks.json", [...this.#tasks.values(), task]);
    this.#tasks.set(task.id, task);
    this.#app.emit("task", { task });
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
    const changes = {};
    for (const key of allowed) if (key in patch) changes[key] = patch[key];
    this.save(task, changes);
    if (patch.archived)
      (this.stop(id), this.#app.browsers.close(task), this.#app.linux.forget(task).catch(() => {})); // an archived task must not keep spending
    else if ("access" in patch && task.status !== "idle")
      this.#app.emit("toast", {
        tone: "warn",
        text: "This applies from the next step on. What is running now keeps its old access; press Stop to end it.",
      });
    // Raising the cap also answers an open budget question.
    const asked =
      "cap" in patch && this.pending().find((view) => view.taskId === id && view.method === "app/budget");
    if (asked) this.answer(asked.key, "accept");
    return task;
  }

  /** Apply user edits only after the write succeeds. A later save may include every task. */
  save(task, patch) {
    if (!this.#tasks.has(task.id) && !task.exact) return;
    const entries = Array.from(this.#tasks.values(), (entry) =>
      patch && entry === task ? { ...task, ...patch } : entry,
    );
    this.#app.store.write("tasks.json", entries);
    if (patch) Object.assign(task, patch);
    this.#app.emit("task", { task });
  }

  /** Adds an event to the transcript that the user sees now and later. */
  note(task, lane, method, params) {
    if (!this.#tasks.has(task.id)) return;
    const event = { at: Date.now(), lane: lane?.key ?? "main", method, params };
    this.#app.store.append(`tasks/${task.id}.jsonl`, event);
    this.#tell(task, event);
  }

  told = 0; // event counter, so a page can tell which events its loaded history already contains
  #tell = (task, event) => this.#app.emit("event", { n: ++this.told, taskId: task.id, ...event });

  addCost(threadId, entry) {
    const running = this.#turns.get(threadId);
    running?.requests.push(entry);
    const { task } = this.#lanes.get(threadId) ?? {};
    if (!task || !entry.cost) return;
    task.spent += entry.cost;
    this.save(task);
  }

  /** Handles what only the gateway knows: the contents of the context, and host changes. */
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
      proxy: proxyPlace(this.#app.engine.home),
    });
  }

  /** The limits as text for the model. Sent at the start, and again whenever they change. */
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
    // OpenAI rejects encrypted reasoning and summaries that it did not write.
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
    // A copied conversation still contains the limits of the original, so send the current ones.
    lane.toldLimits = from ? null : this.#limits(task, lane);
    this.#loaded.add(thread.id);
    lane.openedAt = Date.now();
    this.#index(task, lane);
    const replaced = task.lanes.find((other) => other.key === key);
    if (replaced) (task.previousThreads ??= []).push(replaced.threadId);
    task.lanes = [...task.lanes.filter((other) => other.key !== key), lane];
    this.save(task);
    return lane;
  }

  /** The main conversation as plain text, for a model that cannot continue the original thread. */
  #retell(task, beforeTurnId) {
    const told = [];
    for (const { lane, method, params } of this.log(task.id)) {
      if (lane !== "main") continue;
      const { item } = params;
      if (method === "turn/started" && params.turn.id === beforeTurnId) {
        told.pop(); // the request itself, because it is sent again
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
        // Right after a restart, the previous engine may still be writing its last lines.
        if (!tries || !/active writer/i.test(error.message)) throw error;
        await sleep(300);
        return resume(tries - 1);
      });
    try {
      const { thread } = await resume(20);
      this.#transcripts.set(lane.threadId, thread.path);
    } catch (error) {
      if (!NEVER_USED.test(error.message)) throw error;
      // The app was closed before the first turn, so there is no conversation to resume.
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

  /**
   * Changes the model of a lane. Switching between a ChatGPT plan and API keys needs a copy of
   * the thread.
   */
  async #switchModel(task, lane, model) {
    if (lane.model === model) return lane;
    this.#assertSignedIn(model); // check this before the conversation is copied
    // An open conversation keeps the model list it started with, so it also needs a copy if the
    // list has changed.
    const moved =
      lane.model.startsWith(NATIVE) !== model.startsWith(NATIVE) ||
      !(lane.openedAt > this.#app.hosts.listedAt);
    if (moved) return this.openLane(task, { ...lane, model, from: lane });
    lane.model = model;
    return lane;
  }

  /** Throws early, because the engine would retry for a while and then show a raw HTTP error. */
  #assertSignedIn(model) {
    if (model.startsWith(NATIVE) && !this.#app.signedIn())
      throw new Error("Sign in with your ChatGPT plan under Settings, or choose another model.");
  }

  // --------------------------------------------------------------- turns

  /** Runs one turn and resolves with its outcome; it never rejects on model errors. */
  async turn(task, lane, options) {
    let result = await this.#oneTurn(task, lane, options);
    // Subscription traffic bypasses our gateway. Recover only explicit length failures.
    if (!lane.model.startsWith(NATIVE)) return result;
    const first = result.turnId;
    let partial = "";
    const calls = [];
    let stalled = 0;
    for (let count = 1; result.status === "failed" && isOutputLimit(result.error); count++) {
      options.signal?.throwIfAborted();
      stalled = result.text && !partial.endsWith(result.text) ? 0 : stalled + 1;
      if (stalled >= 3) break;
      partial += result.text ?? "";
      calls.push(...(result.calls ?? []));
      this.note(task, lane, "app/continuing", { count, model: lane.model });
      await this.#summarize(task, lane, options.signal);
      options.signal?.throwIfAborted();
      result = await this.#oneTurn(task, lane, {
        ...options,
        images: [],
        effort: stalled ? "low" : options.effort,
        text: `Continue the unfinished response from the last character shown. Do not repeat completed actions or prefix the answer.\n<answer_tail>${partial.slice(-4000)}</answer_tail>`,
      });
    }
    return {
      ...result,
      text: partial + (result.text ?? ""),
      calls: [...calls, ...(result.calls ?? [])],
      turnId: first,
      previewTurnId: result.turnId,
    };
  }

  async #oneTurn(task, lane, { text, images = [], effort = task.effort, signal }) {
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
    // Sent at the start, and again whenever the user changes the access level.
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

  /** Size of the engine's transcript file, which exists from the first turn on. */
  #transcriptSize = ({ threadId }) =>
    fs.statSync(this.#transcripts.get(threadId) ?? "", { throwIfNoEntry: false })?.size ?? 0;

  /** The tool calls added to the transcript after byte `from`. */
  #callsSince(lane, from, items) {
    if (!this.#transcriptSize(lane)) return [];
    return readCalls(fs.readFileSync(this.#transcripts.get(lane.threadId)).subarray(from).toString(), items);
  }

  /**
   * Runs one turn in a separate folder to test a model. The task is never listed, and only its
   * cost is kept.
   */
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
      fs.rmSync(task.cwd, { recursive: true, force: true }); // only after a restart, because a running check still reads it
    this.save(task); // writes the list without this task
  }

  /** Summarizes the main conversation now, instead of when the context is nearly full. */
  async compact(id) {
    const task = this.#active(id);
    const main = task.lanes.find((lane) => lane.key === "main");
    if (!main || task.status !== "idle")
      throw new Error("Wait until the task has finished its current work.");
    // Stop and Archive must also work while the engine is reopening the thread.
    const completed = await this.alone(task, (signal) => this.#summarize(task, main, signal));
    if (completed) this.sendNext(task);
  }

  async #summarize(task, main, signal) {
    await this.#load(task, main);
    this.get(task.id);
    signal?.throwIfAborted();
    if (this.#turns.has(main.threadId)) throw new Error("A turn already started in this conversation.");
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
    const stop = () => this.#interrupt(main.threadId);
    signal?.addEventListener("abort", stop, { once: true });
    try {
      await this.#app.engine.call("thread/compact/start", { threadId: main.threadId });
      const result = await finished;
      if (result.status === "failed" && !isOutputLimit(result.error))
        throw new Error(result.error ?? "Could not summarize this conversation.");
      return result.status === "completed" && !signal?.aborted;
    } finally {
      signal?.removeEventListener("abort", stop);
      this.#turns.delete(main.threadId);
      this.#setStatus(task);
    }
  }

  /**
   * Interrupts a turn. The engine drops an interrupt while a turn is still starting, so repeat
   * it until the turn has ended.
   */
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

  /** Handles a message from the user: starts the chosen mode, or steers the running turn. */
  async send(id, { text, images = [], mode }) {
    const task = this.#active(id);
    const mainLane = () => task.lanes.find((lane) => lane.key === "main");
    const mainTurn = () => this.#turns.get(mainLane()?.threadId);
    const busy = this.#runs.get(id);
    const next = busy?.signal.aborted; // written after Stop, so it starts a new request
    // A turn that is still starting can be steered in a moment, so wait for it. Steps in other
    // conversations cannot be steered.
    const starting = () => !mainTurn()?.id && (mainTurn() || !this.parallel(task));
    const most = process.platform === "win32" ? 200 : 50; // the first checkpoint takes longer there
    for (let i = 0; i < most && this.#runs.has(id) && (next || starting()); i++) await sleep(100);
    this.#active(id);
    if (busy?.signal.aborted && !next) throw new Error("The task was stopped, so this message was not sent.");
    this.#app.tools.learn(task, text); // URLs in the message may be read, even without internet access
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
    this.#seeGit(task.cwd);
    const run = this.#begin(task);
    this.#app.modes
      .run(task, { text, images, mode, signal: run.signal })
      .catch((error) => {
        if (!run.signal.aborted) this.note(task, main, "run/failed", { message: error.message });
      })
      .finally(() => {
        this.#runs.delete(id);
        this.#tidyGit(task.cwd);
        this.#app.computer.release(task);
        this.#app.browsers.rest(task);
        this.#setStatus(task);
        this.#findBackground(task);
        if (!run.signal.aborted) this.sendNext(task);
      });
  }

  /**
   * The Windows sandbox puts an empty .git where there is none, so that no command can make one
   * with hooks that run later. Takes it away again once nothing runs in the folder any more.
   */
  #seeGit(cwd) {
    if (process.platform === "win32" && !fs.existsSync(path.join(cwd, ".git"))) this.#noGit.add(cwd);
  }
  #tidyGit(cwd) {
    if (process.platform !== "win32" || !this.#noGit.has(cwd)) return;
    const isBusy = this.list({ includeArchived: true }).some(
      (task) =>
        task.cwd === cwd && (this.#runs.has(task.id) || this.parallel(task) || task.background?.length),
    );
    if (isBusy) return;
    try {
      fs.rmdirSync(path.join(cwd, ".git")); // only an empty folder can be removed like this
    } catch {
      // There is none, or it is a real one by now.
    }
  }

  /** Sends the first queued message. */
  sendNext(task) {
    if (task.archived || !task.queue?.length || task.status !== "idle" || task.yourTurn) return;
    this.sendWaiting(task.id, task.queue[0].id).catch((error) =>
      this.note(task, undefined, "run/failed", {
        message: `Your next message still waits, because it could not be sent. ${error.message}`,
      }),
    );
  }

  /** Sends a queued message, and puts it back into the queue if that fails. */
  async sendWaiting(id, messageId) {
    const task = this.#active(id);
    const at = task.queue?.findIndex((message) => message.id === messageId) ?? -1;
    if (at < 0) return; // already sent, such as after a double click
    const message = task.queue[at];
    this.save(task, { queue: task.queue.toSpliced(at, 1) });
    try {
      await this.send(id, message);
    } catch (error) {
      task.queue.splice(at, 0, message);
      this.save(task);
      throw error;
    }
  }

  /** The signal that is aborted when the user stops the task. */
  signalOf(task) {
    return this.#runs.get(task.id)?.signal;
  }

  /**
   * Throws if a task is working in the same folder, because restoring files would change them
   * underneath it.
   */
  assertFolderFree(task) {
    // An archived task may still be finishing work after the stop request.
    const other = this.list({ includeArchived: true }).find(
      (entry) => entry.cwd === task.cwd && entry.status !== "idle",
    );
    if (other)
      throw new Error(
        other === task
          ? "Stop the task first."
          : `"${other.title}" is working in the same folder. Wait for it, or stop it first.`,
      );
  }

  /** Queues a message until the current work is done. */
  queue(id, message) {
    const task = this.#active(id);
    if (task.status === "idle") return this.send(id, message);
    this.save(task, { queue: [...(task.queue ?? []), { id: newId(), ...message }] });
  }

  unqueue(id, messageId) {
    const task = this.#active(id);
    const message = task.queue?.find((entry) => entry.id === messageId);
    if (message) this.save(task, { queue: task.queue.filter((entry) => entry !== message) });
    return message;
  }

  /** Finds processes that a model left running in the main conversation, such as a development server. */
  async #findBackground(task) {
    const main = task.lanes.find((lane) => lane.key === "main");
    const known = this.#loaded.has(main?.threadId);
    const { data } = known
      ? await this.#app.engine
          .call("thread/backgroundTerminals/list", { threadId: main.threadId })
          .catch(() => ({ data: [] }))
      : { data: [] };
    if (!this.#tasks.has(task.id)) return;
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
   * A program that detached itself is not in any list and cannot be ended. But network access
   * belongs to the conversation, not to the program, so it can be revoked here. Every turn
   * sets the access again.
   */
  #cutOffNetwork({ threadId }) {
    this.#app.engine
      .call("thread/settings/update", { threadId, permissions: `look_${this.taskFor(threadId).suffix}` })
      .catch(() => {});
  }

  /** Ends everything that a step left running. Only processes of the main conversation may keep running. */
  cleanLane(lane) {
    if (!this.#loaded.has(lane.threadId) || !this.taskFor(lane.threadId)) return undefined;
    this.#cutOffNetwork(lane);
    return this.#app.engine
      .call("thread/backgroundTerminals/clean", { threadId: lane.threadId })
      .catch(() => {});
  }

  /** Returns the lane for follow-up questions, after creating it or switching it to `model` if needed. */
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

  /** A failed start has no job to clean up the busy flag in its finally block. */
  #begin(task) {
    const run = new AbortController();
    const { status, updatedAt } = task;
    this.#runs.set(task.id, run);
    try {
      this.#setStatus(task);
      return run;
    } catch (error) {
      this.#runs.delete(task.id);
      task.status = status;
      task.updatedAt = updatedAt;
      throw error;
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
    if (growing) growing[field] = (growing[field] ?? "") + params.delta; // so a page that is opened now shows the output so far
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
      // The summary may have dropped later changes of the limits, so send them again.
      if (item.type === "contextCompaction") lane.toldLimits = null;
    }
    if (method === "item/completed" && !running) this.#findBackground(task);
    if (LOGGED.has(method)) this.note(task, lane, method, params);
    else this.#tell(task, { lane: lane.key, method, params });
    if (method === "turn/completed" && running) this.#finishTurn(task, lane, running, params.turn);
  }

  #finishTurn(task, lane, running, turn) {
    this.#turns.delete(lane.threadId);
    // Questions about this turn no longer matter, except those about a check that the app itself
    // runs (`lasting`).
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
    // With two models in turn, or a spare host, the result says nothing about this model.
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
    // Read-only steps such as judges never get write access, and asking would only hold up the
    // run.
    if (lane.readOnly && !isTool) return engine.reply(id, { decision: "decline" });
    if (task.archived)
      return engine.reply(id, isTool ? { action: "decline", content: null } : { decision: "decline" }); // hidden task, so nobody would see the question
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
      // The engine does not say so itself, but an approval with an approvalId means that the
      // command runs with more access than the task normally has.
      escalated: this.#app.escalated.has(params.itemId) || Boolean(params.approvalId),
      changes: this.#edits.get(params.itemId),
      check,
    };
    this.#requests.set(key, { id, view });
    this.#app.emit("request", view);
    this.#setStatus(task);
  }

  /**
   * Requests of ChatGPT plan models skip the gateway, so read the requested permissions from
   * the engine's own transcript.
   */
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

  /** Decides about a request in an engagement: nothing may leave the scope, and no command runs unchecked. */
  async #review(task, lane, method, params) {
    const no = (reason) => ({ decision: "deny", reason, by: "rule" });
    try {
      this.#app.security.assertActive(task); // the engagement can end while a task is running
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

  /**
   * Whether the app itself may run a command of this task. The user is asked in the same cases
   * as for a model's command.
   */
  async mayRun(task, command, cwd, signal) {
    // A flow can begin with a check or a tool, before any lane exists.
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
   * Asks the user a question from the app itself, shown like those of the engine. -> true,
   * false, or the user's own words. `lasting`: the question stays open when the model's turn
   * ends.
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

  /** Withdraws a question that no longer needs an answer. */
  #drop(key) {
    const request = this.#requests.get(key);
    if (!request) return;
    this.#requests.delete(key);
    request.decide?.(false);
    this.#app.emit("answered", { key });
    this.#setStatus(this.get(request.view.taskId));
  }

  /**
   * Asks before something is done outside the sandbox, such as clicking on a website or in
   * another program. `key` is what "Allow for this task" applies to; `once` removes that
   * option. With the access level "bypass", nobody is asked. -> whether it is allowed
   */
  async leave(task, lane, { key, title, detail, once }, signal) {
    if (task.archived) return false;
    if (task.access === "bypass" || (key && this.#allowed.get(task.id)?.has(key))) return true;
    return this.#askUser(task, lane, { method: "app/leave", params: { key, title, detail, once } }, signal);
  }

  /** Lets a model ask the user something, with answers to click or free text. -> the answer, or false */
  askYou(task, lane, question, signal, options) {
    if (task.archived) return false; // hidden task, so nobody would see it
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
    // The engine only tells the model "rejected", so send the reason as well.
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
    // A script or file can change after the user saw it, so wider access is only given once.
    if (decision === "acceptForSession" && (view.escalated || view.changes)) decision = "accept";
    const allow = decision.startsWith("accept");
    const task = this.get(view.taskId);
    const lane = task.lanes.find((entry) => entry.key === view.lane);
    // The engine would only remember the command text. Our own key also covers the current
    // content of its scripts.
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
      // Parallel steps ask for the same thing at the same moment; one answer is enough.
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

  /**
   * Adds the user's answer to the activity log. Requests that went through the safety check
   * are logged in #settle.
   */
  #log(task, lane, { method, params, changes, check }, allow) {
    const { activity } = this.#app;
    if (check || ["app/question", "app/budget"].includes(method)) return;
    if (allow && params.itemId) return activity.allowed(params.itemId, "you"); // the action itself is logged when it is done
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

  /** Ends everything that was open after the engine has stopped, so nothing waits forever. */
  onEngineExit(reason) {
    this.#loaded.clear();
    this.#helpers.clear(); // a new engine starts with a fresh config
    for (const stop of this.#calls) stop.abort(new Error("The engine stopped.")); // nobody needs the results of these tools any more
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

  /**
   * Records the steps in progress as far as they got: Undo has to know what they may have
   * changed, and the activity log what ran.
   */
  #cutSteps(task, lane, running) {
    for (const { since, ...item } of running.open.values()) {
      if (!STEPS.has(item.type)) continue;
      const cut = { ...item, status: "failed", durationMs: Date.now() - since };
      this.#app.activity.onItem(task, lane, cut);
      this.note(task, lane, "item/completed", { turnId: running.id, item: cut });
    }
    running.open.clear();
  }

  /** Records unfinished steps when the app closes. */
  close() {
    for (const [threadId, running] of this.#turns) {
      const { task, lane } = this.#lanes.get(threadId);
      this.#cutSteps(task, lane, running);
    }
  }

  /** Writes the task's permission profiles to the engine's config, where it looks them up by name. */
  async #publish(task) {
    // Without it, everything but curl with https still works.
    if (task.access === "internet" || task.engagementId) await makeCurl(this.#app.store.dir).catch(() => {});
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
    const free = (task.locked ?? []).filter((file) => !files.includes(file));
    task.locked = files;
    task.suffix = newId(); // a profile defined again under the same name is merged with the old one
    await this.#publish(task);
    await unlock(free.map((file) => path.join(task.cwd, file)));
    this.save(task);
  }

  /**
   * Asks the user when too little budget is left. The model's request stays open meanwhile, so
   * nothing is lost. -> whether to go on
   */
  askForBudget(threadId, signal) {
    const { task, lane } = this.#lanes.get(threadId) ?? {};
    if (!task || signal.aborted) return false;
    // Racers run out of budget at the same time; one question is enough.
    const open = [...this.#requests.values()].find(
      ({ view }) => view.taskId === task.id && view.method === "app/budget",
    );
    return this.#askUser(task, lane, { method: "app/budget", params: {} }, signal, open && { open });
  }

  /**
   * Those of `files` that this task's patches and commands mention, starting with a given
   * request. The others belong to the user or to another task.
   */
  touched(task, runId, files) {
    const log = this.log(task.id);
    const items = log
      .slice(log.findIndex((event) => event.params.runId === runId))
      .flatMap(({ method, params }) => (method === "item/completed" ? [params.item] : []));
    // The engine marks commands that only read, list or search. Only the others can change
    // files.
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
   * Files that changed while no step of this task was running, and that it never mentioned.
   * Most likely the user edited them.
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

  /** Resets files and conversation to the state before a request, which also undoes all later requests. */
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
    // Only revert what this request and later ones of this task changed; the user's edits
    // elsewhere stay.
    const undone = [...finished.values()].slice([...finished.keys()].indexOf(runId));
    const since = this.log(id).find((event) => event.params.runId === runId).at;
    const isShared = [...this.#tasks.values()].some(
      (other) => other !== task && other.cwd === task.cwd && other.updatedAt > since,
    );
    let only = undone.every((entry) => entry.after)
      ? undone.map(({ before, after }) => [before, after])
      : undefined;
    // These checkpoints can also contain changes of another task.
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

  /**
   * Marks a task as busy while `job` runs. Otherwise a second click would overwrite the saved
   * state with the restored one.
   */
  async alone(task, job) {
    const run = this.#begin(task);
    this.#seeGit(task.cwd);
    try {
      return await job(run.signal);
    } finally {
      this.#runs.delete(task.id);
      this.#tidyGit(task.cwd);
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
        // If the conversation cannot be reset, the model at least has to know that its changes are
        // gone.
        main.news = "The user undid your last changes. The files are as they were before them.";
      });
    }
    this.#app.modes.remember({ id: runId, undone: true });
    task.yourTurn = false; // a plan waiting for approval is gone too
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

  /** Restores a state of the folder that was saved earlier, such as before an undo. */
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

  /** Applies a changed scope from the next turn on, under new profile names. */
  async refreshScope(engagementId) {
    for (const task of this.#tasks.values()) {
      if (task.engagementId !== engagementId || task.archived) continue;
      task.suffix = newId();
      await this.#publish(task);
      this.save(task);
    }
  }

  /** Runs our own git and cp in a sandbox; see helperProfile. -> its output */
  async helper(cwd, command, { timeoutMs = 90_000, read = [], write = [] } = {}) {
    const { engine, store, modes } = this.#app;
    await this.#app.engineUp();
    if (!this.#git && process.platform === "win32") {
      const git = gitForWindows()?.git;
      if (!git) throw new Error("Install Git for Windows and restart Manyrein to use checkpoints.");
      this.#git = path.dirname(git);
    }
    if (!this.#git) {
      // Find the real git. Apple's wrapper for it takes seconds to locate it from inside the
      // sandbox.
      const { stdout } = await promisify(execFile)("git", ["--exec-path"], {
        cwd: store.dir,
        env: cleanEnv(process.env),
      }).catch((error) => {
        throw error.code === "ENOENT" ? new Error("git is not installed") : error;
      });
      this.#git = path.resolve(stdout.trim(), "../../bin");
    }
    // The Windows sandbox needs :root read access. On Windows the checkpoint helper
    // walks a copy itself, without following links to other folders.
    const tight =
      process.platform !== "win32" &&
      (cwd.startsWith(modes.copies + path.sep) ||
        [...this.#tasks.values()].some((task) => task.engagementId && task.cwd === cwd));
    const key = JSON.stringify([tight, cwd, read, write]);
    if (!this.#helpers.has(key)) {
      const name = `helper_${newId()}`;
      const node = fs.realpathSync(process.execPath);
      const programs = [
        path.dirname(this.#git),
        process.platform === "win32"
          ? path.dirname(node)
          : (node.match(/^.*?\.app(?=\/)/)?.[0] ?? path.resolve(node, "../..")),
        import.meta.dirname,
      ]; // a Mac app needs its whole bundle to run
      // Only this folder's own checkpoints, because git runs hooks that it finds in a store.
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
    this.#seeGit(cwd);
    introduce(engine.home, cwd, [storeOf(checkpointsOf(store.dir), cwd), ...write]);
    const guard = process.platform === "win32" ? await guarded(command, timeoutMs) : undefined;
    const { exitCode, stdout, stderr } = await engine
      .call("command/exec", {
        command: guard?.command ?? command,
        cwd,
        permissionProfile: this.#helpers.get(key),
        env: {
          PATH: `${this.#git}${path.delimiter}${process.env.PATH}`,
          // Official Node builds read this file at startup and quit if the sandbox forbids it.
          OPENSSL_CONF: os.devNull,
          ...(process.versions.electron && { ELECTRON_RUN_AS_NODE: "1" }),
        },
        timeoutMs: guard?.patience ?? timeoutMs,
        ...(process.platform !== "win32" && { disableOutputCap: true }),
      })
      .finally(() => {
        guard?.stop();
        this.#tidyGit(cwd);
      });
    if (exitCode)
      throw Object.assign(
        new Error(stderr.trim() || (exitCode === 124 ? "it took too long" : `exit code ${exitCode}`)),
        { stderr },
      );
    return stdout;
  }

  /**
   * Runs a long-lived program, such as a language server, in the same sandbox as the task's
   * commands.
   * -> { write(bytes), end(), done, complaint() }; `hear(bytes)` receives its output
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

  /**
   * Runs one command of the app itself, in the same sandbox as the model's commands.
   * `asModel`: in the same shell too, for a command that a model wrote.
   */
  async exec(
    task,
    command,
    {
      cwd = task.cwd,
      timeoutMs = 60_000,
      signal,
      access = task.access === "look" ? "edit" : task.access,
      asModel,
    } = {},
  ) {
    this.#app.security.assertActive(task);
    await this.#publish(task);
    const { permissions } = accessSettings({
      access,
      readOnly: access === "look", // engagements have their own profiles, so this has to be set explicitly
      engagement: this.#app.security.engagementOf(task),
      name: this.#policy(task, cwd).name,
    });
    const line = (asModel ? modelShell : shellCommand)(command);
    const { engine } = this.#app;
    introduce(engine.home, cwd);
    const guard = process.platform === "win32" ? await guarded(line, timeoutMs) : undefined;
    const processId = newId();
    const end = () =>
      guard ? guard.stop() : engine.call("command/exec/terminate", { processId }).catch(() => {});
    signal?.addEventListener("abort", end, { once: true });
    this.#seeGit(cwd);
    try {
      signal?.throwIfAborted();
      return await engine.call("command/exec", {
        processId,
        command: guard?.command ?? line,
        cwd,
        ...(guard && { env: bashEnv(this.#app.store.dir) }),
        permissionProfile: permissions,
        timeoutMs: guard?.patience ?? timeoutMs,
      });
    } finally {
      guard?.stop();
      this.#tidyGit(cwd);
      signal?.removeEventListener("abort", end);
      signal?.throwIfAborted();
    }
  }
}
