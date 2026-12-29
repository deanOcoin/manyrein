import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { Chain } from "../server/chain.mjs";
import { foldOld } from "../server/recall.mjs";
import { fitArguments } from "../server/tools/arguments.mjs";
import { ENGINE, call, mockHost, say, testApp, toolBench } from "./helpers.mjs";

const live = { skip: ENGINE ? false : "the Codex engine is not installed; start the app once" };

test("near misses in arguments are put right, and everything else is explained at once", () => {
  const tool = {
    input: {
      file: { type: "string" },
      start: { type: "integer" },
      mode: { type: "string", enum: ["text", "hex-dump"] },
      all: { type: "boolean" },
      names: { type: "array", items: { type: "string" } },
      edits: {
        type: "array",
        items: { type: "object", properties: { line: { type: "integer" }, text: { type: "string" } } },
      },
    },
    required: ["file"],
  };
  const fit = (given) => fitArguments(tool, given).args;
  assert.deepEqual(fit({ file: "a", start: "5", mode: "HEX_DUMP", all: "true", names: "one" }), {
    file: "a",
    start: 5,
    mode: "hex-dump",
    all: true,
    names: ["one"],
  });
  assert.deepEqual(fit({ path: "a", start: "1,200", names: '["a","b"]', all: null }), {
    file: "a",
    start: 1200,
    names: ["a", "b"],
  });
  assert.deepEqual(fit({ file: 7, edits: [{ line: "3", text: 5 }] }), {
    file: "7",
    edits: [{ line: 3, text: "5" }],
  });
  assert.deepEqual(fit('{"file": "a"}'), { file: "a" }, "sent as text");
  assert.deepEqual(fit({ file: "" }), { file: "" }, "an empty text can be meant");
  assert.deepEqual(fitArguments(tool, { file: "a", color: "red" }).ignored, ["color"]);
  assert.throws(
    () => fit({ start: "soon", mode: "plain", colour: 1 }),
    (error) => {
      assert.match(
        error.message,
        /"start" has to be a whole number, not "soon"\. "mode" has to be one of "text", "hex-dump", not "plain"\. "file" is missing/,
      );
      assert.match(error.message, /There is no "colour" here\. This tool takes: file, start\?, mode\?/);
      return true;
    },
  );
  assert.throws(() => fit({ file: "a", start: 1.5 }), /whole number, not 1\.5/);
  assert.deepEqual(fitArguments({}, undefined), { args: {}, ignored: [] });
  // This could be meant for two arguments, so it must not guess.
  assert.throws(
    () =>
      fitArguments(
        {
          input: { url: { type: "string" }, text: { type: "string" }, content: { type: "string" } },
          required: ["text"],
        },
        { body: "x" },
      ),
    /"text" is missing.*There is no "body" here/,
  );
});

/** A conversation of `steps` tool calls whose results have `size` characters. */
const talk = (steps, size) => [
  { type: "message", role: "user", content: [{ type: "input_text", text: "Go" }] },
  ...Array.from({ length: steps }, (_, n) => [
    { type: "function_call", call_id: `c${n}`, name: "exec_command", arguments: `{"cmd":"cat ${n}"}` },
    { type: "function_call_output", call_id: `c${n}`, output: `begin ${n} ${"x".repeat(size)} end ${n}` },
  ]).flat(),
];

