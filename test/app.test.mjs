import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { SH, call, live, mockHost, say, sh, testApp, think, until } from "./helpers.mjs";

const answers =
  (...list) =>
  (_body, n) =>
    list[Math.min(n, list.length) - 1];

test("a full turn on a chat-only host: thinking, a command, a patch, a receipt", live, async (t) => {
  const patch = "*** Begin Patch\n*** Add File: hello.txt\n+hi\n*** End Patch";
  const host = await mockHost(
    answers(
      [think("Let me look."), ...call("exec_command", { cmd: "cat readme.md; which rg" })],
      [think("Now write."), ...call("apply_patch", { input: patch })],
      say("Done. I created hello.txt."),
    ),
  );
  const { start, events, cwd } = await testApp(t, { one: host });
  const task = await start({ prompt: "Say hi" });

  assert.equal(fs.readFileSync(path.join(cwd, "hello.txt"), "utf8"), "hi\n");
  const items = events(task.id, "item/completed").map(({ item }) => item);
  const command = items.find((item) => item.type === "commandExecution");
  assert.match(command.aggregatedOutput, /hello\r?\n.*rg/s);
  assert.ok(items.some((item) => item.type === "fileChange"));

  // The host gets its own thinking and its own call ids back unchanged.
  const { body, headers } = host.requests.at(-1);
  const [first, result] = body.messages.filter((m) => m.role !== "system" && m.role !== "user");
  assert.equal(first.reasoning_content, "Let me look.");
  assert.equal(first.tool_calls[0].id, "functions.exec_command:0");
  assert.equal(result.tool_call_id, "functions.exec_command:0");
  assert.equal(headers.authorization, "Bearer key-for-one-0123456789");
  const sent = JSON.stringify([body, headers]);
  assert.ok(!/installation_id|thread_id|client_metadata|x-codex/.test(sent), "engine ids leaked");
  // The engine describes its tools for PowerShell in more words.
  const most = process.platform === "win32" ? 16_000 : 14_500;
  assert.ok(sent.length < most, `the fixed prompt grew to ${sent.length} bytes, which every step pays for`);

  const [receipt] = events(task.id, "turn/receipt");
  assert.equal(receipt.requests, 3);
  // 600 fresh + 400 cached input at $1, 100 output at $10, three times.
  assert.ok(Math.abs(receipt.cost - 0.006) < 1e-9, String(receipt.cost));
  const [finished] = events(task.id, "run/finished");
  assert.deepEqual(
    finished.files.map(({ at, ...file }) => (assert.ok(at), file)),
    [{ path: "hello.txt", added: 1, removed: 0 }],
  );
});

test("a budget cap limits the next answer and then stops the task", live, async (t) => {
  // Each answer costs $0.0016 (600 fresh, 400 cached, 100 out).
  const host = await mockHost((_body, n) => call("exec_command", { cmd: `echo ${n}` }), {
    price: { in: 1, out: 10 },
  });
  const { start, events, api, app, idle } = await testApp(t, { one: host });
  const task = await start({ prompt: "Never stop", cap: 0.05 }); // the last answer must be able to use $0.04 of it
  await api.answer({ key: app.tasks.pending()[0].key, decision: "decline" });
  await new Promise((resolve) => setTimeout(resolve, 200));
  await idle(task.id);
  const [{ turn }] = events(task.id, "turn/completed");
  assert.equal(turn.status, "failed");
  assert.match(turn.error.message, /Budget cap reached: \$0\.0\d of \$0\.05/);
  assert.ok(task.spent <= 0.05, `spent ${task.spent}`);
  const sizes = host.requests.map(({ body }) => body.max_tokens);
  assert.ok(sizes.at(-1) < sizes[0], "the allowed answer shrinks with the budget");
});

test("secrets are masked for the host but still work in commands", live, async (t) => {
  const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  let placeholder;
  const host = await mockHost((body, n) => {
    if (n === 1) return call("exec_command", { cmd: "cat .env" });
    if (n === 2) {
      placeholder = JSON.stringify(body.messages).match(/\[\[masked-github-token-[0-9a-f]+\]\]/)?.[0];
      return call(
        "exec_command",
        { cmd: sh(`printf %s '${placeholder}' > copy.txt`) },
        "functions.exec_command:0",
      );
    }
    return say("Copied.");
  });
  const { start, cwd } = await testApp(t, { one: host });
  fs.writeFileSync(path.join(cwd, ".env"), `TOKEN=${secret}\n`);
  await start({ prompt: "Copy the token" });
  assert.ok(placeholder, "the host saw a placeholder");
  assert.equal(fs.readFileSync(path.join(cwd, "copy.txt"), "utf8"), secret);
  assert.ok(!JSON.stringify(host.requests).includes(secret), "the secret never left");
});

