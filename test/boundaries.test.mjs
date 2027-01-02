// Security limits of the app's own tools. Each test is an attack that once worked.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { Chain } from "../server/chain.mjs";
import { Engine } from "../server/engine.mjs";
import { openGate, refusal } from "../server/gate.mjs";
import { SecretShield, blank } from "../server/guards.mjs";
import { archive } from "../server/linux-files.mjs";
import { Linux } from "../server/linux.mjs";
import { accessSettings } from "../server/policy.mjs";
import { Folder, No, Target, isPrivate, openWeb } from "../server/reach.mjs";
import { Store } from "../server/store.mjs";
import { readHtml } from "../server/tools/html.mjs";
import { call, live, mockHost, say, testApp, toolBench } from "./helpers.mjs";

const isMac = process.platform === "darwin";
const windows = process.platform === "win32"; // there, machines work on a copy of the project
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function place(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "gui-walls-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ["project/sub", "project/tests", "outside"])
    fs.mkdirSync(path.join(root, name), { recursive: true });
  return { root, cwd: path.join(root, "project"), outside: path.join(root, "outside") };
}
const serve = async (t, answer) => {
  const server = http.createServer(answer);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => (server.closeAllConnections(), server.close()));
  return { server, port: server.address().port };
};

// ---------------------------------------------------------------- files

test("a file is never written or found through a link", async (t) => {
  const { cwd, outside } = place(t);
  fs.writeFileSync(path.join(outside, "key"), "private");
  fs.symlinkSync(outside, path.join(cwd, "link"));
  const folder = new Folder(cwd);
  for (const name of ["link/new.txt", "link/key", "../outside/key", "/etc/hosts"])
    assert.throws(() => folder.write(name, "x"), No, name);
  assert.equal(fs.readFileSync(path.join(outside, "key"), "utf8"), "private");
  assert.equal(folder.isFolder("link"), false);
  await assert.rejects(Array.fromAsync(folder.files({ from: "link" })), No);

  // A hard link to a file outside. Writing to it would change that file, too.
  fs.linkSync(path.join(outside, "key"), path.join(cwd, "twin"));
  assert.throws(() => folder.write("twin", "x"), /several names/);

  folder.write("sub/a.txt", "one");
  fs.chmodSync(path.join(cwd, "sub/a.txt"), 0o755);
  const mode = fs.statSync(path.join(cwd, "sub/a.txt")).mode & 0o777;
  folder.write("sub/a.txt", "a longer text");
  folder.write("sub/a.txt", "two");
  assert.deepEqual(
    [
      fs.readFileSync(path.join(cwd, "sub/a.txt"), "utf8"),
      fs.statSync(path.join(cwd, "sub/a.txt")).mode & 0o777,
    ],
    ["two", mode],
  );
  assert.throws(() => folder.write("sub/a.txt", "x", { isNew: true }), /exists already/);
});

test("searching does not follow a link, and locked files are known by their real name", async (t) => {
  const { app, cwd, root } = await toolBench(t, {
    "tests/login.test.js": "assert(login())\n",
    "a.txt": "needle\n",
  });
  fs.mkdirSync(path.join(root, "elsewhere"));
  fs.writeFileSync(path.join(root, "elsewhere/key"), "needle");
  fs.symlinkSync(path.join(root, "elsewhere"), path.join(cwd, "docs"));
  const task = { id: "t", cwd, access: "edit", lanes: [], locked: ["tests/login.test.js"] };
  const use = (id, args) =>
    app.tools
      .call(task, { key: "main", cwd, model: "m" }, id, args, { signal: AbortSignal.timeout(20_000) })
      .then(({ text }) => text);
  assert.match(
    await use("search_files", { pattern: "needle" }),
    /1 match in 1 file\n\na\.txt\n {2}1: needle/,
  );
  await assert.rejects(use("search_files", { pattern: "needle", path: "docs" }), /through a link/);
  await assert.rejects(use("find_files", { path: "docs" }), /through a link/);
  for (const file of [
    "tests/login.test.js",
    ...(isMac || process.platform === "win32" ? ["TESTS/Login.test.js"] : []),
  ])
    await assert.rejects(use("write_file", { file, content: "x", replace: true }), /locked/, file);
  await assert.rejects(use("write_file", { file: ".GIT/config", content: "x" }), /protected/);
});

