// Wires the parts together and defines every API action the browser can call.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Activity } from "./activity.mjs";
import { Engine, cleanEnv } from "./engine.mjs";
import { toolServer, writeConfig, writeModelList } from "./engine-home.mjs";
import { askOnce, createGateway } from "./gateway.mjs";
import { gitForWindows } from "./git.mjs";
import { SecretShield } from "./guards.mjs";
import { Browsers } from "./browser.mjs";
import { Computer } from "./computer.mjs";
import { Flows } from "./flow-library.mjs";
import { Hosts, cleanKey } from "./hosts.mjs";
import { LocalReports } from "./local-reports.mjs";
import { Linux } from "./linux.mjs";
import { LanguageServers } from "./lsp.mjs";
import { Modes } from "./modes.mjs";
import { checkpointsOf, inScope, parseScope } from "./policy.mjs";
import { startPractice } from "./practice.mjs";
import { Recall } from "./recall.mjs";
import { Security } from "./security.mjs";
import { walledSnapshots } from "./snapshots.mjs";
import { Store } from "./store.mjs";
import { Tasks } from "./tasks.mjs";
import { Toolbox } from "./toolcheck.mjs";
import { Training } from "./training.mjs";
import { Tools } from "./tools/index.mjs";
import { notebook, removeNote } from "./tools/help.mjs";
import CHECKLISTS from "./tools/guides-checklists.mjs";
import { PARTS as GUIDES, checklistOf } from "./tools/guides.mjs";
import { surface, traffic as requestsTo } from "./tools/webapp.mjs";
import { parse, parseJson } from "./tuning.mjs";
import { createWeb } from "./web.mjs";
import { curlEnv } from "./windows-curl.mjs";
import { proxyPlace, sandboxReady, setupSandbox, spellOutTemp } from "./windows.mjs";

const windows = process.platform === "win32";
const run = promisify(execFile);
/** Windows' own dialog for choosing a folder, in front of the browser. */
const CHOOSE = `Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = "Choose the project folder"
$front = New-Object System.Windows.Forms.Form
$front.TopMost = $true
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
if ($dialog.ShowDialog($front) -eq "OK") { $dialog.SelectedPath }`;
const CATALOG_AGE = 6 * 60 * 60_000;
const PRACTICE_PORT = 4180;
const PRACTICE_NAME = "Practice target";
const { version: VERSION } = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "../package.json"), "utf8"),
);
const DEFAULTS = {
  maskSecrets: true,
  failover: true,
  theme: "system",
  favorites: [],
  customHosts: [],
  servers: [],
};

/** Returns a secret that is kept across restarts, so open tabs and placeholders stay valid. */
function lasting(store, name) {
  const saved = store.read("secrets.json", {});
  if (!saved[name]) store.write("secrets.json", { ...saved, [name]: randomBytes(32).toString("hex") });
  return store.read("secrets.json")[name];
}

