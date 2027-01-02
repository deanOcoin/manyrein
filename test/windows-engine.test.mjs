import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Engine, cleanEnv } from "../server/engine.mjs";
import { installedEngine } from "../server/engine-binary.mjs";
import { modelShell, shellCommand, writeConfig, writeModelList } from "../server/engine-home.mjs";
import { gitForWindows } from "../server/git.mjs";
import { buildPolicy, checkpointsOf } from "../server/policy.mjs";
import { walledSnapshots } from "../server/snapshots.mjs";
import { Store } from "../server/store.mjs";
import { Tasks } from "../server/tasks.mjs";
import { bashEnv, curlEnv, makeCurl } from "../server/windows-curl.mjs";
import {
  guarded,
  introduce,
  commandEnv,
  moduleEnv,
  spellOut,
  spellOutTemp,
  proxyPlace,
  sandboxReady,
  setupSandbox,
} from "../server/windows.mjs";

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
  const config = fs.readFileSync(path.join(home, "config.toml"), "utf8");
  assert.match(config, /\[windows\]\s+(?:#.*\s+)*sandbox = "elevated"/);
  assert.match(config, /\[features\]\s+prefer_mxc = false/);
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

test("the sandbox of an earlier version is updated once, and never again", onlyWindows, async (t) => {
  const home = scratch(t);
  const file = path.join(home, ".sandbox", "setup_marker.json");
  fs.mkdirSync(path.dirname(file));
  const mark = (ports) => fs.writeFileSync(file, JSON.stringify({ version: 5, proxy_ports: ports }));
  const name = "CODEX_WINDOWS_SANDBOX_PROXY_PORTS";
  const engine = new EventEmitter();
  engine.home = home;
  const ran = [];
  engine.call = async (method, params, options) => {
    if (method === "windowsSandbox/readiness") return { status: "ready" };
    assert.equal(method, "command/exec", "nothing is set up from the beginning again");
    assert.equal(options.isSetup, true);
    ran.push(params);
    mark(params.env[name].split(",").map(Number)); // the engine notes what Windows now lets through
    return { exitCode: 0, stdout: "", stderr: "" };
  };
  assert.equal(await sandboxReady(engine), true, "without a note of the ports, the engine's answer counts");
  mark([]);
  assert.equal(await sandboxReady(engine), false);
  await Promise.all([setupSandbox(engine), setupSandbox(engine)]);
  assert.equal(await sandboxReady(engine), true);
  await setupSandbox(engine);
  assert.equal(ran.length, 1);
  // From now on every command asks for what is there, whatever ports that are.
  assert.equal(commandEnv(home)[name], "3128,8081");
  mark([3129, 8082]);
  assert.equal(commandEnv(home)[name], "3129,8082");
  const engagement = { scope: ["example.com"], exclude: [] };
  const { config } = buildPolicy({
    cwd: home,
    suffix: "s",
    dataDir: home,
    engagement,
    proxy: proxyPlace(home),
  });
  for (const [id, { network }] of Object.entries(config.permissions))
    assert.deepEqual(
      [network.proxy_url, network.socks_url],
      network.enabled ? ["http://127.0.0.1:3129", "http://127.0.0.1:8082"] : [undefined, undefined],
      id,
    );
  writeConfig({ home, port: 4178, gatewayKey: "trial", servers: [] });
  assert.match(fs.readFileSync(path.join(home, "config.toml"), "utf8"), new RegExp(`${name} = "3129,8082"`));
});

test("a command of the app ends with everything it started", onlyWindows, async (t) => {
  const dir = scratch(t);
  // Node starts a shell, and the shell another Node that nobody waits for.
  const beat = (file) => [
    ...shellCommand(
      `node -e 'let n = 0; setInterval(() => n++ < 100 ? fs.appendFileSync("${file}", "x") : process.exit(), 100)' & sleep 10`,
    ),
  ];
  const run = async (command, limit, whileItRuns) => {
    const guard = await guarded(command, limit);
    const child = spawn(guard.command[0], guard.command.slice(1), { cwd: dir, windowsHide: true });
    let said = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (text) => (said += text));
    const closed = once(child, "close");
    await whileItRuns?.(guard);
    const [code] = await closed;
    guard.stop();
    return { code, said };
  };
  const size = (file) => fs.statSync(path.join(dir, file), { throwIfNoEntry: false })?.size ?? 0;
  const isQuiet = async (file) => {
    const before = size(file);
    await new Promise((resolve) => setTimeout(resolve, 500));
    return before > 0 && size(file) === before;
  };
  const started = async (file) => {
    for (let i = 0; i < 400 && !size(file); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  };
  const same = await run(shellCommand(`printf '%s|' "a  b" 'c"d' '*'; echo no >&2; exit 7`), 20_000);
  assert.deepEqual(same, { code: 7, said: `a  b|c"d|*|no\n` });
  const stopped = await run(beat("stop"), 20_000, (guard) => started("stop").then(guard.stop));
  assert.equal(stopped.code, 143);
  assert.ok(await isQuiet("stop"));
  assert.equal((await run(beat("late"), 2500)).code, 124);
  assert.ok(await isQuiet("late"));
  assert.equal((await run([path.join(dir, "none.exe")], 5000)).code, 127);
});

test("the app notes new folders for the engine, and never changes what is there", onlyWindows, (t) => {
  const home = scratch(t);
  const file = path.join(home, "cap_sid");
  const project = path.join(home, "Größe Ä", "Project");
  fs.mkdirSync(project, { recursive: true });
  const read = () => JSON.parse(fs.readFileSync(file, "utf8"));
  introduce(home, project, [path.join(home, "new", "Store.git")]);
  const first = read();
  const names = Object.keys(first.writable_root_by_path);
  assert.match(first.workspace, /^S-1-5-21(?:-\d+){4}$/);
  assert.ok(Object.keys(first.workspace_by_cwd)[0].endsWith("/größe Ä/project"), "as the engine spells it");
  assert.ok(
    names.some((name) => name.endsWith("/new/store.git")),
    "also before it is made",
  );
  assert.equal(names.length, 3, "the project, the temporary folder and the store");
  fs.mkdirSync(path.join(home, "other"));
  introduce(home, path.join(home, "other"));
  const second = read();
  for (const [name, id] of Object.entries(first.writable_root_by_path))
    assert.equal(second.writable_root_by_path[name], id);
  assert.equal(second.workspace, first.workspace);
  const { mtimeMs } = fs.statSync(file);
  introduce(home, project.replace("Project", "PROJECT"));
  assert.equal(fs.statSync(file).mtimeMs, mtimeMs, "nothing is written again");
  fs.writeFileSync(file, "{");
  introduce(home, project);
  assert.equal(fs.readFileSync(file, "utf8"), "{", "what cannot be read is left to the engine");
  assert.deepEqual(
    fs.readdirSync(home).filter((name) => name.startsWith("cap_sid")),
    ["cap_sid"],
  );
});

test("the short form of a long folder name is spelled out", onlyWindows, (t) => {
  const long = path.join(fs.realpathSync.native(scratch(t)), "A folder with a long name");
  fs.mkdirSync(long);
  const shell = path.join(process.env.SystemRoot, "System32", "cmd.exe");
  const ask = ["/d", "/s", "/c", `"for %I in ("${long}") do @echo %~sI"`];
  const short = execFileSync(shell, ask, { encoding: "utf8", windowsVerbatimArguments: true }).trim();
  if (!/~\d/.test(short)) return t.skip("this drive has no short names");
  assert.equal(spellOut(short), long);
  assert.equal(spellOut(`${short}~1`), `${short}~1`, "one that does not exist stays as it is");
  const { TEMP, TMP } = process.env;
  t.after(() => Object.assign(process.env, { TEMP, TMP }));
  Object.assign(process.env, { TEMP: short, TMP: short });
  spellOutTemp();
  assert.deepEqual([os.tmpdir(), process.env.TMP], [long, long]);
});

test("PowerShell looks through its own modules first, and never those of PowerShell 7", onlyWindows, () => {
  const own = path.join(process.env.SystemRoot, "System32\\WindowsPowerShell\\v1.0\\Modules");
  const others = ["C:\\Program Files\\WindowsPowerShell\\Modules", "D:\\Many modules"];
  const newer = [
    "C:\\Users\\me\\Documents\\PowerShell\\Modules",
    "c:\\program files\\powershell\\7\\Modules",
  ];
  const env = { psmodulepath: [...newer, ...others, own.toUpperCase(), "here", ""].join(";"), OTHER: "1" };
  const found = moduleEnv(env).PSModulePath.split(";");
  assert.deepEqual(found.slice(0, 3), [own, ...others]);
  assert.ok(!found.some((dir) => newer.includes(dir) || !path.isAbsolute(dir)));
  const { PSModulePath, ...rest } = cleanEnv(env);
  assert.deepEqual([PSModulePath.split(";"), rest], [found, { OTHER: "1" }], "the old one is gone");
  assert.ok(commandEnv(os.tmpdir()).PSModulePath.startsWith(own), "the commands of a model get it too");
  // Signatures are checked by a module that exists in both versions.
  const file = path.join(process.env.SystemRoot, "System32\\whoami.exe");
  const check = ["-NoProfile", "-Command", `(Get-AuthenticodeSignature '${file}').Status`];
  const shell = path.join(path.dirname(own), "powershell.exe");
  const said = execFileSync(shell, check, { env: cleanEnv({ ...process.env, ...env }), encoding: "utf8" });
  assert.equal(said.trim(), "Valid");
});

test(
  "the sandbox gets a curl that encrypts by itself, and a new one with a new Git",
  onlyWindows,
  async (t) => {
    const data = path.join(scratch(t), "it's ü data");
    const old = path.join(`${data}-programs`, "curl-of-an-older-git");
    fs.mkdirSync(old, { recursive: true });
    await Promise.all([makeCurl(data), makeCurl(data)]);
    const [dir] = Object.values(curlEnv(data))[0].split(";");
    assert.deepEqual(fs.readdirSync(path.dirname(old)), [path.basename(dir)]);
    const ask = (program, args, env) =>
      execFileSync(program, args, { env: { ...process.env, ...env }, encoding: "utf8", windowsHide: true });
    assert.match(ask(path.join(dir, "curl.exe"), ["-V"]), /OpenSSL/);
    const [bash, ...args] = shellCommand("command -v curl; curl -V");
    assert.match(ask(bash, args, bashEnv(data)), /it's ü data-programs\/curl-\w+\/curl\n.*OpenSSL/);
    const { ino } = fs.statSync(dir);
    await makeCurl(data);
    assert.equal(fs.statSync(dir).ino, ino, "it stays");
  },
);

test(
  "an unconfigured engine cannot run a command on Windows",
  { skip: !windows || !fs.existsSync(bin) },
  (t) => checkBeforeSetup(t, new Engine()),
);

test(
  "https works in the sandbox, and the scope holds, from PowerShell and from Git Bash",
  { skip: !windows || !dataDir },
  async (t) => {
    const root = scratch(t, path.dirname(dataDir));
    const [cwd, data] = ["project", "data"].map((name) => path.join(root, name));
    fs.mkdirSync(cwd);
    const openssl = path.resolve(gitForWindows().bash, "../../usr/bin/openssl.exe");
    const [key, cert] = ["key.pem", "cert.pem"].map((name) => path.join(root, name));
    const own = ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=test"];
    execFileSync(openssl, [...own, "-keyout", key, "-out", cert], { stdio: "ignore", windowsHide: true });
    const secure = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
    const server = https.createServer(secure, (_req, res) => res.end("hello")).listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const home = path.join(dataDir, "engine");
    const before = fs.readFileSync(path.join(home, "config.toml"));
    const engine = new Engine();
    try {
      await makeCurl(data);
      await engine.start({ bin, home, env: curlEnv(data) });
      const engagement = { scope: ["127.0.0.1"], exclude: [] };
      const policy = { cwd, dataDir: data, suffix: "https", engagement, proxy: proxyPlace(home) };
      const { config, name } = buildPolicy(policy);
      const edits = Object.entries(config.permissions).map(([id, value]) => ({
        keyPath: `permissions.${id}`,
        value,
        mergeStrategy: "replace",
      }));
      await engine.call("config/batchWrite", { edits, reloadUserConfig: true });
      introduce(home, cwd);
      const run = async (line) => {
        const guard = await guarded(line, 30_000);
        const command = { command: guard.command, cwd, env: bashEnv(data), permissionProfile: name("scope") };
        const answer = await engine.call("command/exec", { ...command, timeoutMs: guard.patience });
        guard.stop();
        return answer.stdout + answer.stderr;
      };
      const here = `https://127.0.0.1:${server.address().port}/`;
      for (const [shell, curl] of [
        [modelShell, "curl.exe"],
        [shellCommand, "curl"],
      ]) {
        assert.equal(await run(shell(`${curl} -skS -m 9 ${here}`)), "hello");
        assert.match(await run(shell(`${curl} -skS -m 9 https://192.0.2.1/`)), /403/);
        assert.match(await run(shell(`${curl} --noproxy '*' -skS -m 4 ${here}`)), /curl: \((?:7|28)\)/);
      }
    } finally {
      await stop(engine);
      fs.writeFileSync(path.join(home, "config.toml"), before);
    }
  },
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
