import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { readKeys } from "../server/computer.mjs";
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

test(
  "a model learns why it cannot have a tool, instead of looking for it again and again",
  live,
  async (t) => {
    const host = await mockHost((body) =>
      results({ body }).length
        ? say("Pity.")
        : call("find_tools", { need: "score_severity or make_picture" }),
    );
    const { start } = await testApp(t, { one: host });
    await start({ prompt: "Score it" });
    const [said] = results(host.requests.at(-1));
    assert.match(said, /^Not available in this task[^\n]*\nscore_severity: It is switched off here\.\n/);
    assert.match(said, /make_picture: It needs a key for NanoGPT\./);
  },
);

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

const clangd = spawnSync("sh", ["-c", "command -v clangd"]).status === 0;
test(
  "a rename in C reaches headers and files that nobody has opened",
  { skip: !ENGINE ? "needs the Codex engine" : !clangd && "needs clangd" },
  async (t) => {
    const { api, cwd } = await testApp(t, {});
    const write = (name, text) => fs.writeFileSync(path.join(cwd, name), text);
    const read = (name) => fs.readFileSync(path.join(cwd, name), "utf8");
    write("price.h", "double add_tax(double price);\n");
    write("price.c", '#include "price.h"\ndouble add_tax(double price) { return price * 1.2; }\n');
    write("main.c", '#include "price.h"\n// add_tax is tested\nint main(void) { return (int)add_tax(1); }\n');
    const use = async (id, args) => (await api.tryTool({ id, args, cwd })).text;
    const found = await use("code_intel", { action: "references", file: "price.c", symbol: "add_tax" });
    assert.match(found, /^3 places in 3 files/);
    const said = await use("rename_symbol", { file: "price.c", symbol: "add_tax", new_name: "with_tax" });
    assert.match(said, /in 3 files/);
    assert.match(said, /add_tax is still in main\.c\./, "in the comment");
    assert.match(read("price.h"), /with_tax/);
    assert.match(read("main.c"), /\)with_tax\(1\)/);
    assert.ok(!fs.existsSync(path.join(cwd, ".cache")), "nothing else is left in the project");
  },
);

test("a picture gets the ending of what it is", async (t) => {
  const { app, use, cwd } = await toolBench(t, { "old.jpg": "x" });
  app.hosts.key = () => "key-0123456789";
  let paid = 0;
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
  t.mock.method(globalThis, "fetch", async () => {
    paid++;
    return Response.json({ data: [{ b64_json: jpeg.toString("base64") }] });
  });
  const make = (file) => use("make_picture", { description: "a leaf", file });
  assert.match(await make("leaf.png"), /^Saved as leaf\.jpg .*JPEG/);
  assert.deepEqual(fs.readFileSync(path.join(cwd, "leaf.jpg")), jpeg);
  assert.ok(!fs.existsSync(path.join(cwd, "leaf.png")));
  assert.match(await make("tree.jpg"), /^Saved as tree\.jpg \([^)]*\)\.$/);
  assert.equal(paid, 2);
  await assert.rejects(make("old.png"), /"old\.jpg" exists already/);
  assert.equal(paid, 2, "nothing is paid for a name that is taken");
});

test("keys can be named by the character they type", () => {
  const [shift, cmd] = [0x20000, 0x100000];
  assert.deepEqual(readKeys("*"), { code: readKeys("8").code, flags: shift });
  assert.deepEqual(readKeys("+"), { code: readKeys("=").code, flags: shift });
  assert.deepEqual(readKeys("?"), { code: readKeys("/").code, flags: shift });
  assert.deepEqual(readKeys("cmd++"), { code: readKeys("=").code, flags: cmd });
  assert.deepEqual(readKeys("cmd+shift+s"), { code: readKeys("s").code, flags: cmd | shift });
  assert.throws(() => readKeys("hello"), /is not a key/);
});
