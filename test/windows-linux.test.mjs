import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Copy, archive, unpack } from "../server/linux-files.mjs";
import { HOST, NETWORK, entry } from "../server/linux-machine.mjs";
import { Linux } from "../server/linux.mjs";
import { Store } from "../server/store.mjs";

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "Manyrein Linux ü "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
};
const stub = (dir, more) => ({
  settings: {},
  store: new Store(dir),
  security: { engagementOf: (task) => task.engagement },
  emit() {},
  ...more,
});
const copy = (files) => archive(Object.entries(files).map(([name, text]) => [name, Buffer.from(text)]));

test("Linux asks before downloading a system", { skip: process.platform !== "win32" }, async (t) => {
  const dir = path.join(tmp(t), "data");
  const linux = new Linux(stub(dir), { find: async () => undefined });
  const asked = [];
  await assert.rejects(
    linux.assertReady("kali", async (question) => (asked.push(question), false)),
    /does not want that/,
  );
  assert.match(asked[0].title, /Kali Linux/);
  assert.match(asked[0].detail, /QEMU \(\d+ MB, kept in this app's folder\) and Kali Linux/);
  assert.ok(!fs.existsSync(path.join(dir, "linux")));
  await assert.rejects(
    linux.assertReady("../unknown", () => true),
    /no machine/,
  );
  await assert.rejects(linux.shellCommand("alpine"), /Set this machine up/);
  const { engine, builtIn, machines } = await linux.status();
  assert.deepEqual([engine, builtIn], [undefined, "available"]);
  assert.deepEqual(
    machines.map(({ id }) => id),
    ["kali", "ubuntu", "debian", "alpine", "fedora", "parrot", "remnux"],
  );
});

test("only complete files with names of their own come from Linux, and the rest is named", () => {
  const files = { "TRAILER!!!": "one", "with spaces/é": "two", file: "three" };
  const read = unpack(copy(files));
  assert.deepEqual(Object.fromEntries([...read.files].map(([name, data]) => [name, data.toString()])), files);
  assert.equal(read.left.size, 0);
  assert.throws(() => unpack(copy(files).subarray(0, -24)), /incomplete/);
  const twice = unpack(copy({ a: "", A: "" }));
  assert.deepEqual([[...twice.files.keys()], [...twice.left.keys()]], [["a"], ["A"]]);
  for (const name of [
    "..",
    "../x",
    "A/../../x",
    "a:b",
    "a\\b",
    "foo/.GIT/x",
    ".codex/x",
    ".agents/x",
    "venv/bin/python",
    "GIT~1/file",
    "foo./x",
    ...(process.platform === "win32" ? ["aux.c", "src/nul.txt", "con"] : []),
  ]) {
    const { files: fine, left } = unpack(copy({ [name]: "x", good: "y" }));
    assert.deepEqual([[...fine.keys()], [...left.keys()]], [["good"], [name]]);
  }
  const link = Buffer.concat([...entry("name", 0o120777, Buffer.from("another"), 1), archive([])]);
  assert.match(unpack(link).left.get("name"), /link/);
  const old = copy({ "oldX.txt": "x", good: "y" });
  old[old.indexOf("oldX") + 3] = 0xe9; // "é" in a file from an old archive
  assert.deepEqual([[...unpack(old).files.keys()], [...unpack(old).left.keys()]], [["good"], ["oldé.txt"]]);
});

const onlyWindows = { skip: process.platform !== "win32" && "only for Windows" };
test("one file that cannot be copied does not stop the others", onlyWindows, async (t) => {
  const dir = tmp(t);
  const at = (name) => path.join(dir, name);
  for (const name of ["a", "b", "c"]) fs.writeFileSync(at(name), "1");
  let answer;
  const sent = [];
  const work = new Copy(dir, {
    run: async (script, { input }) =>
      /cpio -i|xargs/.test(script) ? sent.push(`${script} ${input}`) : answer,
  });
  await work.send();
  fs.linkSync(at("b"), at("second")); // a second name for a file: neither is read any more
  fs.writeFileSync(at("a"), "2");
  await work.send();
  assert.ok(sent[1].includes("./a") && !/xargs|\.\/b|second/.test(sent[1]), "Linux keeps what it has");
  assert.equal(sent.length, 2);
  fs.rmSync(at("second"));
  fs.rmSync(at("c"));
  fs.mkdirSync(at("c")); // in the meantime a folder on Windows
  answer = copy({ a: "3", b: "3", c: "3", "b/x": "3", z: "3" });
  const left = (await work.receive()).join(" ");
  assert.match(left, /"b\/x" stays in Linux/);
  assert.match(left, /"c" (?:stays in Linux|changed on Windows)/);
  assert.deepEqual(
    ["a", "b", "z"].map((name) => fs.readFileSync(at(name), "utf8")),
    ["3", "3", "3"],
  );
  assert.ok(fs.statSync(at("c")).isDirectory());
});

test("a damaged copy, a second spelling or a later edit cannot erase the original", async (t) => {
  const dir = tmp(t);
  const name = path.join(dir, "file");
  fs.writeFileSync(name, "before");
  let answer = Buffer.alloc(0);
  const work = new Copy(dir, { run: async () => answer });
  await work.send();
  const left = async () => (await work.receive()).join(" ");
  await assert.rejects(left(), /incomplete/);
  answer = copy({ FILE: "changed" });
  assert.match(await left(), /"FILE" stays in Linux/);
  assert.equal(fs.readFileSync(name, "utf8"), "before");
  answer = Buffer.concat([...entry("file", 0o120777, Buffer.from("/etc/passwd"), 1), copy({ new: "x" })]);
  assert.match(await left(), /"file" stays in Linux: it is a link/);
  assert.equal(fs.readFileSync(name, "utf8"), "before");
  assert.equal(fs.readFileSync(path.join(dir, "new"), "utf8"), "x", "the others still come back");
  await assert.rejects(
    work.receive(() => false),
    /access changed/,
  );
  assert.equal(fs.readFileSync(name, "utf8"), "before");
  fs.writeFileSync(name, "my edit");
  answer = copy({ file: "overlap", new: "x" });
  assert.match(await left(), /kept your copy/);
  assert.equal(fs.readFileSync(name, "utf8"), "my edit");
});

test("with locked tests the files belong to root, and nothing comes back", async (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, "a.test.js"), "locked");
  const calls = [];
  const work = new Copy(dir, {
    readOnly: true,
    run: async (script, { isRoot }) => calls.push([script, isRoot]),
  });
  await work.send();
  assert.deepEqual(await work.receive(), []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], true);
});

