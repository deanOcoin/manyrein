import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { BUILT_IN } from "../server/flow-library.mjs";
import { listIn } from "../server/flows.mjs";
import {
  WIDTH,
  distanceTo,
  heightOf,
  inPort,
  middleOf,
  outPort,
  routesOf,
  tidy,
  untouched,
  upright,
} from "../web/flow-layout.mjs";
import { GRAPHED, graphOf } from "../web/flow-presets.mjs";
import { KINDS, closesLoop, problemsOf, readFlow, talkOf } from "../web/flow-rules.mjs";
import { ENGINE, call, mockHost, say, testApp } from "./helpers.mjs";

const live = { skip: ENGINE ? false : "the Codex engine is not installed; start the app once" };
const MODELS = ["mock-1", "mock-2", "mock-3"];
const model = (n) => `one/mock-${n}`;
const add = (file, text) =>
  call("apply_patch", { input: `*** Begin Patch\n*** Add File: ${file}\n+${text}\n*** End Patch` });
const asked = (body) =>
  body.messages.filter((m) => m.role === "user" && !String(m.content).startsWith("<system_note>")).at(-1)
    .content;
const isNew = (body) => body.messages.at(-1).role === "user";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Keep the first reply open until the second request really reaches the host.
// Starting a second engine thread can take longer on a busy Mac. The deadline
// releases a serial scheduler as well, so it fails the overlap assertion.
function overlap() {
  const pair = Promise.withResolvers();
  let active = 0;
  let peak = 0;
  return {
    async arrive() {
      peak = Math.max(peak, ++active);
      if (active === 2) pair.resolve();
      const timer = setTimeout(pair.resolve, 5000);
      await pair.promise;
      clearTimeout(timer);
      active--;
    },
    peak: () => peak,
  };
}

/** Builds a flow from steps by name and [from, to, out, max] edges. */
const make = (steps, lines) => ({
  name: "Test",
  nodes: [
    { id: "start", kind: "start", name: "Your request" },
    ...Object.entries(steps).map(([name, step]) => ({ id: name, name, kind: "model", ...step })),
  ],
  edges: lines.map(([from, to, out = "done", max]) => ({ from, to, out, max })),
});
/** Runs a flow and returns what happened. */
async function play(t, flow, respond, options = {}) {
  const host = await mockHost(respond, { models: MODELS });
  const lab = await testApp(t, { one: host });
  const saved = await lab.api.saveFlow(flow);
  const task = await lab.start({
    prompt: "THE-REQUEST",
    mode: `flow:${saved.id}`,
    models: { main: model(1) },
    ...options,
  });
  const finished = () => lab.events(task.id, "run/finished").at(-1);
  const steps = () =>
    lab
      .events(task.id, "run/step")
      .at(-1)
      .steps.map((step) => [step.name, step.status]);
  return {
    ...lab,
    host,
    task,
    saved,
    finished,
    steps,
    prompts: () => host.requests.filter(({ body }) => isNew(body)).map(({ body }) => asked(body)),
  };
}

/** Every graph that comes with the app: the bigger flows, and the modes with few and with many models. */
const EVERYONE = Object.fromEntries(
  ["planner", "checker", "second", "third", "fourth", "stronger", "racer3", "judge", "tester", "helper"].map(
    (role) => [role, `one/${role}`],
  ),
);
const COMES_WITH_IT = [
  ...BUILT_IN,
  ...GRAPHED.flatMap((id) =>
    [
      { main: "one/main", second: "one/second" },
      { main: "one/main", ...EVERYONE },
    ].map((models) => ({
      ...graphOf(id, models),
      name: id,
    })),
  ),
];

test("graphs that come with the app are complete, and nothing in them overlaps", () => {
  for (const flow of COMES_WITH_IT) {
    const problems = problemsOf(flow, { check: "npm test", engagement: "x" });
    assert.deepEqual([flow.name, problems], [flow.name, []]);
    for (const node of flow.nodes) assert.ok(node.name && KINDS[node.kind], flow.name);
    for (const [i, a] of flow.nodes.entries())
      for (const b of flow.nodes.slice(i + 1))
        assert.ok(
          a.x + WIDTH <= b.x || b.x + WIDTH <= a.x || a.y + heightOf(a) <= b.y || b.y + heightOf(b) <= a.y,
          `${flow.name}: ${a.name} covers ${b.name}`,
        );
  }
  assert.equal(new Set([...BUILT_IN.map(({ id }) => id), ...GRAPHED]).size, BUILT_IN.length + GRAPHED.length);
});

