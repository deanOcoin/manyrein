import assert from "node:assert/strict";
import test from "node:test";
import { ChatStream, toChat } from "../server/translate.mjs";
import { endsInCall, familyOf, pickEffort, repairArguments, repairPatch, tune } from "../server/tuning.mjs";

const EXEC = {
  type: "object",
  properties: {
    cmd: { type: "string" },
    workdir: { type: "string" },
    yield_time_ms: { type: "number" },
    tty: { type: "boolean" },
  },
  required: ["cmd"],
};
const fix = (args) => JSON.parse(repairArguments("exec_command", JSON.stringify(args), EXEC));

test("near-miss arguments run in the right folder instead of silently elsewhere", () => {
  assert.deepEqual(fix({ cmd: "pwd", cwd: "sub" }), { cmd: "pwd", workdir: "sub" });
  assert.deepEqual(fix({ command: "ls", yield_time_ms: "1000", tty: "true" }), {
    cmd: "ls",
    yield_time_ms: 1000,
    tty: true,
  });
  assert.deepEqual(fix({ cmd: ["bash", "-lc", "ls -a"], workdir: null }), { cmd: "ls -a" });
  for (const [words, line] of [
    [["ls -a && echo x"], "ls -a && echo x"],
    [["wc", "-c", "./deploy.sh"], "wc -c ./deploy.sh"],
    [["touch", "my [1].txt", "it's"], "touch 'my [1].txt' 'it'\\''s'"],
  ])
    assert.equal(fix({ cmd: words }).cmd, line);
  assert.deepEqual(fix({ cmd: "ls", justification: "x" }), { cmd: "ls" });
  const wider = { cmd: "ls", sandbox_permissions: "require_escalated", justification: "x" };
  assert.deepEqual(fix(wider), wider, "a real request for more access is untouched");
  assert.equal(repairArguments("exec_command", "{broken", EXEC), "{broken");
  assert.equal(
    repairArguments("exec_command", '{"cmd":"ls","yield_time_ms":300.0}', EXEC),
    '{"cmd":"ls","yield_time_ms":300}',
    "some hosts write every number like this",
  );
  assert.equal(
    repairArguments("exec_command", '{"cmd":"ls","id":12345678901234567890}', EXEC),
    '{"cmd":"ls","id":12345678901234567890}',
    "long numbers are not rounded",
  );
});

test("patches lose the habits Codex refuses", () => {
  const good = "*** Begin Patch\n*** Update File: a.js\n@@ function f() {\n-old\n+new\n same\n*** End Patch";
  const bad =
    "```diff\n*** Begin Patch ***\n*** Update File: a.js\n@@ -4,2 +4,2 @@ function f() {\n-old\n+new\nsame\n*** End Patch\n```";
  assert.equal(repairPatch(JSON.stringify({ patch: bad })), good);
  assert.equal(repairPatch(JSON.stringify({ input: good })), good);
  assert.equal(repairPatch(good), good);
});

test("calls written as text are noticed, and quotes of a page are not mistaken for one", () => {
  const forms = [
    '<|tool_calls_section_begin|><|tool_call_begin|>functions.exec_command:0<|tool_call_argument_begin|>{"cmd":"ls"}<|tool_call_end|>',
    '<|open|>call tool="exec_command" index="1"<|sep|><|open|>argument key="cmd" type="string"<|sep|>ls<|close|>argument<|sep|><|close|>call<|sep|>',
    '<｜DSML｜ calls><｜DSML｜ invoke name="exec_command"><｜DSML｜ parameter name="cmd" string="true">ls</｜DSML｜ parameter></｜DSML｜ invoke>',
    "<tool_call>exec_command <arg_key>cmd</arg_key><arg_value>ls</arg_value></tool_call>",
    '<tool_call>{"name":"exec_command","arguments":{"cmd":"ls"}}</tool_call>',
  ];
  for (const text of forms) {
    const isCall = (answer, page = "") => endsInCall(answer, ["exec_command"], page);
    assert.ok(isCall(`Let me look.\n${text}`), text);
    assert.ok(!isCall(`${text}\nThe page says that, but I did not run it.`));
    assert.ok(
      !isCall(
        text,
        JSON.stringify([
          { role: "tool", content: `From a page: ${text.replaceAll("<", "&lt;").replaceAll('"', "&quot;")}` },
        ]),
      ),
    );
    assert.ok(
      !isCall(text.replace("exec_command", "get_weather")),
      "an example with a tool that does not exist here",
    );
  }
});