// -------------------------------------------------------------- network

test("a test never reaches this app itself, and never-touch hosts are not even read", async (t) => {
  const { server, port } = await serve(t, (_request, response) => response.end("hello"));
  const engagement = { id: "e", scope: ["127.0.0.1", "localhost"], exclude: [], rate: 500 };
  assert.equal((await new Target(engagement).request(`http://127.0.0.1:${port}/`)).status, 200);
  const target = new Target(engagement, { ownPort: port });
  for (const host of ["127.0.0.1", "localhost"])
    await assert.rejects(target.request(`http://${host}:${port}/`), /this app itself/);
  await assert.rejects(target.connect("127.0.0.1", port), /this app itself/);
  target.close();
  server.close();

  const { app } = await toolBench(t, {}, { scope: ["www.example.com"], exclude: ["billing.example.com"] });
  const [{ id: engagementId }] = app.security.engagements();
  const read = (url) => app.tools.tryOut("read_page", { url }, { engagementId });
  await assert.rejects(read("https://billing.example.com/cancel"), /never to touch/);
  await assert.rejects(read("https://www.example.com/"), /part of the test/);
});

test("addresses of your own network are private, also with IPv6", () => {
  for (const { address, internal, cidr, family } of Object.values(os.networkInterfaces()).flat())
    if (!internal && Number(cidr?.split("/")[1]) >= (family === "IPv6" ? 32 : 16))
      assert.ok(isPrivate(address.split("%")[0]), address);
  assert.ok(!isPrivate("93.184.215.14") && !isPrivate("2606:2800:21f:cb07:6820:80da:af6b:8b2c"));
});

test("an answer that switches to another protocol ends the request", async (t) => {
  const { port, server } = await serve(t, () => {});
  server.on("upgrade", (_request, socket) =>
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: upgrade\r\nUpgrade: websocket\r\n\r\n"),
  );
  const target = new Target({ id: "up", scope: ["127.0.0.1"], exclude: [], rate: 500 });
  const answer = await target.request(`http://127.0.0.1:${port}/`, {
    headers: { connection: "upgrade", upgrade: "websocket" },
    timeout: 3000,
  });
  assert.deepEqual([answer.status, answer.body.length], [101, 0]);
  await assert.rejects(openWeb(`http://127.0.0.1:${port}/`), /private network/);
  target.close();
});

test("the browser's gate wants its password, and connects only where it may", async (t) => {
  const { port } = await serve(t, (request, response) =>
    response.end(
      `${request.method} ${request.url} ${request.headers["proxy-authorization"] ?? "no password"}`,
    ),
  );
  const refused = [];
  const gate = await openGate({
    addressesOf: async (host) => {
      if (host !== "good.test") throw new No("not allowed");
      return [{ address: "127.0.0.1", family: 4 }];
    },
    refused: (host, _port, why) => refused.push(`${host}: ${why}`),
  });
  t.after(() => gate.close());
  const curl = async (...args) =>
    (
      await promisify(execFile)("curl", ["-s", "-m", "5", "-w", " %{http_code}", ...args]).catch(
        (error) => error,
      )
    ).stdout;
  const through = ["-x", `http://${gate.name}:${gate.password}@127.0.0.1:${gate.port}`];
  assert.equal(await curl("-x", `http://127.0.0.1:${gate.port}`, `http://good.test:${port}/`), " 407");
  assert.equal(await curl(...through, `http://good.test:${port}/a?b`), "GET /a?b no password 200");
  assert.equal(
    await curl(...through, "--proxytunnel", `http://good.test:${port}/tunnel`),
    "GET /tunnel no password 200",
  );
  assert.match(await curl(...through, `http://bad.test:${port}/`), / 403$/);
  assert.match(await curl(...through, "--proxytunnel", `http://bad.test:${port}/`), / 000$/);
  assert.deepEqual(refused, ["bad.test: not allowed", "bad.test: not allowed"]);

  const open = { local: ["localhost:3000"], closed: ["dev.lan:80"] };
  for (const url of ["https://example.com/", "http://localhost:3000/x", "data:text/plain,x"])
    assert.equal(refusal({ url }, open), undefined, url);
  for (const url of [
    "http://localhost:3001/",
    "http://127.0.0.1/",
    "http://[::1]/",
    "http://dev.lan/",
    "file:///etc/hosts",
    "http://xn--a.example/%",
  ])
    assert.ok(refusal({ url }, open) || url.includes("xn--"), url);
  const scoped = { domains: { "app.test": "allow" }, passive: true };
  assert.deepEqual(
    [
      refusal({ url: "http://app.test/" }, scoped),
      Boolean(refusal({ url: "http://app.test/", method: "POST" }, scoped)),
      Boolean(refusal({ url: "http://other.test/" }, scoped)),
    ],
    [undefined, true, true],
  );
});

