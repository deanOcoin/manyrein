import assert from "node:assert/strict";
import test from "node:test";
import { ENGINE, mockHost, say, testApp } from "./helpers.mjs";
import { askOnce } from "../server/gateway.mjs";
import { compactHistory, textHistory, JoinedAnswer, limited } from "../server/continuation.mjs";
import { chainOf } from "../web/flow-compose.mjs";
import { readModel } from "../server/hosts.mjs";
import { fromMessages, toMessages } from "../server/messages.mjs";

const live = { skip: ENGINE ? false : "needs the engine" };
const texts = (events, id) =>
  events(id, "item/completed")
    .filter((e) => e.item.type === "agentMessage")
    .map((e) => e.item.text);
const json = (body) => ({ status: 200, body, headers: { "content-type": "application/json" } });
const unsupported = (message) => ({ status: 400, body: { error: { message } } });
test("Messages joins length-limited SSE and JSON responses and bills each part", live, async (t) => {
  const host = await mockHost(
    (_, n) =>
      n === 1
        ? [
            { type: "message_start", message: { usage: { input_tokens: 10, cache_read_input_tokens: 4 } } },
            { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
            { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Good " } },
            { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 5 } },
            { type: "message_stop" },
          ]
        : json({
            type: "message",
            role: "assistant",
            content: [{ type: "text", text: "morning." }],
            stop_reason: "end_turn",
            usage: { input_tokens: 24, output_tokens: 4 },
          }),
    { usage: null },
  );
  host.wire = "messages";
  const { start, events } = await testApp(t, { claude: host });
  const { id } = await start({ prompt: "Say good morning" });
  const { body, headers } = host.requests[0];
  assert.equal(headers["x-api-key"], "key-for-claude-0123456789");
  assert.equal(headers.authorization, undefined);
  assert.ok(headers["anthropic-version"]);
  assert.ok(body.max_tokens > 0);
  assert.ok(body.tools.every((tool) => tool.name && tool.input_schema));
  assert.deepEqual(texts(events, id), ["Good morning."]);
  assert.equal(host.requests.length, 2);
  assert.match(JSON.stringify(host.requests.at(-1).body.messages), /Good /);
  assert.equal(events(id, "turn/receipt")[0].requests, 2);
});
test("Chat handles a strict host without optional parameters, streaming or tools", live, async (t) => {
  const host = await mockHost(
    (body) => {
      if (body.stream_options) return unsupported("unknown parameter stream_options");
      if (body.max_tokens) return unsupported("unsupported parameter max_tokens. Use max_completion_tokens");
      if (body.stream) return unsupported("streaming not supported");
      if (body.tools) return unsupported("this model does not support tools");
      return json({
        choices: [{ message: { role: "assistant", content: "Welcome." }, finish_reason: "stop" }],
      });
    },
    { usage: null },
  );
  host.wire = "chat";
  const { start, events } = await testApp(t, { one: host });
  const { id } = await start({ prompt: "Welcome a visitor." });
  assert.equal(host.requests.length, 5);
  assert.ok(host.requests.at(-1).body.max_completion_tokens > 0);
  assert.deepEqual(texts(events, id), ["Welcome."]);
});
test("Responses without streaming carries a cutoff into one completed message", live, async (t) => {
  const host = await mockHost(
    (_, n) =>
      json({
        id: "resp_" + n,
        status: n === 1 ? "incomplete" : "completed",
        incomplete_details: n === 1 ? { reason: "max_output_tokens" } : null,
        output: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: n === 1 ? "North " : "star" }],
          },
        ],
      }),
    { usage: null },
  );
  host.wire = "responses";
  const { start, events } = await testApp(t, { one: host });
  const { id } = await start({ prompt: "Hello" });
  assert.deepEqual(texts(events, id), ["North star"]);
});
test("manual model IDs work without a catalog, including provider prefixes", live, async (t) => {
  const host = await mockHost(() => say("Here."));
  const { api, start, events } = await testApp(t, { one: host });
  const { id } = await api.saveHost({
    name: "Private gateway",
    base: host.base + "/v1/",
    wire: "chat",
    manual: "company/team/model\nlocal, local",
  });
  const slugs = (await api.state()).models.filter((model) => model.host === id).map((model) => model.slug);
  assert.deepEqual(slugs.sort(), [id + "/company/team/model", id + "/local"]);
  await api.saveHost({
    id,
    name: "Updated",
    base: host.base + "/v1",
    wire: "chat",
    manual: "company/team/model",
  });
  await assert.rejects(api.saveHost({ id, name: "Updated", base: host.base + "/elsewhere", wire: "chat" }));
  assert.equal((await api.state()).models.filter((model) => model.host === id).length, 1);
  const task = await start({ models: { main: slugs[0] }, prompt: "One word." });
  assert.deepEqual(texts(events, task.id), ["Here."]);
  assert.equal(host.requests[0].body.model, "company/team/model");
  await assert.rejects(api.saveHost({ name: "Invalid", base: host.base, wire: "other" }));
});
test("tool IDs, input JSON, images, cache usage and partial argument deltas survive Messages conversion", async () => {
  const body = toMessages({
    messages: [
      { role: "system", content: "Define the result." },
      { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,QQ==" } }] },
      { role: "assistant", tool_calls: [{ id: "bad id", function: { name: "sum", arguments: '{"a":4}' } }] },
      { role: "tool", tool_call_id: "bad id", content: "4" },
    ],
  });
  const [picture, request, result] = body.messages;
  assert.equal(picture.content[0].source.media_type, "image/png");
  assert.equal(result.content[0].tool_use_id, request.content[0].id);
  assert.deepEqual(request.content[0].input, { a: 4 });
  const events = await Array.fromAsync(
    fromMessages([
      {
        type: "message_start",
        message: { usage: { input_tokens: 1, cache_read_input_tokens: 4, cache_creation_input_tokens: 8 } },
      },
      {
        type: "content_block_start",
        index: 3,
        content_block: { type: "tool_use", id: "t", name: "sum", input: {} },
      },
      { type: "content_block_delta", index: 3, delta: { type: "input_json_delta", partial_json: '{"a":2}' } },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 3 } },
    ]),
  );
  assert.equal(events[1].choices[0].delta.tool_calls[0].index, 3);
  assert.equal(events[2].usage.prompt_tokens, 13);
  assert.equal(events[2].usage.completion_tokens, 3);
});
test("catalog limits are positive integers and malformed or absent data is optional", () => {
  const model = readModel(
    { id: "x", context_window: "8192", max_output_tokens: "ask", capabilities: { tools: false }, name: 5 },
    { id: "one" },
  );
  assert.equal(model.maxOutput, undefined);
  assert.equal(model.context, 8192);
  assert.equal(model.tools, false);
});
test("a compact history preserves instructions and paired calls, text adapters carry only evidence", () => {
  const user = { type: "message", role: "user", content: [{ text: "Keep all instructions." }] };
  const data = [
    user,
    { type: "message", role: "assistant", content: [{ text: "word ".repeat(6000) }] },
    { type: "function_call", call_id: "a", name: "read", arguments: "{}" },
    { type: "function_call_output", call_id: "a", output: "evidence" },
  ];
  const brief = compactHistory(data, 1000);
  assert.ok(JSON.stringify(brief).length < 1500);
  assert.equal(brief[0], user);
  assert.equal(brief[2], data[2]);
  assert.match(JSON.stringify(textHistory(brief)), /evidence/);
  assert.doesNotMatch(JSON.stringify(textHistory(brief)), /function_call/);
  assert.equal(
    limited({ type: "response.incomplete", response: { incomplete_details: { reason: "content_filter" } } }),
    false,
  );
});
test("preserve separate commentary and final answer on an ordinary Responses stream", () => {
  const events = [];
  const send = new JoinedAnswer().begin((event) => events.push(event));
  for (const phase of ["commentary", "final_answer"]) {
    const item = { id: "msg_" + phase, type: "message", role: "assistant", phase };
    send({ type: "response.output_item.added", item });
    send({ type: "response.output_text.delta", delta: phase });
    send({ type: "response.output_item.done", item: { ...item, content: [{ text: phase }] } });
  }
  send({ type: "response.completed", response: { id: "x" } });
  assert.deepEqual(
    events.filter((e) => e.type === "response.output_item.done").map((e) => e.item.content[0].text),
    ["commentary", "final_answer"],
  );
});
test(
  "one graph carries a document across Chat, Messages and Responses including a mid-step limit",
  live,
  async (t) => {
    const chat = await mockHost(() => say("Draft 16."));
    const messages = await mockHost((body, n) =>
      json({
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: n === 1 ? "Expanded " : "draft 17." }],
        stop_reason: n === 1 ? "max_tokens" : "end_turn",
        usage: { input_tokens: 44, output_tokens: 5 },
      }),
    );
    messages.wire = "messages";
    const responses = await mockHost(() =>
      json({
        id: "resp_last",
        status: "completed",
        output: [
          {
            id: "msg_last",
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "Reviewed 17." }],
          },
        ],
      }),
    );
    responses.wire = "responses";
    const { api, start, events } = await testApp(t, { chat, messages, responses });
    const steps = ["chat", "messages", "responses"].map((host, n) => ({
      id: "s" + n,
      name: "Stage " + n,
      model: host + "/mock-1",
      files: "read",
      talk: "main",
      prompt: "Read the previous text and improve it.",
    }));
    const flow = await api.saveFlow(chainOf("document", "Trial", steps));
    const task = await start({
      mode: "flow:" + flow.id,
      models: { main: "chat/mock-1" },
      prompt: "Write a short guide.",
    });
    assert.equal(events(task.id, "run/finished").at(-1).status, "done");
    assert.deepEqual([chat.requests.length, messages.requests.length, responses.requests.length], [1, 2, 1]);
    assert.match(JSON.stringify(messages.requests[0].body.messages), /Draft 16/);
    assert.match(JSON.stringify(responses.requests[0].body.input), /Expanded draft 17/);
    assert.deepEqual(texts(events, task.id), ["Draft 16.", "Expanded draft 17.", "Reviewed 17."]);
  },
);

