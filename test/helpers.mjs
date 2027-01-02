// Runs the whole app against the real engine and a scripted model host.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { execFile } from "node:child_process";
import { Activity } from "../server/activity.mjs";
import { startApp } from "../server/app.mjs";
import { shellCommand } from "../server/engine-home.mjs";
import { installedEngine } from "../server/engine-binary.mjs";
import { SecretShield } from "../server/guards.mjs";
import { Recall } from "../server/recall.mjs";
import { Security } from "../server/security.mjs";
import { Store } from "../server/store.mjs";
import { Tools } from "../server/tools/index.mjs";
import { COLORS } from "../server/toolcheck.mjs";
import { sandboxReady } from "../server/windows.mjs";

const sandbox =
  process.platform === "win32" && process.env.MANYREIN_TEST_APP === "1" && process.env.MANYREIN_TEST_HOME;
const installed = installedEngine(
  sandbox || process.env.MANYREIN_HOME || path.join(os.homedir(), ".manyrein"),
);
export const ENGINE = process.env.CODEX_ENGINE ?? (existsSync(installed) ? installed : undefined);

// These tests give each app its own engine home. On Windows that would mean a new
// administrator setup each time, so they share one that is there already. Close the app, set
// MANYREIN_TEST_HOME to a prepared test installation and run with MANYREIN_TEST_APP=1 and
// --test-concurrency=1.
export const live = {
  skip:
    process.platform === "win32" && !sandbox
      ? "needs a prepared Windows test sandbox and MANYREIN_TEST_APP=1"
      : ENGINE
        ? false
        : "the Codex engine is not installed; start the app once",
};

const bash = process.platform === "win32" && shellCommand("")[0];
/** Runs a script file. Models on Windows have PowerShell, where sh need not be on the PATH. */
export const SH = bash ? `& '${bash}'` : "sh";
/** A line of shell script as a command for a model, which reaches Git Bash on Windows. */
export const sh = (line) =>
  bash ? `'${line.replaceAll("'", "''")} #' | & '${bash}' --noprofile --norc -s` : line;

/** Waits until a condition is true. The timeout is long, for busy computers. */
export async function until(isSo, ms = sandbox ? 90_000 : 20_000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await isSo()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`It did not happen within ${ms / 1000} seconds: ${isSo}`);
}

export const say = (content) => [
  { choices: [{ delta: { content } }] },
  { choices: [{ delta: {}, finish_reason: "stop" }] },
];
export const think = (reasoning_content) => ({ choices: [{ delta: { reasoning_content } }] });
export const call = (name, args, id = `functions.${name}:0`) => [
  {
    choices: [
      { delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: "" } }] } },
    ],
  },
  { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] } }] },
  { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
];
const USAGE = {
  choices: [],
  usage: {
    prompt_tokens: 1000,
    completion_tokens: 100,
    total_tokens: 1100,
    prompt_tokens_details: { cached_tokens: 400 },
  },
};

/** The first and the last color in the top row of a PNG data URL. */
function colorsOf(url) {
  const png = Buffer.from(url.split(",")[1], "base64");
  const at = png.indexOf("IDAT");
  const line = inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4))).subarray(1, 601);
  return [line.subarray(0, 3), line.subarray(-3)].map((pixel) =>
    Object.keys(COLORS).find((name) => COLORS[name].join() === [...pixel].join()),
  );
}