// ------------------------------------------------------- Linux machines

/** A fake Docker that logs its commands and answers like the real one. */
function standIn(t, { engagement } = {}) {
  const { root, cwd } = place(t);
  const log = path.join(root, "log");
  const boxes = path.join(root, "boxes");
  fs.mkdirSync(boxes);
  fs.mkdirSync(path.join(root, "bin"));
  const program = path.join(root, "bin/docker");
  fs.writeFileSync(
    program,
    `#!${process.execPath}
const fs = require("fs"), args = process.argv.slice(2), boxes = ${JSON.stringify(boxes)};
const all = () => fs.readdirSync(boxes).join("\\n");
if (args[0] !== "version" && args[0] !== "ps" && args[1] !== "ls") fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] === "version") console.log("28");
if (args[0] === "ps") console.log(all());
if (args[1] === "ls") console.log("manyrein/kali latest\\nmanyrein/alpine latest");
if (args[0] === "run") { const name = args[args.indexOf("--name") + 1]; if (all().includes(name)) { console.error("Conflict"); process.exit(1); } fs.writeFileSync(boxes + "/" + name, ""); }
if (args[0] === "rm") for (const name of args.slice(2)) fs.rmSync(boxes + "/" + name, { force: true });
if (args[0] === "exec" && !all().includes(args.find((arg) => arg.startsWith("manyrein-")))) { console.error("No such container"); process.exit(1); }
if (args[0] === "exec" && / cpio -o/.test(args.at(-1))) process.stdout.write(Buffer.from("${archive([]).toString("base64")}", "base64"));
if (args[0] === "exec" && /SLOW/.test(args.at(-1))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
`,
    { mode: 0o755 },
  );
  const before = process.env.PATH;
  process.env.PATH = [path.join(root, "bin"), before].join(path.delimiter);
  t.after(() => (process.env.PATH = before));
  const app = {
    settings: { linuxEngine: "docker" },
    emit() {},
    store: new Store(path.join(root, "data")),
    security: { engagementOf: () => engagement },
  };
  const calls = () =>
    fs.existsSync(log)
      ? fs
          .readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
  // Windows cannot start a script by its name, and looks for the real Docker in its own way.
  const find = async () => ({ kind: "docker", name: "Docker", program: process.execPath, args: [program] });
  return {
    linux: new Linux(app, { find }),
    find,
    app,
    cwd,
    boxes,
    calls,
    task: { id: "t", cwd, access: "edit", lanes: [] },
    lane: { key: "main", cwd },
  };
}
const locks = (calls) =>
  calls.filter((args) => args[0] === "exec" && args.at(-1).startsWith("set -e\n")).map((args) => args.at(-1));

test(
  "on Windows a Linux machine gets a copy of the project and nothing else",
  { skip: !windows },
  async (t) => {
    const { linux, cwd, calls, task, lane } = standIn(t);
    fs.mkdirSync(path.join(cwd, ".git"));
    fs.writeFileSync(path.join(cwd, ".git/config"), "private");
    await linux.exec(task, lane, "alpine", "true");
    const run = calls().find((args) => args[0] === "run");
    assert.ok(!run.some((arg) => /^(?:-v|--volume|--mount)/.test(arg) || arg.includes(cwd)));
    const command = calls().find((args) => args.includes("setpriv"));
    assert.equal(command[command.indexOf("setpriv") + 1], "--no-new-privs");
    assert.ok(!fs.existsSync(path.join(cwd, ".codex")) && fs.existsSync(path.join(cwd, ".git/config")));
    const owners = () => calls().flatMap((args) => args.at(-1).match(/chown (\w+) \/work/)?.[1] ?? []);
    assert.deepEqual(owners(), ["worker"]);
    await linux.exec({ ...task, locked: ["a.test.js"] }, lane, "alpine", "true");
    assert.deepEqual(owners(), ["worker", "root"], "with locked tests, all of it can only be read");
  },
);

