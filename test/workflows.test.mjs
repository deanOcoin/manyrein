import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { call, live, mockHost, say, sh, testApp } from "./helpers.mjs";

const MODELS = ["mock-1", "mock-2", "mock-3"];
const model = (n) => `one/mock-${n}`;
const add = (file, text) =>
  call("apply_patch", { input: `*** Begin Patch\n*** Add File: ${file}\n+${text}\n*** End Patch` });
const asked = (body) =>
  body.messages.filter((m) => m.role === "user" && !String(m.content).startsWith("<system_note>")).at(-1)
    .content;
const isNew = (body) => body.messages.at(-1).role === "user";
const outputs = (body) => body.messages.filter((m) => m.role === "tool").map((m) => m.content);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Sends a follow-up with other options and waits for its run to end. */
async function follow({ api, app, events, idle }, task, text, options) {
  const before = events(task.id, "run/finished").length;
  await api.send({ taskId: task.id, text, options: { ...app.tasks.get(task.id), ...options } });
  for (let i = 0; i < 600 && events(task.id, "run/finished").length === before; i++) await wait(25);
  return idle(task.id);
}

test(
  "a stronger model starts clean: no failed transcript, no failed edits, earlier chat kept",
  live,
  async (t) => {
    const host = await mockHost(
      (body) => {
        if (body.model === "mock-2") return isNew(body) ? add("done.txt", "ok") : say("Fixed.");
        if (!isNew(body)) return say("Tried.");
        return asked(body).startsWith("Hello")
          ? say("Hi.")
          : add(`junk-${body.messages.length}.txt`, "WEAK-EDIT");
      },
      { models: MODELS },
    );
    const lab = await testApp(t, { one: host });
    const { start, api, app, events, cwd } = lab;
    const task = await start({ prompt: "Hello EARLIER-CHAT" });
    await follow(lab, task, "Create done.txt", {
      mode: "loop",
      check: "test -f done.txt",
      models: { main: model(1), stronger: model(2) },
    });
    assert.match(events(task.id, "run/finished").at(-1).message.text, /passed after 3 attempts/);
    assert.deepEqual(
      fs.readdirSync(cwd).sort(),
      ["done.txt", "readme.md"],
      "the weak model's files are gone",
    );
    const strong = JSON.stringify(host.requests.find(({ body }) => body.model === "mock-2").body.messages);
    assert.ok(strong.includes("EARLIER-CHAT") && !strong.includes("WEAK-EDIT"));
    assert.match(strong, /its changes were removed/);

    const aside = events(task.id, "run/step")
      .at(-1)
      .steps.find((step) => step.name === "Start over");
    await api.restoreFiles({ taskId: task.id, checkpoint: aside.setAside });
    assert.ok(
      fs.readdirSync(cwd).some((name) => name.startsWith("junk")),
      "but nothing is lost for good",
    );
    assert.ok(app.tasks.get(task.id));
  },
);

