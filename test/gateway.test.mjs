import assert from "node:assert/strict";
import test from "node:test";
import { explainFailure } from "../server/gateway.mjs";
import { SecretShield } from "../server/guards.mjs";
import { engineModel } from "../server/engine-home.mjs";
import { ChatStream, toUsage } from "../server/translate.mjs";
import { repairArguments } from "../server/tuning.mjs";
import { ENGINE, call, mockHost, say, testApp } from "./helpers.mjs";

const live = { skip: ENGINE ? false : "the Codex engine is not installed; start the app once" };
const EXEC = {
  type: "function",
  name: "exec_command",
  parameters: { type: "object", properties: { cmd: { type: "string" } }, required: ["cmd"] },
};

/** The items that the engine would receive for these chunks. */
function items(deltas, finish_reason = "stop") {
  const done = [];
  const stream = new ChatStream(
    (event) => event.type === "response.output_item.done" && done.push(event.item),
    { tools: new Map([["exec_command", { spec: EXEC }]]), model: "one/mock-1" },
  );
  for (const delta of deltas) stream.push({ choices: [{ delta }] });
  stream.push({ choices: [{ delta: {}, finish_reason }] });
  stream.end({ input_tokens: 1, output_tokens: 1, total_tokens: 2 });
  return done;
}

test("tool calls are put together right, however a host numbers the pieces", () => {
  const begin = (id, index, args = "") => ({
    tool_calls: [{ index, id, function: { name: "exec_command", arguments: args } }],
  });
  const more = (index, args) => ({ tool_calls: [{ index, function: { arguments: args } }] });
  const commands = (deltas) => items(deltas, "tool_calls").map((item) => JSON.parse(item.arguments).cmd);
  assert.deepEqual(
    commands([begin("a", 0), more(0, '{"cmd":"ls"}'), begin("b", 1), more(1, '{"cmd":"pwd"}')]),
    ["ls", "pwd"],
  );
  assert.deepEqual(
    commands([begin("a", 0, '{"cmd":"ls"}'), begin("b", 0, '{"cmd":"pwd"}')]),
    ["ls", "pwd"],
    "every call has number 0",
  );
  assert.deepEqual(
    commands([begin("a"), more(undefined, '{"cmd":'), more(undefined, '"ls"}')]),
    ["ls"],
    "no numbers at all",
  );
  assert.deepEqual(
    commands([begin(undefined, undefined, '{"cmd":"ls"}'), begin(undefined, undefined, '{"cmd":"pwd"}')]),
    ["ls", "pwd"],
    "no numbers and no ids",
  );
  assert.equal(
    toUsage({ prompt_tokens: 1259, completion_tokens: 55, total_tokens: 1479 }).output_tokens,
    220,
    "xAI counts thinking in the total only",
  );
});

test("answers that arrive as lists of parts keep their beginning", () => {
  const [thinking, answer] = items([
    { content: [{ type: "thinking", thinking: [{ type: "text", text: "Hm." }] }] },
    { content: [{ type: "text", text: "17 * 23 " }] },
    { content: "= 391." },
  ]);
  assert.equal(thinking.type, "reasoning");
  assert.equal(answer.content[0].text, "17 * 23 = 391.");
});

test("errors are told apart: full, busy, broke", () => {
  const host = { name: "Host" };
  const code = (status, message, wait) =>
    explainFailure(status, JSON.stringify({ error: { message } }), host, wait).code;
  for (const full of [
    "This model's maximum context length is 65536 tokens",
    "the request exceeds the available context size",
    "Prompt exceeds max length",
  ])
    assert.equal(code(400, full), "context_length_exceeded", full);
  assert.notEqual(
    code(400, "max_tokens: 64000 > 8192, which is the maximum allowed number of output tokens"),
    "context_length_exceeded",
  );
  assert.match(
    explainFailure(503, "", host).message,
    /try again in 5s/,
    "otherwise three attempts are over in a second",
  );
  assert.equal(code(402, "too much in flight", 3), "rate_limit_exceeded");
  assert.equal(explainFailure(402, "", host).code, "inference_hook_denied");
});

