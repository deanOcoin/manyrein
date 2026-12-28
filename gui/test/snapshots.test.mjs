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