test("old results shrink rarely, all at once, and always in the same way", () => {
  const window = 200_000;
  assert.equal(foldOld(talk(5, 8000), { window }).folded.size, 0, "a short conversation stays as it is");
  let before;
  let changes = 0;
  const whole = talk(120, 8000);
  for (let steps = 1; steps <= 120; steps++) {
    const { input } = foldOld(whole.slice(0, 1 + steps * 2), { window });
    const text = input.map((item) => JSON.stringify(item));
    if (before && before.some((line, n) => line !== text[n])) changes++;
    before = text;
    assert.match(text.at(-1), /xxxx end \d+"/);
    assert.ok(text.at(-1).length > 8000, "the newest result is always whole");
  }
  assert.ok(changes >= 2 && changes <= 5, `${changes} changes of the history in 120 steps`);
  const { input, folded, saved } = foldOld(whole, { window });
  assert.ok(saved > 100_000 && folded.size > 60, `${saved} tokens, ${folded.size} results`);
  assert.match(
    input[2].output,
    /^begin 0 x+\n…\n\[Old result, shortened to save room: 6,\d+ characters left out\. recall_output with id "r1" shows it again\.\]\n…\nx+ end 0$/,
  );
  assert.equal(folded.get("r1"), whole[2].output);
  assert.deepEqual(foldOld(whole, { window }).input, input, "the same history gives the same bytes");
  // Images are expensive, and old ones are rarely looked at again.
  const pictures = talk(60, 3000).map((item, n) =>
    item.output && n < 60
      ? {
          ...item,
          output: [
            { type: "input_text", text: "Here it is." },
            { type: "input_image", image_url: "data:x" },
          ],
        }
      : item,
  );
  assert.match(
    foldOld([...pictures, ...talk(60, 8000)], { window }).input[2].output,
    /^Here it is\.\n\[Old result, shortened to save room: a picture left out/,
  );
});

test("a model can call back what was shortened, in the real engine", live, async (t) => {
  const long = (n) => `begin ${n} ${"lorem ipsum ".repeat(1500)} end ${n}`;
  const results = (body) => body.messages.filter(({ role }) => role === "tool").map(({ content }) => content);
  const host = await mockHost((body) => {
    const done = results(body).length;
    if (done < 24) return call("exec_command", { cmd: `cat big-${done}.txt` }, `c:${done}`);
    if (done === 24) return call("recall_output", { id: "r1" }, "c:24");
    return say("Done.");
  });
  const { start, cwd, api, app } = await testApp(t, { one: host });
  for (let n = 0; n < 24; n++) fs.writeFileSync(path.join(cwd, `big-${n}.txt`), long(n));
  const task = await start({ prompt: "Read them all" });
  const last = results(host.requests.at(-1).body);
  assert.match(last[0], /recall_output with id "r1"/);
  assert.match(last[24], /begin 0 lorem[\s\S]*end 0/, "it got the whole text again");
  assert.ok(app.recall.ids(task.lanes[0].threadId).length >= 8);
  const context = app.tasks.log(task.id).findLast(({ method }) => method === "context").params;
  assert.ok(context.folded.saved > 10_000, JSON.stringify(context.folded));

  // The activity log has every command, and a change to it is detected.
  const { entries, broken, total } = await api.activity({ kind: "command" });
  assert.equal(broken, -1);
  assert.equal(entries.length, 24);
  assert.deepEqual(
    [entries[0].what, entries[0].ok, entries[0].by, total],
    ["cat big-23.txt", true, "one/mock-1", 24],
  );
  const file = app.store.path(
    "activity",
    `${entries[0].at && new Date().toLocaleDateString("sv").slice(0, 7)}.jsonl`,
  );
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("cat big-3.txt", "cat big-x.txt"));
  assert.equal((await api.activity({})).broken, 3);
  await api.saveSettings({ foldResults: false });
  await start({ prompt: "Read them all again" });
  assert.ok(!host.requests.at(-1).body.tools.some((tool) => tool.function.name === "recall_output"));
  assert.ok(!results(host.requests.at(-1).body).some((text) => /Old result, shortened/.test(text)));
});

test("a chain shows a changed, a removed and a glued entry", async (t) => {
  const { app } = await toolBench(t);
  const chain = new Chain(app.store, "log.jsonl");
  for (const text of ["a", "b", "c"]) chain.add({ text });
  assert.equal(chain.broken(), -1);
  assert.equal(
    new Chain(app.store, "log.jsonl").add({ text: "d" }).previous,
    chain.entries()[2].hash,
    "it goes on after a restart",
  );
  const all = chain.entries();
  assert.equal(chain.broken(all.filter(({ text }) => text !== "b")), 1);
  assert.equal(chain.broken(all.map((entry) => (entry.text === "c" ? { ...entry, text: "C" } : entry))), 2);
});

test(
  "examples for training come only from models that allow it, without secrets or security work",
  live,
  async (t) => {
    const host = await mockHost((body, n) =>
      n % 2
        ? call("exec_command", { cmd: "echo 'API_KEY=sk-abcdefghijklmnopqrstuvwxyz0123'" })
        : say("Done."),
    );
    const { start, api, app } = await testApp(t, { one: host });
    await start({ prompt: "Look" });
    assert.equal((await api.training()).total, 0, "off until you switch it on");
    await api.saveSettings({ training: true });
    await start({ prompt: "Look" });
    assert.equal((await api.training()).total, 0, "this host says nothing about its terms");
    app.store.write("training/terms.json", {
      "one/mock-1": { allowed: true, why: "It may.", at: Date.now() },
    });
    const task = await start({ prompt: "Look closely" });
    await start({
      prompt: "In private",
      private: false,
      engagementId: (
        await api.saveEngagement({
          name: "Lab",
          kind: "lab",
          authorization: "Me",
          confirmed: true,
          scope: ["127.0.0.1"],
        })
      ).id,
    });
    assert.deepEqual((({ total, good, models }) => ({ total, good, models }))(await api.training()), {
      total: 1,
      good: 1,
      models: ["one/mock-1"],
    });
    const { text } = await api.trainingText({});
    const [{ messages, tools }] = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      messages.map(({ role }) => role),
      ["system", "user", "assistant", "tool", "assistant"],
    );
    assert.equal(messages[2].tool_calls[0].function.name, "exec_command");
    assert.ok(tools.some((tool) => tool.function.name === "exec_command"));
    assert.ok(!text.includes("sk-abcdef") && text.includes("[[masked-api-key-"));
    await api.rate({ taskId: task.id, model: "one/mock-1", good: false });
    assert.equal((await api.trainingText({})).text, "", "what you call bad is left out");
    await api.clearTraining();
    assert.equal((await api.training()).total, 0);
  },
);