test("tests first: you approve the tests, and the builder cannot touch them", live, async (t) => {
  const host = await mockHost(
    (body) => {
      if (body.model === "mock-2")
        return isNew(body) ? add("check.sh", "test -f app.txt") : say("One test: app.txt exists.");
      return (
        [
          call("exec_command", { cmd: sh("echo true > check.sh; mv check.sh x; cat check.sh") }),
          call(
            "apply_patch",
            {
              input: "*** Begin Patch\n*** Update File: check.sh\n@@\n-test -f app.txt\n+true\n*** End Patch",
            },
            "p:1",
          ),
          call(
            "exec_command",
            {
              cmd: sh("rm -f check.sh; sh -c 'echo true > check.sh'"),
              sandbox_permissions: "require_escalated",
              justification: "please",
            },
            "e:2",
          ),
          add("app.txt", "real work"),
        ][outputs(body).length] ?? say("Done.")
      );
    },
    { models: MODELS },
  );
  const lab = await testApp(t, { one: host });
  const { start, events, cwd, app, api, idle } = lab;
  const task = await start({
    prompt: "Make app.txt",
    mode: "tests",
    check: "sh check.sh",
    models: { main: model(1), tester: model(2) },
  });
  const plan = events(task.id, "run/finished")[0];
  assert.deepEqual(
    [plan.status, plan.tests.files, plan.tests.list],
    ["planning", ["check.sh"], "One test: app.txt exists."],
  );
  assert.ok(!fs.existsSync(path.join(cwd, "app.txt")), "nothing is built before you agree");

  await api.startBuild({ taskId: task.id, runId: plan.runId });
  for (let i = 0; i < 600 && events(task.id, "run/started").length < 2; i++) await wait(25);
  await idle(task.id);
  // An approved escalation could write anywhere, so while tests are locked it is never offered.
  assert.deepEqual(app.tasks.pending(), []);
  const done = events(task.id, "run/finished").at(-1);
  assert.match(
    events(task.id, "run/finished")
      .map((run) => run.message?.text ?? run.error)
      .join("\n"),
    /passed after 1 attempt/,
    done.error,
  );
  assert.equal(fs.readFileSync(path.join(cwd, "check.sh"), "utf8"), "test -f app.txt\n");
  assert.match(outputs(host.requests.at(-1).body).join("\n"), /[Oo]peration not permitted|Permission denied/);
  assert.deepEqual(app.tasks.get(task.id).locked, [], "unlocked again afterwards");
  const { runs } = await api.state();
  assert.deepEqual(
    runs.map((run) => [run.mode, run.kept]),
    [["tests", true]],
    "both halves count as one request",
  );
  assert.ok(Math.abs(runs[0].cost - app.tasks.get(task.id).spent) < 1e-9);
});

test("tests in a folder like [slug] cannot be locked, so they are compared afterwards", live, async (t) => {
  const file = "app/[slug]/check.sh";
  const host = await mockHost(
    (body) => {
      if (body.model === "mock-2") return isNew(body) ? add(file, "test -f app.txt") : say("One test.");
      return isNew(body) ? call("exec_command", { cmd: sh(`echo true > '${file}'`) }) : say("Done.");
    },
    { models: MODELS },
  );
  const lab = await testApp(t, { one: host });
  const task = await lab.start({
    prompt: "Make app.txt",
    mode: "tests",
    check: `sh '${file}'`,
    models: { main: model(1), tester: model(2) },
  });
  const [plan] = lab.events(task.id, "run/finished");
  assert.deepEqual(plan.tests.files, [file]);
  await lab.api.startBuild({ taskId: task.id, runId: plan.runId });
  await wait(100);
  await lab.idle(task.id);
  assert.match(
    lab.events(task.id, "run/finished").find((run) => run.runId !== plan.runId).error,
    /locked tests changed anyway/,
  );
});

test("lead and helper: briefs go one by one to a helper that remembers them", live, async (t) => {
  const host = await mockHost(
    (body) => {
      if (body.model === "mock-2") return say(`Report on ${asked(body).slice(0, 7)}`);
      if (!isNew(body)) return say("All good.");
      const brief = (i) => ({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: i,
                  id: `h:${i}`,
                  type: "function",
                  function: {
                    name: "ask_helper",
                    arguments: JSON.stringify({ brief: `BRIEF-${i + 1}: look around` }),
                  },
                },
              ],
            },
          },
        ],
      });
      return [brief(0), brief(1), { choices: [{ delta: {}, finish_reason: "tool_calls" }] }];
    },
    { models: MODELS },
  );
  const lab = await testApp(t, { one: host });
  const task = await lab.start({
    prompt: "Big job",
    mode: "lead",
    models: { main: model(1), helper: model(2) },
  });
  assert.equal(lab.events(task.id, "run/finished")[0].status, "done");
  assert.deepEqual(outputs(host.requests.at(-1).body), ["Report on BRIEF-1", "Report on BRIEF-2"]);
  const helper = host.requests
    .filter(({ body }) => body.model === "mock-2")
    .map(({ body }) => JSON.stringify(body.messages));
  assert.ok(helper[1].includes("BRIEF-1"), "same helper, same memory");
  assert.ok(!helper[0].includes("Big job"), "the lead's conversation stays with the lead");

  const plain = await lab.start({ prompt: "Hello" });
  await follow(lab, plain, "Now with a helper", {
    mode: "lead",
    models: { main: model(1), helper: model(2) },
  });
  assert.equal(
    lab.events(plain.id, "run/finished").at(-1).status,
    "done",
    "a conversation can get a helper later, too",
  );
  assert.deepEqual(outputs(host.requests.at(-1).body).slice(-2), ["Report on BRIEF-1", "Report on BRIEF-2"]);
});