test("Responses snapshots supply unstreamed text without repeating previous items", () => {
  const output = [];
  const answer = new JoinedAnswer();
  const start = () => answer.begin((event) => output.push(event));
  const message = (id, text) => ({
    id,
    type: "message",
    role: "assistant",
    content: [{ type: "output_text", text }],
  });
  const send = start();
  const thought = { id: "rs", type: "reasoning", summary: [] };
  send({ type: "response.output_item.done", item: thought });
  send({
    type: "response.incomplete",
    response: {
      incomplete_details: { reason: "max_output_tokens" },
      output: [thought, message("m", "Once ")],
    },
  });
  assert.equal(answer.text, "Once ");
  assert.ok(answer.interrupted);
  const resume = start();
  const end = message("m2", "upon a time.");
  resume({ type: "response.output_item.done", item: message("m2", "upon a") });
  resume({ type: "response.completed", response: { id: "next", output: [end] } });
  const items = output.filter((e) => e.type === "response.output_item.done").map((e) => e.item);
  assert.equal(items.length, 2);
  assert.equal(items[1].content[0].text, "Once upon a time.");
});

test("a text snapshot can finish a partial stream one content part at a time", () => {
  const answer = new JoinedAnswer();
  const events = [];
  const send = answer.begin((event) => events.push(event));
  send({ type: "response.output_text.delta", content_index: 0, delta: "Fi" });
  send({ type: "response.output_text.done", content_index: 0, text: "First" });
  send({ type: "response.output_text.delta", content_index: 1, delta: " and " });
  send({ type: "response.output_text.done", content_index: 1, text: " and last" });
  send({ type: "response.completed", response: { id: "r" } });
  assert.equal(answer.text, "First and last");
  assert.equal(events.at(-2).item.content[0].text, "First and last");
});