test("tools that need another one first come along once it was used", async (t) => {
  const { app, cwd } = await toolBench(t);
  app.browsers = { close() {} };
  const task = { id: "t", cwd, access: "internet", mode: "solo", lanes: [] };
  const lane = { key: "main", model: "one/mock-1", cwd, threadId: "x" };
  const seen = (model = "one/mock-1") => app.tools.visible(task, { ...lane, model });
  assert.ok(seen().has("browser_open") && !seen().has("browser_click"));
  app.tools.get("browser_open").run = () => "opened";
  await app.tools.call(task, lane, "browser_open", { url: "https://example.com" });
  for (const id of ["browser_click", "browser_type", "browser_read", "browser_picture"])
    assert.ok(seen().has(id), id);
  assert.ok(
    app.tools.visible(task, { ...lane, model: "chatgpt/gpt", threadId: undefined }).has("browser_click"),
    "a plan model's list cannot grow, so it has them from the start",
  );
  assert.ok(!seen().has("hash_data"));
  app.tools.mentioned(lane, "Use hash_data on it, and no_such_tool.");
  assert.ok(seen().has("hash_data"), "a request that names a tool gets it at once");
  // The tool for reading notes is only included if there are earlier notes.
  assert.ok(!seen().has("read_notes"));
  await app.tools.call(task, lane, "save_note", { note: "The tests need port 3000." });
  assert.ok(
    seen().has("read_notes") &&
      !app.tools.visible(task, { ...lane, openedAt: Date.now() - 1000 }).has("read_notes"),
  );
});