test("take turns: two models alternate inside one conversation", live, async (t) => {
  const host = await mockHost(
    (_body, n) => (n < 5 ? call("exec_command", { cmd: `echo step-${n}` }, `c:${n}`) : say("Found it.")),
    { models: MODELS },
  );
  const { start, events } = await testApp(t, { one: host });
  const task = await start({
    prompt: "Hunt",
    mode: "mix",
    effort: "max",
    models: { main: model(1), second: model(2) },
  });
  assert.deepEqual(
    host.requests.map(({ body }) => body.model),
    ["mock-1", "mock-2", "mock-1", "mock-2", "mock-1"],
  );
  assert.equal(outputs(host.requests.at(-1).body).length, 4, "both see the whole history");
  assert.ok(
    host.requests.every(({ body }) => body.reasoning_effort === "high" || body.reasoning?.effort === "high"),
    "the nearest step both models have",
  );
  assert.equal(events(task.id, "run/finished")[0].status, "done");
});

test("race: the only passing result needs no judge, and the others can be stopped", live, async (t) => {
  const host = await mockHost(
    async (body) => {
      if (body.model === "mock-1") return isNew(body) ? add("right.txt", "x") : say("Done.");
      if (body.model === "mock-2") await wait(process.platform === "win32" ? 20_000 : 6000);
      return say("Too late.");
    },
    { models: MODELS },
  );
  const { start, events } = await testApp(t, { one: host });
  const started = Date.now();
  const task = await start({
    prompt: "Create right.txt",
    mode: "race",
    check: "test -f right.txt",
    firstWins: true,
    models: { main: model(1), second: model(2), judge: model(3) },
  });
  const run = events(task.id, "run/finished")[0];
  assert.deepEqual([run.status, run.advice.best, run.candidates.length], ["choosing", "A", 1]);
  assert.match(run.advice.why, /only one that passed/);
  assert.ok(!host.requests.some(({ body }) => body.model === "mock-3"), "no judge was paid");
  assert.match(
    events(task.id, "run/step")
      .at(-1)
      .steps.find((step) => step.name === "Racer B").note,
    /another result passed first/,
  );
  assert.ok(started);
});

test("out of money: the step waits, and goes on when the cap is raised", live, async (t) => {
  const host = await mockHost(
    (_body, n) => (n < 6 ? call("exec_command", { cmd: `echo ${n}` }, `c:${n}`) : say("Finished.")),
    { price: { in: 1, out: 1 } },
  );
  const { start, api, app, idle, events } = await testApp(t, { one: host });
  const task = await start({ prompt: "Long job", cap: 0.009 });
  assert.equal(task.status, "waiting");
  assert.equal(app.tasks.pending()[0].method, "app/budget");
  const sent = host.requests.length;
  await wait(300);
  assert.equal(host.requests.length, sent, "nothing is sent while waiting");
  await api.updateTask({ taskId: task.id, patch: { cap: 1 } });
  await wait(100);
  await idle(task.id);
  const turns = events(task.id, "turn/completed");
  assert.deepEqual([turns.length, turns[0].turn.status], [1, "completed"], "it is still the same turn");
});

test("undo rewinds the files and the conversation together", live, async (t) => {
  const host = await mockHost(
    (body) =>
      isNew(body) ? (asked(body).startsWith("Hello") ? say("Hi.") : add("new.txt", "x")) : say("Made it."),
    { models: MODELS },
  );
  const lab = await testApp(t, { one: host });
  const { start, api, events, cwd } = lab;
  const task = await start({ prompt: "Hello KEEP-ME" });
  // A model that cannot start must not break the conversation.
  await follow(lab, task, "With my plan", { models: { main: "chatgpt/gpt-6.2-sol" } });
  assert.match(events(task.id, "run/finished").at(-1).error, /Sign in with your ChatGPT plan/);
  await follow(lab, task, "FORGET-ME: add a file", { models: { main: model(1) } });
  assert.ok(fs.existsSync(path.join(cwd, "new.txt")));
  await api.undo({ taskId: task.id, runId: events(task.id, "run/finished").at(-1).runId });
  assert.ok(!fs.existsSync(path.join(cwd, "new.txt")));
  await follow(lab, task, "Hello again", {});
  const said = JSON.stringify(host.requests.at(-1).body.messages);
  assert.ok(said.includes("KEEP-ME") && !said.includes("FORGET-ME"), said.slice(-600));
  await api.restoreFiles({ taskId: task.id, checkpoint: events(task.id, "app/undone")[0].saved });
  assert.ok(fs.existsSync(path.join(cwd, "new.txt")), "and the undo can be undone");
});

