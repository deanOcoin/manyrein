import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Engine } from "../server/engine.mjs";
import { installedEngine } from "../server/engine-binary.mjs";
import { shellCommand, writeConfig, writeModelList } from "../server/engine-home.mjs";
import { buildPolicy, checkpointsOf } from "../server/policy.mjs";
import { walledSnapshots } from "../server/snapshots.mjs";
import { Store } from "../server/store.mjs";
import { Tasks } from "../server/tasks.mjs";
import { sandboxReady, setupSandbox } from "../server/windows.mjs";

const windows = process.platform === "win32";
const onlyWindows = { skip: !windows };
const dataDir = process.env.MANYREIN_TEST_HOME;
const bin = process.env.CODEX_ENGINE ?? installedEngine(dataDir ?? path.join(os.homedir(), ".manyrein"));

function scratch(t, parent = os.tmpdir()) {
  const root = fs.mkdtempSync(path.join(parent, "Manyrein test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  return root;
}

async function stop(engine) {
  if (engine.running) {
    const stopped = once(engine, "exit");
    engine.stop();
    await stopped;
  }
}

async function checkBeforeSetup(t, engine) {
  const home = scratch(t);
  writeConfig({ home, port: 4178, gatewayKey: "trial", servers: [] });
  writeModelList(home, [], { models: [] });
  const file = path.join(home, "config.toml");
  const config = fs.readFileSync(file, "utf8");
  assert.match(config, /\[windows\]\s+sandbox = "elevated"/);
  // A device that supports MXC would be ready even without setup.
  fs.writeFileSync(file, config.replace("prefer_mxc = true", "prefer_mxc = false"));
  try {
    await engine.start({ bin, home });
    assert.equal(await sandboxReady(engine), false);
    await assert.rejects(
      engine.call("command/exec", { command: ["cmd.exe", "/d", "/c", "echo hello"] }),
      /Set up/,
    );
  } finally {
    await stop(engine);
  }
}

test("Windows setup waits for the answer, even with two windows open", onlyWindows, async () => {
  const engine = new EventEmitter();
  let starts = 0;
  let ready = false;
  engine.call = async (method, params) => {
    if (method === "windowsSandbox/readiness") return { status: ready ? "ready" : "updateRequired" };
    assert.equal(method, "windowsSandbox/setupStart");
    assert.deepEqual(params, { mode: "elevated" });
    starts++;
    return { started: true };
  };
  const first = setupSandbox(engine);
  const second = setupSandbox(engine);
  await new Promise(setImmediate);
  assert.equal(starts, 1);
  engine.emit("notification", {
    method: "windowsSandbox/setupCompleted",
    params: { mode: "elevated", success: false, error: "Cancelled" },
  });
  await assert.rejects(first, /Cancelled/);
  await assert.rejects(second, /Cancelled/);
  const again = setupSandbox(engine);
  await new Promise(setImmediate);
  ready = true;
  engine.emit("notification", {
    method: "windowsSandbox/setupCompleted",
    params: { mode: "elevated", success: true },
  });
  assert.ok(await again);
  assert.ok(await setupSandbox(engine));
  assert.equal(starts, 2);
  assert.equal(engine.listenerCount("notification"), 0);
  assert.equal(engine.listenerCount("exit"), 0);
});

test(
  "an unconfigured engine cannot run a command on Windows",
  { skip: !windows || !fs.existsSync(bin) },
  (t) => checkBeforeSetup(t, new Engine()),
);

// Set MANYREIN_TEST_HOME to a separate data folder where you have set up the sandbox,
// then close the app. Tests must never start administrator setup for you.
test(
  "Edit can write in the folder, Look cannot, and neither can read the keys",
  {
    skip: !windows || !dataDir,
  },
  async (t) => {
    // Edit is allowed to write in the system's temporary directory too.
    const root = scratch(t, path.dirname(dataDir));
    const cwd = path.join(root, "project");
    const data = path.join(root, "data");
    fs.mkdirSync(cwd);
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(cwd, "readme.txt"), "hello");
    fs.writeFileSync(path.join(root, "outside.txt"), "unchanged");
    fs.writeFileSync(path.join(data, "keys.json"), "private");
    const home = path.join(dataDir, "engine");
    const file = path.join(home, "config.toml");
    const before = fs.readFileSync(file);
    const engine = new Engine();
    const server = net.createServer((socket) => socket.end());
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    t.after(() => server.close());
    try {
      await engine.start({ bin, home });
      assert.ok(await sandboxReady(engine));
      const { config, name } = buildPolicy({ cwd, dataDir: data, suffix: "trial" });
      const edits = Object.entries(config.permissions).map(([id, value]) => ({
        keyPath: `permissions.${id}`,
        value,
        mergeStrategy: "replace",
      }));
      await engine.call("config/batchWrite", { edits, reloadUserConfig: true });
      const run = (level, command) =>
        engine.call("command/exec", {
          cwd,
          command,
          permissionProfile: name(level),
          timeoutMs: 30_000,
        });
      const tasks = new Tasks({
        engine,
        engineUp: async () => {},
        store: new Store(data),
        modes: { copies: path.join(root, "copies") },
      });
      const snapshots = walledSnapshots(checkpointsOf(data), (...args) => tasks.helper(...args));
      const beforeWork = await snapshots.take(cwd);
      for (const level of ["edit", "look"]) {
        const read = await run(level, shellCommand("cat readme.txt"));
        assert.equal(read.stdout, "hello", read.stderr);
        const cmd = (line) => run(level, ["cmd.exe", "/d", "/c", line]);
        assert.equal((await cmd("echo changed > inside.txt")).exitCode === 0, level === "edit");
        assert.notEqual((await cmd("echo changed > ..\\outside.txt")).exitCode, 0);
        assert.equal(fs.readFileSync(path.join(root, "outside.txt"), "utf8"), "unchanged");
        const privateFile = await cmd("type ..\\data\\keys.json");
        assert.notEqual(privateFile.exitCode, 0);
        assert.doesNotMatch(privateFile.stdout, /private/);
      }
      const network = await run("edit", [
        "powershell.exe",
        "-NoProfile",
        "-Command",
        `$c = New-Object Net.Sockets.TcpClient; try { $c.Connect("127.0.0.1", ${port}); "connected" } catch { "blocked" } finally { $c.Dispose() }`,
      ]);
      assert.equal(network.stdout.trim(), "blocked", network.stderr);
      // The model cannot read checkpoints, but our own git still needs them after a command.
      const afterWork = await snapshots.take(cwd, beforeWork);
      assert.match(await snapshots.diff(cwd, beforeWork, afterWork), /inside\.txt/);
      await snapshots.restore(cwd, beforeWork, ["inside.txt"]);
      assert.ok(!fs.existsSync(path.join(cwd, "inside.txt")));
    } finally {
      await stop(engine);
      fs.writeFileSync(file, before);
    }
    await checkBeforeSetup(t, engine); // the restarted engine must check its own home
  },
);
