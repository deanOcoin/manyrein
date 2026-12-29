import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { readCalls, readEvents, tally } from "../server/toolcheck.mjs";
import { TOOLS, toolsFor } from "../web/toolbox.mjs";
import { ENGINE, call, examinee, mockHost, say, testApp } from "./helpers.mjs";

const live = { skip: ENGINE ? false : "the Codex engine is not installed; start the app once" };
const names = ({ body }) => body.tools.map((tool) => tool.function.name);
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("the engine's transcript tells what a tool did, also when nothing ran", () => {
  const line = (payload) => JSON.stringify({ type: "response_item", payload });
  const entry = (id, name, output, more = {}) => [
    line({ type: name === "apply_patch" ? "custom_tool_call" : "function_call", name, call_id: id, ...more }),
    line({
      type: name === "apply_patch" ? "custom_tool_call_output" : "function_call_output",
      call_id: id,
      output,
    }),
  ];
  const transcript = [
    ...entry(
      "1",
      "exec_command",
      "Chunk ID: 1\nWall time: 0.1 seconds\nProcess exited with code 1\nOutput:\npush rejected by user hook",
    ),
    ...entry("2", "exec_command", "failed to parse function arguments: missing field `cmd`"),
    ...entry(
      "3",
      "exec_command",
      'exec_command failed: CreateProcess { message: "Rejected(\\"rejected by user\\")" }',
    ),
    ...entry("4", "apply_patch", "Exit code: 0\nWall time: 0.1 seconds\nOutput:\nSuccess."),
    ...entry("5", "apply_patch", "apply_patch verification failed: Failed to find expected lines"),
    ...entry("6", "view_image", [{ type: "input_image", image_url: "data:" }]),
    ...entry("7", "view_image", "view_image is not allowed because you do not support image inputs"),
    ...entry("8", "read_file", "unsupported call: read_file"),
    ...entry("9", "greet", [{ type: "input_text", text: "Wall time: 1 seconds\nOutput:" }], {
      namespace: "mcp__hello",
    }),
    ...entry("10", "greet", [{ type: "input_text", text: "the server is down" }], {
      namespace: "mcp__hello",
    }),
    line({ type: "function_call", name: "exec_command", call_id: "11" }), // stopped before it had a result
    '{"type":"response_item","payload":{"type":"function_c', // a line that is still being written
  ].join("\n");
  const calls = readCalls(transcript, [
    { id: "10", type: "mcpToolCall", status: "failed", error: { message: "the server is down" } },
    { id: "9", type: "mcpToolCall", status: "completed" },
  ]);
  assert.deepEqual(
    calls.map(({ ok }) => ok),
    [true, false, undefined, true, false, true, false, false, true, false],
  );
  assert.deepEqual(tally(calls), {
    exec_command: {
      used: 2,
      failed: 1,
      why: "It called the tool with the wrong inputs: missing field `cmd`.",
    },
    apply_patch: { used: 2, failed: 1, why: "The lines it wanted to change are not in the file." },
    view_image: {
      used: 2,
      failed: 1,
      why: "view_image is not allowed because you do not support image inputs",
    },
    read_file: { used: 1, failed: 1, why: "There is no such tool." },
    mcp__hello: { used: 2, failed: 1, why: "the server is down" },
  });
});

test("a model on a ChatGPT plan is judged by events, because its tools hide in scripts", () => {
  const calls = readEvents([
    { type: "commandExecution", status: "completed", exitCode: 0 },
    { type: "commandExecution", status: "failed", exitCode: 1 }, // it ran and found an error
    { type: "commandExecution", status: "declined" },
    { type: "fileChange", status: "failed" },
    { type: "mcpToolCall", server: "my-tools", status: "failed", error: { message: "no such page" } },
    { type: "agentMessage", text: "Done." },
    { type: "plan" },
  ]);
  assert.deepEqual(tally(calls), {
    exec_command: { used: 2, failed: 0 },
    apply_patch: { used: 1, failed: 1, why: "It reported an error." },
    mcp__my_tools: { used: 1, failed: 1, why: "no such page" },
    update_plan: { used: 1, failed: 0 },
  });
  assert.deepEqual(
    toolsFor({ model: { plan: true, vision: true } }).map(({ id }) => id),
    ["exec_command", "apply_patch", "update_plan", "view_image"],
  );
});