test("lines go from the right result to the right step, and around the others", () => {
  const scattered = {
    ...BUILT_IN[0],
    name: "moved by hand",
    nodes: BUILT_IN[0].nodes.map((node, n) => ({ ...node, x: ((n * 5) % 7) * 290, y: ((n * 3) % 5) * 190 })),
  };
  for (const flow of [...COMES_WITH_IT, scattered]) {
    const routes = routesOf(flow);
    assert.equal(routes.size, flow.edges.length);
    for (const [edge, points] of routes) {
      const [start, end] = [edge.from, edge.to].map((id) => flow.nodes.find((node) => node.id === id));
      const about = `${flow.name}: ${start.name} to ${end.name}`;
      assert.deepEqual(points[0], outPort(start, edge.out), about);
      const { x, y } = points.at(-1);
      const isOnTop = y === end.y && Math.abs(x - inPort(end).x) < 1;
      const isAtSide = (x === end.x || x === end.x + WIDTH) && y > end.y && y < end.y + heightOf(end);
      assert.ok(isOnTop || isAtSide, `${about} ends at ${x},${y}`);
      for (const [n, b] of points.slice(1).entries()) {
        const a = points[n];
        assert.ok(a.x === b.x || a.y === b.y, `${about} is not straight`);
        for (const node of flow.nodes)
          assert.ok(
            Math.max(a.x, b.x) <= node.x ||
              Math.min(a.x, b.x) >= node.x + WIDTH ||
              Math.max(a.y, b.y) <= node.y ||
              Math.min(a.y, b.y) >= node.y + heightOf(node),
            `${about} runs behind ${node.name}`,
          );
      }
    }
  }
});

test("a flow from version 1.0 is turned upright, a newer one stays as it is", () => {
  for (const flow of COMES_WITH_IT) {
    const sideways = flow.nodes.map((node, n) => ({ ...node, x: (n % 4) * 308, y: Math.floor(n / 4) * 200 }));
    const { nodes } = upright({ nodes: sideways, edges: flow.edges });
    const start = nodes.find((node) => node.kind === "start");
    for (const edge of flow.edges.filter(({ from }) => from === start.id))
      assert.ok(nodes.find((node) => node.id === edge.to).y > start.y, flow.name);
    const newer = { nodes: sideways, edges: flow.edges, down: true };
    assert.equal(upright(newer), newer);
  }
});

test("moving a step only works out the lines that it touches", () => {
  const flow = BUILT_IN.find(({ id }) => id === "careful");
  const routes = routesOf(flow);
  const at = (by) => (id) => {
    const node = flow.nodes.find((entry) => entry.id === id);
    return { ...node, x: node.x + by };
  };
  const kept = untouched(routes, new Set(["finish"]), at(0), at(40));
  assert.equal(kept.size, flow.edges.length - 2, "only the two lines that end there");
  const moved = {
    ...flow,
    nodes: flow.nodes.map((node) => (node.id === "finish" ? at(40)("finish") : node)),
  };
  const now = routesOf(moved, kept);
  assert.equal(now.size, flow.edges.length);
  for (const [edge, points] of kept) assert.equal(now.get(edge), points);
});

test("what cannot work is said before it runs", () => {
  const text = (flow, world) =>
    problemsOf(readFlow(flow), world)
      .map((problem) => problem.text)
      .join("\n");
  assert.match(text(make({ A: {} }, [])), /Connect your request[\s\S]*Nothing leads to this step/);
  assert.match(
    text(
      make({ A: {}, B: {} }, [
        ["start", "A"],
        ["A", "B"],
        ["B", "A"],
      ]),
    ),
    /could go on forever/,
  );
  assert.equal(
    text(
      make({ A: {}, B: {} }, [
        ["start", "A"],
        ["A", "B"],
        ["B", "A", "done", 2],
      ]),
    ),
    "",
  );
  assert.match(
    text(make({ A: { prompt: "Use {{nobody}}" } }, [["start", "A"]])),
    /\{\{nobody\}\} stands for nothing/,
  );
  assert.match(
    text(make({ A: { model: "x/y" } }, [["start", "A"]]), { model: () => undefined }),
    /"x\/y" is not available/,
  );
  assert.match(
    text(
      make({ A: { talk: "new" }, B: { talk: "new" } }, [
        ["start", "A"],
        ["start", "B"],
      ]),
    ),
    /can change the same files at the same time/,
  );
  assert.match(
    text(
      make({ A: {}, B: { files: "read" } }, [
        ["start", "A"],
        ["start", "B"],
      ]),
    ),
    /cannot both use the main conversation/,
  );
  assert.match(
    text(make({ A: { kind: "check" } }, [["start", "A"]]), { check: "" }),
    /Write the command here/,
  );
  assert.match(
    text(make({ A: { kind: "verify" } }, [["start", "A"]]), { engagement: undefined }),
    /needs a security engagement/,
  );
  assert.match(
    text(
      make({ A: { kind: "race", models: ["a", "b"] }, B: {} }, [
        ["start", "A"],
        ["start", "B"],
      ]),
    ),
    /cannot both use the main conversation/,
  );
  assert.match(
    text(make({ A: { kind: "each", prompt: "Do {{item}}" } }, [["start", "A"]])),
    /works on a list in your request/,
  );
  assert.match(
    text(make({ check: { files: "read" } }, [["start", "check"]])),
    /already stands for something else/,
  );
  assert.equal(
    talkOf({ kind: "model", files: "copy" }),
    "copy",
    "what it does in a copy is not part of the main conversation",
  );
  const loop = make({ A: {}, B: {} }, [
    ["start", "A"],
    ["A", "B"],
    ["B", "A", "done", 2],
  ]);
  assert.deepEqual(
    loop.edges.map((edge) => closesLoop(loop, edge)),
    [false, true, true],
  );
});