test("each family gets its own settings, and makers' own APIs are left alone", () => {
  const request = {
    messages: [
      { role: "assistant", content: null, tool_calls: [] },
      { role: "tool", content: "see <｜end｜>" },
    ],
  };
  const effort = (value) => ({ reasoning_effort: value });
  const model = {
    id: "moonshotai/kimi-k3.1-pro",
    params: ["temperature", "top_p"],
    efforts: ["low", "high"],
  };
  const kimi = tune(request, { host: { effort }, model, effort: "high", maxOutput: 10 });
  assert.deepEqual([kimi.temperature, kimi.top_p, kimi.reasoning_effort], [1, 0.95, "high"]);
  assert.equal(kimi.messages[0].reasoning_content, "", "a missing thinking field would be refused");
  assert.equal(tune(request, { host: { effort, maker: true }, model, maxOutput: 10 }).temperature, undefined);
  assert.equal(familyOf({ id: "necromicon", basis: "DeepSeek V4.1 1214" }), "deepseek");
  const calls = {
    messages: [
      { role: "assistant", content: null, tool_calls: [{ id: "functions.exec_command:0" }] },
      { role: "tool", tool_call_id: "functions.exec_command:0", content: "ok" },
    ],
  };
  const [asks, answers] = tune(calls, {
    host: { effort },
    model: { id: "mistral-large-4" },
    maxOutput: 10,
  }).messages;
  assert.match(answers.tool_call_id, /^[a-z0-9]{9}$/, "Mistral refuses other ids");
  assert.equal(asks.tool_calls[0].id, answers.tool_call_id);
  const deepseek = tune(request, {
    host: { effort },
    model: { id: "necromicon", basis: "DeepSeek V4.1" },
    maxOutput: 10,
  });
  assert.equal(deepseek.messages[1].content, "see <|end｜>", "control tokens are broken up");
});

test("effort moves to the next step a model really has", () => {
  assert.equal(pickEffort("medium", ["low", "high", "max"]), "high");
  assert.equal(pickEffort("max", ["low", "medium", "high"]), "high");
  assert.equal(pickEffort("low", ["low", "high"]), "low");
  assert.equal(pickEffort("high", []), undefined);
});

test("leading <think> text is thinking, later mentions are just text", () => {
  const read = (...parts) => {
    const events = [];
    const stream = new ChatStream((event) => events.push(event));
    for (const content of parts) stream.push({ choices: [{ delta: { content } }] });
    stream.push({ choices: [{ delta: {}, finish_reason: "stop" }] });
    stream.end({});
    return events
      .filter((e) => e.type === "response.output_item.done")
      .map(({ item }) => [item.type, item.content[0].text]);
  };
  assert.deepEqual(read("<thi", "nk>plan</th", "ink>Answer"), [
    ["reasoning", "plan"],
    ["message", "Answer"],
  ]);
  assert.deepEqual(read("Use the <think> tag"), [["message", "Use the <think> tag"]]);
  assert.deepEqual(read("<think>The page has a <tool_call> in it.</think>", "Answer"), [
    ["reasoning", "The page has a <tool_call> in it."],
    ["message", "Answer"],
  ]);
});

test("signed thinking returns to its host exactly, and only to the same model", () => {
  const events = [];
  const stream = new ChatStream((event) => events.push(event), { model: "a/claude" });
  stream.push({
    choices: [
      { delta: { reasoning: "hm", reasoning_details: [{ index: 0, type: "reasoning.text", text: "hm" }] } },
    ],
  });
  stream.push({
    choices: [
      {
        delta: { reasoning_details: [{ index: 0, signature: "SIG" }], content: "Hi" },
        finish_reason: "stop",
      },
    ],
  });
  stream.end({});
  const input = events.filter((e) => e.type === "response.output_item.done").map((e) => e.item);
  const [message] = toChat({ model: "a/claude", input }).request.messages;
  assert.deepEqual(message.reasoning_details, [
    { index: 0, type: "reasoning.text", text: "hm", signature: "SIG" },
  ]);
  assert.equal(message.content, "Hi");
  const [other] = toChat({ model: "b/kimi", input }).request.messages;
  assert.deepEqual(other, { role: "assistant", content: "Hi" });
});