test(
  "a Linux machine cannot change what git, Codex and other programs believe",
  { skip: windows },
  async (t) => {
    const { linux, cwd, calls, task, lane } = standIn(t);
    fs.mkdirSync(path.join(cwd, ".git"));
    await linux.exec(task, lane, "alpine", "true");
    const run = calls().find((args) => args[0] === "run");
    const shares = run.flatMap((arg, n) => (arg === "-v" ? [run[n + 1].replace(cwd, "")] : []));
    assert.deepEqual(shares, [
      ":/work",
      "/.git:/work/.git:ro",
      "/.codex:/work/.codex:ro",
      "/.agents:/work/.agents:ro",
    ]);
    const command = calls().at(-1);
    assert.deepEqual(command.slice(command.indexOf("setpriv"), command.indexOf("setpriv") + 2), [
      "setpriv",
      "--no-new-privs",
    ]);
    await linux.forget(task);
    assert.ok(!fs.existsSync(path.join(cwd, ".codex")), "an empty folder that only held the place is gone");

    // The .git of a worktree is a file, which no engine can protect by itself.
    fs.rmdirSync(path.join(cwd, ".git"));
    fs.writeFileSync(path.join(cwd, ".git"), "gitdir: /real\n");
    await linux.exec(task, lane, "alpine", "true");
    fs.writeFileSync(path.join(cwd, ".git"), "gitdir: evil\n");
    const { restored } = await linux.exec(task, lane, "alpine", "true");
    assert.deepEqual(
      [fs.readFileSync(path.join(cwd, ".git"), "utf8"), restored.length],
      ["gitdir: /real\n", 1],
    );

    await linux.exec({ ...task, locked: ["a.test.js"] }, lane, "alpine", "true");
    assert.ok(
      calls()
        .findLast((args) => args[0] === "run")
        .includes(`${cwd}:/work:ro`),
      "with locked tests, all of it can only be read",
    );
  },
);

test("commands side by side keep each other's hosts, and looking at a job changes nothing", async (t) => {
  const engagement = { scope: ["*.example.test", "10.0.0.1", "10.0.0.2"], exclude: [] };
  const { linux, calls, task, lane } = standIn(t, { engagement });
  const { job } = await linux.begin(task, lane, "kali", "nmap 10.0.0.1");
  const count = locks(calls()).length;
  await linux.job(task, job);
  assert.equal(locks(calls()).length, count);
  await Promise.all([
    linux.exec(task, lane, "kali", "SLOW a.example.test"),
    linux.exec(task, lane, "kali", "true b.example.test"),
  ]);
  assert.equal(
    new Set(
      calls()
        .filter((args) => args[0] === "run")
        .map((args) => args[args.indexOf("--name") + 1]),
    ).size,
    1,
  );
});

test("three first commands share one machine, and a removed one starts again", async (t) => {
  const { linux, calls, task, lane } = standIn(t);
  await Promise.all([1, 2, 3].map((n) => linux.exec(task, lane, "alpine", `echo ${n}`)));
  assert.equal(calls().filter((args) => args[0] === "run").length, 1);
  await linux.remove("alpine");
  await linux.exec(task, lane, "alpine", "echo again");
  assert.equal(calls().filter((args) => args[0] === "run").length, 2);
});

test("installing opens the network for root only, and names that mean something else are refused", async (t) => {
  const { linux, calls, task, lane } = standIn(t);
  for (const name of ["iptables-", "tree+", "-y", "a b", "x;y"])
    await assert.rejects(linux.add(task, lane, "kali", [name]), /not a package name/, name);
  await linux.add(task, lane, "kali", ["tree", "g++"]);
  const scripts = calls()
    .filter((args) => args[0] === "exec")
    .map((args) => args.at(-1));
  assert.ok(
    !scripts.some((script) => /OUTPUT ACCEPT/.test(script)),
    "the way out is never open for everybody",
  );
  assert.ok(
    scripts.some((script) => /-m owner --uid-owner/.test(script)) &&
      scripts.some((script) => /--no-remove 'tree' 'g\+\+'/.test(script)),
  );
  assert.match(scripts.at(-1), /^set -e\n[^]*OUTPUT -j REJECT/, "the lock is back at the end");
});

