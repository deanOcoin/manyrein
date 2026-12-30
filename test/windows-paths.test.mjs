import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { staysInside } from "../server/checks.mjs";
import { checkWorkspace } from "../server/policy.mjs";
import { Folder, No } from "../server/reach.mjs";
import { Snapshots, storeOf, walledSnapshots } from "../server/snapshots.mjs";

const windows = { skip: process.platform !== "win32" };
const project = (t) => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "Manyrein naïve-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  return root;
};

test("a whole drive, a share or the home folder is too much", windows, () => {
  const home = os.homedir();
  for (const cwd of ["C:\\", "D:\\", "\\\\server\\share\\", home.toUpperCase(), path.dirname(home)])
    assert.throws(() => checkWorkspace(cwd), /project folder/, cwd);
  checkWorkspace(path.join(home, "my project"));
});

test("edits and moves stay inside the folder with either slash", windows, (t) => {
  const cwd = project(t);
  const allowed = (file, to) => staysInside(cwd, [{ path: file, kind: { move_path: to } }]);
  assert.equal(allowed("src/main.js", "src\\start.js"), true);
  for (const file of [
    "../file",
    "..\\file",
    ".git/config",
    ".GIT\\config",
    ".git.\\config",
    ".codex\\config.toml",
    ".agents\\script",
    "code.txt:stream",
    "NUL.txt",
  ]) {
    assert.equal(allowed(file), false, file);
    assert.equal(allowed("src/main.js", file), false, file);
  }
});

test("a private file stays private under another spelling", windows, async (t) => {
  const cwd = project(t);
  fs.mkdirSync(path.join(cwd, "Private"));
  fs.writeFileSync(path.join(cwd, "Private", "file"), "first");
  fs.writeFileSync(path.join(cwd, "open.txt"), "second");
  const folder = new Folder(cwd, { denied: [path.join(cwd, "PRIVATE").replaceAll("\\", "/")] });
  assert.throws(() => folder.text("private\\file"), No);
  assert.throws(() => folder.write("Private/file", "changed"), No);
  assert.throws(() => folder.write("open.txt:stream", "changed"), No);
  assert.equal(fs.readFileSync(path.join(cwd, "Private", "file"), "utf8"), "first");
  assert.deepEqual(
    (await Array.fromAsync(folder.files())).map(({ name }) => name),
    ["open.txt"],
  );
  fs.linkSync(path.join(cwd, "Private", "file"), path.join(cwd, "another name"));
  assert.throws(() => folder.text("another name"), /hard link/);
});

test("the project and a private path can have different names for the same folder", windows, (t) => {
  const cwd = project(t);
  const alias = path.join(cwd, "alias");
  const real = path.join(cwd, "long folder name");
  fs.mkdirSync(real);
  fs.symlinkSync(real, alias, "junction");
  fs.writeFileSync(path.join(real, "private"), "keep");
  const folder = new Folder(real, { denied: ["private", "new"].map((name) => path.join(alias, name)) });
  assert.throws(() => folder.text("private"), No);
  assert.throws(() => folder.write("new/file", "changed"), No);
  assert.equal(fs.existsSync(path.join(real, "new")), false);
});

test("copies, checkpoints and Undo stay out of junctions", windows, async (t) => {
  const root = project(t);
  const cwd = path.join(root, "project");
  const store = path.join(root, "store");
  const other = path.join(root, "outside");
  const copy = path.join(root, "copy");
  const dir = path.join(cwd, "src");
  for (const place of [dir, store, other, copy]) fs.mkdirSync(place, { recursive: true });
  fs.writeFileSync(path.join(cwd, "readme"), "keep");
  fs.writeFileSync(path.join(dir, "a.txt"), "original");
  fs.writeFileSync(path.join(other, "a.txt"), "outside");
  const snapshots = new Snapshots(store);
  const before = await snapshots.take(cwd);
  fs.rmSync(dir, { recursive: true });
  fs.symlinkSync(other, dir, "junction");
  fs.linkSync(path.join(other, "a.txt"), path.join(cwd, "twin"));
  const after = await snapshots.take(cwd, before);
  const diff = await snapshots.diff(cwd, before, after);
  assert.match(diff, /-original/);
  assert.doesNotMatch(diff, /outside|twin/);
  await assert.rejects(snapshots.restore(cwd, before), /through a link/);
  await assert.rejects(snapshots.restore(cwd, before, ["src/a.txt"]), /through a link/);
  await assert.rejects(snapshots.transfer(cwd, cwd, after, before), /through a link/);
  assert.equal(fs.readFileSync(path.join(other, "a.txt"), "utf8"), "outside");
  execFileSync(process.execPath, [path.join(import.meta.dirname, "../server/copy.mjs"), cwd, copy]);
  assert.deepEqual(fs.readdirSync(copy), ["readme"]);
});

test("Windows keeps the whole diff even when the sandbox cuts off long output", windows, async (t) => {
  const root = project(t);
  const cwd = path.join(root, "work in progress");
  const dir = path.join(root, "store");
  fs.mkdirSync(cwd);
  const file = path.join(cwd, "notes.txt");
  const snapshots = walledSnapshots(dir, async (at, [command, ...args]) => {
    assert.ok(fs.existsSync(storeOf(dir, at)), "Windows must set permissions before starting git");
    return execFileSync(command, args, { cwd: at, encoding: "utf8", windowsHide: true }).slice(0, 4096);
  });
  fs.writeFileSync(file, "before\r\n");
  const before = await snapshots.take(cwd);
  fs.writeFileSync(file, "after\r\n".repeat(20_000));
  const after = await snapshots.take(cwd, before);
  const diff = await snapshots.diff(cwd, before, after);
  assert.equal(diff.match(/^\+after/gm).length, 20_000);
  assert.ok(fs.readdirSync(storeOf(dir, cwd)).every((name) => !name.startsWith("diff-")));
  await snapshots.restore(cwd, before);
  assert.equal(fs.readFileSync(file, "utf8"), "before\r\n");
});
