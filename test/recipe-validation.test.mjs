import assert from "node:assert/strict";
import test from "node:test";
import { BUILT_IN } from "../server/flow-library.mjs";
import { draw, asMode } from "../web/flow-presets.mjs";
import { filesOf, problemsOf, readFlow } from "../web/flow-rules.mjs";
import { profile, category, matching } from "../web/workflow-library.mjs";

const inspect = { kind: "model", talk: "new", files: "read" };
const task = { kind: "model" };
const steps = {
  First: inspect,
  Second: inspect,
  Pick: { kind: "decide", prompt: "Continue?", answers: ["yes", "no"] },
  Continue: task,
  Explain: task,
};
const lines = ["Request > First > Pick", "Request > Second > Pick"];
const check = (connections) => problemsOf(draw({ name: "Choice" }, steps, connections));
const conflict = (problems) => problems.some((p) => p.stops && /main conversation/.test(p.text));

test("A join followed by a decision does not run both answers", () => {
  assert.deepEqual(check([...lines, "Pick:yes > Continue", "Pick:no > Explain"]), []);
  // A real fork after the join still needs independent conversations.
  assert.ok(conflict(check([...lines, "Pick:yes > Continue", "Pick:yes > Explain"])));
  // A bypass can allow both writers to run even with a decision in the graph.
  const bypass = [
    "Request > First > Pick",
    "Request > Second > Explain",
    "Pick:yes > Continue",
    "Pick:no > Explain",
  ];
  assert.ok(conflict(check(bypass)));
});

test("Limited return paths run before the fallback and may fork together", () => {
  const base = ["Request > First > Second > Pick", "Pick:no > Explain"];
  assert.deepEqual(check([...base, "Pick:yes > Continue x1", "Pick:yes > Explain"]), []);
  assert.ok(conflict(check([...base, "Pick:yes > Continue x1", "Pick:yes > Explain x1"])));
});

test("Every new preset is editable, searchable and runnable with a single task model", () => {
  const names = new Set();
  const requests = new Set();
  for (const flow of BUILT_IN.filter((f) => f.example)) {
    assert.ok(flow.tip.length > flow.about.length, flow.name);
    assert.ok(!names.has(flow.name), flow.name);
    assert.ok(!requests.has(flow.example), flow.example);
    names.add(flow.name);
    requests.add(flow.example);
    const mode = asMode(flow);
    const roundTrip = readFlow(JSON.parse(JSON.stringify(flow)));
    assert.deepEqual(roundTrip.nodes, flow.nodes);
    assert.deepEqual(roundTrip.edges, flow.edges);
    assert.equal(mode.security, false);
    assert.ok(matching(flow.name, category(mode))(mode));
    assert.ok(matching(flow.example)(mode));
    const info = profile(mode);
    const found = problemsOf(flow, {
      main: "fixture/example",
      model: (slug) => slug === "fixture/example",
      check: "run-fixtures",
    });
    assert.deepEqual(found, [], flow.name);
    if (["Find out", "Defense"].includes(flow.group)) {
      assert.ok(
        flow.nodes.every((n) => filesOf(n) === "read"),
        flow.name,
      );
      assert.ok(info.labels.includes("Read only"), flow.name);
      assert.ok(!flow.nodes.some((n) => ["verify", "tool", "check", "race"].includes(n.kind)), flow.name);
    }
    for (const node of flow.nodes) {
      assert.ok(!node.partner && !node.model && !node.helper, flow.name);
      if (node.kind === "each") assert.ok(node.together > 0 && node.together <= 4, flow.name);
    }
    if (flow.nodes.some((n) => n.kind === "check" && !n.command)) assert.equal(mode.needsCheck, true);
    if (flow.nodes.some((n) => n.kind === "ask")) assert.ok(info.labels.includes("Asks you"));
  }
  assert.ok(names.size >= 100);
});