test("machines that a crash left behind are ended, those of another copy are not", async (t) => {
  const { linux, app, find, boxes, task, lane } = standIn(t);
  await linux.exec(task, lane, "alpine", "true");
  const [mine] = fs.readdirSync(boxes);
  fs.writeFileSync(path.join(boxes, "manyrein-aaaaaa-bbbbbbbbbbbb-alpine"), "");
  const again = new Linux(app, { find });
  await again.engine();
  assert.deepEqual(fs.readdirSync(boxes), ["manyrein-aaaaaa-bbbbbbbbbbbb-alpine"]);
  assert.match(mine, /^manyrein-[0-9a-f]{6}-[0-9a-f]{12}-alpine$/);
});

// ------------------------------------------------- engine, access, logs

test("a late answer never reaches a question of the next engine", async (t) => {
  const { root } = place(t);
  // Node itself plays the engine, because Windows cannot start a script by its name.
  const bin = process.execPath;
  const env = { NODE_OPTIONS: "--require=./engine.cjs" };
  fs.writeFileSync(
    path.join(root, "engine.cjs"),
    `const say = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, result } = JSON.parse(line);
  if (method === "initialize") say({ id, result: {} }), say({ id: 0, method: "ask", params: { pid: process.pid } });
  if (!method) say({ method: "heard", params: { result } });
});`,
  );
  const engine = new Engine();
  const [asked, heard] = [[], []];
  engine.on("request", (message) => asked.push(message));
  engine.on("notification", ({ params }) => heard.push(params.result));
  engine.on("exit", () => {});
  t.after(() => engine.stop());
  await engine.start({ bin, home: root, env });
  while (!asked.length) await wait(10);
  process.kill(asked[0].params.pid, "SIGKILL");
  while (engine.running) await wait(10);
  await engine.start({ bin, home: root, env });
  while (asked.length < 2) await wait(10);
  engine.reply(asked[0].id, "from before the crash");
  engine.reply(asked[1].id, "for you");
  engine.reply(asked[1].id, "twice");
  while (!heard.length) await wait(10);
  await wait(50);
  assert.deepEqual(heard, ["for you"]);
  const gone = once(engine, "exit"); // Windows deletes no folder that a program runs in
  engine.stop();
  await gone;
});

test("a step that only reads stays that way in an engagement", () => {
  const name = (kind) => kind;
  assert.equal(accessSettings({ access: "edit", engagement: {}, name }).permissions, "scope");
  assert.equal(accessSettings({ access: "look", readOnly: true, engagement: {}, name }).permissions, "read");
});

test('with "Everything, ask me", commands and websites wait, and the web never gets a hidden password', async (t) => {
  const { app, cwd } = await toolBench(t, { "a.txt": "x" });
  const asked = [];
  app.tasks.leave = async (_task, _lane, { title, detail }) => (asked.push([title, detail]), false);
  const task = { id: "t", cwd, access: "full", lanes: [], models: {} };
  const use = (id, args) =>
    app.tools.call(task, { key: "main", cwd, model: "m" }, id, args, { signal: AbortSignal.timeout(5000) });
  for (const [id, args] of [
    ["linux_run", { command: "rm -rf /work/src" }],
    ["linux_install", { packages: ["nmap"] }],
    ["read_page", { url: "https://example.com/a" }],
    ["search_web", { query: "weather" }],
    ["lookup_cve", { id: "CVE-2021-44228" }],
    ["write_file", { file: "b.txt", content: "x" }],
  ])
    await assert.rejects(use(id, args), /did not allow/, id);
  assert.deepEqual(
    asked.map(([title]) => title),
    [
      "May I run this in Linux?",
      "May I run this in Linux?",
      "May I read example.com?",
      "May I search the web?",
      asked[4][0],
      "May I change files in this folder?",
    ],
  );
  assert.match(asked[0][1], /rm -rf \/work\/src/);

  const secret = "password = 'Zebra-Crossing-4711-x'";
  app.shield.mask(secret);
  await assert.rejects(use("search_web", { query: `what does ${secret} mean` }), /did not allow/);
  assert.ok(
    !asked.at(-1)[1].includes("Zebra") && asked.at(-1)[1].includes("[[masked-password-"),
    asked.at(-1)[1],
  );
});