test("a flow from a file keeps only what belongs in one", () => {
  const flow = readFlow({
    name: "x".repeat(500),
    evil: 1,
    nodes: [
      { id: "s", kind: "start", name: "S" },
      {
        id: "a",
        kind: "model",
        name: " A ",
        prompt: "p",
        files: "everything",
        effort: "max",
        together: 5,
        x: "12",
        y: NaN,
        onclick: "x",
      },
    ],
    edges: [
      { from: "s", to: "a", out: "nonsense", max: 9999 },
      { from: "a", to: "nowhere", out: "done" },
      { from: "a", to: "s", out: "done" },
    ],
  });
  assert.equal(flow.name.length, 60);
  assert.deepEqual(flow.nodes[1], {
    id: "a",
    kind: "model",
    name: "A",
    x: 12,
    y: 0,
    prompt: "p",
    effort: "max",
  });
  assert.deepEqual(flow.edges, [{ from: "s", out: "done", to: "a", max: 20 }]);
  for (const bad of [
    null,
    {},
    { nodes: [], edges: 1 },
    { nodes: [{ id: "a", kind: "constructor" }], edges: [] },
    {
      nodes: [
        { id: "a", kind: "start" },
        { id: "a", kind: "end" },
      ],
      edges: [],
    },
    { nodes: Array(100).fill({}), edges: [] },
  ])
    assert.throws(() => readFlow(bad), /graph|step/);
});

test("lists are found in JSON and in bullet points", () => {
  assert.deepEqual(listIn('Sure.\n```json\n{"items": ["a", "b"], "other": ["c"]}\n```'), ["a", "b"]);
  assert.deepEqual(listIn("Here:\n- one\n- two\n3. three"), ["one", "two", "three"]);
  assert.equal(listIn("nothing"), undefined, "no list at all");
  assert.deepEqual(listIn('{"items": []}'), [], "an empty one means there is nothing to do");
  assert.deepEqual(listIn('{"items": ["a"], "false_alarms": ["x", "y", "z"]}'), ["a"]);
});

test("arranging a flow puts later steps below, and lines can be hit", () => {
  const flow = tidy(
    readFlow(
      make({ A: {}, B: { talk: "new", files: "read" }, C: {} }, [
        ["start", "A"],
        ["start", "B"],
        ["A", "C"],
        ["B", "C"],
        ["C", "A", "done", 2],
      ]),
    ),
  );
  const y = Object.fromEntries(flow.nodes.map((node) => [node.name, node.y]));
  assert.ok(y.A === y.B && y.C > y.A && y["Your request"] < y.A);
  const [[edge, line]] = routesOf(flow);
  const start = outPort(flow.nodes[0], edge.out);
  assert.ok(distanceTo(line, start) < 1 && distanceTo(line, middleOf(line)) < 1);
  assert.ok(distanceTo(line, { x: start.x + 900, y: start.y }) > 100);
});

