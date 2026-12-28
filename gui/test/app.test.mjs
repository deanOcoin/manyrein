import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ENGINE, call, mockHost, say, testApp, think } from "./helpers.mjs";

const live = { skip: ENGINE ? false : "the Codex engine is not installed; run npm start once" };
const answers = (...list) => (_body, n) => list[Math.min(n, list.length) - 1];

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
  assert.match(command.aggregatedOutput, /hello\n.*rg/s);
  assert.ok(items.some((item) => item.type === "fileChange"));

  // The host sees its own thinking and its own call ids again, unchanged.
  const { body, headers } = host.requests.at(-1);
  const [first, result] = body.messages.filter((m) => m.role !== "system" && m.role !== "user");
  assert.equal(first.reasoning_content, "Let me look.");
  assert.equal(first.tool_calls[0].id, "functions.exec_command:0");
  assert.equal(result.tool_call_id, "functions.exec_command:0");
  assert.equal(headers.authorization, "Bearer key-for-one-0123456789");
  const sent = JSON.stringify([body, headers]);
  assert.ok(!/installation_id|thread_id|client_metadata|x-codex/.test(sent), "engine ids leaked");
  assert.ok(sent.length < 11_000, `the fixed prompt grew to ${sent.length} bytes`);

  const [receipt] = events(task.id, "turn/receipt");
  assert.equal(receipt.requests, 3);
  // 600 fresh + 400 cached input at $1, 100 output at $10, three times.
  assert.ok(Math.abs(receipt.cost - 0.006) < 1e-9, String(receipt.cost));
  const [finished] = events(task.id, "run/finished");
  assert.deepEqual(finished.files, [{ path: "hello.txt", added: 1, removed: 0 }]);
});

test("a budget cap limits the next answer and then stops the task", live, async (t) => {
  // Each answer costs $0.0016 (600 fresh, 400 cached, 100 out).
  const host = await mockHost((_body, n) => call("exec_command", { cmd: `echo ${n}` }), { price: { in: 1, out: 10 } });
  const { start, events } = await testApp(t, { one: host });
  const task = await start({ prompt: "Never stop", cap: 0.02 });
  const [{ turn }] = events(task.id, "turn/completed");
  assert.equal(turn.status, "failed");
  assert.match(turn.error.message, /Budget cap reached: \$0\.0\d of \$0\.02/);
  assert.ok(task.spent <= 0.02, `spent ${task.spent}`);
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
      return call("exec_command", { cmd: `printf %s '${placeholder}' > copy.txt` }, "functions.exec_command:0");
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
  assert.match(events(task.id, "turn/completed")[0].turn.error.message, /did not accept your API key.*invalid key/);
  assert.equal(host.requests.length, 1);
});

test("an empty answer is retried, and missing usage is estimated", live, async (t) => {
  const host = await mockHost((_body, n) => (n === 1 ? [{ choices: [{ delta: {}, finish_reason: "stop" }] }] : say("Second try.")), { usage: null });
  const { start, events } = await testApp(t, { one: host });
  const task = await start({ prompt: "Hi" });
  assert.equal(events(task.id, "turn/completed")[0].turn.status, "completed");
  const [receipt] = events(task.id, "turn/receipt");
  assert.ok(receipt.input > 500, "input was estimated");
  assert.ok(receipt.cost > 0);
});

test("a summary keeps the tools in place and replaces the old conversation", live, async (t) => {
  const host = await mockHost((body, n) => {
    if (n === 1) return call("exec_command", { cmd: "echo old-output" });
    return say(String(body.messages.at(-1).content).includes("handoff summary") ? "SUMMARY: echoed once." : "Fine.");
  });
  const { start, send, api } = await testApp(t, { one: host });
  const task = await start({ prompt: "Go" });
  await api.compact({ taskId: task.id });
  const [before, summary] = host.requests.slice(-2).map(({ body }) => body);
  assert.deepEqual(summary.tools, before.tools);
  assert.deepEqual(summary.messages.slice(0, before.messages.length), before.messages, "the cached start is unchanged");
  await send(task.id, "Next");
  const later = JSON.stringify(host.requests.at(-1).body.messages);
  assert.match(later, /This is your own summary[\s\S]*SUMMARY: echoed once/);
  assert.ok(!later.includes("old-output"));
});