test("a log notices when its last entries are gone, and survives a full disk", (t) => {
  const { root } = place(t);
  const store = new Store(path.join(root, "data"));
  const chain = new Chain(store, "log.jsonl");
  for (const what of ["a", "b", "c"]) chain.add({ what });
  assert.equal(chain.broken(), -1);
  const { append } = store;
  store.append = () => {
    throw new Error("ENOSPC");
  };
  assert.throws(() => chain.add({ what: "lost" }), /ENOSPC/);
  store.append = append;
  chain.add({ what: "d" });
  assert.equal(new Chain(store, "log.jsonl").broken(), -1);
  const file = store.path("log.jsonl");
  fs.writeFileSync(file, `${fs.readFileSync(file, "utf8").trim().split("\n").slice(0, 2).join("\n")}\n`);
  assert.equal(new Chain(store, "log.jsonl").broken(), 2);
});

test("made-up keys and pages of blanks do not slow the app down", () => {
  const shield = new SecretShield("salt");
  shield.protect("key", "my-real-key-123456");
  for (let n = 0; n < 40; n++)
    shield.mask(Array.from({ length: 400 }, (_, i) => `token = 'Aa1${n}x${i}abcdefghijkl'`).join("\n"));
  const started = performance.now();
  const text = shield.mask(`my-real-key-123456 ${"lorem ipsum ".repeat(30_000)}`);
  assert.ok(
    text.startsWith("[[masked-key-") && performance.now() - started < 1500,
    `${performance.now() - started} ms`,
  );

  const from = performance.now();
  const { text: read } = readHtml(
    `<p>before</p><pre>${" ".repeat(300_000)}x</pre>${"<b> </b>\n".repeat(3000)}<ul><li>one<ul><li>two</ul></ul>`,
    "https://example.com/",
  );
  assert.ok(performance.now() - from < 2000, `${performance.now() - from} ms`);
  assert.match(read, /^before[^]*- one\n\n {2}- two$/);
  assert.match(
    readHtml("<pre>def f():\n    return 1\n</pre>", "https://example.com/").text,
    /def f\(\):\n {4}return 1/,
  );
});

test("Undo keeps what you wrote while the task was thinking", live, async (t) => {
  let mine;
  const host = await mockHost(async (_body, n) => {
    if (n === 0) return call("exec_command", { cmd: "echo made > made.txt" });
    if (n === 1) {
      await wait(2300); // no command is running at this point
      fs.writeFileSync(mine, "my own notes\n");
      await wait(2300);
      return call("exec_command", { cmd: "echo more >> made.txt" }, "call_2");
    }
    return say("Done.");
  });
  const { api, cwd, start, events } = await testApp(t, { one: host });
  mine = path.join(cwd, "notes.md");
  const task = await start({ prompt: "Make a file" });
  const [{ runId }] = events(task.id, "run/finished");
  await api.undo({ taskId: task.id, runId });
  assert.deepEqual(
    [fs.existsSync(path.join(cwd, "made.txt")), fs.existsSync(mine) && fs.readFileSync(mine, "utf8")],
    [false, "my own notes\n"],
  );
  const [{ left, before }] = events(task.id, "app/undone");
  assert.deepEqual(left, ["notes.md"]);
  await api.restoreFiles({ taskId: task.id, checkpoint: before, only: left });
  assert.equal(fs.existsSync(mine), false, "and they can go back as well");
});

test("the list of what happened keeps no password, however short, and stays readable", () => {
  const said = {
    [`curl -d '{"name":"alice","password":"a1"}' http://x/login`]: `curl -d '{"name":"alice","password":"•••"}' http://x/login`,
    "curl -d 'name=bob&password=b1&next=/home'": "curl -d 'name=bob&password=•••&next=/home'",
    "curl -u admin:pw http://x/": "curl -u admin:••• http://x/",
    "curl -H 'Authorization: Bearer abc' -H 'Cookie: s=1; t=2' http://x":
      "curl -H 'Authorization: Bearer •••' -H 'Cookie: •••' http://x",
    "mysql --password hunter2 -h db": "mysql --password ••• -h db",
    "git clone https://me:tok@example.com/a": "git clone https://me:•••@example.com/a",
    [`grep -n "password" src/login.js; echo max_tokens: 500; tool --token -v`]: `grep -n "password" src/login.js; echo max_tokens: 500; tool --token -v`,
  };
  for (const [text, shown] of Object.entries(said)) assert.equal(blank(text), shown);
});