test("the list shows exactly the tools that the engine sends", live, async (t) => {
  const host = await mockHost(() => say("Hi."), { models: ["mock-1", "blind"] });
  const { start, api, app, events } = await testApp(t, { one: host });
  app.hosts.model("one/blind").vision = false;
  const last = () => names(host.requests.at(-1)).sort();
  /** The tools that the Tools menu lists for the main conversation of a task. */
  const listed = (model, id) => {
    const task = app.tasks.get(id);
    return [
      ...toolsFor({ model })
        .filter(({ off }) => !off)
        .map((tool) => tool.id),
      ...app.tools.visible(task, task.lanes[0]),
    ].sort();
  };
  const sees = app.hosts.model("one/mock-1");

  const task = await start({ prompt: "Hi" });
  assert.deepEqual(last(), listed(sees, task.id));
  const context = (await api.history({ taskId: task.id })).findLast(
    ({ method }) => method === "context",
  ).params;
  assert.deepEqual(
    [context.model, context.tools.toSorted()],
    ["one/mock-1", last()],
    "and the task remembers what was sent",
  );
  const blind = await start({ prompt: "Hi", models: { main: "one/blind" } });
  assert.deepEqual(last(), listed({ vision: false }, blind.id));
  assert.ok(!last().includes("view_image"));
  const lead = await start({
    prompt: "Hi",
    mode: "lead",
    models: { main: "one/mock-1", helper: "one/blind" },
  });
  assert.deepEqual(last(), listed(sees, lead.id));
  assert.ok(last().includes("ask_helper"));
  const engagement = await api.saveEngagement({
    name: "Lab",
    kind: "lab",
    authorization: "Mine",
    scope: ["example.com"],
    confirmed: true,
  });
  const test = await start({ prompt: "Hi", engagementId: engagement.id });
  assert.deepEqual(last(), listed(sees, test.id));
  assert.ok(["report_finding", "check_ports"].every((id) => last().includes(id)));
  assert.ok(
    last().every((id) => TOOLS[id] ?? app.tools.get(id)?.name),
    "every tool has a name in plain words",
  );
  assert.deepEqual(events(task.id, "turn/receipt")[0].tools, {});
});

test("a check uses every tool for real and leaves nothing behind but the result", live, async (t) => {
  const host = await mockHost(examinee(), { models: ["mock-1", "blind"] });
  const { api, app, dataDir } = await testApp(t, { one: host });
  app.hosts.model("one/blind").vision = false;
  const before = fs
    .readdirSync(path.dirname(path.dirname(dataDir)))
    .filter((name) => name.startsWith("tool-check-")).length;
  const [all, blind] = [
    await api.testModel({ slug: "one/mock-1" }),
    await api.testModel({ slug: "one/blind" }),
  ];
  const passed = ({ proofs }) =>
    Object.entries(proofs).map(([id, { ok, why }]) => `${id}: ${ok ? "ok" : why}`);
  assert.deepEqual(passed(all), [
    "exec_command: ok",
    "write_stdin: ok",
    "apply_patch: ok",
    "update_plan: ok",
    "view_image: ok",
  ]);
  assert.deepEqual(passed(blind), [
    "exec_command: ok",
    "write_stdin: ok",
    "apply_patch: ok",
    "update_plan: ok",
  ]);
  assert.deepEqual([all.tools, all.security, all.json], [true, true, true]);
  const state = await api.state();
  assert.ok(state.toolbox["one/mock-1"].view_image.ok);
  assert.deepEqual([state.tasks, fs.readdirSync(path.join(dataDir, "tasks"))], [[], []]);
  assert.deepEqual(app.store.read("tasks.json"), []);
  assert.equal(
    fs
      .readdirSync(path.join(dataDir, "engine/sessions"), { recursive: true })
      .filter((name) => name.endsWith(".jsonl")).length,
    0,
  );
  assert.equal(
    fs.readdirSync(path.dirname(path.dirname(dataDir))).filter((name) => name.startsWith("tool-check-"))
      .length,
    before,
  );
  assert.ok(state.models.find(({ slug }) => slug === "one/blind").tested.at);
});

