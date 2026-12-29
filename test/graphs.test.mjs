import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { BUILT_IN } from "../server/flow-library.mjs";
import { tidy } from "../web/flow-layout.mjs";
import { ANY, asMode, changesOf, closest, graphOf, inWords, sameWork } from "../web/flow-presets.mjs";
import { outsOf, readFlow } from "../web/flow-rules.mjs";
import { liveOf, trailOf } from "../web/flow-run.mjs";
import { ENGINE, call, mockHost, say, testApp } from "./helpers.mjs";

const live = { skip: ENGINE ? false : "the Codex engine is not installed; start the app once" };
const MODELS = ["mock-1", "mock-2", "mock-3", "mock-4"];
const model = (n) => `one/mock-${n}`;
const add = (file, text) =>
  call("apply_patch", { input: `*** Begin Patch\n*** Add File: ${file}\n+${text}\n*** End Patch` });
const asked = (body) =>
  body.messages.filter((m) => m.role === "user" && !String(m.content).startsWith("<system_note>")).at(-1)
    .content;
const isNew = (body) => body.messages.at(-1).role === "user";
const nodeOf = (flow, id) => flow.nodes.find((node) => node.id === id);
const without = (flow, id) => ({
  ...flow,
  nodes: flow.nodes.filter((node) => node.id !== id),
  edges: flow.edges.filter((edge) => edge.from !== id && edge.to !== id),
});
const change = (flow, id, values) => ({
  ...flow,
  nodes: flow.nodes.map((node) => (node.id === id ? { ...node, ...values } : node)),
});

/** Checks that what ran is what the graph shows: the same steps, along its lines, by its models. */
function follows({ flow, done = [] }, steps, main) {
  const seen = new Set(["start", ...done]);
  assert.ok(steps.length);
  for (const step of steps) {
    const node = nodeOf(flow, step.node);
    assert.ok(node, `"${step.name}" is not in the graph (${step.node})`);
    assert.ok(
      seen.has(node.id) || flow.edges.some((edge) => edge.to === node.id && seen.has(edge.from)),
      `nothing in the graph leads to "${step.name}" yet`,
    );
    if (step.model && step.name !== "Helper" && step.model !== "mix") {
      const models = [node.models ?? [], node.model ?? main, node.judge].flat();
      assert.ok(models.includes(step.model), `"${step.name}" was done by ${step.model}, not ${models}`);
    }
    seen.add(node.id);
  }
  return [...new Set(steps.map((step) => step.node))];
}

test("a mode does what its graph shows", live, async (t) => {
  let checks = 0;
  const host = await mockHost(
    (body) => {
      const text = asked(body);
      if (text.includes('"ok": true or false'))
        return say(++checks % 2 ? '{"ok": false, "problems": ["a: wrong"]}' : '{"ok": true, "problems": []}');
      if (text.includes('{"best": "A"')) return say('{"best": "A", "why": "shorter"}');
      if (!isNew(body)) return say("Done.");
      if (text.includes("Write tests for this request")) return add("check.sh", "test -f app.txt");
      if (body.model === "mock-3" || text.includes("The check still fails")) return add("app.txt", "x");
      return add(`${body.model}-${host.requests.length}.txt`, "x");
    },
    { models: MODELS },
  );
  const lab = await testApp(t, { one: host });
  const { start, events, api, idle, root } = lab;
  const main = model(1);
  const play = async (mode, models, options) => {
    const cwd = path.join(root, mode); // each in a folder of its own, so that all can run at once
    fs.mkdirSync(cwd);
    const task = await start({ cwd, prompt: "Make it", mode, models: { main, ...models }, ...options });
    const [begun] = events(task.id, "run/started");
    assert.deepEqual(
      begun.flow.nodes.map((node) => node.id),
      graphOf(mode, { main, ...models }).nodes.map((node) => node.id),
    );
    const ended = events(task.id, "run/finished").at(-1);
    assert.ok(["done", "choosing", "planning"].includes(ended.status), ended.error);
    const { steps } = events(task.id, "run/step").at(-1);
    return { task, begun, ended, steps, ids: follows(begun, steps, main) };
  };
  const [solo, lead, mix, council, relay, race, loop, tests] = await Promise.all([
    play("solo"),
    play("lead", { helper: model(2) }),
    play("mix", { second: model(2) }),
    play("council", { second: model(2), third: model(3), fourth: model(4) }),
    play("relay", { planner: model(2), checker: model(4) }),
    play("race", { second: model(2), racer3: model(3), judge: model(4) }),
    play("loop", { stronger: model(3) }, { check: "test -f app.txt" }),
    play("tests", { tester: model(2) }, { check: "sh check.sh" }),
  ]);
  assert.deepEqual([solo.ids, lead.ids, mix.ids], [["work"], ["lead"], ["work"]]);
  assert.deepEqual(council.ids.toSorted(), ["chair", "member-1", "member-2", "member-3"]);
  assert.deepEqual(relay.ids, ["plan", "build", "check", "fix"]);
  assert.deepEqual([race.ids, race.ended.waits], [["race"], "race"]);
  assert.deepEqual(loop.ids, ["attempt", "check", "repair"]);

  // Tests first has two halves, and both belong to the same graph.
  assert.deepEqual([tests.ids, tests.ended.waits], [["write-tests", "do-they-fail"], "right-tests"]);
  await api.startBuild({ taskId: tests.task.id, runId: tests.ended.runId });
  for (let i = 0; i < 600 && events(tests.task.id, "run/started").length < 2; i++)
    await new Promise((resolve) => setTimeout(resolve, 25));
  await idle(tests.task.id);
  const second = events(tests.task.id, "run/started")[1];
  assert.deepEqual(second.done, ["write-tests", "do-they-fail", "right-tests"]);
  const { steps } = events(tests.task.id, "run/step").at(-1);
  assert.equal(follows(second, steps, main)[0], "build");
});