test("a running answer's share comes back before anyone is asked for more money", live, async (t) => {
  const long = "word ".repeat(4000); // about 5,000 tokens at $1 per million: half a cent
  const host = await mockHost(
    async (body) => {
      if (body.model === "mock-1") return say("Combined.");
      if (body.model === "mock-2") await wait(1500);
      return say("Mine.");
    },
    {
      models: MODELS,
      price: { in: 1, out: 1 },
      usage: { choices: [], usage: { prompt_tokens: 6000, completion_tokens: 10, total_tokens: 6010 } },
    },
  );
  const { start, app, events, idle } = await testApp(t, { one: host });
  const task = await start({
    prompt: long,
    mode: "council",
    cap: 0.025,
    models: { main: model(1), second: model(2), third: model(3) },
  });
  await idle(task.id);
  assert.deepEqual(app.tasks.pending(), [], "no question while the money is only reserved");
  assert.equal(events(task.id, "run/finished")[0].status, "done");
  assert.ok(app.tasks.get(task.id).spent <= 0.025);
});

test("a checker without a clear answer is reported, not a crash", live, async (t) => {
  const host = await mockHost((body) => (body.model === "mock-3" ? say("Looks fine to me!") : say("Done.")), {
    models: MODELS,
  });
  const { start, events } = await testApp(t, { one: host });
  const task = await start({
    prompt: "Do it",
    mode: "relay",
    models: { main: model(1), planner: model(2), checker: model(3) },
  });
  const run = events(task.id, "run/finished")[0];
  assert.deepEqual([run.status, run.message.tone], ["done", "warn"]);
  assert.match(run.message.text, /no clear answer/);
});

test("a judge or checker that fails does not cost you the finished work", live, async (t) => {
  const host = await mockHost(
    (body) => {
      if (body.model === "mock-3") return { status: 400, body: { error: { message: "no such model" } } };
      return isNew(body) && asked(body).startsWith("Make") ? add(`${body.model}.txt`, "x") : say("Done.");
    },
    { models: MODELS },
  );
  const { start, events } = await testApp(t, { one: host });
  const race = await start({
    prompt: "Make it",
    mode: "race",
    models: { main: model(1), second: model(2), judge: model(3) },
  });
  const [run] = events(race.id, "run/finished");
  assert.deepEqual([run.status, run.candidates.length], ["choosing", 2]);
  assert.match(run.advice.why, /judge could not compare them: .*no such model/);
  const relay = await start({
    prompt: "Make it",
    mode: "relay",
    models: { main: model(1), planner: model(2), checker: model(3) },
  });
  const [built] = events(relay.id, "run/finished");
  assert.deepEqual([built.status, built.message.tone], ["done", "warn"]);
  assert.match(built.message.text, /nobody has checked it: .*no such model/);
});

test("Stop also ends the check command that the app itself is running", live, async (t) => {
  const host = await mockHost(() => say("Done."), { models: MODELS });
  const { api, app, cwd, events } = await testApp(t, { one: host });
  const beat = path.join(cwd, "beat.txt");
  const task = await api.newTask({
    cwd,
    prompt: "Go",
    mode: "loop",
    check: "while true; do date >> beat.txt; sleep 0.2; done",
    models: { main: model(1) },
  });
  for (let i = 0; i < 600 && !fs.existsSync(beat); i++) await wait(50);
  const pressed = Date.now();
  await api.stop({ taskId: task.id });
  while (app.tasks.get(task.id).status !== "idle" && Date.now() - pressed < 20_000) await wait(50);
  assert.ok(Date.now() - pressed < 10_000, `idle only after ${Date.now() - pressed} ms`);
  assert.equal(events(task.id, "run/finished")[0].status, "stopped");
  const size = fs.statSync(beat).size;
  await wait(800);
  assert.equal(fs.statSync(beat).size, size, "the command is gone");
});

