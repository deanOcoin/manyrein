import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Snapshots } from "../server/snapshots.mjs";

test("a checkpoint restores edits, deletions and new files, and leaves git alone", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "snap-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "project");
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  const file = (name) => path.join(cwd, name);
  fs.writeFileSync(file("a.txt"), "one\n");
  fs.writeFileSync(file("src/b.txt"), "keep\n");
  fs.writeFileSync(file(".gitignore"), "secret.env\n");
  fs.writeFileSync(file("secret.env"), "untouched\n");
  execFileSync("git", ["init", "--quiet"], { cwd });
  const gitState = () => execFileSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" });
  const before = gitState();

  const snapshots = new Snapshots(path.join(root, "store"));
  fs.mkdirSync(path.join(root, "store"));
  const start = await snapshots.take(cwd);
  fs.writeFileSync(file("a.txt"), "two\n");
  fs.rmSync(file("src/b.txt"));
  fs.mkdirSync(file("new"));
  fs.writeFileSync(file("new/c.txt"), "added by a shell command\n");
  const end = await snapshots.take(cwd);

  const diff = await snapshots.diff(cwd, start, end);
  assert.match(diff, /-one\n\+two/);
  assert.match(diff, /deleted file mode[\s\S]*src\/b\.txt/);
  assert.match(diff, /\+added by a shell command/);

  await snapshots.restore(cwd, start);
  assert.equal(fs.readFileSync(file("a.txt"), "utf8"), "one\n");
  assert.equal(fs.readFileSync(file("src/b.txt"), "utf8"), "keep\n");
  assert.equal(fs.existsSync(file("new/c.txt")), false);
  assert.equal(fs.readFileSync(file("secret.env"), "utf8"), "untouched\n");
  assert.equal(gitState(), before);
});

