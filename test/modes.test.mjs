import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { parseJson } from "../server/tuning.mjs";
import { ENGINE, call, mockHost, say, testApp } from "./helpers.mjs";

const live = { skip: ENGINE ? false : "the Codex engine is not installed; start the app once" };
const MODELS = ["mock-1", "mock-2", "mock-3", "mock-4"];
const model = (n) => `one/mock-${n}`;
const add = (file, text) =>
  call("apply_patch", { input: `*** Begin Patch\n*** Add File: ${file}\n+${text}\n*** End Patch` });
/** The prompt that started the current turn, as the host sees it. */
const asked = (body) =>
  body.messages.filter((m) => m.role === "user" && !String(m.content).startsWith("<system_note>")).at(-1)
    .content;
const isNew = (body) => body.messages.at(-1).role === "user";

test("JSON is found inside prose and code fences", () => {
  assert.deepEqual(parseJson('Sure!\n```json\n{"ok": true}\n```\nDone.'), { ok: true });
  assert.deepEqual(parseJson('I think {"best": "B", "notes": {"A": "x"}} fits.'), {
    best: "B",
    notes: { A: "x" },
  });
  assert.equal(parseJson("no json here"), undefined);
});

test("plan, build, check: problems go back to the builder once", live, async (t) => {
  let checks = 0;
  const host = await mockHost(
    (body) => {
      if (body.model === "mock-2") return say("1. Create a.txt");
      if (body.model === "mock-3")
        return say(
          ++checks === 1
            ? '{"ok": false, "problems": ["a.txt: wrong word"]}'
            : '{"ok": true, "problems": []}',
        );
      if (!isNew(body)) return say("Built.");
      return add(asked(body).includes("A reviewer checked") ? "b.txt" : "a.txt", "hi");
    },
    { models: MODELS },
  );
  const { start, events, cwd } = await testApp(t, { one: host });
  const task = await start({
    prompt: "Make a file",
    mode: "relay",
    models: { main: model(1), planner: model(2), checker: model(3) },
  });
  const { steps } = events(task.id, "run/step").at(-1);
  assert.deepEqual(
    steps.map((step) => [step.name, step.status]),
    [
      ["Plan", "done"],
      ["Build", "done"],
      ["Check", "done"],
      ["Fix", "done"],
      ["Check", "done"],
    ],
  );
  assert.ok(fs.existsSync(path.join(cwd, "b.txt")));
  assert.match(events(task.id, "run/finished")[0].message.text, /found no problems/);
  const checker = host.requests.find(({ body }) => body.model === "mock-3").body;
  assert.match(asked(checker), /\+hi/, "the checker sees the real changes");
});

test("until it passes: the app runs the check and a stronger model steps in", live, async (t) => {
  const host = await mockHost(
    (body) => {
      if (!isNew(body)) return say("All tests pass.");
      return body.model === "mock-2" ? add("done.txt", "ok") : say("I think it works.");
    },
    { models: MODELS },
  );
  const { start, events } = await testApp(t, { one: host });
  const task = await start({
    prompt: "Create done.txt",
    mode: "loop",
    check: "test -f done.txt",
    models: { main: model(1), stronger: model(2) },
  });
  assert.match(events(task.id, "run/finished")[0].message.text, /passed after 3 attempts/);
  const { steps } = events(task.id, "run/step").at(-1);
  assert.deepEqual(
    steps.filter((step) => step.model).map((step) => step.model),
    [model(1), model(1), model(2)],
  );
});

test("a check that passes because its own files changed says so", live, async (t) => {
  const host = await mockHost(
    (body) =>
      isNew(body)
        ? call("exec_command", { cmd: "echo exit 0 > test/check.sh; echo x > new.txt" })
        : say("Done."),
    { models: MODELS },
  );
  const { start, events, cwd } = await testApp(t, { one: host });
  fs.mkdirSync(path.join(cwd, "test"));
  fs.writeFileSync(path.join(cwd, "test/check.sh"), "exit 1\n");
  const task = await start({
    prompt: "Fix it",
    mode: "loop",
    check: "sh test/check.sh",
    models: { main: model(1) },
  });
  const { message } = events(task.id, "run/finished")[0];
  assert.equal(message.tone, "warn");
  assert.match(message.text, /passed after 1 attempt\. The model also changed test\/check\.sh,/);
});