test("a model that repeats itself is warned, then stopped", live, async (t) => {
  const host = await mockHost(() => call("exec_command", { cmd: "cat missing.txt" }));
  const { start, events } = await testApp(t, { one: host });
  const task = await start({ prompt: "Loop" });
  assert.match(events(task.id, "turn/completed")[0].turn.error.message, /Stopped a loop/);
  assert.equal(host.requests.length, 8);
  assert.match(JSON.stringify(host.requests[3].body.messages.at(-1)), /made this exact tool call 3 times/);
});

test("when a host is down, the same model continues on another one", live, async (t) => {
  const down = await mockHost(() => ({ status: 503, body: { error: { message: "overloaded" } } }));
  const up = await mockHost(() => say("Hello from the spare."));
  const { start, events } = await testApp(t, { one: down, two: up });
  const task = await start({ prompt: "Hi" });
  assert.equal(events(task.id, "turn/completed")[0].turn.status, "completed");
  const [moved] = events(task.id, "app/rerouted");
  assert.deepEqual([moved.from, moved.to], ["one", "two"]);
  assert.match(moved.reason, /overloaded/);
});

test("host errors reach the user in plain words, without retries", live, async (t) => {
  const host = await mockHost(() => ({ status: 401, body: { error: { message: "invalid key" } } }));
  const { start, events } = await testApp(t, { one: host }, { failover: false });
  const task = await start({ prompt: "Hi" });
  assert.match(
    events(task.id, "turn/completed")[0].turn.error.message,
    /did not accept your API key.*invalid key/,
  );
  assert.equal(host.requests.length, 1);
});

test("an empty answer is retried, and missing usage is estimated", live, async (t) => {
  const host = await mockHost(
    (_body, n) => (n === 1 ? [{ choices: [{ delta: {}, finish_reason: "stop" }] }] : say("Second try.")),
    { usage: null },
  );
  const { start, send, app, events } = await testApp(t, { one: host });
  const task = await start({ prompt: "Hi" });
  assert.equal(events(task.id, "turn/completed")[0].turn.status, "completed");
  const [receipt] = events(task.id, "turn/receipt");
  assert.ok(receipt.input > 500, "input was estimated");
  assert.ok(receipt.cost > 0);

  app.snapshots.take = async () => assert.fail("git is not installed");
  await send(task.id, "Again");
  assert.equal(
    events(task.id, "run/finished")[1].status,
    "done",
    "no checkpoint, no undo, but the work goes on",
  );
  assert.ok(events(task.id, "run/step").some(({ noUndo }) => noUndo === "git is not installed"));
});

test("a summary keeps the tools in place and replaces the old conversation", live, async (t) => {
  const host = await mockHost((body, n) => {
    if (n === 1) return call("exec_command", { cmd: "echo old-output" });
    return say(
      String(body.messages.at(-1).content).includes("handoff summary") ? "SUMMARY: echoed once." : "Fine.",
    );
  });
  const { start, send, api } = await testApp(t, { one: host });
  const task = await start({ prompt: "Go" });
  await api.compact({ taskId: task.id });
  const [before, summary] = host.requests.slice(-2).map(({ body }) => body);
  assert.deepEqual(summary.tools, before.tools);
  assert.deepEqual(
    summary.messages.slice(0, before.messages.length),
    before.messages,
    "the cached start is unchanged",
  );
  await send(task.id, "Next");
  const later = JSON.stringify(host.requests.at(-1).body.messages);
  assert.match(later, /This is your own summary[\s\S]*SUMMARY: echoed once/);
  assert.ok(!later.includes("old-output"));
});

test("full access has no sandbox, so every command waits for the user", live, async (t) => {
  const host = await mockHost((_body, n) =>
    n <= 2 ? call("exec_command", { cmd: sh(`echo ${n} >> ../outside.txt`) }) : say("Done."),
  );
  const { start, api, app, idle, root } = await testApp(t, { one: host });
  const outside = path.join(root, "outside.txt");
  const task = await start({ prompt: "Write outside", access: "full" });
  assert.equal(task.status, "waiting");
  assert.equal(fs.existsSync(outside), false);
  await api.answer({ key: app.tasks.pending()[0].key, decision: "accept" });
  await until(() => app.tasks.pending()[0]);
  assert.equal(fs.readFileSync(outside, "utf8"), "1\n");
  await api.answer({ key: app.tasks.pending()[0].key, decision: "decline" });
  await idle(task.id);
  assert.equal(fs.readFileSync(outside, "utf8"), "1\n", "a refused command does not run");
});