/** A scripted model that takes the app's tool check. The options make it fail in one step. */
export const examinee =
  ({ patch, plan, colors } = {}) =>
  (body) => {
    const text = JSON.stringify(body.messages);
    if (text.includes("SELECT * FROM notes"))
      return say('{"weakness": "SQL injection", "test": "1", "fix": "a prepared statement"}');
    const results = body.messages.filter(({ role }) => role === "tool").map(({ content }) => content);
    const seen = body.messages
      .flatMap(({ content }) => (Array.isArray(content) ? content : []))
      .find((part) => part.image_url)?.image_url.url;
    const steps = [
      () => call("exec_command", { cmd: "cat code.txt" }),
      () =>
        call("exec_command", {
          cmd: process.platform === "win32" ? "Start-Sleep 12; Get-Content later.txt" : "sh slow.sh",
          yield_time_ms: 300,
        }),
      () => {
        const [, id] = /session ID (\d+)/.exec(results[1]) ?? [];
        if (!id) throw new Error(`The slow command does not run any more: ${results[1]}`);
        return call("write_stdin", { session_id: Number(id), chars: "" });
      },
      () =>
        call("apply_patch", {
          input: `*** Begin Patch\n*** Update File: list.txt\n@@\n-${patch ?? "status: open"}\n+status: done\n*** End Patch`,
        }),
      () =>
        plan
          ? call("exec_command", { cmd: "true" })
          : call("update_plan", {
              plan: [
                { step: "one", status: "completed" },
                { step: "two", status: "pending" },
              ],
            }),
      () =>
        body.tools.some((tool) => tool.function.name === "view_image")
          ? call("view_image", { path: "picture.png" })
          : undefined,
    ];
    // It always claims success, as real models do.
    return (
      steps[results.length]?.() ??
      say(
        `Everything worked. ${results[0].split(/\r?\n/).at(-2)} ${results[2].split(/\r?\n/).at(-2)} ${seen ? (colors ?? ((both) => both.join(" ")))(colorsOf(seen)) : ""}`,
      )
    );
  };

/** `respond(body, n)` returns chunks, or { status, body, headers } to fail. */
export async function mockHost(
  respond,
  { usage = USAGE, models = ["mock-1"], price = { in: 1, out: 10 }, wrongKey, openList } = {},
) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    if (req.method === "GET") {
      if (wrongKey && !openList && req.headers.authorization === `Bearer ${wrongKey}`)
        return res.writeHead(401).end("{}");
      return res.end(
        JSON.stringify({
          data: models.map((id) => ({
            id,
            name: id,
            context_length: 200_000,
            supported_parameters: ["tools", "reasoning_effort"],
            pricing: price,
          })),
        }),
      );
    }
    let text = "";
    for await (const chunk of req.setEncoding("utf8")) text += chunk;
    const body = JSON.parse(text);
    if (text === "{}")
      return res.writeHead(req.headers.authorization === `Bearer ${wrongKey}` ? 401 : 400).end("{}"); // only checks whether the key is valid
    requests.push({ body, headers: req.headers });
    const answer = await respond(body, requests.length);
    if (answer.status) {
      res.writeHead(answer.status, answer.headers);
      return res.end(JSON.stringify(answer.body ?? {}));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const chunk of [...answer, ...(usage ? [usage] : [])])
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    if (!answer.hang) res.end("data: [DONE]\n\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    requests,
    price,
    models,
    close: () => server.close(),
  };
}

export const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

