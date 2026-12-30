import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Linux } from "../server/linux-windows.mjs";
import { Work, archive, unpack } from "../server/linux-windows-files.mjs";
import { entry, options } from "../server/linux-windows-vm.mjs";
import { packages } from "../server/linux-windows-alpine.mjs";

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "Manyrein Linux ü "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
};
const app = (dir) => ({ store: { dir, path: (name) => path.join(dir, name) }, emit() {} });
const copy = (files) => archive(Object.entries(files).map(([name, text]) => [name, Buffer.from(text)]));

test("Linux asks before downloading a system", async (t) => {
  const dir = tmp(t);
  const linux = new Linux(app(dir));
  const buttons = [];
  await assert.rejects(
    linux.assertReady("alpine", (request) => buttons.push(request) && false),
    /did not allow/,
  );
  assert.equal(buttons.length, 1);
  assert.match(buttons[0].detail, /QEMU/);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.throws(() => linux.prepare("../unknown"), /no Linux machine/);
  await assert.rejects(linux.shellCommand("alpine"), /Set up/);
  await assert.rejects(packages({}, ["hello;echo"]), /package names/);
  const args = options(dir, "image", { secret: "hello", port: 123 });
  assert.equal(args[args.indexOf("-nic") + 1], "none");
  assert.ok(args.includes("-nodefaults"));
  assert.ok(!args.includes("-drive"));
});

test("a copy from Linux needs complete files with distinct Windows names", () => {
  const files = { "TRAILER!!!": "one", "with spaces/é": "two", file: "three" };
  assert.deepEqual(
    Object.fromEntries([...unpack(copy(files))].map(([name, data]) => [name, data.toString()])),
    files,
  );
  assert.throws(() => unpack(copy(files).subarray(0, -24)), /incomplete/);
  assert.throws(() => unpack(copy({ a: "", A: "" })), /same Windows name/);
  for (const name of [
    "..",
    "../x",
    "A/../../x",
    "a:b",
    "a\\b",
    "foo/.GIT/x",
    ".codex/x",
    ".agents/x",
    "GIT~1/file",
    "foo./x",
  ])
    assert.throws(() => unpack(copy({ [name]: "x" })), /cannot copy/);
  const link = Buffer.concat([...entry("name", 0o120777, Buffer.from("another"), 1), archive([])]);
  assert.throws(() => unpack(link), /link/);
});

test("a damaged copy, a second spelling or a later edit cannot erase the original", async (t) => {
  const dir = tmp(t);
  const name = path.join(dir, "file");
  fs.writeFileSync(name, "before");
  const work = new Work(dir, [], false);
  const vm = { must: async () => {} };
  await work.send(vm);
  vm.must = async () => copy({ FILE: "changed" });
  await assert.rejects(work.receive(vm), /same Windows name/);
  assert.equal(fs.readFileSync(name, "utf8"), "before");
  vm.must = async () => copy({ file: "after", "bad:file": "no" });
  await assert.rejects(work.receive(vm), /cannot copy/);
  assert.equal(fs.readFileSync(name, "utf8"), "before");
  fs.writeFileSync(name, "my edit");
  vm.must = async () => copy({ file: "overlap" });
  assert.match((await work.receive(vm)).join(" "), /kept your copy/);
  assert.equal(fs.readFileSync(name, "utf8"), "my edit");
});

// Set this to the app's linux folder once Alpine is prepared. The test makes
// a fresh machine in memory. It never installs a package or uses a real project.
const dir = process.env.MANYREIN_TEST_LINUX;
test(
  "a task can build in Alpine and read its own jobs, with no Windows drive or network",
  { skip: process.platform !== "win32" || !dir },
  async (t) => {
    const cwd = tmp(t);
    const linux = new Linux({ store: { dir, path: () => dir }, emit() {} });
    const task = { id: "a", access: "edit" };
    const lane = { cwd };
    const run = (command) => linux.exec(task, lane, "alpine", command);
    t.after(() => linux.forget(task));
    await linux.assertReady("alpine", () => assert.fail("Set up Alpine first."));
    assert.match(await linux.shellCommand("alpine"), /manual/);
    fs.mkdirSync(path.join(cwd, ".git"));
    fs.writeFileSync(path.join(cwd, ".git", "config"), "private");
    const file = path.join(cwd, "source ü.txt");
    fs.writeFileSync(file, "project\r\n");
    const check = await run(
      'id -un; echo "$HOME"; pwd; ls /sys/class/net; test ! -e /mnt/c && test ! -e .git && test ! -r /dev/vport0p1',
    );
    assert.equal(check.code, 0, check.output);
    assert.equal(check.output, "worker\n/home/worker\n/work\nlo");
    const written = await run("mkdir -p src; cat 'source ü.txt' > src/result; printf yes >> src/result");
    assert.equal(written.code, 0, written.output);
    assert.equal(fs.readFileSync(path.join(cwd, "src/result"), "utf8"), "project\r\nyes");
    fs.writeFileSync(file, "changed here");
    assert.equal((await run("cat 'source ü.txt'")).output, "changed here");
    const { job } = await linux.begin(task, lane, "alpine", "echo started; sleep 40");
    await assert.rejects(linux.job({ id: "b" }, job), /no job/);
    assert.equal((await linux.job(task, job)).running, true);
    assert.equal((await linux.job(task, job, { stop: true })).running, false);
    task.locked = ["source ü.txt"];
    await assert.rejects(linux.job(task, job), /no job/);
    assert.notEqual((await run("echo wrong > 'source ü.txt'")).code, 0);
    assert.equal(fs.readFileSync(file, "utf8"), "changed here");
    task.locked = [];
    task.access = "look";
    assert.notEqual((await run("touch forbidden")).code, 0);
    assert.ok(!fs.existsSync(path.join(cwd, "forbidden")));
  },
);