test("a repository inside the folder is recorded, and its settings never run", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "snap-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "project");
  const inner = path.join(cwd, "inner");
  const ran = path.join(root, "ran");
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: inner });
  fs.mkdirSync(inner, { recursive: true });
  fs.writeFileSync(path.join(inner, "a.txt"), "a\n");
  fs.writeFileSync(path.join(cwd, "swap"), "a file\n");
  git("init", "--quiet");
  git("add", ".");
  git("commit", "--quiet", "-m", "x");
  // What a sandboxed command could plant, as in CVE-2026-19592 and CVE-2026-19593.
  fs.writeFileSync(path.join(root, "helper"), `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 });
  git("config", "core.fsmonitor", path.join(root, "helper"));
  git("config", "filter.x.clean", `touch ${ran}; cat`);
  fs.writeFileSync(path.join(inner, ".git/info/attributes"), "*.txt filter=x\n");

  fs.mkdirSync(path.join(root, "store"));
  const snapshots = new Snapshots(path.join(root, "store"));
  const start = await snapshots.take(cwd);
  fs.writeFileSync(path.join(inner, "a.txt"), "b\n"); // same size, so only the content tells
  fs.utimesSync(path.join(inner, "a.txt"), 1, 1);
  fs.rmSync(path.join(cwd, "swap"));
  fs.mkdirSync(path.join(cwd, "swap"));
  fs.writeFileSync(path.join(cwd, "swap/now-a-folder"), "x\n");
  const end = await snapshots.take(cwd);
  assert.match(await snapshots.diff(cwd, start, end), /-a\n\+b/);
  await snapshots.restore(cwd, start);
  assert.equal(fs.readFileSync(path.join(inner, "a.txt"), "utf8"), "a\n");
  assert.equal(fs.readFileSync(path.join(cwd, "swap"), "utf8"), "a file\n");

  await snapshots.transfer(cwd, cwd, start, end);
  assert.equal(fs.readFileSync(path.join(inner, "a.txt"), "utf8"), "b\n");
  assert.equal(fs.existsSync(ran), false);
});

test("a folder that became a link does not break the checkpoint, and bytes stay exact", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "snap-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "project");
  for (const name of ["a", "b"]) {
    fs.mkdirSync(path.join(cwd, name), { recursive: true });
    fs.writeFileSync(path.join(cwd, name, "x.txt"), `${name}\n`);
  }
  fs.writeFileSync(path.join(cwd, ".gitattributes"), "* text=auto\n");
  fs.writeFileSync(path.join(cwd, "windows.txt"), "one\r\ntwo\r\n");
  fs.mkdirSync(path.join(root, "store"));
  const snapshots = new Snapshots(path.join(root, "store"));
  const start = await snapshots.take(cwd);
  fs.rmSync(path.join(cwd, "a"), { recursive: true });
  fs.symlinkSync("b", path.join(cwd, "a"));
  fs.writeFileSync(path.join(cwd, "windows.txt"), "changed\r\n");
  await snapshots.take(cwd);
  await snapshots.restore(cwd, start);
  assert.equal(fs.readFileSync(path.join(cwd, "a/x.txt"), "utf8"), "a\n");
  assert.equal(fs.readFileSync(path.join(cwd, "b/x.txt"), "utf8"), "b\n");
  assert.equal(fs.readFileSync(path.join(cwd, "windows.txt"), "utf8"), "one\r\ntwo\r\n");
});

test("what the project ignored stays untouched and unseen, also when a new .gitignore uncovers it", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "snap-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "project");
  const write = (name, text) => (fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true }), fs.writeFileSync(path.join(cwd, name), text));
  for (const [name, text] of Object.entries({ ".gitignore": "*.env\n/data/\n", "a.js": "one\n", "prod.env": "KEY=1\n", "data/deep/local.db": "rows\n" })) write(name, text);
  fs.mkdirSync(path.join(root, "store"));
  const snapshots = new Snapshots(path.join(root, "store"));
  const before = await snapshots.take(cwd);
  for (const [name, text] of Object.entries({ ".gitignore": "", "a.js": "two\n", "new.js": "x\n" })) write(name, text);
  await snapshots.take(cwd); // another task in the same folder, for which these files are ordinary ones
  const after = await snapshots.take(cwd, before);
  assert.equal(await snapshots.diff(cwd, before, after, "--name-only"), ".gitignore\na.js\nnew.js\n", "nobody is shown the uncovered files");
  await snapshots.restore(cwd, before, [[before, after]]);
  assert.deepEqual([fs.readFileSync(path.join(cwd, "a.js"), "utf8"), fs.existsSync(path.join(cwd, "new.js"))], ["one\n", false]);
  write(".gitignore", "");
  await snapshots.take(cwd);
  await snapshots.restore(cwd, before);
  for (const name of ["prod.env", "data/deep/local.db"]) assert.ok(fs.existsSync(path.join(cwd, name)), name);
});

test("source in folders named build is kept, compiler output is not, and one unreadable file is skipped", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "snap-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "project");
  fs.mkdirSync(path.join(cwd, "build"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "build/config.js"), "one\n");
  fs.writeFileSync(path.join(cwd, "a.txt"), "one\n");
  fs.writeFileSync(path.join(cwd, "server.key"), "private\n", { mode: 0o000 });
  fs.mkdirSync(path.join(root, "store"));
  const snapshots = new Snapshots(path.join(root, "store"));
  const plain = await snapshots.take(cwd);
  fs.writeFileSync(path.join(cwd, "build/config.js"), "two\n");
  fs.mkdirSync(path.join(cwd, "target"));
  for (const name of ["CACHEDIR.TAG", "big.o"]) fs.writeFileSync(path.join(cwd, "target", name), "x");
  assert.equal(await snapshots.diff(cwd, plain, await snapshots.take(cwd), "--name-only"), "build/config.js\n");
  const start = await snapshots.take(cwd);
  for (const name of ["build/config.js", "a.txt", "naïve new.txt"]) fs.writeFileSync(path.join(cwd, name), "three\n");
  await snapshots.restore(cwd, start, ["build/config.js", "naïve new.txt"]);
  assert.equal(fs.readFileSync(path.join(cwd, "build/config.js"), "utf8"), "two\n");
  assert.ok(!fs.existsSync(path.join(cwd, "naïve new.txt")));
  assert.equal(fs.readFileSync(path.join(cwd, "a.txt"), "utf8"), "three\n", "not on the list, so not touched");
});
