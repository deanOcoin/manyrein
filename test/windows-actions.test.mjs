import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { toolBench } from "./helpers.mjs";

const windows = { skip: process.platform !== "win32" };
test("a local tool check leaves the Windows sandbox offline", windows, async (t) => {
  const { app, cwd } = await toolBench(t);
  const access = [];
  app.security.run = async (_task, _command, options) => {
    access.push(options.access);
    return { exitCode: 0, stdout: "All good", stderr: "" };
  };
  assert.ok((await app.tools.check("run_tests", { cwd })).ok);
  assert.deepEqual(access, ["edit"]);
});

test("Windows search finds text and names and stays out of private folders", windows, async (t) => {
  // Windows keeps its temporary folder under AppData, which search must skip.
  const { app, use } = await toolBench(t);
  const root = fs.mkdtempSync(path.resolve("search test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
  const cwd = path.join(root, "project");
  fs.mkdirSync(path.join(cwd, "my paper"), { recursive: true });
  fs.mkdirSync(path.join(cwd, ".git"));
  fs.writeFileSync(path.join(cwd, "my paper", "draft.txt"), "Café central");
  fs.writeFileSync(path.join(cwd, "café notes.txt"), "other");
  fs.writeFileSync(path.join(cwd, ".git", "secret"), "Café central");
  fs.writeFileSync(path.join(cwd, ".env"), "Café central");
  app.store.dir = path.join(root, "data");
  fs.mkdirSync(app.store.dir);
  const search = (args) => use("find_on_computer", { inside: cwd, words: "CAFÉ", ...args });
  const byName = await search({ name_only: true });
  assert.match(byName, /café notes\.txt/);
  assert.doesNotMatch(byName, /draft/);
  const byText = await search({});
  assert.match(byText, /draft\.txt/);
  assert.doesNotMatch(byText, /central|secret|\.env/);
  fs.writeFileSync(path.join(app.store.dir, "café.json"), "{}");
  fs.symlinkSync(app.store.dir, path.join(cwd, "other"), "junction");
  assert.doesNotMatch(await search({ inside: root }), /café\.json/);
  await assert.rejects(search({ inside: app.store.dir }), /folder/);
});

test("a shortcut calls the same tools and only the user can save it", windows, async (t) => {
  const { app, cwd, use } = await toolBench(t);
  const seen = [];
  app.computer.type = async (_context, { text }) => {
    seen.push(text);
    return "Typed.";
  };
  const steps = JSON.stringify([{ action: "type", value: "Hello {{input}}" }]);
  await use("run_windows_actions", { steps, save_as: "Greeting" });
  assert.equal(await use("run_shortcut"), "Greeting");
  await use("run_shortcut", { name: "Greeting", input: "Zoë" });
  assert.deepEqual(seen, ["Hello {{input}}", "Hello Zoë"]);
  const task = { id: "a", access: "edit", mode: "solo", cwd };
  const lane = { cwd, key: "main", model: "one/test" };
  const run = (id, args) => app.tools.call(task, lane, id, args, {});
  await assert.rejects(run("run_windows_actions", { steps, save_as: "Other" }), /Only you/);
  app.tasks.leave = async () => false;
  await assert.rejects(run("run_shortcut", { name: "Greeting" }), /did not allow/);
  app.settings.tools = { computer_type: "off" };
  await assert.rejects(run("run_shortcut", { name: "Greeting" }), /cannot use/);
  await assert.rejects(use("run_windows_actions", { steps: '[{"action":"run_shortcut"}]' }), /actions/);
  await assert.rejects(
    use("run_windows_actions", {
      steps: '[{"action":"click","element":12}]',
      save_as: "Old window",
    }),
    /Numbers and positions/,
  );
  assert.equal(seen.length, 2);
});