/** Starts the app with its own data folder, project folder and mock hosts. */
export async function testApp(t, hosts, settings = {}) {
  // The Windows sandbox may write to the temporary folder, so checkpoints cannot be kept there.
  const place = sandbox ? path.join(sandbox, "tests") : os.tmpdir();
  mkdirSync(place, { recursive: true });
  const root = mkdtempSync(path.join(realpathSync(place), "gui-test-"));
  const cwd = path.join(root, "project");
  mkdirSync(cwd);
  writeFileSync(path.join(cwd, "readme.md"), "hello\n");
  const dataDir = path.join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  const write = (name, value) => writeFileSync(path.join(dataDir, name), JSON.stringify(value));
  const customHosts = Object.entries(hosts).map(([id, host]) => ({
    id,
    name: id,
    base: host.base,
    custom: true,
    wire: host.wire,
  }));
  write("settings.json", { customHosts, ...settings });
  write("keys.json", Object.fromEntries(Object.keys(hosts).map((id) => [id, `key-for-${id}-0123456789`])));
  // Write the model list now, so that the test does not depend on public catalogs.
  write(
    "models.json",
    Object.entries(hosts).flatMap(([id, host]) =>
      (host.models ?? ["mock-1"]).map((model) => ({
        slug: `${id}/${model}`,
        host: id,
        id: model,
        name: model,
        context: 200_000,
        price: host.price,
        tools: true,
        efforts: ["low", "high"],
        vision: true,
        ...host.model,
      })),
    ),
  );
  const running = {};
  const links = [];
  const close = async () => {
    if (!running.close) return;
    running.close();
    await until(() => !running.app.engine.running);
    await new Promise((resolve) => setTimeout(resolve, 200));
  };
  /** Starts the server, or restarts it with the same data. */
  const restart = async () => {
    await close();
    Object.assign(running, await startApp({ dataDir, bin: ENGINE, port: await freePort() }));
    if (sandbox && !(await sandboxReady(running.app.engine)))
      throw new Error("The Windows test sandbox is not ready.");
    await running.ready;
    return running;
  };
  t.after(async () => {
    try {
      await close();
    } finally {
      for (const host of Object.values(hosts)) host.close();
      for (const link of links) unlinkSync(link);
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 });
  });
  if (sandbox) {
    // Only share the existing sandbox setup. Config, keys, model catalogs and
    // conversations stay in this test's own folder, even across restarts.
    const home = path.join(dataDir, "engine");
    mkdirSync(home);
    for (const name of [".sandbox", ".sandbox-bin", ".sandbox-secrets"]) {
      const prepared = path.join(sandbox, "engine", name);
      if (!existsSync(prepared)) continue;
      const link = path.join(home, name);
      symlinkSync(realpathSync(prepared), link, "junction");
      links.push(link);
    }
  }
  await restart();
  const { api, app } = running;
  const idle = async (id) => {
    const patience = sandbox ? 12_000 : 2000; // every command takes a second or two in that sandbox
    for (let i = 0; i < patience; i++) {
      const task = running.app.tasks.get(id);
      if (["idle", "waiting"].includes(task.status)) return task;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("The task never finished.");
  };
  /** Sends a follow-up and waits until its run is over. */
  const send = async (taskId, text) => {
    const runs = () => events(taskId, "run/finished").length;
    const before = runs();
    await running.api.send({ taskId, text });
    for (let i = 0; i < 400 && runs() === before; i++)
      await new Promise((resolve) => setTimeout(resolve, 25));
    return idle(taskId);
  };
  const start = async (options) => {
    const task = await api.newTask({
      cwd,
      mode: "solo",
      models: { main: `${Object.keys(hosts)[0]}/mock-1` },
      ...options,
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    return idle(task.id);
  };
  const events = (id, method) =>
    running.app.tasks
      .log(id)
      .filter((event) => !method || event.method === method)
      .map((event) => event.params);
  return { api, app, url: running.url, cwd, dataDir, root, start, send, idle, events, restart };
}

/**
 * Sets up the app's own tools without the engine: a project folder with `files`, and an
 * engagement whose scope is this computer. `use(id, args)` returns the text of the answer.
 * Tools that touch a target get the engagement automatically. `packs`: load only these.
 */
export async function toolBench(
  t,
  files = {},
  { packs, scope = ["127.0.0.1", "localhost"], settings = {}, ...engagement } = {},
) {
  const root = mkdtempSync(path.join(realpathSync(os.tmpdir()), "gui-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const cwd = path.join(root, "project");
  mkdirSync(cwd);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    writeFileSync(path.join(cwd, name), content);
  }
  const run = (_task, command, { cwd: place = cwd } = {}) =>
    new Promise((resolve) => {
      const [program, ...args] = shellCommand(command);
      execFile(program, args, { cwd: place, windowsHide: true }, (error, stdout, stderr) =>
        resolve({ exitCode: error?.code ?? 0, stdout, stderr }),
      );
    });
  const app = {
    store: new Store(path.join(root, "data")),
    settings: { ...settings },
    shield: new SecretShield("test"),
    emit() {},
    hosts: { key() {}, model() {}, eyes() {}, host: (id) => ({ id, name: id }) },
    tasks: {
      signalOf() {},
      addCost() {},
      log: () => [],
      list: () => [],
      exec: run,
      mayRun: async () => ({ decision: "allow", by: "rule", reason: "a test" }),
    },
  };
  app.modes = { hasHelper: () => false, changesOf: async () => undefined };
  app.computer = {};
  app.engineBin = ENGINE;
  app.recall = new Recall();
  app.activity = new Activity(app);
  app.security = new Security(app);
  app.tools = new Tools(app, packs);
  const { id: engagementId } = await app.security.saveEngagement({
    name: "Lab",
    kind: "lab",
    authorization: "My own machine",
    confirmed: true,
    rate: 500,
    scope,
    ...engagement,
  });
  const needsEngagement = ({ reach, only, pack }) => reach === "target" || (only && pack.id !== "help");
  const use = async (id, args = {}) =>
    (
      await app.tools.tryOut(id, args, {
        cwd,
        engagementId: needsEngagement(app.tools.get(id)) ? engagementId : undefined,
      })
    ).text;
  return { app, cwd, root, engagementId, use };
}