async function oneReply(t, wire, reply) {
  const host = await mockHost(() => reply, { usage: null });
  t.after(host.close);
  const records = [];
  const model = { slug: "mock/test", id: "test", price: host.price };
  const ctx = {
    routes: () => [{ host: { id: "mock", name: "Mock", base: host.base, wire }, model }],
    taskFor: () => ({}),
    pickTools: (_, tools) => tools,
    hold: () => () => {},
    slot: () => () => {},
    shield: { unmaskCall: (item) => item },
    settings: {},
    sawCall() {},
    record: (entry) => records.push(entry),
  };
  const result = await askOnce(ctx, {
    model: model.slug,
    text: "Please answer briefly.",
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(records.length, 1);
  return { ...result, entry: records[0] };
}

test("missing usage estimates the actual reply once for JSON, SSE and Messages", async (t) => {
  const message = { id: "m", type: "message", role: "assistant", content: [{ text: "12345678" }] };
  const response = { id: "r", status: "completed", output: [message] };
  const replies = [
    ["responses", json(response)],
    [
      "responses",
      [
        { type: "response.output_text.delta", delta: "1234" },
        { type: "response.output_item.done", item: message },
        { type: "response.completed", response },
      ],
    ],
    ["messages", json({ ...message, stop_reason: "end_turn" })],
  ];
  for (const [wire, reply] of replies) {
    const { text, entry } = await oneReply(t, wire, reply);
    assert.equal(text, "12345678");
    assert.equal(entry.estimated, true);
    assert.ok(entry.input > 0);
    assert.equal(entry.output, 2);
    assert.ok(entry.cost > 0);
  }
});

test("partial usage keeps known counts and never puts a string or negative cost in the ledger", async (t) => {
  const { entry } = await oneReply(
    t,
    "responses",
    json({
      id: "r",
      status: "completed",
      usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 500 }, cost: "unknown" },
      output: [{ type: "message", role: "assistant", content: [{ text: "hello" }] }],
    }),
  );
  assert.equal(entry.estimated, true);
  assert.equal(entry.input, 10);
  assert.equal(entry.output, 2);
  assert.ok(entry.cached <= entry.input);
  assert.ok(entry.cost > 0);
  const numeric = await oneReply(
    t,
    "chat",
    json({
      choices: [{ message: { content: "OK" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 8, cost: "0.002" },
    }),
  );
  assert.equal(numeric.entry.cost, 0.002);
  const partial = await oneReply(
    t,
    "chat",
    json({
      choices: [{ message: { content: "OK" }, finish_reason: "stop" }],
      usage: { total_tokens: 90, completion_tokens: 12 },
    }),
  );
  assert.equal(partial.entry.input, 78);
  assert.equal(partial.entry.output, 12);
});

test("a failed one-off response cannot pass its partial text off as a successful answer", async (t) => {
  await assert.rejects(
    oneReply(t, "responses", [
      { type: "response.output_text.delta", delta: "Partial " },
      { type: "response.failed", response: { error: { code: "inference_hook_denied", message: "Denied" } } },
    ]),
    /Denied/,
  );
});
