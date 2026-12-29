import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { ENGINE, call, mockHost, say, testApp, toolBench } from "./helpers.mjs";

const live = { skip: ENGINE ? false : "the Codex engine is not installed; start the app once" };
const names = ({ body }) => body.tools.map((tool) => tool.function.name);
const results = ({ body }) =>
  body.messages.filter(({ role }) => role === "tool").map(({ content }) => content);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("every tool says what it is for, and what it says fits", async (t) => {
  const { app } = await toolBench(t);
  const ids = new Set();
  const engine =
    /^(?:exec_command|write_stdin|apply_patch|update_plan|view_image|web_search|tool_search|exec|wait|shell|sleep|spawn_agent)$|^mcp/;
  for (const pack of app.tools.view()) {
    assert.ok(pack.name && pack.about && pack.icon, pack.id);
    for (const { id, input, required } of pack.tools) {
      const tool = app.tools.get(id);
      assert.match(id, /^[a-z][a-z0-9_]{2,40}$/);
      assert.ok(!ids.has(id) && !engine.test(id), `${id} is taken`);
      ids.add(id);
      assert.ok(tool.about.length > 20 && /[.]$/.test(tool.about), `${id} needs a sentence for people`);
      assert.ok(
        tool.description.length > 20 && tool.description.length < 900,
        `${id}: ${tool.description.length} characters go out with every step`,
      );
      assert.ok(
        ["none", "folder", "lookup", "web", "target", "browser", "computer", "linux"].includes(tool.reach),
        id,
      );
      assert.ok(tool.reach !== "lookup" || tool.asks?.length, `${id} does not say whom it asks`);
      assert.ok(
        required.every((name) => input[name]),
        id,
      );
      assert.ok(
        !tool.sample || Object.keys(tool.sample).every((name) => input[name]),
        `${id}: its sample does not fit`,
      );
      assert.ok(!tool.expect || tool.sample, id);
    }
  }
  assert.ok(ids.size >= 14);
});

test("every tool that works offline gives the right answer to its own sample", async (t) => {
  const { app, cwd, engagementId } = await toolBench(t);
  fs.cpSync(new URL("../server/samples", import.meta.url), cwd, { recursive: true });
  const offline = app.tools
    .view()
    .flatMap((pack) => pack.tools)
    .filter((tool) => tool.checks && ["none", "folder"].includes(tool.reach) && !tool.needs);
  assert.ok(offline.length > 35, String(offline.length));
  for (const { id, engagement } of offline)
    assert.deepEqual(
      [id, await app.tools.check(id, { cwd, engagementId: engagement ? engagementId : undefined })],
      [id, { ok: true, why: undefined }],
    );
  assert.equal(app.tools.status().transform_text.ok, true);
});

test("a model gets the tools that are on, and can take out more by itself", live, async (t) => {
  const host = await mockHost(
    (body) =>
      [
        call("find_tools", { need: "decode base64 text" }),
        call("transform_text", { text: "aGVsbG8=", steps: ["from-base64"] }, "t:1"),
        say("It says hello."),
      ][results({ body }).length],
  );
  const { start, app, api } = await testApp(t, { one: host });
  await start({ prompt: "Decode it" });
  const [first, second, third] = host.requests;
  assert.ok(names(first).includes("find_tools") && !names(first).includes("transform_text"));
  assert.match(
    first.body.tools.find((tool) => tool.function.name === "find_tools").function.description,
    /Encoding and crypto: .*transform_text/,
  );
  assert.match(results(second)[0], /You can call these now:[\s\S]*transform_text/);
  assert.ok(names(second).includes("transform_text"));
  assert.equal(results(third)[1], "hello");

  app.settings.packs = { decode: "always", help: "off" };
  await start({ prompt: "Again" });
  assert.ok(
    names(host.requests.at(-1)).includes("hash_data") && !names(host.requests.at(-1)).includes("save_note"),
  );
  app.settings.tools = { hash_data: "off" };
  await start({ prompt: "Again" });
  assert.ok(!names(host.requests.at(-1)).includes("hash_data"));
  assert.ok((await api.state()).toolStatus.transform_text.ok);
});

test("a question to you waits, and your own words go back to the model", live, async (t) => {
  const host = await mockHost((body) =>
    results({ body }).length
      ? say("Thanks.")
      : call("ask_you", { question: "Which database?", options: ["Postgres", "SQLite"] }),
  );
  const { api, app, cwd, idle } = await testApp(t, { one: host });
  const task = await api.newTask({ cwd, prompt: "Set it up", mode: "solo", models: { main: "one/mock-1" } });
  for (let i = 0; i < 200 && !app.tasks.pending().length; i++) await wait(25);
  const [question] = app.tasks.pending();
  assert.deepEqual(
    [question.method, question.params],
    ["app/question", { question: "Which database?", options: ["Postgres", "SQLite"] }],
  );
  await api.answer({ key: question.key, decision: "accept", text: "Neither, use a file" });
  await wait(50);
  await idle(task.id);
  assert.equal(results(host.requests.at(-1))[0], "The user answered: Neither, use a file");
});

test("notes stay with the folder, and secrets do not get into them", async (t) => {
  const { use, app } = await toolBench(t);
  assert.equal(await use("read_notes"), "There are no notes yet.");
  assert.equal(
    await use("save_note", {
      note: "Run the tests with make check. The token is ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      topic: "tests",
    }),
    "Noted.",
  );
  const notes = await use("read_notes", { about: "tests" });
  assert.match(notes, /\[tests\] Run the tests with make check/);
  assert.ok(!notes.includes("ghp_"));
  assert.equal(await use("read_notes", { about: "deployment" }), "No note mentions that.");
  assert.ok(app.tools.status().save_note.ok);
});

test("tools stay in the folder and in the scope", async (t) => {
  const { use, app, cwd, root, engagementId } = await toolBench(t, { "a.txt": "hello" });
  fs.writeFileSync(path.join(root, "outside.txt"), "secret");
  fs.symlinkSync(path.join(root, "outside.txt"), path.join(cwd, "link.txt"));
  assert.match(await use("hash_data", { file: "a.txt" }), /2cf24dba/);
  for (const file of ["link.txt", "../outside.txt", path.join(root, "outside.txt"), "/etc/passwd"])
    await assert.rejects(use("hash_data", { file }), /outside the project folder/, file);

  const server = http.createServer((_req, res) => res.end("ok")).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  assert.match(
    await use("check_ports", { host: "127.0.0.1", ports: String(server.address().port) }),
    /open: \d+/,
  );
  await assert.rejects(use("check_ports", { host: "192.0.2.1", ports: "80" }), /not in scope/);
  const log = app.security.evidence(engagementId);
  assert.deepEqual(
    log.map(({ command, exitCode }) => [command.split(" ")[0], exitCode]),
    [
      ["check_ports", 0],
      ["check_ports", 1],
    ],
  );
  assert.equal(app.security.checkEvidence(engagementId), -1);
  await assert.rejects(
    app.tools.tryOut("check_ports", { host: "127.0.0.1", ports: "80" }, { cwd }),
    /needs a security engagement/,
  );
});
