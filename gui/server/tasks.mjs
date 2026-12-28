// A task is one piece of work in the sidebar. It owns lanes; each lane is one
// Codex thread with its own role and model. Every event worth keeping is
// logged in the same shape it streams in, so the browser rebuilds an old task
// with the code that renders a live one.
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import { checkClaims } from "./claims.mjs";
import {
  accessSettings,
  buildPolicy,
  checkWorkspace,
  describeLimits,
} from "./policy.mjs";

const NATIVE = "chatgpt/"; // models billed to a ChatGPT plan, not to a key
const MAX_OUTPUT_LOGGED = 60_000;
const LOGGED = new Set([
  "turn/started",
  "item/completed",
  "turn/plan/updated",
  "turn/diff/updated",
  "turn/completed",
  "thread/compacted",
  "error",
]);

const newId = () => randomBytes(6).toString("hex");
const textInput = (text) => ({ type: "text", text, text_elements: [] });

export class Tasks {
  #app;
  #tasks;
  #lanes = new Map(); // threadId -> { task, lane }
  #loaded = new Set(); // threads this engine process has open
  #turns = new Map(); // threadId -> the running turn
  #requests = new Map(); // approvals waiting for the user
  #runs = new Map(); // taskId -> AbortController of the running mode
  #contexts = new Map(); // threadId -> what its last request was made of