test("models on a ChatGPT plan stay in the list after a check", live, async (t) => {
  const { api, app, dataDir } = await testApp(t, { one: await mockHost(examinee()) });
  const plan = (models) => models.filter((model) => model.plan).length;
  fs.writeFileSync(path.join(dataDir, "engine/auth.json"), '{"tokens": {}}');
  app.engine.emit("notification", { method: "account/updated" });
  for (let i = 0; i < 100 && !app.signedIn(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  const before = plan((await api.state()).models);
  assert.ok(before > 3);
  const told = [];
  const { emit } = app;
  app.emit = (type, data) => (data.patch?.models && told.push(plan(data.patch.models)), emit(type, data));
  await api.testModel({ slug: "one/mock-1" });
  await api.refreshModels();
  assert.deepEqual(told, [before, before]);
});

test("closing the app in the middle of a check leaves nothing behind either", live, async (t) => {
  let respond = examinee();
  const host = await mockHost(
    async (body, n) => (n > 3 && (await new Promise((resolve) => setTimeout(resolve, 1000))), respond(body)),
  );
  const { api, app, cwd, dataDir, restart, idle } = await testApp(t, { one: host });
  api.testModel({ slug: "one/mock-1" }).catch(() => {});
  while (host.requests.length < 5) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(app.store.read("tasks.json").length, 1);
  const [{ cwd: practice }] = app.store.read("tasks.json");
  assert.ok(fs.existsSync(practice));
  const again = await restart();
  respond = () => say("Hi.");
  assert.deepEqual(fs.readdirSync(path.join(dataDir, "tasks")), []);
  assert.equal(
    fs
      .readdirSync(path.join(dataDir, "engine/sessions"), { recursive: true })
      .filter((name) => name.endsWith(".jsonl")).length,
    0,
  );
  assert.ok(!fs.existsSync(practice));
  const task = await again.api.newTask({ cwd, mode: "solo", models: { main: "one/mock-1" }, prompt: "Hi" });
  await idle(task.id);
  assert.deepEqual(
    app.store.read("tasks.json").map(({ id }) => id),
    [task.id],
  );
});

test("a check names what fails and why, and believes no claims", live, async (t) => {
  const host = await mockHost(
    examinee({ patch: "wrong lines", colors: (both) => both.toReversed().join(" "), plan: "skip" }),
  );
  const { api } = await testApp(t, { one: host });
  const { proofs, tools } = await api.testModel({ slug: "one/mock-1" });
  assert.equal(tools, true, "it can still run commands, so it stays in the list");
  assert.equal(proofs.apply_patch.why, "The lines it wanted to change are not in the file.");
  assert.match(proofs.update_plan.why, /did not use it/);
  assert.match(proofs.view_image.why, /could not say what is in it/);
});

test("a tool that the host refuses is not blamed on the model", live, async (t) => {
  const done = (text) => [
    {
      type: "response.output_item.done",
      item: { type: "message", role: "assistant", id: "m1", content: [{ type: "output_text", text }] },
    },
    {
      type: "response.completed",
      response: { id: "r1", usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 } },
    },
  ];
  const refuse = { status: 400, body: { error: { message: "Unsupported tool type: custom" } } };
  const host = await mockHost(
    (body) => (body.tools?.some(({ type }) => type !== "function") ? refuse : done("I did nothing.")),
    { usage: null },
  );
  const { api } = await testApp(t, { one: { ...host, wire: "responses" } });
  const { proofs, tools, json } = await api.testModel({ slug: "one/mock-1" });
  assert.match(proofs.apply_patch.why, /^This host refuses this kind of tool/);
  assert.match(proofs.exec_command.why, /did not use it/);
  assert.deepEqual([tools, json], [false, false]);
});

test("a host that refuses the security question can still pass the tool check", live, async (t) => {
  const take = examinee();
  const host = await mockHost((body, n) =>
    JSON.stringify(body).includes("SELECT * FROM notes")
      ? { status: 403, body: { error: { message: "flagged" } } }
      : take(body, n),
  );
  const { api } = await testApp(t, { one: host });
  const { proofs } = await api.testModel({ slug: "one/mock-1" });
  assert.ok(Object.values(proofs).every(({ ok }) => ok));
  const { tested } = (await api.state()).models.find(({ slug }) => slug === "one/mock-1");
  assert.deepEqual(
    [tested.tools, tested.security, tested.json],
    [true, undefined, undefined],
    "nothing is claimed about what was not answered",
  );
});

test("a host in trouble fails the check, not the tools", live, async (t) => {
  const host = await mockHost(() => ({ status: 402, body: { error: { message: "no credit left" } } }));
  const spare = await mockHost(examinee()); // the same model at another host must not take the check instead
  const { api } = await testApp(t, { one: host, two: spare });
  await assert.rejects(
    api.testModel({ slug: "one/mock-1" }),
    /balance does not cover this request.*no credit left/,
  );
  const state = await api.state();
  assert.deepEqual([state.toolbox, state.tasks, spare.requests.length], [{}, [], 0]);
  assert.equal(state.models.find(({ slug }) => slug === "one/mock-1").tools, true);
});

test("real work proves tools too, and shows what went wrong", live, async (t) => {
  const patch = (line) =>
    call("apply_patch", {
      input: `*** Begin Patch\n*** Update File: readme.md\n@@\n-${line}\n+hello\n*** End Patch`,
    });
  const turns = {
    Go: [
      call("exec_command", { cmd: "cat readme.md" }),
      call("read_file", { path: "readme.md" }),
      patch("nope"),
    ],
    Again: [patch("a"), patch("b"), patch("c")],
    Better: [patch("nope"), patch("hello")],
  };
  const host = await mockHost(({ messages }) => {
    const from = messages.findLastIndex(({ role, content }) => role === "user" && turns[content]);
    return (
      turns[messages[from].content][messages.slice(from).filter(({ role }) => role === "tool").length] ??
      say("Done.")
    );
  });
  const { start, send, events, api, restart } = await testApp(t, { one: host });
  const proof = async () =>
    Object.entries((await api.state()).toolbox["one/mock-1"]).map(([id, { ok }]) => [id, ok]);
  const task = await start({ prompt: "Go" });
  const [{ tools }] = events(task.id, "turn/receipt");
  assert.deepEqual(
    Object.entries(tools).map(([id, { used, failed }]) => [id, used, failed]),
    [
      ["exec_command", 1, 0],
      ["read_file", 1, 1],
      ["apply_patch", 1, 1],
    ],
  );
  assert.deepEqual(
    await proof(),
    [["exec_command", true]],
    "one mistake says nothing about a tool, and read_file does not exist",
  );
  await send(task.id, "Again");
  assert.deepEqual(
    await proof(),
    [
      ["exec_command", true],
      ["apply_patch", false],
    ],
    "a whole turn of failures does",
  );
  await send(task.id, "Better");
  assert.deepEqual(await proof(), [
    ["exec_command", true],
    ["apply_patch", true],
  ]);
  const { toolbox } = await api.state();
  const again = await restart();
  assert.deepEqual((await again.api.state()).toolbox, toolbox);
});

test("a spare host that did the work proves nothing about the one that was down", live, async (t) => {
  const down = await mockHost(() => ({ status: 503, body: {} }));
  const spare = await mockHost((_body, n) =>
    n === 1 ? call("exec_command", { cmd: "echo hi" }) : say("Done."),
  );
  const { start, api, events } = await testApp(t, { one: down, two: spare });
  const task = await start({ prompt: "Go" });
  assert.equal(events(task.id, "turn/receipt")[0].tools.exec_command.used, 1);
  assert.deepEqual((await api.state()).toolbox, {});
});

test("a model that cannot see gets no pictures when it takes turns with one that can", live, async (t) => {
  const host = await mockHost(
    (body, n) => (n === 1 ? call("view_image", { path: "pic.png" }) : say("A red dot.")),
    { models: ["mock-1", "blind"] },
  );
  const { start, app, cwd } = await testApp(t, { one: host });
  app.hosts.model("one/blind").vision = false;
  fs.writeFileSync(path.join(cwd, "pic.png"), Buffer.from(PIXEL, "base64"));
  await start({ prompt: "Look", mode: "mix", models: { main: "one/mock-1", second: "one/blind" } });
  const [first, second] = host.requests;
  assert.deepEqual([first.body.model, second.body.model], ["mock-1", "blind"]);
  assert.ok(!JSON.stringify(second.body).includes("image_url"));
  assert.match(JSON.stringify(second.body.messages), /this model cannot see pictures/);
  assert.deepEqual(
    [names(first).includes("view_image"), names(second).includes("view_image")],
    [true, false],
  );
});