test("secrets of every shape are hidden, and long numbers survive", () => {
  const shield = new SecretShield("ab".repeat(32));
  for (const secret of [
    "SG." + "x7Kq2mPz9LwR4tYv.Bn3Fh6Jk8Dq1Ws5Ec7Rv9Tb2Yn4Um6Ik8Ol",
    "iK$zYTx:asL?bc~.R6ss",
  ]) {
    assert.ok(!shield.mask(`DB_PASSWORD="${secret}"`).includes(secret), secret);
    assert.ok(!shield.mask(`export MAIL_TOKEN=${secret}\n`).includes(secret), secret);
  }
  for (const address of [
    "postgres://app:h7Gk2mQp9x@db.internal/prod",
    "redis://:h7Gk2mQp9x@cache:6379",
    "https://bot:h7Gk2mQp9x@git.example.com/a.git",
  ])
    assert.ok(!shield.mask(`DB=${address}`).includes("h7Gk2mQp9x"), address);
  assert.equal(
    shield.mask("http://localhost:3000/a@b ssh://git@github.com/x"),
    "http://localhost:3000/a@b ssh://git@github.com/x",
  );
  const sent = '{"id": 1234567890123456789}';
  assert.equal(shield.unmaskCall({ type: "function_call", arguments: sent }, "").arguments, sent);
  // Once seen, a secret is also masked when it stands alone, and only its own conversation can
  // unmask it.
  const placeholder = shield.mask("curl -u admin:iK$zYTx:asL?bc~.R6ss").match(/\[\[.*\]\]/)[0];
  const use = { type: "function_call", arguments: JSON.stringify({ cmd: `echo ${placeholder}` }) };
  assert.match(shield.unmaskCall(use, `earlier: ${placeholder}`).arguments, /R6ss/);
  assert.ok(!shield.unmaskCall(use, "another task").arguments.includes("R6ss"));
  assert.equal(
    repairArguments("delete_row", sent, { type: "object", properties: { id: { type: "integer" } } }),
    sent,
  );
});

test("one odd entry in a host's catalog cannot break the others", () => {
  const model = engineModel({ slug: "x/y", name: "Y", context: "65536", efforts: ["low", null, { a: 1 }] });
  assert.equal(model.context_window, 65536);
  assert.deepEqual(
    model.supported_reasoning_levels.map((level) => level.effort),
    ["low"],
  );
});

test("a spare host that cannot help does not end the turn", live, async (t) => {
  const chosen = await mockHost((_body, n) =>
    n === 1 ? { status: 503, headers: { "retry-after": "1" }, body: {} } : say("Back again."),
  );
  const spare = await mockHost(() => ({ status: 402, body: { error: { message: "no credit" } } }));
  const { start, events } = await testApp(t, { one: chosen, two: spare });
  const task = await start({ prompt: "Hi" });
  assert.equal(events(task.id, "turn/completed")[0].turn.status, "completed");
  assert.deepEqual([chosen.requests.length, spare.requests.length], [2, 1]);
});

test(
  "long text in any language arrives whole, and an answer gets smaller until the host takes it",
  live,
  async (t) => {
    const text = "日本語のテスト、ünïcode — 🙂 ".repeat(5000);
    // Many hosts count max_tokens against the context window, and only say so when the sum is
    // too large.
    const host = await mockHost(({ max_tokens }) =>
      max_tokens > 20_000
        ? {
            status: 400,
            body: { error: { message: "This model's maximum context length is 120000 tokens." } },
          }
        : say("Got it."),
    );
    const { start, events } = await testApp(t, { one: host });
    const task = await start({ prompt: text });
    assert.deepEqual(
      host.requests.map(({ body }) => body.max_tokens),
      [64_000, 32_000, 16_000],
    );
    assert.ok(host.requests[0].body.messages.at(-1).content.includes(text.trim()), "no damaged characters");
    assert.equal(events(task.id, "turn/completed")[0].turn.status, "completed");
  },
);

test("a conversation that outgrew a window nobody stated is shortened, then summarized", live, async (t) => {
  const summaries = [];
  const host = await mockHost((body) => {
    const text = JSON.stringify(body.messages);
    if (text.length > 60_000)
      return { status: 400, body: { error: { message: "the request exceeds the available context size" } } };
    if (text.includes("Write a handoff summary"))
      return (summaries.push(text.length), say("Summary: two files were read."));
    return body.messages.at(-1).role === "user"
      ? call("exec_command", { cmd: "head -c 39000 /dev/zero | tr '\\0' x", max_output_tokens: 20_000 })
      : say("Read it.");
  });
  const { start, send, events } = await testApp(t, { one: host });
  const task = await start({ prompt: "Read one" });
  await send(task.id, "Read two");
  await send(task.id, "And now?");
  assert.deepEqual(
    events(task.id, "turn/completed").map(({ turn }) => turn.status),
    ["completed", "completed", "completed"],
  );
  assert.ok(summaries.length, "the engine was told that the window is full");
});

test("a cap needs a price to hold it", live, async (t) => {
  const host = await mockHost(() => call("exec_command", { cmd: "echo x" }));
  host.price = undefined;
  const { start, events } = await testApp(t, { one: host });
  const task = await start({ prompt: "Hi", cap: 0.5 });
  assert.match(events(task.id, "turn/completed")[0].turn.error.message, /lists no price/);
  assert.equal(host.requests.length, 0);
});