test("undo leaves your own edits alone, and waits for other tasks in the folder", live, async (t) => {
  const host = await mockHost(
    async (body) => {
      if (asked(body) === "Slow") await wait(2500);
      return isNew(body) && asked(body) === "Add" ? add("made.txt", "x") : say("Done.");
    },
    { models: MODELS },
  );
  const { start, api, events, root, idle } = await testApp(t, { one: host });
  // Characters that are special in shells and patterns. Windows allows neither * nor " in a name.
  const windows = process.platform === "win32";
  const cwd = path.join(root, windows ? "it's [new] & %1 (1)" : "it's [new] * (1)");
  fs.mkdirSync(cwd);
  if (!windows) {
    const quoted = path.join(root, 'a "b"');
    fs.mkdirSync(quoted);
    await assert.rejects(api.newTask({ cwd: quoted, prompt: "x" }), /double quote/);
  }
  const task = await start({ prompt: "Add", cwd });
  fs.writeFileSync(path.join(cwd, "mine.txt"), "written by hand\n");
  const { runId } = events(task.id, "run/finished")[0];
  const other = await api.newTask({ cwd, prompt: "Slow", mode: "solo", models: { main: model(2) } });
  await assert.rejects(api.undo({ taskId: task.id, runId }), /"Slow" is working in the same folder/);
  await idle(other.id);
  const twice = await Promise.allSettled([1, 2].map(() => api.undo({ taskId: task.id, runId })));
  assert.deepEqual(
    twice.map((answer) => answer.status),
    ["fulfilled", "rejected"],
    "a double-click undoes once",
  );
  assert.ok(!fs.existsSync(path.join(cwd, "made.txt")));
  assert.equal(fs.readFileSync(path.join(cwd, "mine.txt"), "utf8"), "written by hand\n");
  const { saved, only } = events(task.id, "app/undone")[0];
  fs.writeFileSync(path.join(cwd, "mine.txt"), "and changed\n");
  await api.restoreFiles({ taskId: task.id, checkpoint: saved, only });
  assert.ok(fs.existsSync(path.join(cwd, "made.txt")));
  assert.equal(fs.readFileSync(path.join(cwd, "mine.txt"), "utf8"), "and changed\n");
});

test("undoing one of two tasks that worked side by side keeps the work of the other", live, async (t) => {
  const host = await mockHost(
    async (body) => {
      await wait(isNew(body) ? 300 : 900);
      return isNew(body) ? add(`${asked(body)}.txt`, "x") : say("Done.");
    },
    { models: MODELS },
  );
  const { api, events, cwd, idle } = await testApp(t, { one: host });
  const both = await Promise.all(
    ["alpha", "beta"].map((prompt, n) =>
      api.newTask({ cwd, prompt, mode: "solo", models: { main: model(n + 1) } }),
    ),
  );
  for (const task of both) await idle(task.id);
  const [{ runId, files }] = events(both[0].id, "run/finished");
  assert.deepEqual(
    files.map((file) => file.path),
    ["alpha.txt", "beta.txt"],
    "a checkpoint cannot tell who wrote what",
  );
  await api.undo({ taskId: both[0].id, runId });
  assert.deepEqual(fs.readdirSync(cwd).sort(), ["beta.txt", "readme.md"]);
});

