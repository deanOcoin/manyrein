import assert from "node:assert/strict";
import test from "node:test";
import { ENGINE, mockHost, say, call, testApp, think } from "./helpers.mjs";
import { handoff } from "../server/continuation.mjs";

const live = { skip: ENGINE ? false : "needs Codex engine" };
const limit = (chunks, reason = "length") => [
  ...chunks.slice(0, -1),
  { choices: [{ delta: {}, finish_reason: reason }] },
];
const messages = (events, id) =>
  events(id, "item/completed")
    .map((e) => e.item)
    .filter((item) => item.type === "agentMessage")
    .map((item) => item.text);
test("length limits keep a single engine message across multiple metered requests", live, async (t) => {
  const host = await mockHost((body, n) =>
    n === 1 ? limit(say("The first")) : n === 2 ? limit(say(" part, "), "MAX_TOKENS") : say("then the last."),
  );
  const { start, events } = await testApp(t, { one: host });
  const { id } = await start({ prompt: "Give me the text." });
  assert.deepEqual(
    events(id, "turn/completed").map(({ turn }) => turn.status),
    ["completed"],
  );
  assert.deepEqual(messages(events, id), ["The first part, then the last."]);
  assert.equal(host.requests.length, 3);
  assert.match(JSON.stringify(host.requests[2].body.messages), /The first part, /);
  assert.equal(events(id, "turn/receipt")[0].requests, 3);
  assert.equal(events(id, "app/continuing").length, 2);
});
test(
  "a cutoff never executes even a syntactically complete tool, and retries an empty part",
  live,
  async (t) => {
    const host = await mockHost((body, n) =>
      n === 1
        ? limit(call("exec_command", { cmd: "echo incorrect" }))
        : n === 2
          ? limit([think("thinking"), {}])
          : say("Done."),
    );
    const { start, events } = await testApp(t, { one: host });
    const { id } = await start({ prompt: "Hello" });
    assert.equal(events(id, "item/completed").filter((e) => e.item.type === "commandExecution").length, 0);
    assert.deepEqual(messages(events, id), ["Done."]);
    assert.equal(host.requests.length, 3);
  },
);
test("Responses streams continue incomplete output without changing the model", live, async (t) => {
  const host = await mockHost(
    (body, n) => {
      const text = n === 1 ? "My first " : "and last.";
      const item = {
        id: "msg_" + n,
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text }],
      };
      return [
        { type: "response.created", response: { id: "resp_" + n } },
        { type: "response.output_item.added", item: { ...item, content: [] } },
        { type: "response.output_text.delta", item_id: item.id, content_index: 0, delta: text },
        { type: "response.output_item.done", item },
        {
          type: n === 1 ? "response.incomplete" : "response.completed",
          response: {
            id: "resp_" + n,
            ...(n === 1 && { incomplete_details: { reason: "max_output_tokens" } }),
          },
        },
      ];
    },
    { usage: null },
  );
  host.wire = "responses";
  const { start, events } = await testApp(t, { one: host });
  const { id } = await start({ prompt: "Go" });
  assert.deepEqual(messages(events, id), ["My first and last."]);
  assert.equal(host.requests.length, 2);
  assert.equal(host.requests[1].body.model, "mock-1");
});
test("a truncated compaction continues in the same summary sink", live, async (t) => {
  const host = await mockHost((body, n) =>
    n === 1
      ? say("First")
      : n === 2
        ? limit(say("Summary part one"))
        : n === 3
          ? say(" plus two")
          : say("Next"),
  );
  const { start, events, api, send } = await testApp(t, { one: host });
  const { id } = await start({ prompt: "Hi" });
  await api.compact({ taskId: id });
  await send(id, "What now?");
  assert.deepEqual(messages(events, id), ["First", "Next"]);
  assert.match(JSON.stringify(host.requests.at(-1).body.messages), /Summary part one plus two/);
});
test("a stalled provider is bounded, never treated as success", live, async (t) => {
  const host = await mockHost(() => limit(say("")));
  const { start, events } = await testApp(t, { one: host });
  const { id } = await start({ prompt: "Try" });
  assert.equal(host.requests.length, 3);
  assert.equal(events(id, "turn/completed")[0].turn.status, "failed");
});
test("compact handoffs keep original instructions and bound output and old results", () => {
  const input = [
    { type: "message", role: "developer", content: [{ text: "Rules" }] },
    { type: "function_call_output", output: "A".repeat(30000) },
  ];
  const next = handoff(input, "B".repeat(50000) + "End", 6000);
  assert.equal(next[0], input[0]);
  assert.ok(JSON.stringify(next).length < 6000);
  assert.match(next.at(-2).content[0].text, /End$/);
  assert.equal(input[1].output.length, 30000);
});
test("a continued answer preserves whitespace split across streamed deltas", live, async (t) => {
  const host = await mockHost((_, n) =>
    n === 1 ? limit(say("One")) : [{ choices: [{ delta: { content: "\n\n" } }] }, ...say("Two")],
  );
  const { start, events } = await testApp(t, { one: host });
  const { id } = await start({ prompt: "Two paragraphs" });
  assert.deepEqual(messages(events, id), ["One\n\nTwo"]);
});