// Set this to a data folder where Alpine is set up, and close the app that uses it. The test
// starts fresh machines and never uses a project of yours.
const data = process.env.MANYREIN_TEST_LINUX;
test(
  "a task has a Linux machine of its own, and only the network it may have",
  { skip: (process.platform !== "win32" || !data) && "needs MANYREIN_TEST_LINUX", timeout: 300_000 },
  async (t) => {
    const cwd = tmp(t);
    const linux = new Linux(stub(data));
    t.after(() => linux.close());
    await linux.assertReady("alpine", () => assert.fail("Set up Alpine first."));
    const lane = { key: "main", cwd };
    const task = { id: "a", access: "edit" };
    const run = (command, more, options) =>
      linux.exec({ ...task, ...more }, lane, "alpine", command, options);

    fs.mkdirSync(path.join(cwd, ".git"));
    fs.writeFileSync(path.join(cwd, ".git", "config"), "private");
    const file = path.join(cwd, "source ü.txt");
    fs.writeFileSync(file, "project\r\n");
    const first = await run('id -un; echo "$HOME"; pwd; ls -A; ls /dev | grep -cE "^(vd|vport)"');
    assert.equal(first.output, "worker\n/home/worker\n/work\nsource ü.txt\n0");
    await run("mkdir -p src; cat 'source ü.txt' > src/result; printf yes >> src/result");
    assert.equal(fs.readFileSync(path.join(cwd, "src/result"), "utf8"), "project\r\nyes");
    fs.writeFileSync(file, "changed here");
    assert.equal((await run("cat 'source ü.txt'")).output, "changed here");
    assert.equal((await run("echo one >/dev/stdout; echo two")).output, "one\ntwo");
    const linked = await run("ln -s /etc/passwd link; echo made > beside; echo done");
    assert.equal(linked.output, "done", "a link costs neither the output nor the other files");
    assert.match(linked.restored.join(), /"link" stays in Linux/);
    assert.equal(fs.readFileSync(path.join(cwd, "beside"), "utf8"), "made\n");
    assert.ok(!fs.existsSync(path.join(cwd, "link")));

    // Nothing, only the scope, and never this computer unless it is in the scope.
    const mine = http.createServer((_req, res) => res.end("my own app"));
    await new Promise((resolve) => mine.listen(0, "127.0.0.1", resolve));
    t.after(() => mine.close());
    const { port } = mine.address();
    const get = `wget -T 3 -qO- http://127.0.0.1:${port}/ 2>&1; wget -T 3 -qO- http://${HOST}:${port}/ 2>&1`;
    assert.doesNotMatch((await run(get)).output, /my own app/);
    assert.equal((await run("cat /sys/class/net/eth0/carrier")).output, "0", "the cable is pulled");
    const other = { id: "b", engagement: { scope: [NETWORK, HOST], exclude: [] } };
    assert.doesNotMatch((await run(get, other)).output, /my own app/);
    const engagement = { scope: ["127.0.0.1", "localhost"], exclude: [] };
    const lab = await run(get, { id: "c", engagement });
    assert.match(lab.output, /^my own app/);
    assert.deepEqual(lab.here, [port]);
    const lift = await run("iptables -F 2>&1; su -c id 2>&1 </dev/null; id -u", { id: "c", engagement });
    assert.doesNotMatch(lift.output, /uid=0|^0$/m);

    const { job } = await linux.begin(task, lane, "alpine", "echo started; sleep 40");
    await assert.rejects(linux.job({ id: "b" }, job), /no job/);
    assert.equal((await linux.job(task, job)).running, true);
    assert.equal((await linux.job(task, job, { stop: true })).running, false);
    assert.ok([124, 137].includes((await run("sleep 30", {}, { timeout: 1000 })).code));
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error("stopped")), 300);
    await assert.rejects(run("sleep 30", {}, { signal: stop.signal }), /stopped/);
    assert.equal((await run("echo still here")).output, "still here");
    assert.match((await run("yes | head -c 300000000; echo end >&2")).output, /end$/, "too much is cut off");

    // Caches stay there, and a folder that nobody may open deletes nothing here.
    await run("mkdir cache shut; touch cache/CACHEDIR.TAG cache/x shut/y; chmod 000 shut");
    assert.equal((await run("ls cache")).output, "CACHEDIR.TAG\nx");
    assert.ok(fs.existsSync(path.join(cwd, "shut/y")) && !fs.existsSync(path.join(cwd, "cache")));

    for (const more of [{ locked: ["source ü.txt"] }, { access: "look" }]) {
      assert.notEqual((await run("echo wrong > 'source ü.txt'", more)).code, 0);
      assert.notEqual((await run("touch forbidden", more)).code, 0);
    }
    assert.equal(fs.readFileSync(file, "utf8"), "changed here");
    assert.ok(!fs.existsSync(path.join(cwd, "forbidden")));
    for (const id of ["a", "b", "c"]) await linux.forget({ id });
    assert.deepEqual(fs.readdirSync(path.join(data, "linux/machines")), []);
  },
);