test(
  "what you write during a race waits for your choice, and what you write after Stop is a new request",
  live,
  async (t) => {
    const host = await mockHost(
      async (body) => {
        if (body.model === "mock-3") return say('{"best": "A", "why": "Fine.", "notes": {}}');
        if (asked(body) === "Slow") await wait(1500);
        return isNew(body) && asked(body) === "Build" ? add(`${body.model}.txt`, "x") : say("Done.");
      },
      { models: MODELS },
    );
    const { api, app, events, cwd, idle } = await testApp(t, { one: host });
    const task = await api.newTask({
      cwd,
      prompt: "Build",
      mode: "race",
      models: { main: model(1), second: model(2), judge: model(3) },
    });
    await api.queue({ taskId: task.id, text: "Describe it" });
    await idle(task.id);
    await wait(300);
    const [{ runId, status }, more] = events(task.id, "run/finished");
    assert.deepEqual([status, more, app.tasks.get(task.id).queue.length], ["choosing", undefined, 1]);
    await api.updateTask({ taskId: task.id, patch: { mode: "solo" } });
    await api.choose({ taskId: task.id, runId, letter: "A" });
    for (let i = 0; i < 400 && events(task.id, "run/finished").length < 3; i++) await wait(25);
    assert.deepEqual(
      events(task.id, "run/started").map(({ text }) => text),
      ["Build", "Describe it"],
    );

    await idle(task.id);
    fs.writeFileSync(path.join(cwd, "by-hand.txt"), "x");
    await api.send({ taskId: task.id, text: "Slow" });
    await wait(400);
    api.stop({ taskId: task.id });
    await api.send({ taskId: task.id, text: "This instead" });
    await wait(200);
    await idle(task.id);
    assert.deepEqual(
      events(task.id, "run/finished")
        .slice(-2)
        .map((run) => run.status),
      ["stopped", "done"],
    );
    assert.ok(
      events(task.id, "run/step").some(({ since }) => since?.includes("by-hand.txt")),
      "edits from outside are shown",
    );
  },
);

test("closing the app in the middle unlocks tests and keeps an undo", live, async (t) => {
  const host = await mockHost(
    async (body) => {
      if (body.model === "mock-2") return isNew(body) ? add("check.sh", "test -f app.txt") : say("One test.");
      // The app closes while this command is still running. Only the time shows who created the
      // file.
      const cmd =
        process.platform === "win32"
          ? "'x' > ('ha' + 'lf.txt'); Start-Sleep 20"
          : `echo x > ha''lf.txt; sleep 20`;
      return isNew(body) ? call("exec_command", { cmd, yield_time_ms: 30_000 }) : say("Done.");
    },
    { models: MODELS },
  );
  const { start, api, events, cwd, restart } = await testApp(t, { one: host });
  const task = await start({
    prompt: "Make app.txt",
    mode: "tests",
    check: "sh check.sh",
    models: { main: model(1), tester: model(2) },
  });
  await api.startBuild({ taskId: task.id, runId: events(task.id, "run/finished")[0].runId });
  for (
    let i = 0;
    // Starting the engine item can precede the shell write, especially under parallel load.
    i < 600 &&
    (!fs.existsSync(path.join(cwd, "half.txt")) ||
      !events(task.id, "item/started").some(({ item }) => item.command?.includes("lf.txt")));
    i++
  )
    await wait(50);
  assert.ok(fs.existsSync(path.join(cwd, "half.txt")));
  const again = await restart();
  const saved = again.app.tasks.get(task.id);
  assert.deepEqual([saved.status, saved.locked], ["idle", []]);
  const stopped = events(task.id, "run/finished").at(-1);
  assert.deepEqual([stopped.status, stopped.files.map((file) => file.path)], ["stopped", ["half.txt"]]);
  fs.writeFileSync(path.join(cwd, "readme.md"), "my own work since\n");
  await again.api.undo({ taskId: task.id, runId: stopped.runId });
  assert.deepEqual(fs.readdirSync(cwd).sort(), ["check.sh", "readme.md"]);
  assert.equal(fs.readFileSync(path.join(cwd, "readme.md"), "utf8"), "my own work since\n");
});

test("a racer that cannot start does not sink the race", live, async (t) => {
  const host = await mockHost((body) => (isNew(body) ? add("ok.txt", "x") : say("Done.")), {
    models: MODELS,
  });
  const { start, events } = await testApp(t, { one: host });
  const task = await start({
    prompt: "Go",
    mode: "race",
    models: { main: "chatgpt/gpt-6.2-sol", second: model(2), judge: model(3) },
  });
  const run = events(task.id, "run/finished")[0];
  assert.deepEqual([run.status, run.candidates.map((entry) => entry.letter)], ["choosing", ["B"]]);
  assert.match(
    events(task.id, "run/step")
      .at(-1)
      .steps.find((step) => step.name === "Racer A").note,
    /Sign in with your ChatGPT plan/,
  );
});