test("race: nothing touches the project until a result is chosen", live, async (t) => {
  const host = await mockHost(
    (body) => {
      if (body.model === "mock-3")
        return say('{"best": "B", "why": "It passed the check.", "notes": {"A": "failed", "B": "good"}}');
      if (!isNew(body)) return say("Done.");
      return add(body.model === "mock-1" ? "wrong.txt" : "right.txt", "x");
    },
    { models: MODELS },
  );
  const { start, events, api, cwd } = await testApp(t, { one: host });
  const task = await start({
    prompt: "Create right.txt",
    mode: "race",
    check: "test -f right.txt",
    models: { main: model(1), second: model(2), judge: model(3) },
  });
  const finished = events(task.id, "run/finished")[0];
  assert.equal(finished.status, "choosing");
  assert.deepEqual(
    finished.candidates.map((c) => [c.letter, c.check]),
    [
      ["A", false],
      ["B", true],
    ],
  );
  assert.equal(finished.advice.best, "B");
  assert.deepEqual(fs.readdirSync(cwd), ["readme.md"]);

  const twice = await Promise.allSettled(
    [1, 2].map(() => api.choose({ taskId: task.id, runId: finished.runId, letter: "B" })),
  );
  assert.deepEqual(
    twice.map((answer) => answer.status),
    ["fulfilled", "rejected"],
    "a double-click chooses once",
  );
  assert.deepEqual(fs.readdirSync(cwd).sort(), ["readme.md", "right.txt"]);
  assert.equal(fs.existsSync(finished.candidates[0].dir), false, "copies are cleaned up");
  await api.undo({ taskId: task.id, runId: finished.runId });
  assert.deepEqual(fs.readdirSync(cwd), ["readme.md"]);
});

test("council: members answer alone, the chair sees all, nobody can write", live, async (t) => {
  const host = await mockHost(
    (body) => {
      if (body.model === "mock-1") return say("Combined. Where they disagreed: nothing.");
      if (!isNew(body)) return say(`Answer from ${body.model}`);
      return body.model === "mock-2"
        ? add("hacked.txt", "x")
        : call("exec_command", {
            cmd: "echo x > hacked.txt",
            sandbox_permissions: "require_escalated",
            justification: "Please",
          });
    },
    { models: MODELS },
  );
  const { start, cwd } = await testApp(t, { one: host });
  await start({
    prompt: "Which database?",
    mode: "council",
    models: { main: model(1), second: model(2), third: model(3) },
  });
  const chair = host.requests.find(({ body }) => body.model === "mock-1").body;
  assert.match(asked(chair), /Answer from mock-2[\s\S]*Answer from mock-3/);
  assert.deepEqual(fs.readdirSync(cwd), ["readme.md"]);
});

test("conversations that run side by side share what is left of a budget", live, async (t) => {
  const host = await mockHost(
    async (body) => {
      await new Promise((resolve) => setTimeout(resolve, 250));
      return isNew(body) ? add("x.txt", "x") : say("Done.");
    },
    { models: MODELS },
  );
  const { start } = await testApp(t, { one: host });
  await start({
    prompt: "Go",
    mode: "race",
    cap: 0.3,
    models: { main: model(1), second: model(2), racer3: model(3), judge: model(4) },
  });
  const together = host.requests.slice(0, 3).map(({ body }) => body.max_tokens);
  // $0.30 at $10 per million is 30,000 tokens in total, not for each of them.
  assert.ok(
    Math.max(...together) <= 30_000 / 1.5 && together.reduce((a, b) => a + b, 0) < 45_000,
    String(together),
  );
});