  constructor(app) {
    this.#app = app;
    this.#tasks = new Map(
      app.store.read("tasks.json", []).map((task) => [task.id, task]),
    );
    for (const task of this.#tasks.values()) {
      for (const lane of task.lanes) this.#index(task, lane);
      if (task.status !== "idle") this.#closeLeftover(task);
    }
  }

  /** The app was closed in the middle of this task. */
  #closeLeftover(task) {
    task.status = "idle";
    const runId = this.log(task.id).findLast((event) => event.method === "run/started")?.params.runId;
    this.note(task, undefined, "run/finished", {
      runId,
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
    const contexts = this.get(id).lanes.flatMap((lane) => {
      const params = this.#contexts.get(lane.threadId);
      return params ? [{ at: 0, lane: lane.key, method: "context", params }] : [];
    });
    return [...this.#app.store.lines(`tasks/${id}.jsonl`), ...contexts];
  }

  pending() {
    return [...this.#requests.values()].map(({ view }) => view);
  }

  taskFor(threadId) {
    return this.#lanes.get(threadId)?.task;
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
    return task;
  }

  update(id, patch) {
    const task = this.get(id);
    const allowed = ["title", "models", "effort", "mode", "access", "cap", "check", "private", "archived", "findingId"];
    for (const key of allowed) if (key in patch) task[key] = patch[key];
    this.save(task);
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
    this.#app.emit("event", { taskId: task.id, ...event });
  }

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
    if (type !== "context") return this.note(task, lane, `app/${type}`, params);
    this.#contexts.set(threadId, params);
    this.#app.emit("event", { taskId: task.id, lane: lane.key, method: type, params });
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
    });
  }

  #limits(task, lane) {
    return describeLimits({
      cwd: lane.cwd,
      access: lane.readOnly ? "look" : task.access,
      engagement: this.#app.security.engagementOf(task),
    });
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
      developerInstructions:
        [this.#limits(task, lane), this.#app.security.instructionsFor(task)]
          .filter(Boolean)
          .join("\n\n"),
      ...accessSettings({
        access: lane.readOnly ? "look" : task.access,
        engagement,
        name: policy.name,
      }),
    };
  }

  /**
   * Opens a lane. With `from`, it starts as a copy of that lane's
   * conversation, which also works across different model hosts.
   */
  async openLane(task, { key, label, model, cwd = task.cwd, from, ...rest }) {
    const lane = { key, label, model, cwd, ...rest };
    const params = this.#threadParams(task, lane);
    const { thread } = from
      ? await this.#fork(from, params)
      : await this.#app.engine.call("thread/start", {
          ...params,
          dynamicTools: this.#app.security.toolsFor(task),
        });
    lane.threadId = thread.id;
    // A copied conversation still holds the limits of the one it came from.
    lane.toldLimits = from ? null : this.#limits(task, lane);
    this.#loaded.add(thread.id);
    this.#index(task, lane);
    task.lanes = [...task.lanes.filter((other) => other.key !== key), lane];
    this.save(task);
    return lane;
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
    await this.#app.engine.call("thread/resume", {
      threadId: lane.threadId,
      ...this.#threadParams(task, lane),
    });
    this.#loaded.add(lane.threadId);
  }

  /** Changes model. A different billing route needs a copy of the thread. */
  async #switchModel(task, lane, model) {
    if (lane.model === model) return lane;
    const moved = lane.model.startsWith(NATIVE) !== model.startsWith(NATIVE);
    if (moved) return this.openLane(task, { ...lane, model, from: lane });
    lane.model = model;
    return lane;
  }

  // --------------------------------------------------------------- turns

  /** Runs one turn and resolves with its outcome; it never rejects on model errors. */
  async turn(task, lane, { text, images = [], effort = task.effort, signal }) {
    signal?.throwIfAborted();
    this.#app.security.assertActive(task);
    // The engine would retry for a while and then show a raw HTTP error.
    if (lane.model.startsWith(NATIVE) && !this.#app.signedIn()) {
      throw new Error("Sign in with your ChatGPT plan under Settings, or choose another model.");
    }
    await this.#load(task, lane);
    const finished = new Promise((resolve) => {
      this.#turns.set(lane.threadId, { resolve, requests: [], items: [], startedAt: Date.now() });
    });
    this.#setStatus(task);
    const { cwd, model, permissions, approvalPolicy, approvalsReviewer } =
      this.#threadParams(task, lane);
    const stop = () => this.#interrupt(lane.threadId);
    signal?.addEventListener("abort", stop, { once: true });
    // Said at the start, and again whenever the user changes the access level.
    const limits = this.#limits(task, lane);
    const news = limits !== lane.toldLimits;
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
          additionalContext: { limits: { value: limits, kind: "application" } },
        }),
      });
      lane.toldLimits = limits;
      const running = this.#turns.get(lane.threadId);
      if (running) running.id = turn.id;
      if (signal?.aborted) stop();
      return await finished;
    } catch (error) {
      this.#turns.delete(lane.threadId);
      throw error;
    } finally {
      signal?.removeEventListener("abort", stop);
      this.#setStatus(task);
    }
  }

  /** Summarizes the main conversation now instead of when it is nearly full. */
  async compact(id) {
    const task = this.get(id);
    const main = task.lanes.find((lane) => lane.key === "main");
    if (!main || task.status !== "idle") throw new Error("Wait until the task has finished its current work.");
    await this.#load(task, main);
    const finished = new Promise((resolve) => {
      this.#turns.set(main.threadId, { resolve, requests: [], items: [], startedAt: Date.now() });
    });
    this.#setStatus(task);
    try {
      await this.#app.engine.call("thread/compact/start", { threadId: main.threadId });
      await finished;
    } finally {
      this.#turns.delete(main.threadId);
      this.#setStatus(task);
    }
  }

  #interrupt(threadId) {
    const turnId = this.#turns.get(threadId)?.id;
    if (!turnId) return;
    this.#app.engine.call("turn/interrupt", { threadId, turnId }).catch(() => {});
  }

  /** The user's message: starts the chosen mode, or steers what is running. */
  async send(id, { text, images = [], mode }) {
    const task = this.get(id);
    const main = task.lanes.find((lane) => lane.key === "main");
    const running = main && this.#turns.get(main.threadId);
    if (running?.id) {
      this.note(task, main, "user/steered", { text });
      await this.#app.engine.call("turn/steer", {
        threadId: main.threadId,
        expectedTurnId: running.id,
        input: [textInput(text), ...images.map((url) => ({ type: "image", url }))],
      });
      return;
    }
    if (this.#runs.has(id)) {
      throw new Error("This task is still working. Stop it first, or wait for it to finish.");
    }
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
        this.#setStatus(task);
      });
  }

  /** The lane follow-up questions go to, created or moved to `model` if needed. */
  async mainLane(task, model) {
    const main = task.lanes.find((lane) => lane.key === "main");
    if (main) return this.#switchModel(task, main, model);
    return this.openLane(task, { key: "main", label: "Main", model });
  }

  stop(id) {
    const task = this.get(id);
    this.#runs.get(id)?.abort();
    for (const lane of task.lanes) this.#interrupt(lane.threadId);
    for (const [key, request] of this.#requests) {
      if (request.view.taskId === id) this.answer(key, "cancel");
    }
  }

  #setStatus(task) {
    const busy =
      this.#runs.has(task.id) ||
      task.lanes.some((lane) => this.#turns.has(lane.threadId));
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
    if (method === "item/completed") {
      const { item } = params;
      if (item.aggregatedOutput?.length > MAX_OUTPUT_LOGGED) {
        item.aggregatedOutput =
          item.aggregatedOutput.slice(0, MAX_OUTPUT_LOGGED) + "\n… (cut here)";
      }
      running?.items.push(item);
      this.#app.security.onItem(task, lane, item);
      // Later changes of the limits may not have survived the summary.
      if (item.type === "contextCompaction") lane.toldLimits = null;
    }
    if (LOGGED.has(method)) this.note(task, lane, method, params);
    else this.#app.emit("event", { taskId: task.id, lane: lane.key, method, params });
    if (method === "turn/completed" && running) this.#finishTurn(task, lane, running, params.turn);
  }

  #finishTurn(task, lane, running, turn) {
    this.#turns.delete(lane.threadId);
    const said = running.items.filter((item) => item.type === "agentMessage" && item.text);
    const text = said.at(-1)?.text ?? "";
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
      claims: turn.status === "completed" ? checkClaims(text, running.items) : [],
    });
    running.resolve({
      status: turn.status,
      error: turn.error?.message,
      text,
      cost: sum("cost"),
    });
  }

  async onRequest({ id, method, params }) {
    const { engine, security } = this.#app;
    const { task, lane } = this.#lanes.get(params.threadId) ?? {};
    if (!task) return engine.refuse(id, "Unknown task.");
    if (method === "item/tool/call") {
      try {
        const text = await security.callTool(task, lane, params.tool, params.arguments);
        engine.reply(id, { success: true, contentItems: [{ type: "inputText", text }] });
      } catch (error) {
        engine.reply(id, {
          success: false,
          contentItems: [{ type: "inputText", text: error.message }],
        });
      }
      return;
    }
    if (!method.endsWith("/requestApproval")) {
      return engine.refuse(id, "This app does not support that kind of question.");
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
    };
    this.#requests.set(key, { id, view });
    this.#app.emit("request", view);
    this.#setStatus(task);
  }

  answer(key, decision) {
    const request = this.#requests.get(key);
    if (!request) return;
    if (!["accept", "acceptForSession", "decline", "cancel"].includes(decision)) {
      throw new Error("Unknown answer.");
    }
    this.#requests.delete(key);
    this.#app.engine.reply(request.id, { decision });
    this.#app.emit("answered", { key });
    this.#setStatus(this.get(request.view.taskId));
  }

  /** The engine died: finish what was open so nothing waits forever. */
  onEngineExit(reason) {
    this.#loaded.clear();
    this.#requests.clear();
    for (const [threadId, running] of this.#turns) {
      this.#turns.delete(threadId);
      const { task, lane } = this.#lanes.get(threadId);
      this.note(task, lane, "run/failed", { message: `The engine stopped: ${reason}` });
      running.resolve({ status: "failed", error: reason, text: "" });
    }
    for (const task of this.#tasks.values()) this.#setStatus(task);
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

  /** A scope edit takes effect on the next turn, under new profile names. */
  async refreshScope(engagementId) {
    for (const task of this.#tasks.values()) {
      if (task.engagementId !== engagementId || task.archived) continue;
      task.suffix = newId();
      await this.#publish(task);
      this.save(task);
    }
  }

  /** Runs one command ourselves, inside the same walls the model works in. */
  async exec(task, command, { cwd = task.cwd, timeoutMs = 60_000 } = {}) {
    this.#app.security.assertActive(task);
    await this.#publish(task);
    const { permissions } = accessSettings({
      access: task.access === "look" ? "edit" : task.access,
      engagement: this.#app.security.engagementOf(task),
      name: this.#policy(task, cwd).name,
    });
    return this.#app.engine.call("command/exec", {
      command: [process.env.SHELL ?? "/bin/sh", "-c", command],
      cwd,
      permissionProfile: permissions,
      timeoutMs,
    });
  }
}