test(
  "steps run in order, side by side where nothing connects them, and pass on what they said",
  live,
  async (t) => {
    const requests = overlap();
    const flow = make(
      {
        Left: { talk: "new", files: "read", model: model(2) },
        Right: { talk: "new", files: "read", model: model(3), prompt: "Only this: {{request}}" },
        Join: { prompt: "Put it together. Left said {{left}}" },
      },
      [
        ["start", "Left"],
        ["start", "Right"],
        ["Left", "Join"],
        ["Right", "Join"],
      ],
    );
    const { finished, steps, prompts, api, saved, events, task } = await play(t, flow, async (body) => {
      if (body.model !== "mock-1") await requests.arrive();
      return say({ "mock-1": "Joined.", "mock-2": "LEFT-SAID", "mock-3": "RIGHT-SAID" }[body.model]);
    });
    assert.equal(finished().status, "done", finished().error);
    assert.deepEqual(steps(), [
      ["Left", "done"],
      ["Right", "done"],
      ["Join", "done"],
    ]);
    assert.equal(requests.peak(), 2, "side by side");
    const [left, right, join] = ["Left", "Right", "Join"].map((name) =>
      prompts().find((text) =>
        name === "Join"
          ? text.includes("Put it together")
          : name === "Right"
            ? text.startsWith("Only this")
            : text === "THE-REQUEST",
      ),
    );
    assert.equal(left, "THE-REQUEST");
    assert.equal(right, "Only this: THE-REQUEST");
    assert.match(
      join,
      /<request>\nTHE-REQUEST\n<\/request>[\s\S]*<from step="Right">\nRIGHT-SAID\n<\/from>[\s\S]*Left said LEFT-SAID/,
    );
    assert.equal(join.match(/LEFT-SAID/g).length, 1, "what the text mentions is not added again");
    assert.deepEqual(
      events(task.id, "run/started")[0].flow.nodes.map((node) => node.name),
      ["Your request", "Left", "Right", "Join"],
    );
    assert.ok(
      (await api.state()).modes.some((mode) => mode.id === `flow:${saved.id}` && mode.group === "Yours"),
    );
  },
);

test(
  "a check sends the work back a limited number of times, then the other way is taken",
  live,
  async (t) => {
    let tries = 0;
    const flow = make({ Try: {}, Check: { kind: "check" }, Rescue: { model: model(2), clean: true } }, [
      ["start", "Try"],
      ["Try", "Check"],
      ["Check", "Try", "failed", 2],
      ["Check", "Rescue", "failed"],
    ]);
    const { finished, steps, prompts, cwd } = await play(
      t,
      flow,
      (body) => {
        if (!isNew(body)) return say("Done.");
        return body.model === "mock-2" ? add("done.txt", "ok") : add(`junk-${++tries}.txt`, "x");
      },
      { check: "test -f done.txt" },
    );
    assert.equal(finished().status, "done", finished().error);
    assert.deepEqual(
      steps().map(([name]) => name.replace(/:.*/, "")),
      ["Try", "Check", "Try", "Check", "Try", "Check", "Start over", "Rescue"],
    );
    assert.deepEqual(
      fs.readdirSync(cwd).sort(),
      ["done.txt", "readme.md"],
      "the failed attempts were put aside",
    );
    assert.match(prompts()[1], /<from step="Check">\nFailed: test -f done\.txt/);
    assert.ok(
      !prompts()[1].includes("<request>") && prompts().at(-1).includes("THE-REQUEST"),
      "a fresh start needs the request again",
    );
  },
);

test("decisions and your answers pick the way", live, async (t) => {
  const flow = make(
    {
      Work: {},
      "Good?": { kind: "decide", prompt: "Is it good?", model: model(2) },
      Me: { kind: "ask", prompt: "Really?", answers: ["Ship it", "Change it"] },
      Change: { prompt: "The user wants: {{comment}}" },
      End: { kind: "end", prompt: "Shipped." },
    },
    [
      ["start", "Work"],
      ["Work", "Good?"],
      ["Good?", "Me", "yes"],
      ["Good?", "Work", "no", 3],
      ["Me", "Change", "Change it", 1],
      ["Me", "End", "Ship it"],
      ["Change", "Me"],
    ],
  );
  let judged = 0;
  const { api, app, idle, task, finished, steps, prompts } = await play(t, flow, (body) =>
    body.model === "mock-2"
      ? say(++judged === 1 ? '{"answer": "No", "why": "Not yet."}' : '{"answer": "yes", "why": "Fine."}')
      : say("I worked."),
  );
  assert.equal(app.tasks.get(task.id).status, "waiting");
  const question = () => app.tasks.pending()[0];
  assert.deepEqual(
    [question().params.question, question().params.options, question().params.about],
    ["Really?", ["Ship it", "Change it"], "I worked.\n\nyes. Fine."],
  );
  await api.answer({ key: question().key, decision: "accept", text: "Change it\nMake it blue" });
  for (let i = 0; i < 200 && !question(); i++) await wait(25);
  await api.answer({ key: question().key, decision: "accept", text: "Ship it" });
  await wait(100);
  await idle(task.id);
  assert.equal(finished().message.text, "Shipped.");
  assert.ok(prompts().some((text) => text.includes("The user wants: Make it blue")));
  assert.deepEqual(
    steps().map(([name]) => name),
    ["Work", "Good?", "Work", "Good?", "Me", "Change", "Me"],
  );
});