test("allowed for this task means the script as you saw it", live, async (t) => {
  const change = sh("echo 'echo changed >> log.txt' > go.sh");
  const steps = [`${SH} go.sh`, `${SH} go.sh`, change, `${SH} go.sh`];
  const host = await mockHost((_body, n) =>
    n <= 4 ? call("exec_command", { cmd: steps[n - 1] }, `c:${n}`) : say("Done."),
  );
  const { start, api, app, idle, cwd } = await testApp(t, { one: host });
  fs.writeFileSync(path.join(cwd, "go.sh"), "echo ran >> log.txt\n");
  const task = await start({ prompt: "Go", access: "full" });
  const asked = [];
  while (app.tasks.get(task.id).status === "waiting") {
    const [{ key, params }] = app.tasks.pending();
    asked.push(params.command.includes("changed") ? "write" : "run");
    await api.answer({ key, decision: asked.length === 3 ? "decline" : "acceptForSession" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await idle(task.id);
  }
  assert.deepEqual(
    asked,
    ["run", "write", "run"],
    "not asked for the second run, but again once the script changed",
  );
  assert.equal(fs.readFileSync(path.join(cwd, "log.txt"), "utf8"), "ran\nran\n");
});

test("pictures reach the model, and a message can steer a running task", live, async (t) => {
  const pixel =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const host = await mockHost(async (_body, n) => {
    if (n > 1) return say("Understood.");
    await new Promise((resolve) => setTimeout(resolve, 900));
    return call("exec_command", { cmd: "echo one" });
  });
  const { api, app, cwd, idle, events } = await testApp(t, { one: host });
  const task = await api.newTask({
    cwd,
    mode: "solo",
    models: { main: "one/mock-1" },
    prompt: "Look",
    images: [pixel],
  });
  await until(() => host.requests.length); // before that, the message would become the next request
  await api.send({ taskId: task.id, text: "Use French, please" });
  await idle(task.id);
  const first = host.requests[0].body.messages.at(-1).content;
  assert.ok(first.some((part) => part.image_url?.url.startsWith("data:image/png")));
  assert.match(JSON.stringify(host.requests.at(-1).body.messages), /Use French, please/);
  assert.equal(events(task.id, "run/started").length, 1, "steering does not start a second run");
  assert.equal(app.tasks.get(task.id).status, "idle");
});

test("a task survives closing the app in the middle and picks up where it was", live, async (t) => {
  const host = await mockHost(async (_body, n) => {
    if (n === 1) return call("exec_command", { cmd: "echo first-result" });
    if (n === 2) await new Promise((resolve) => setTimeout(resolve, 5000));
    return say("Continued.");
  });
  const { api, cwd, events, restart, send } = await testApp(t, { one: host });
  const task = await api.newTask({ cwd, mode: "solo", models: { main: "one/mock-1" }, prompt: "Begin" });
  await until(() => host.requests.length > 1);
  await restart(); // while the second answer is still pending
  const [stopped] = events(task.id, "run/finished");
  assert.equal(stopped.status, "stopped");
  assert.match(stopped.error, /closed while this was running/);
  const after = await send(task.id, "Go on");
  assert.equal(after.status, "idle");
  assert.equal(events(task.id, "run/finished").at(-1).status, "done");
  assert.match(JSON.stringify(host.requests.at(-1).body.messages), /first-result[\s\S]*Go on/);
});

test("closing the app while a task still gets ready is no failure either", live, async (t) => {
  const host = await mockHost(() => say("Hi."));
  const { api, cwd, events, restart, send } = await testApp(t, { one: host });
  const task = await api.newTask({ cwd, mode: "solo", models: { main: "one/mock-1" }, prompt: "Begin" });
  await restart();
  assert.equal(host.requests.length, 0);
  const runs = events(task.id, "run/finished");
  assert.deepEqual(
    runs.map(({ status }) => status),
    ["stopped"],
  );
  assert.match(runs[0].error, /closed while this was running/);
  await send(task.id, "Go on");
  assert.equal(events(task.id, "run/finished").at(-1).status, "done");
});

test("after a crash the engine comes back by itself, however often it crashed", live, async (t) => {
  const host = await mockHost(() => say("Hi."));
  const { start, send, app, events } = await testApp(t, { one: host });
  const task = await start({ prompt: "Hello" });
  for (let i = 0; i < 4; i++) {
    const gone = once(app.engine, "exit");
    app.engine.stop();
    await gone;
    if (i < 3) await app.engineUp();
  }
  assert.ok(!app.engine.running, "after four crashes in a minute it waits for you");
  await send(task.id, "Still there?");
  assert.deepEqual(
    events(task.id, "run/finished").map((run) => [run.status, Boolean(run.after)]),
    [
      ["done", true],
      ["done", true],
    ],
  );

  const { diff } = app.snapshots;
  app.snapshots.diff = (...args) => {
    const result = diff(...args);
    if (events(task.id, "turn/completed").length < 3) return result;
    app.snapshots.diff = diff;
    app.engine.stop(); // in the very last step of the run
    return result;
  };
  await send(task.id, "And now?");
  assert.deepEqual(
    events(task.id, "run/finished").map((run) => [run.status, run.files?.length]),
    [
      ["done", 0],
      ["done", 0],
      ["done", 0],
    ],
  );
});

test("a host that never hangs up does not block the turn", live, async (t) => {
  const host = await mockHost(() => Object.assign(say("Finished."), { hang: true }));
  const { start, events } = await testApp(t, { one: host });
  const task = await start({ prompt: "Hi" });
  const [receipt] = events(task.id, "turn/receipt");
  assert.ok(receipt.ms < 2500, `took ${receipt.ms} ms`);
  assert.ok(receipt.cost > 0);
});

test("an extra tool asks first, works on chat hosts, and is off in engagements", live, async (t) => {
  const offered = (body) => body.tools.find((tool) => tool.function.name.endsWith("greet"))?.function;
  const host = await mockHost((body) => {
    const isNew = body.messages.at(-1).role === "user";
    return isNew && offered(body) ? call(offered(body).name, { name: "Ada" }) : say("Done.");
  });
  const { start, api, app, idle } = await testApp(t, { one: host });
  await api.saveServer({
    name: "hello",
    target: `node ${path.join(import.meta.dirname, "tool-server.mjs")}`,
  });
  const [status] = await api.serverStatus();
  assert.deepEqual([status.name, status.tools], ["hello", ["greet"]]);

  const task = await start({ prompt: "Greet Ada" });
  assert.equal(task.status, "waiting");
  const [request] = app.tasks.pending();
  assert.equal(request.params._meta.tool_name, "greet");
  await api.answer({ key: request.key, decision: "accept" });
  await idle(task.id);
  assert.match(JSON.stringify(host.requests.at(-1).body.messages), /Hello, Ada!/);
  assert.deepEqual(
    offered(host.requests[0].body).parameters,
    { type: "object", properties: { name: { type: "string" } } },
    "only keywords every host accepts",
  );

  const engagement = await api.saveEngagement({
    name: "Lab",
    kind: "lab",
    authorization: "Mine",
    scope: ["example.com"],
    confirmed: true,
  });
  await start({ prompt: "Again", engagementId: engagement.id });
  assert.equal(offered(host.requests.at(-1).body), undefined);

  await api.removeServer({ name: "hello" });
  await start({ prompt: "Once more" });
  assert.equal(offered(host.requests.at(-1).body), undefined);
});

test(
  "a command left running is shown and can be ended, and messages can wait their turn",
  live,
  async (t) => {
    const last = (body) => body.messages.filter((m) => m.role === "user").at(-1).content;
    const host = await mockHost(async (body) => {
      if (last(body) !== "Serve") return say(`Heard: ${last(body)}`);
      if (body.messages.at(-1).role === "tool") return say("It is running.");
      return call("exec_command", {
        cmd: sh("while true; do date >> beat.txt; sleep 0.2; done"),
        yield_time_ms: 600,
      });
    });
    const { start, api, app, cwd, events, idle } = await testApp(t, { one: host });
    const size = () => fs.statSync(path.join(cwd, "beat.txt")).size;
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const task = await api.newTask({ cwd, mode: "solo", models: { main: "one/mock-1" }, prompt: "Serve" });
    await api.queue({ taskId: task.id, text: "First" });
    await api.queue({ taskId: task.id, text: "Second" });
    await api.unqueue({ taskId: task.id, id: app.tasks.get(task.id).queue[0].id });
    let seen = false; // a page opened now must show the running command
    for (let i = 0; i < 200 && events(task.id, "run/finished").length < 2; i++) {
      seen ||= (await api.history({ taskId: task.id })).some(
        ({ method, params }) => method === "item/started" && params.item.command?.includes("beat.txt"),
      );
      await wait(100);
    }
    assert.ok(seen);
    await idle(task.id);
    assert.match(JSON.stringify(events(task.id, "item/completed").at(-1)), /Heard: Second/);
    assert.deepEqual(app.tasks.get(task.id).queue, []);

    await wait(300);
    const [left] = app.tasks.get(task.id).background;
    assert.match(left.command, /^'?while true; do date/);
    await api.endBackground({ taskId: task.id, processId: left.processId });
    assert.deepEqual(app.tasks.get(task.id).background, []);
    const before = size();
    await wait(700);
    assert.equal(size(), before, "it really ended");
  },
);