export async function startApp({ dataDir, bin, port, shell }) {
  spellOutTemp();
  const store = new Store(dataDir);
  const gatewayKey = randomBytes(32).toString("hex");
  const uiKey = randomBytes(32).toString("hex");
  const code = randomBytes(32).toString("hex");
  const keys = new Map(Object.entries(store.read("keys.json", {})));
  const app = {
    store,
    keys,
    port,
    engineBin: bin,
    shell, // features of the desktop app; undefined in a browser
    settings: { ...DEFAULTS, ...store.read("settings.json", {}) },
    shield: new SecretShield(lasting(store, "placeholders")),
    escalated: new Set(), // calls where the model asked to leave the sandbox
    // Snapshot jobs are safe to repeat, so one that failed because the engine crashed is
    // retried.
    snapshots: walledSnapshots(checkpointsOf(store.dir), (...args) =>
      app.tasks
        .helper(...args)
        .catch((error) =>
          /engine stopped/i.test(error.message) ? app.tasks.helper(...args) : Promise.reject(error),
        ),
    ),
    emit: () => {},
  };
  fs.mkdirSync(checkpointsOf(store.dir), { recursive: true, mode: 0o700 });
  app.hosts = new Hosts(app);
  app.toolbox = new Toolbox(app);
  app.security = new Security(app);
  app.recall = new Recall();
  app.activity = new Activity(app);
  app.training = new Training(app);
  app.tools = new Tools(app);
  app.browsers = new Browsers(app);
  app.computer = new Computer(app);
  app.linux = new Linux(app);
  app.languages = new LanguageServers(app);
  app.flows = new Flows(app);
  app.modes = new Modes(app);
  app.engine = new Engine();
  app.tasks = new Tasks(app);

  const protectKeys = () => {
    for (const host of app.hosts.all()) app.shield.protect("provider-key", app.hosts.key(host));
  };
  protectKeys();

  // -------------------------------------------------------------- gateway

  const held = new Map(); // task id -> [answers in progress, their maximum cost]
  const freed = new EventEmitter().setMaxListeners(0); // emits a task's id whenever one of its answers is done
  app.sawCall = (item) => {
    // Parsed the same way as in the engine, because JSON can write the same value in many ways.
    const { sandbox_permissions: wish } = parse(item.arguments ?? "") ?? {};
    if (wish && wish !== "use_default") app.escalated.add(item.call_id);
  };
  const traffic = {
    shield: app.shield,
    settings: app.settings,
    slot: (host, signal) => app.hosts.slot(host, signal),
    routes: (slug, task) => app.hosts.routes(slug, task),
    taskFor(threadId) {
      const task = app.tasks.taskFor(threadId);
      if (!task) return { spent: 0 };
      // Parallel conversations share what is left of the budget, minus the maximum cost of the
      // answers in progress.
      const [running, promised] = held.get(task.id) ?? [0, 0];
      const active = Math.max(tasks.parallel(task), app.modes.width(task));
      const kept = app.modes.kept(task);
      const rest = task.cap - kept - task.spent - promised;
      const isPrivate = task.private || app.security.engagementOf(task)?.private;
      return {
        id: task.id,
        cap: task.cap,
        spent: task.spent,
        kept,
        rest: task.cap == null ? null : rest,
        left: task.cap == null ? null : rest / Math.max(1, active - running),
        private: isPrivate,
        exact: task.exact,
        mix: app.tasks.laneFor(threadId).mix ?? [task.models.main, task.models.second],
      };
    },
    pickTools: (threadId, specs) =>
      app.tools.pick(app.tasks.taskFor(threadId), app.tasks.laneFor(threadId), specs),
    askForBudget: (...args) => tasks.askForBudget(...args),
    hold(id, cost) {
      const add = (n) => {
        const [running, promised] = held.get(id) ?? [0, 0];
        held.set(id, [running + n, promised + n * cost]);
      };
      add(1);
      return () => (add(-1), freed.emit(id));
    },
    /**
     * Waits until a running answer releases the budget it reserved. -> false if there was none
     * to wait for
     */
    async moneyBack(id, signal) {
      if (!held.get(id)?.[0]) return false;
      await once(freed, id, { signal }).catch(() => {});
      return true;
    },
    record(entry) {
      store.append("ledger.jsonl", entry);
      app.tasks.addCost(entry.threadId, entry);
    },
    folded: (threadId, originals) => app.recall.keep(threadId, originals),
    answered: (example) => app.training.keep(example).catch(() => {}), // it must never hold up the work
    sawCall: (item) => app.sawCall(item),
    emit: (type, data) => app.tasks.fromGateway(type, data),
  };
  const gateway = createGateway(traffic);
  app.ask = (question) =>
    askOnce(traffic, { effort: app.hosts.effortFor(question.model, "low"), ...question });

  // --------------------------------------------------------------- engine

  const { engine, tasks } = app;
  let engineVersion;
  const home = store.path("engine");
  const bundledCatalog = JSON.parse(
    fs.readFileSync(path.join(import.meta.dirname, "vendor/codex/models.json"), "utf8"),
  );
  const listModels = () => writeModelList(home, app.hosts.models(), bundledCatalog);
  let restarts = [];
  async function startEngine() {
    listModels();
    writeConfig({ home, port, gatewayKey, servers: app.settings.servers });
    const env = curlEnv(store.dir);
    const { userAgent } = await engine.start({ bin, home, env }).catch((error) => {
      if (error.code !== "ENGINE_TIMEOUT" || app.closing) throw error;
      return engine.start({ bin, home, env });
    });
    engineVersion = userAgent.match(/\/([\w.-]+)/)?.[1];
  }
  let starting;
  /** Waits for a restart in progress, or starts the engine if it is not running. */
  app.engineUp = () => {
    if (app.closing) return Promise.reject(new Error("The app is closing.")); // a flow's next step would start an engine that nobody stops
    if (!starting && engine.running) return undefined;
    return (starting ??= startEngine().finally(() => (starting = undefined)));
  };
  const failed = (error) => app.emit("toast", { tone: "bad", text: error.message });
  engine.on("notification", (message) => {
    if (message.method === "configWarning")
      app.emit("toast", {
        tone: "bad",
        text: `Engine: ${message.params.summary} ${message.params.details ?? ""}`,
      });
    if (/^account\/(login\/completed|updated)$/.test(message.method)) refreshAccount();
    try {
      tasks.onNotification(message);
    } catch (error) {
      failed(error); // such as a full disk; the other tasks continue
    }
  });
  engine.on("request", (message) =>
    tasks.onRequest(message).catch((error) => {
      engine.refuse(message.id, error.message);
      failed(error);
    }),
  );
  engine.on("exit", async (reason) => {
    if (app.closing) return;
    tasks.onEngineExit(reason);
    restarts = [...restarts.filter((at) => Date.now() - at < 60_000), Date.now()];
    if (restarts.length > 3)
      return app.emit("toast", { tone: "bad", text: `The engine keeps stopping: ${reason}` });
    await app.engineUp()?.catch(failed);
  });

  // ---------------------------------------------------------- ChatGPT plan

  let account = null;
  app.signedIn = () => Boolean(account);
  let planModels = [];
  async function refreshAccount() {
    const signedIn = await engine.call("account/read", {}).catch(() => ({}));
    // The engine reports no account while a custom provider is active.
    const file = path.join(home, "auth.json");
    const hasPlan = fs.existsSync(file) && Boolean(JSON.parse(fs.readFileSync(file, "utf8")).tokens);
    account = signedIn.account ?? (hasPlan ? { type: "chatgpt" } : null);
    planModels = account
      ? bundledCatalog.models
          .filter((model) => model.visibility === "list")
          .map((model) => ({
            slug: `chatgpt/${model.slug}`,
            host: "chatgpt",
            id: model.slug,
            name: model.display_name,
            context: model.context_window,
            tools: true,
            vision: true,
            efforts: model.supported_reasoning_levels
              .map((level) => level.effort)
              .filter((effort) => ["low", "medium", "high", "xhigh", "max"].includes(effort)),
            plan: true,
          }))
      : [];
    app.emit("patch", { patch: { account, models: allModels() } });
  }
  const allModels = (app.allModels = () => [...planModels, ...app.hosts.models()]);

  const saveSettings = (patch) => {
    Object.assign(app.settings, patch);
    store.write("settings.json", app.settings);
    app.emit("patch", { patch: { settings: app.settings, hosts: app.hosts.view() } });
  };
  const catalogsChanged = async (id) => {
    protectKeys();
    await app.hosts.refresh(id);
    listModels();
    app.emit("patch", { patch: { models: allModels(), hosts: app.hosts.view() } });
  };

  // -------------------------------------------------------------- actions

  let practice; // { url, engagementId, close } while the practice target runs
  let samples; // copy of the practice project, which has something to find for every tool
  const practiceFolder = () => {
    samples ??= fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "manyrein-practice-"));
    // Start from a fresh copy, the last check may have changed it. Without a filter, Node
    // copies to a wrong folder on Windows if its name has letters such as "ü".
    fs.cpSync(path.join(import.meta.dirname, "samples"), samples, { recursive: true, filter: () => true });
    return samples;
  };
  const newest = new Map(); // host id -> last key entered, to notice a newer one while a key is being tested
  // Keep the tester's notes out of tasks, model context and the activity log. Only
  // the Security work page asks for them, even when several tabs are open.
  const reports = new LocalReports(store, (text) => app.shield.mask(text));
  let reportChanges = 0;
  const reportsChanged = () => app.emit("patch", { patch: { reportChanges: ++reportChanges } });
  const proven = new Set(); // scopes whose lock held since the engine started
  engine.on("exit", () => proven.clear());
  /**
   * Throws if Windows still misses something that a task needs. Windows has more than one way
   * to keep programs apart, so the lock of a scope is tested before the first task uses it.
   */
  const assertSetUp = async (engagementId) => {
    if (!windows) return;
    if (!gitForWindows()?.bash) throw new Error("Install Git for Windows first.");
    await app.engineUp(); // it may have stopped since the last request
    if (!(await sandboxReady(engine))) throw new Error("Set up the Windows sandbox first.");
    if (!engagementId) return;
    const { scope, exclude } = app.security.engagement(engagementId);
    const key = JSON.stringify([scope, exclude]);
    if (!proven.has(key) && !(await testScope(scope, exclude)).locked)
      throw new Error(
        "The network lock does not hold on this computer, so nothing was started. Restart Manyrein and try Test the lock in the engagement.",
      );
    proven.add(key);
  };
  const api = {
    state: async () => ({
      windows,
      needsGit: windows && !gitForWindows()?.bash,
      needsSandbox: !(await sandboxReady(engine).catch(() => true)), // without an engine, nothing is known
      tasks: tasks.list(),
      archived: tasks.archived(),
      requests: tasks.pending(),
      models: allModels(),
      toolbox: app.toolbox.all(),
      packs: app.tools.view(),
      toolStatus: app.tools.status(),
      browsing: app.browsers.view(),
      practice: practice ? { url: practice.url, engagementId: practice.engagementId } : null,
      hosts: app.hosts.view(),
      modes: app.modes.list(),
      flows: app.flows.list(),
      runs: app.modes.history(),
      engagements: app.security.engagements(),
      findings: app.security.findings(),
      settings: app.settings,
      account,
      suggestedFolder: tasks.list()[0]?.cwd ?? "",
      dataDir,
      engineVersion,
    }),
    history: async ({ taskId }) => tasks.log(taskId),
    conversation: async ({ taskId }) => ({ events: tasks.log(taskId), upTo: tasks.told }),
    ping: async () => ({ version: VERSION }),
    setupSandbox: async () => {
      await app.engineUp();
      await setupSandbox(engine);
      app.emit("patch", { patch: { needsSandbox: false } });
      return { ready: true };
    },

    // Work
    newTask: async ({ prompt, images, ...options }) => {
      app.modes.assertCanRun({ access: "edit", models: {}, ...options }); // check first, or a task would be created that can never start
      await assertSetUp(options.engagementId);
      const task = tasks.create({ prompt, ...options });
      await tasks.send(task.id, { text: prompt, images });
      return task;
    },
    send: async ({ taskId, text, images, options }) => {
      if (options) tasks.update(taskId, options);
      await assertSetUp(tasks.get(taskId).engagementId);
      await tasks.send(taskId, { text, images });
    },
    queue: async ({ taskId, text, images }) => tasks.queue(taskId, { text, images }),
    unqueue: async ({ taskId, id }) => tasks.unqueue(taskId, id),
    sendWaiting: async ({ taskId, id }) => tasks.sendWaiting(taskId, id),
    secondOpinion: async ({ taskId, model }) => {
      tasks.get(taskId).opinion = model;
      await tasks.send(taskId, { text: "", mode: "opinion" });
    },
    stop: async ({ taskId }) => tasks.stop(taskId),
    endBackground: async ({ taskId, processId }) => tasks.endBackground(taskId, processId),
    compact: async ({ taskId }) => tasks.compact(taskId),
    deleteTask: async ({ taskId }) => tasks.delete(taskId),
    updateTask: async ({ taskId, patch }) => tasks.update(taskId, patch),
    answer: async ({ key, decision, text }) => tasks.answer(key, decision, text),
    choose: async ({ taskId, runId, letter }) => app.modes.choose(taskId, runId, letter),
    saveFlow: async (flow) => app.flows.save(flow),
    removeFlow: async ({ id }) => app.flows.remove(id),
    closeBrowser: async ({ taskId }) => app.browsers.close(tasks.get(taskId)),
    browserPicture: async ({ taskId }) => ({ url: await app.browsers.latest(tasks.get(taskId))?.picture() }),

    // The app's own tools
    tryTool: async ({ id, args, cwd, engagementId }) => app.tools.tryOut(id, args, { cwd, engagementId }),
    checkTool: async ({ id }) => {
      const practice = app.tools.usesPractice(id) ? await api.practice({}) : undefined;
      return app.tools.check(id, {
        cwd: practiceFolder(),
        practice: practice?.url,
        engagementId: practice?.engagementId,
      });
    },
    /**
     * Starts or stops the practice target, which has deliberate mistakes, with an engagement
     * that allows nothing else.
     */
    practice: async ({ stop }) => {
      if (stop) {
        practice?.close();
        practice = undefined;
        app.emit("patch", { patch: { practice: null } });
        return {};
      }
      if (!practice) {
        const server = await startPractice(PRACTICE_PORT).catch(() => startPractice());
        const known = app.security.engagements().find((entry) => entry.name === PRACTICE_NAME);
        const rules = `The target is ${server.url}, a small notes app with deliberate mistakes. Test nothing else on this computer. Accounts: alice / alice123 and bob / bob123.`;
        const fresh = {
          name: PRACTICE_NAME,
          kind: "lab",
          authorization: "It belongs to this app and runs on this computer only.",
          scope: ["127.0.0.1", "localhost"],
          check: "auto",
          confirmed: true,
        };
        const { id } =
          known?.rules === rules ? known : await app.security.saveEngagement({ ...(known ?? fresh), rules });
        practice = { url: server.url, engagementId: id, close: server.close };
        app.emit("patch", { patch: { practice: { url: practice.url, engagementId: id } } });
      }
      return { url: practice.url, engagementId: practice.engagementId };
    },
    linux: async () => app.linux.status(),
    installLinux: async () => app.linux.install(),
    prepareLinux: async ({ id, sets }) => app.linux.prepare(id, sets),
    removeLinux: async ({ id }) => app.linux.remove(id),
    linuxShell: async ({ id, cwd }) => ({ command: await app.linux.shellCommand(id, cwd) }),

    // Files
    changes: async ({ taskId, before, after, dir }) => {
      const cwd = dir ?? tasks.get(taskId).cwd;
      return { diff: await app.snapshots.diff(cwd, before, after) };
    },
    undo: async ({ taskId, runId }) => tasks.undo(taskId, runId),
    restoreFiles: async ({ taskId, checkpoint, only }) => tasks.restoreFiles(taskId, checkpoint, only),
    pickFolder: async () => {
      if (windows) {
        const [shell, args] = [
          "System32/WindowsPowerShell/v1.0/powershell.exe",
          ["-NoProfile", "-STA", "-Command"],
        ];
        const { stdout } = await run(path.join(process.env.SystemRoot, shell), [...args, CHOOSE], {
          env: cleanEnv(process.env),
          windowsHide: true,
        }).catch(() => ({ stdout: "" }));
        return { folder: stdout.trim() };
      }
      if (process.platform !== "darwin") throw new Error("Type or paste the folder's path instead.");
      const script = 'POSIX path of (choose folder with prompt "Choose the project folder")';
      const { stdout } = await run("osascript", ["-e", script], { env: cleanEnv(process.env) }).catch(() => ({
        stdout: "",
      }));
      return { folder: stdout.trim().replace(/\/$/, "") };
    },
    folderInfo: async ({ cwd }) => {
      const has = (name) => fs.existsSync(path.join(cwd, name));
      const isFile = (name) => fs.statSync(path.join(cwd, name), { throwIfNoEntry: false })?.isFile(); // reading a pipe would hang
      const read = (name) => (isFile(name) ? fs.readFileSync(path.join(cwd, name), "utf8") : "");
      const scripts = parseJson(read("package.json"))?.scripts ?? {};
      const check = scripts.test
        ? "npm test"
        : has("Cargo.toml")
          ? "cargo test"
          : has("go.mod")
            ? "go test ./..."
            : has("pyproject.toml") || has("pytest.ini") || has("tests")
              ? `${windows ? "python" : "python3"} -m pytest -q`
              : /^test:/m.test(read("Makefile"))
                ? "make test"
                : "";
      return { exists: fs.existsSync(cwd), check, instructions: ["AGENTS.md", ".codex"].filter(has) };
    },

    // Models and hosts
    saveKey: async ({ host, key }) => {
      const next = cleanKey(key);
      if (/[^\x21-\x7e]/.test(next) || (key && !next))
        throw new Error("That is not a key: it is empty or has characters that no key has. Copy it again.");
      newest.set(host, next);
      if (next) await app.hosts.tryKey(host, next); // test first, so a wrong key never replaces a working one
      if (newest.get(host) !== next)
        throw new Error("You changed this key again meanwhile, so this one was not saved.");
      next ? keys.set(host, next) : keys.delete(host);
      store.write("keys.json", Object.fromEntries(keys));
      await catalogsChanged(host);
      return app.hosts.view().find((entry) => entry.id === host);
    },
    saveHost: async ({ id, name, base, wire = "chat", key, manual }) => {
      if (!["chat", "responses", "messages"].includes(wire))
        throw new Error("Choose a supported API format.");
      const before = app.settings.customHosts.find((other) => other.id === id);
      if (id && !before) throw new Error("Unknown custom host.");
      name = String(name ?? "").trim();
      if (!name) throw new Error("Give this provider a name.");
      base = String(base ?? "")
        .trim()
        .replace(/\/+$/, "");
      if (before && base !== before.base) throw new Error("Add a separate provider for a new address.");
      const ids = [
        ...new Set(
          String(manual ?? "")
            .split(/[\n,]/)
            .map((part) => part.trim())
            .filter(Boolean),
        ),
      ];
      if (ids.length > 500 || ids.some((model) => model.length > 175 || /[\x00-\x1f]/.test(model)))
        throw new Error("Enter up to 500 model IDs, each under 176 characters.");
      const url = new URL(base);
      if (url.username || url.password || url.search || url.hash)
        throw new Error("Use a base URL without credentials, query parameters or fragments.");
      if (!["http:", "https:"].includes(url.protocol))
        throw new Error("The address must start with https:// or http://.");
      const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      if (url.protocol === "http:" && !local)
        throw new Error("Use https:// for hosts on the internet, so your key is not sent in the open.");
      const host = {
        id: id ?? `custom-${randomBytes(3).toString("hex")}`,
        name,
        base: base.replace(/\/+$/, ""),
        wire,
        ...(ids.length && { manual: ids }),
        local,
        custom: true,
      };
      const others = () => app.settings.customHosts.filter((other) => other.id !== host.id);
      saveSettings({ customHosts: [...others(), host] });
      if (before && key === undefined) {
        await catalogsChanged(host.id);
        return { id: host.id };
      }
      await api.saveKey({ host: host.id, key }).catch((error) => {
        saveSettings({ customHosts: before ? [...others(), before] : others() });
        throw error;
      });
      return { id: host.id };
    },
    removeHost: async ({ id }) => {
      saveSettings({ customHosts: app.settings.customHosts.filter((host) => host.id !== id) });
      await api.saveKey({ host: id });
    },
    refreshModels: async () => catalogsChanged(),
    balances: async () => app.hosts.readBalances(),

    // Extra tools
    saveServer: async ({ name, target }) => {
      if (!/^[a-z0-9-]{1,30}$/.test(name))
        throw new Error("Use a short name with small letters, digits and dashes.");
      if (!target?.trim()) throw new Error("Add the command or address of the tool server.");
      const server = { name, target: target.trim() };
      saveSettings({ servers: [...app.settings.servers.filter((other) => other.name !== name), server] });
      await setServer(name, toolServer(server));
    },
    removeServer: async ({ name }) => {
      saveSettings({ servers: app.settings.servers.filter((server) => server.name !== name) });
      await setServer(name, null);
    },
    serverStatus: async () => {
      const { data } = await engine.call("mcpServerStatus/list", { detail: "toolsAndAuthOnly" });
      return data.map(({ name, tools, toolsError }) => ({
        name,
        tools: Object.keys(tools ?? {}),
        error: toolsError,
      }));
    },
    testModel: async ({ slug }) => app.hosts.testModel(slug),
    saveSettings: async (patch) => saveSettings(patch),

    // ChatGPT plan
    login: async () => {
      const { authUrl } = await engine.call("account/login/start", { type: "chatgpt" });
      return { url: authUrl };
    },
    logout: async () => {
      await engine.call("account/logout");
      await refreshAccount();
    },

    // Security
    saveEngagement: async (engagement) => app.security.saveEngagement(engagement),
    removeEngagement: async ({ id }) => app.security.removeEngagement(id),
    testScope: async ({ scope, exclude }) => testScope(scope, exclude),
    setFinding: async ({ id, status, note }) => app.security.setFinding(id, { status, note }),
    evidence: async ({ id }) => {
      const all = app.security.evidence(id);
      const entries = all.slice(-300).map((entry) => ({ ...entry, output: entry.output.slice(0, 5000) }));
      return { entries, broken: app.security.checkEvidence(id), total: all.length };
    },
    coverage: async ({ id }) => app.security.coverage(id),
    /** The requests of an engagement without their contents, newest first. */
    traffic: async ({ id, query = "" }) => {
      const all = requestsTo(store, app.security.engagement(id).id);
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      const found = all.filter((entry) =>
        words.every((word) =>
          `${entry.method} ${entry.url} ${entry.status} ${entry.session ?? ""} ${entry.tool}`
            .toLowerCase()
            .includes(word),
        ),
      );
      return {
        total: all.length,
        found: found.length,
        entries: found
          .slice(-500)
          .reverse()
          .map(({ request, response, ...entry }) => entry),
      };
    },
    trafficEntry: async ({ id, n }) => {
      const found = requestsTo(store, app.security.engagement(id).id).find((entry) => entry.n === n);
      if (!found) throw new Error("That request is not in the log any more.");
      return found;
    },
    checklists: async ({ id }) => ({
      lists: CHECKLISTS,
      marks: checklistOf(store, { engagementId: app.security.engagement(id).id }),
    }),
    guides: async () => ({
      guides: GUIDES.map(([title, guides]) => ({
        title,
        guides: guides.map(({ id, name, about, also }) => ({ id, name, about, also })),
      })),
    }),
    surface: async ({ id }) => ({ hosts: surface(store, app.security.engagement(id).id) }),
    replay: async ({ id }) => app.security.replay(app.security.finding(id), { byHand: true }),
    startBuild: async ({ taskId, runId }) => app.modes.startBuild(taskId, runId),
    startHunt: async ({ taskId, runId, areas }) => app.modes.startHunt(taskId, runId, areas),
    report: async ({ id, format }) =>
      format === "sarif"
        ? { text: JSON.stringify(app.security.sarif(id), null, 2) }
        : { text: app.security.report(id) },

    // Findings you write down yourself, without an engagement or a model
    localFindings: async () => reports.list(),
    saveLocalFinding: async (finding) => {
      const saved = reports.save(finding);
      reportsChanged();
      return saved;
    },
    removeLocalFinding: async ({ id }) => {
      reports.remove(id);
      reportsChanged();
      return { removed: true };
    },
    localReport: async ({ project, format }) => ({ text: reports.export(project, format) }),

    // What models noted down about a folder, for later tasks in it
    notes: async ({ taskId }) => ({ notes: store.lines(notebook(tasks.get(taskId))) }),
    removeNote: async ({ taskId, at }) => removeNote(store, tasks.get(taskId), at),

    // Activity log and training examples
    activity: async (which) => app.activity.list(which),
    activityText: async ({ month }) => ({ text: app.activity.text(month) }),
    training: async () => app.training.view(),
    trainingText: async (how) => ({ text: app.training.text(how) }),
    clearTraining: async () => app.training.clear(),

    // Spending and results
    insights: async () => ({
      ledger: store.lines("ledger.jsonl"),
      swaps: store.lines("swaps.jsonl"),
      ratings: store.lines("ratings.jsonl"),
    }),
    rate: async ({ taskId, model, good }) =>
      store.append("ratings.jsonl", { at: Date.now(), taskId, model, good }),
  };

  async function setServer(name, value) {
    await engine.call("config/batchWrite", {
      edits: [{ keyPath: `mcp_servers.${name}`, value, mergeStrategy: "replace" }],
      reloadUserConfig: true,
    });
    await engine.call("config/mcpServer/reload");
  }

  /** Tests that the network lock works before any model runs. */
  async function testScope(scope, exclude) {
    const domains = parseScope(scope, exclude);
    const name = `selftest_${randomBytes(6).toString("hex")}`;
    const value = {
      // The Windows sandbox has to read the disk, apart from the folders it is kept out of.
      filesystem: windows
        ? { ":root": "read", [store.dir]: "deny" }
        : { ":minimal": "read", "~/.ssh": "deny" },
      network: {
        enabled: true,
        mode: "full",
        ...proxyPlace(engine.home),
        allow_local_binding: false,
        allow_upstream_proxy: false,
        domains,
      },
    };
    await engine.call("config/batchWrite", {
      edits: [{ keyPath: `permissions.${name}`, value, mergeStrategy: "replace" }],
      reloadUserConfig: true,
    });
    const program = windows ? path.join(process.env.SystemRoot, "System32", "curl.exe") : "/usr/bin/curl";
    const nowhere = windows ? "NUL" : "/dev/null";
    const curl = (args) =>
      engine.call("command/exec", {
        command: [program, "-sS", "-m", "6", ...args],
        ...(windows && { cwd: process.env.SystemRoot }), // the engine's own folder is closed to it
        permissionProfile: name,
        timeoutMs: 10_000,
      });
    const outside = "scope-check.invalid";
    const around = (url) => curl(["--noproxy", "*", "-o", nowhere, url]);
    const [proxied, ...direct] = await Promise.all([
      curl(["-D", "-", "-o", nowhere, `http://${outside}/`]),
      around(`${windows ? "http" : "https"}://1.1.1.1/`), // https never works in the Windows sandbox, so it proves nothing
      ...(windows ? [around(`http://127.0.0.1:${port}/`)] : []), // this app, which certainly answers
    ]);
    const locked =
      /blocked-by-allowlist/.test(proxied.stdout) &&
      direct.every(({ exitCode }) => exitCode !== 0) &&
      !inScope(domains, outside);
    return { locked, hosts: Object.values(domains).filter((rule) => rule === "allow").length };
  }

  // ---------------------------------------------------------------- start

  const web = createWeb({ port, uiKey, code, gatewayKey, api, gateway });
  app.emit = web.emit;
  await new Promise((resolve, reject) => {
    web.server.once("error", reject);
    web.server.listen(port, "127.0.0.1", resolve);
  });
  try {
    await app.engineUp();
    await refreshAccount();
  } catch (error) {
    app.closing = true;
    engine.stop();
    web.server.closeAllConnections();
    web.server.close();
    throw error;
  }
  const listed = fs.statSync(store.path("models.json"), { throwIfNoEntry: false });
  const fresh = listed && Date.now() - listed.mtimeMs < CATALOG_AGE;
  const ready = Promise.all([
    fresh ? app.hosts.probeLocal().then(listModels) : catalogsChanged(),
    tasks.closeCutOff(),
  ]);
  app.modes.cleanCopies();
  app.snapshots.tidy().catch(() => {}); // only saves space
  ready.catch((error) => app.emit("toast", { tone: "bad", text: error.message }));

  return {
    app,
    api,
    url: `http://127.0.0.1:${port}/#${uiKey}`,
    urlOnce: `http://127.0.0.1:${port}/#${code}`,
    ready,
    close() {
      app.closing = true;
      practice?.close();
      if (samples) fs.rmSync(samples, { recursive: true, force: true });
      tasks.close();
      engine.stop();
      app.browsers.stop();
      app.computer.close();
      app.linux.close();
      app.languages.close();
      web.server.closeAllConnections();
      web.server.close();
    },
  };
}