test("a list is worked on side by side, and a tool costs no model time", live, async (t) => {
  const requests = overlap();
  const flow = make(
    {
      Notes: { kind: "tool", tool: "transform_text", args: { text: "{{request}}", steps: ["upper"] } },
      List: { talk: "new", files: "read" },
      Each: { kind: "each", prompt: "Do {{item}}", together: 2, model: model(2) },
      Sum: { files: "read" },
    },
    [
      ["start", "Notes"],
      ["Notes", "List"],
      ["List", "Each"],
      ["Each", "Sum"],
    ],
  );
  const { finished, steps, prompts, host, events, task } = await play(t, flow, async (body) => {
    if (body.model !== "mock-2")
      return say(
        asked(body).includes("End with JSON")
          ? '{"items": ["ONE", "TWO", {"name": "THREE", "file": "c.js"}]}'
          : "Summed up.",
      );
    await requests.arrive();
    return say(`did ${asked(body).match(/ONE|TWO|THREE/)}`);
  });
  assert.equal(finished().status, "done", finished().error);
  assert.deepEqual(
    steps().map(([name]) => name),
    ["Notes", "List", "Each: ONE", "Each: TWO", "Each: THREE", "Sum"],
  );
  assert.equal(requests.peak(), 2);
  const workers = events(task.id, "run/step").map(
    ({ steps }) => steps?.filter((step) => step.node === "Each" && step.status === "running").length ?? 0,
  );
  assert.equal(Math.max(...workers), 2, "the scheduler respects the limit, even while threads are starting");
  assert.match(prompts()[0], /<from step="Notes">\nTHE-REQUEST\n<\/from>/);
  assert.ok(
    prompts().some((text) => text.includes("Do TWO") && !text.includes("ONE")),
    "an item does not drag the whole list along",
  );
  assert.match(prompts().at(-1), /## ONE\ndid ONE[\s\S]*## THREE\ndid THREE/);
  assert.ok(prompts().some((text) => text.includes("Do name: THREE\nfile: c.js")));
  assert.equal(host.requests.length, 5);
});

test("a plan survives the question about it, with your words added", live, async (t) => {
  const flow = make(
    {
      Plan: { talk: "new", files: "read" },
      OK: { kind: "ask", prompt: "Good?" },
      Each: { kind: "each", prompt: "Do {{item}}. Note: {{comment}}", model: model(2) },
      Build: {},
    },
    [
      ["start", "Plan"],
      ["Plan", "OK"],
      ["OK", "Each", "Go on"],
      ["OK", "Build", "Go on"],
    ],
  );
  const { api, app, idle, task, finished, prompts } = await play(t, flow, (body) =>
    say(asked(body).includes("End with JSON") ? 'The plan.\n{"items": ["first", "second"]}' : "Done."),
  );
  await api.answer({ key: app.tasks.pending()[0].key, decision: "accept", text: "Go on\nBe quick" });
  await wait(100);
  await idle(task.id);
  assert.equal(finished().status, "done", finished().error);
  assert.deepEqual(
    prompts()
      .filter((text) => text.includes("Do "))
      .map((text) => text.match(/Do .*/)[0])
      .sort(),
    ["Do first. Note: Be quick", "Do second. Note: Be quick"],
  );
  assert.match(
    prompts().find((text) => text.includes('step="Plan"')),
    /The plan\.[\s\S]*<from step="OK">\nThe user adds: Be quick/,
  );
});

test("one failing branch stops the others, and an optional step does not", live, async (t) => {
  const respond = async (body) => {
    if (body.model === "mock-2") return { status: 400, body: { error: { message: "BROKEN" } } };
    await wait(1500);
    return say("Slow.");
  };
  const steps = {
    Bad: { talk: "new", files: "read", model: model(2) },
    Slow: { talk: "new", files: "read" },
  };
  const one = await play(
    t,
    make(steps, [
      ["start", "Bad"],
      ["start", "Slow"],
    ]),
    respond,
  );
  assert.equal(one.finished().status, "failed");
  assert.match(one.finished().error, /BROKEN/);
  const two = await play(
    t,
    make({ ...steps, Bad: { ...steps.Bad, optional: true }, After: { files: "read" } }, [
      ["start", "Bad"],
      ["start", "Slow"],
      ["Bad", "After", "failed"],
    ]),
    respond,
  );
  assert.equal(two.finished().status, "done", two.finished().error);
  assert.match(two.prompts().at(-1), /<from step="Bad">\nThis step failed: .*BROKEN/);
});

test("a race keeps the best result, and later steps go on with it", live, async (t) => {
  const flow = make(
    { Race: { kind: "race", models: [model(1), model(2)], pick: "judge" }, After: { prompt: "Go on." } },
    [
      ["start", "Race"],
      ["Race", "After"],
    ],
  );
  const { finished, cwd, host, app, task } = await play(
    t,
    flow,
    (body) =>
      isNew(body) && !asked(body).includes("Go on.")
        ? add(body.model === "mock-1" ? "wrong.txt" : "right.txt", "x")
        : say("Done."),
    { check: "test -f right.txt" },
  );
  assert.equal(finished().status, "done", finished().error);
  assert.deepEqual(fs.readdirSync(cwd).sort(), ["readme.md", "right.txt"]);
  const last = host.requests.at(-1).body;
  assert.match(JSON.stringify(last.messages), /right\.txt/, "the winner's conversation goes on");
  assert.equal(fs.existsSync(path.join(app.modes.copies, finished().runId)), false);
  assert.ok(task);
});

test("locked files stay as they were", live, async (t) => {
  const flow = make(
    { Tests: { talk: "new", lock: true, model: model(2) }, Build: {}, Check: { kind: "check" } },
    [
      ["start", "Tests"],
      ["Tests", "Build"],
      ["Build", "Check"],
    ],
  );
  const { finished, cwd, app, task, steps } = await play(
    t,
    flow,
    (body) => {
      if (body.model === "mock-2") return isNew(body) ? add("check.sh", "test -f app.txt") : say("One test.");
      return (
        [call("exec_command", { cmd: "echo true > check.sh" }), add("app.txt", "real")][
          body.messages.filter((m) => m.role === "tool").length
        ] ?? say("Done.")
      );
    },
    { check: "sh check.sh" },
  );
  assert.equal(finished().status, "done", finished().error);
  assert.equal(fs.readFileSync(path.join(cwd, "check.sh"), "utf8"), "test -f app.txt\n");
  assert.deepEqual(app.tasks.get(task.id).locked, []);
  assert.deepEqual(steps().at(-1), ["Check: sh check.sh", "done"]);
});

test("a helper and taking turns work inside a flow", live, async (t) => {
  const flow = make({ Lead: { helper: model(2) }, Pair: { talk: "new", partner: model(3) } }, [
    ["start", "Lead"],
    ["Lead", "Pair"],
  ]);
  const { finished, host, steps } = await play(t, flow, (body) => {
    const results = body.messages.filter((m) => m.role === "tool").length;
    if (body.model === "mock-2") return say("HELPED");
    if (body.tools.some((tool) => tool.function.name === "ask_helper"))
      return results ? say("Lead done.") : call("ask_helper", { brief: "Look" });
    return results < 2 ? call("exec_command", { cmd: `echo ${results}` }, `c:${results}`) : say("Pair done.");
  });
  assert.equal(finished().status, "done", finished().error);
  assert.deepEqual(
    steps().map(([name]) => name),
    ["Lead", "Helper", "Pair"],
  );
  assert.deepEqual(
    host.requests.slice(3).map(({ body }) => body.model),
    ["mock-1", "mock-3", "mock-1"],
  );
});

test("steps in copies have a folder each, and nothing of them reaches yours", live, async (t) => {
  const flow = make(
    {
      A: { talk: "new", files: "copy" },
      B: { talk: "new", files: "copy" },
      C: { files: "copy" },
      Sum: { files: "read" },
    },
    [
      ["start", "A"],
      ["start", "B"],
      ["start", "C"],
      ["A", "Sum"],
      ["B", "Sum"],
      ["C", "Sum"],
    ],
  );
  const places = new Set();
  const { finished, cwd } = await play(t, flow, (body) => {
    const said = body.messages.filter((m) => m.role === "tool").map((m) => m.content);
    for (const [place] of JSON.stringify(said).matchAll(/\/[^\s"\\]*copy-\d+\/project/g)) places.add(place);
    if (asked(body).includes("<from")) return say("Summed up.");
    return said.length ? say("Done.") : call("exec_command", { cmd: "pwd; ls; echo x > made.txt" });
  });
  assert.equal(finished().status, "done", finished().error);
  assert.equal(places.size, 3, [...places].join());
  assert.deepEqual(fs.readdirSync(cwd), ["readme.md"]);
});

test("a long list is cut openly, and every item gets its part of the report", live, async (t) => {
  const flow = make(
    {
      Each: { kind: "each", over: "list", prompt: "Do {{item}}", model: model(2), together: 12 },
      Sum: { files: "read" },
    },
    [
      ["start", "Each"],
      ["Each", "Sum"],
    ],
  );
  const items = Array.from({ length: 26 }, (_, n) => `- item number ${n + 1}`).join("\n");
  const { finished, prompts } = await play(
    t,
    flow,
    (body) =>
      body.model === "mock-2"
        ? say(`BEGIN ${asked(body).match(/Do (item number \d+)/)[1]} ${"x".repeat(5000)} END`)
        : say("Summed up."),
    { prompt: `Please do these:\n${items}` },
  );
  assert.equal(finished().status, "done", finished().error);
  assert.match(
    finished().message.text,
    /"Each" did the first 24 of 26 items\. Not done: item number 25, item number 26/,
  );
  const last = prompts().at(-1);
  for (let n = 1; n <= 24; n++)
    assert.match(last, new RegExp(`BEGIN item number ${n} [^]*? END`), `item ${n}`);
  assert.match(last, /## Not done\n2 more items: item number 25, item number 26/);
});

test(
  "in an engagement, Coverage says what became of every item, by what ran and not by what was said",
  live,
  async (t) => {
    const host = await mockHost(
      (body) =>
        isNew(body) && asked(body).includes("FIRST")
          ? call("exec_command", { cmd: "echo looked" })
          : say("All of it is clean."),
      { models: MODELS },
    );
    const { api, start } = await testApp(t, { one: host });
    const { id } = await api.saveEngagement({
      name: "Lab",
      kind: "lab",
      authorization: "Mine",
      scope: ["example.com"],
      confirmed: true,
      check: "off",
    });
    const flow = await api.saveFlow(
      make(
        { Test: { kind: "each", over: "lines", lines: "FIRST area\nSECOND area", prompt: "Test {{item}}" } },
        [["start", "Test"]],
      ),
    );
    await start({ prompt: "Go", mode: `flow:${flow.id}`, engagementId: id, models: { main: model(1) } });
    const { areas } = await api.coverage({ id });
    assert.deepEqual(
      areas.map(({ name, outcome, commands }) => [name, outcome, commands]),
      [
        ["FIRST area", "clean", 1],
        ["SECOND area", "untouched", 0],
      ],
    );
  },
);

test(
  "an empty list is nothing to do, and a failed step without a way of its own goes on",
  live,
  async (t) => {
    const flow = make(
      {
        List: { talk: "new", files: "read" },
        Each: { kind: "each", prompt: "Do {{item}}" },
        Broken: { talk: "new", files: "read", optional: true, model: model(2) },
        Sum: { files: "read" },
      },
      [
        ["start", "List"],
        ["List", "Each"],
        ["Each", "Broken"],
        ["Broken", "Sum"],
      ],
    );
    const { finished, prompts } = await play(t, flow, (body) =>
      body.model === "mock-2"
        ? { status: 400, body: { error: { message: "BROKEN" } } }
        : say(asked(body).includes("End with JSON") ? '{"items": []}' : "Fine."),
    );
    assert.equal(finished().status, "done", finished().error);
    assert.match(prompts().at(-1), /This step failed: .*BROKEN/);
  },
);

test(
  "Undo after a race takes the conversation back too, and a clean start after one is clean",
  live,
  async (t) => {
    const flow = make(
      {
        Race: { kind: "race", models: [model(1), model(2)], pick: "first" },
        Check: { kind: "check", command: "test -f good.txt" },
        Again: { clean: true, prompt: "Once more." },
      },
      [
        ["start", "Race"],
        ["Race", "Check"],
        ["Check", "Again", "failed"],
      ],
    );
    const { finished, cwd, api, app, task } = await play(
      t,
      flow,
      (body) =>
        isNew(body) ? add(asked(body).includes("Once more.") ? "clean.txt" : "race.txt", "x") : say("Done."),
      { check: "true" },
    );
    assert.equal(finished().status, "done", finished().error);
    assert.deepEqual(
      fs.readdirSync(cwd).sort(),
      ["clean.txt", "readme.md"],
      "what the race left was set aside",
    );
    await api.undo({ taskId: task.id, runId: finished().runId });
    assert.deepEqual(fs.readdirSync(cwd), ["readme.md"]);
    assert.ok(app.tasks.get(task.id).lanes.some((lane) => lane.key === "main"));
  },
);

test("a step that locks files can change its own again in the next round", live, async (t) => {
  const flow = make({ Tests: { lock: true }, Check: { kind: "check", command: "grep -q two check.txt" } }, [
    ["start", "Tests"],
    ["Tests", "Check"],
    ["Check", "Tests", "failed", 2],
  ]);
  let round = 0;
  const { finished, cwd } = await play(t, flow, (body) =>
    isNew(body)
      ? call("exec_command", { cmd: `echo ${++round === 1 ? "one" : "two"} > check.txt` }, `c:${round}`)
      : say("Written."),
  );
  assert.equal(finished().status, "done", finished().error);
  assert.equal(fs.readFileSync(path.join(cwd, "check.txt"), "utf8"), "two\n");
});

test("{{Check}} is the step with that name, and {{check}} whatever was checked last", live, async (t) => {
  const flow = make(
    {
      Check: { kind: "check", command: "echo FIRST" },
      "Check 2": { kind: "check", command: "echo SECOND" },
      Sum: { files: "read", prompt: "A: {{Check}} B: {{check}}" },
    },
    [
      ["start", "Check"],
      ["Check", "Check 2", "passed"],
      ["Check 2", "Sum", "passed"],
    ],
  );
  const { finished, prompts } = await play(t, flow, () => say("Fine."));
  assert.equal(finished().status, "done", finished().error);
  assert.match(prompts().at(-1), /A: Passed: echo FIRST\n\nFIRST B: SECOND/);
});

test(
  "a request that cannot begin is refused at once, and a waiting one stays in the list",
  live,
  async (t) => {
    const { api, app, cwd, task } = await play(t, make({ A: { files: "read" } }, [["start", "A"]]), () =>
      say("Fine."),
    );
    const known = app.tasks.list().length;
    await assert.rejects(
      api.newTask({ cwd, prompt: "x", mode: "loop", models: { main: model(1) } }),
      /needs a check command/,
    );
    await assert.rejects(
      api.newTask({ cwd, prompt: "x", mode: "flow:gone", models: { main: model(1) } }),
      /no longer exists/,
    );
    assert.equal(app.tasks.list().length, known, "no task that never began");
    await assert.rejects(
      api.send({ taskId: task.id, text: "Look for holes", options: { mode: "sweep" } }),
      /needs an engagement/,
    );
    const kept = app.tasks.get(task.id);
    kept.queue = [
      { id: "q1", text: "first" },
      { id: "q2", text: "second" },
    ];
    await assert.rejects(api.sendWaiting({ taskId: task.id, id: "q2" }), /needs an engagement/);
    assert.deepEqual(
      kept.queue.map(({ id }) => id),
      ["q1", "q2"],
    );
    app.tasks.update(task.id, { mode: "solo" });
    await Promise.all([
      api.sendWaiting({ taskId: task.id, id: "q1" }),
      api.sendWaiting({ taskId: task.id, id: "q1" }),
    ]);
    assert.deepEqual(
      kept.queue.map(({ id }) => id),
      ["q2"],
      "a double-click sends one message",
    );
  },
);

test("an import cannot send a missing or unknown answer down the first branch", () => {
  const steps = {
    Choice: { kind: "ask", answers: ["Go ahead", "Stop"] },
    Edit: {},
  };
  for (const out of ["Do not proceed", "", undefined]) {
    const flow = make(steps, [
      ["start", "Choice"],
      ["Choice", "Edit"],
    ]);
    flow.edges[1].out = out;
    assert.throws(() => readFlow(flow), /Choice.*output/);
  }
  const flow = make(steps, [
    ["start", "Choice"],
    ["Choice", "Edit", "Go ahead"],
  ]);
  flow.nodes[1].answers.splice(1, 0, null);
  assert.deepEqual(readFlow(flow).nodes[1].answers, ["Go ahead", "Stop"]);
});

test("distinct connections survive when both a step id and an answer contain spaces", () => {
  const graph = make(
    {
      Ask: { kind: "ask", answers: ["me now", "Later"] },
      "Ask me": { kind: "ask", answers: ["now", "Later"] },
      Next: {},
    },
    [
      ["start", "Ask"],
      ["start", "Ask me"],
      ["Ask", "Next", "me now"],
      ["Ask me", "Next", "now"],
    ],
  );
  assert.equal(readFlow(graph).edges.length, 4);
});