test("a stronger model starts over where the graph says so", live, async (t) => {
  const host = await mockHost(
    (body) =>
      !isNew(body) ? say("Done.") : body.model === "mock-2" ? add("done.txt", "ok") : say("I tried."),
    { models: MODELS },
  );
  const { start, events } = await testApp(t, { one: host });
  const task = await start({
    prompt: "Create done.txt",
    mode: "loop",
    check: "test -f done.txt",
    models: { main: model(1), stronger: model(2) },
  });
  const { steps } = events(task.id, "run/step").at(-1);
  assert.deepEqual(
    steps.map((step) => step.node),
    ["attempt", "check", "repair", "check", "fresh-start", "fresh-start", "check-again"],
  );
  follows(events(task.id, "run/started")[0], steps, model(1));
});

test("your own version of a preset works like the preset", live, async (t) => {
  let checks = 0;
  const host = await mockHost(
    (body) => {
      const text = asked(body);
      if (text.includes('{"answer": "problems" or "fine"'))
        return say(
          ++checks === 1
            ? 'a.txt has the wrong word.\n\n{"answer": "problems", "why": "it does not fit"}'
            : '{"answer": "fine", "why": "it fits"}',
        );
      if (body.model === "mock-2") return say("1. Create a.txt");
      return isNew(body) ? add(text.includes("A reviewer checked") ? "b.txt" : "a.txt", "hi") : say("Built.");
    },
    { models: MODELS },
  );
  const { api, start, events, cwd } = await testApp(t, { one: host });
  const models = { main: model(1), planner: model(2), checker: model(3) };
  const saved = await api.saveFlow({
    ...graphOf("relay", models),
    id: undefined,
    name: "Mine",
    base: "relay",
  });
  assert.equal(saved.base, "relay", "it remembers where it comes from");
  const task = await start({ prompt: "Make a file", mode: `flow:${saved.id}`, models: { main: model(1) } });
  const [run] = events(task.id, "run/finished");
  assert.equal(run.status, "done", run.error);
  const { steps } = events(task.id, "run/step").at(-1);
  assert.deepEqual(
    steps.map((step) => [step.name, step.model]),
    [
      ["Plan", model(2)],
      ["Build", model(1)],
      ["Check", model(3)],
      ["Fix", model(1)],
      ["Check", model(3)],
    ],
  );
  const prompts = host.requests.filter(({ body }) => isNew(body)).map(({ body }) => asked(body));
  assert.match(prompts[2], /<changes>[\s\S]*\+hi[\s\S]*<\/changes>/, "the checker sees the real changes");
  assert.match(prompts[3], /problems\. it does not fit\s+a\.txt has the wrong word/, "Fix gets all it wrote");
  assert.doesNotMatch(prompts[3], /\{"answer"/);
  assert.deepEqual(
    fs.readdirSync(cwd).filter((name) => name.endsWith(".txt")),
    ["a.txt", "b.txt"],
  );
});

test("a step is told the command of the check that decides, and stays where it was put", live, async (t) => {
  const host = await mockHost((body) => (isNew(body) ? add("good.txt", "x") : say("Done.")), {
    models: MODELS,
  });
  const { api, start, events } = await testApp(t, { one: host });
  const flow = change(graphOf("loop", {}), "check", { command: "test -f good.txt", x: 700, y: 0 });
  const saved = await api.saveFlow({ ...flow, id: undefined, name: "Mine", base: "loop" });
  const listed = nodeOf(
    (await api.state()).flows.find(({ id }) => id === saved.id),
    "check",
  );
  assert.deepEqual([listed.x, listed.y], [700, 0], "beside the others, as the user wants it");
  const task = await start({
    prompt: "Go",
    mode: `flow:${saved.id}`,
    check: "false",
    models: { main: model(1) },
  });
  assert.equal(events(task.id, "run/finished")[0].status, "done");
  assert.match(asked(host.requests[0].body), /succeeds: `test -f good\.txt`/);
});

test("a fresh start keeps the tests that are locked", live, async (t) => {
  const host = await mockHost(
    (body) => {
      if (!isNew(body)) return say("Done.");
      if (asked(body).includes("WRITE")) return add("check.sh", "test -f good.txt");
      return add(body.model === "mock-2" ? "good.txt" : "junk.txt", "x");
    },
    { models: MODELS },
  );
  const { api, start, events, cwd } = await testApp(t, { one: host });
  const step = (name, more) => ({ id: name.toLowerCase(), name, kind: "model", x: 0, y: 0, ...more });
  const line = (from, to, out = "done") => ({ from, to, out });
  const saved = await api.saveFlow({
    name: "Locked",
    nodes: [
      { id: "start", kind: "start", name: "Your request" },
      step("Tests", { prompt: "WRITE", talk: "new", lock: true }),
      step("First", {}),
      step("Check", { kind: "check", command: "sh check.sh" }),
      step("Second", { clean: true, model: model(2) }),
      step("Again", { kind: "check", command: "sh check.sh" }),
    ],
    edges: [
      line("start", "tests"),
      line("tests", "first"),
      line("first", "check"),
      line("check", "second", "failed"),
      line("second", "again"),
    ],
  });
  const task = await start({ prompt: "Go", mode: `flow:${saved.id}`, models: { main: model(1) } });
  const [run] = events(task.id, "run/finished");
  assert.equal(run.status, "done", run.error);
  assert.deepEqual(
    fs.readdirSync(cwd).filter((name) => /\.(?:sh|txt)$/.test(name)),
    ["check.sh", "good.txt"],
    "the failed attempt is gone, the tests are not",
  );
});

test("the graph of a mode follows its models", () => {
  const names = (id, models) => graphOf(id, models).nodes.map((node) => node.name);
  assert.ok(!names("loop", {}).includes("Fresh start"), "nobody steps in");
  assert.ok(names("loop", { stronger: "a/b" }).includes("Fresh start"));
  assert.equal(names("council", {}).length, 4);
  assert.equal(names("council", { fourth: "a/b" }).length, 5);
  const race = nodeOf(graphOf("race", { main: "a/1", second: "a/2", judge: "a/3" }), "race");
  assert.deepEqual([race.models, race.judge], [["a/1", "a/2"], "a/3"]);
  const plan = nodeOf(graphOf("relay", { planner: "a/1" }), "plan");
  assert.deepEqual([plan.model, plan.roles], ["a/1", { model: "planner" }]);
  assert.equal(graphOf("relay", { planner: "a/1" }), graphOf("relay", { planner: "a/1" }), "drawn once");
  assert.equal(inWords(graphOf("relay", {})), "Plan → Build → Check → Fix");
});

test("a changed graph is recognized, and its changes are said in words", () => {
  const presets = [
    ...["solo", "relay", "loop", "council"].map((id) => ({ id, flow: graphOf(id, {}) })),
    ...BUILT_IN.map((flow) => ({ id: `flow:${flow.id}`, flow })),
  ];
  const relay = graphOf("relay", {});
  const mine = (flow) => ({ ...readFlow(flow), base: undefined });
  const said = (flow, base = relay) =>
    changesOf(base, flow, (slug) => slug.split("/")[1]).map(({ text }) => text);

  // Where the steps are drawn makes no difference, what they do does.
  assert.ok(sameWork(relay, mine(change(relay, "plan", { x: 900, y: -40 }))));
  assert.ok(!sameWork(relay, mine(change(relay, "plan", { effort: "max" }))));
  assert.deepEqual(said(mine(relay)), []);

  const other = mine(
    change(change(relay, "plan", { model: "a/kimi", name: "Think" }), "fix", { prompt: "Fix all." }),
  );
  assert.equal(closest(other, presets).id, "relay");
  assert.deepEqual(said(other), [
    '"Plan" is called "Think" now.',
    '"Think" uses kimi.',
    '"Fix" has other instructions.',
  ]);
  const loop = { ...relay, edges: relay.edges.map((edge) => (edge.max ? { ...edge, max: 3 } : edge)) };
  assert.deepEqual(said(mine(loop)), ['"Check" leads to "Fix" at most 3 times.']);
  const longer = {
    ...relay,
    nodes: [...relay.nodes, { id: "new", kind: "tool", name: "Scan code", x: 0, y: 0, tool: "scan_code" }],
    edges: [...relay.edges, { from: "check", out: "fine", to: "new" }],
  };
  assert.deepEqual(said(mine(longer)), ['"Scan code" is new: Tool.']);

  const careful = BUILT_IN.find(({ id }) => id === "careful");
  const shorter = mine(without(careful, "look-for-excess"));
  assert.equal(closest(shorter, presets).id, "flow:careful");
  assert.deepEqual(said(shorter, careful), ['"Look for excess" is gone.']);

  // Two unrelated steps are nobody's version of anything big.
  const odd = tidy(
    readFlow({
      nodes: ["ask", "tool", "tool", "each", "verify"].map((kind, n) => ({
        id: `n${n}`,
        kind,
        name: `S${n}`,
      })),
      edges: [],
    }),
  );
  assert.equal(closest(odd, presets), undefined);
  // A model that nobody has chosen in the preset is not a change.
  const open = graphOf("loop", { stronger: ANY });
  assert.deepEqual(
    said(mine(change(change(open, "fresh-start", { model: "a/b" }), "repair-again", { model: "a/b" })), open),
    [],
  );
});

test("a run lights up the steps and the lines it has taken", () => {
  const flow = graphOf("relay", {});
  const step = (node, status = "done") => ({ node, status, ms: 1000, cost: 0.01 });
  const run = {
    flow,
    status: "running",
    steps: [step("plan"), step("build"), step("check"), step("fix"), step("check", "running")],
  };
  const now = liveOf(run);
  assert.deepEqual([now.get("start").status, now.get("fix").status], ["done", "done"]);
  assert.deepEqual([now.get("check").status, now.get("check").times], ["running", 2]);
  const trail = trailOf(run);
  assert.deepEqual([...trail.now], ["fix check"], "it came from Fix this time, not from Build");
  assert.deepEqual([...trail.used].toSorted(), [
    "build check",
    "check fix",
    "fix check",
    "plan build",
    "start plan",
  ]);
  assert.equal(liveOf({ ...run, status: "stopped" }).get("check").status, "failed", "it was stopped");
  const council = graphOf("council", {});
  const all = {
    flow: council,
    status: "running",
    steps: [step("member-1"), step("member-2"), step("chair", "running")],
  };
  assert.deepEqual([...trailOf(all).now].toSorted(), ["member-1 chair", "member-2 chair"]);
  const half = {
    flow: graphOf("tests", {}),
    status: "planning",
    waits: "right-tests",
    steps: [step("write-tests")],
  };
  assert.equal(liveOf(half).get("right-tests").status, "waiting");
  assert.equal(liveOf({ ...half, status: "done" }).has("right-tests"), false);
  assert.equal(liveOf(undefined).size, 0);
  const asks = {
    flow: half.flow,
    status: "running",
    steps: [step("do-they-fail"), step("right-tests", "running")],
  };
  assert.equal(liveOf(asks).get("right-tests").status, "waiting", "a question does not work, it waits");
  assert.equal(trailOf(asks).now.size, 0);
  const race = (name) =>
    liveOf({
      flow: graphOf("race", { main: "a/1", second: "a/2" }),
      status: "running",
      steps: [{ node: "race", name, status: "running" }],
    }).get("race").status;
  assert.deepEqual(
    [race("Check A: npm test"), race("Race")],
    ["running", "waiting"],
    "only a question waits",
  );
});

test("a flow looks like a mode to the rest of the app", () => {
  const audit = asMode(BUILT_IN.find(({ id }) => id === "audit"));
  assert.deepEqual([audit.id, audit.security, audit.roles[0].id], ["flow:audit", false, "main"]);
  assert.ok(audit.tagline.length < 60 && audit.tip.length > audit.tagline.length && audit.cost);
  assert.equal(asMode(BUILT_IN.find(({ id }) => id === "webtest")).security, true);
  for (const flow of BUILT_IN)
    for (const edge of flow.edges) assert.ok(outsOf(nodeOf(flow, edge.from)).includes(edge.out), flow.name);
});
