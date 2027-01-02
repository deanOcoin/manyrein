import assert from "node:assert/strict";
import test from "node:test";
import { BUILT_IN } from "../server/flow-library.mjs";
import { Flow } from "../server/flows.mjs";
import { answersOf, filesOf, from, mentions, nodeOf, outsOf, talkOf } from "../web/flow-rules.mjs";

const recipes = BUILT_IN.filter((entry) => entry.example);

// Use the real scheduler, variable expansion, branching and list handling. Only
// the outside world is simulated. No model, workspace, check or service is used.
async function execute(flow, scenario, prefix, pending, { visited, untestedLimits }) {
  const choices = [];
  const prompts = [];
  const notes = [];
  const counts = new Map();
  const handoffs = [];
  const reports = new Map();
  const retries = new Map();
  const accessErrors = [];
  let last, question, mainReply;
  let firstMain = true;
  const record = (id, text) => {
    last = nodeOf(flow, id);
    visited.add(id);
    counts.set(id, (counts.get(id) ?? 0) + 1);
    if (text !== undefined) {
      const needsRequest = last.kind !== "ask" && (talkOf(last) !== "main" || firstMain);
      if (talkOf(last) === "main") firstMain = false;
      const expected = [...mentions(last.prompt)]
        .filter((name) => reports.has(name))
        .map((name) => reports.get(name));
      prompts.push({ id, text, needsRequest, expected });
    }
    return last;
  };

  // On reaching a new fork, follow its first answer and queue the other
  // prefixes. Repeated visits can take different answers on different rounds.
  const choose = (options) => {
    const provided = prefix[choices.length];
    if (!provided) {
      for (const other of options.slice(1)) pending.push([...choices, other]);
    }
    const answer = provided ?? options[0];
    assert.ok(options.includes(answer));
    const next = from(flow, last.id, answer);
    const stop = last.kind === "ask" && answer === "Stop";
    assert.equal(next.length > 0, !stop, `${last.name} has an unexpected route for ${answer}`);
    for (const edge of next.filter((edge) => edge.max)) {
      const attempt = (retries.get(edge) ?? 0) + 1;
      retries.set(edge, attempt);
      if (attempt > edge.max) untestedLimits.delete(edge);
    }
    choices.push(answer);
    return answer;
  };

  async function respond(text, { node: id, cwd, readOnly }) {
    const node = record(id, text);
    const n = counts.get(id);
    // Worker exceptions are caught by Flow. Check these outside that handler.
    if ((filesOf(node) === "read") !== readOnly || (filesOf(node) === "copy") !== Boolean(cwd))
      accessErrors.push(id);
    if (scenario !== "normal") {
      // Exercise the joins with different completion orders.
      for (let i = flow.nodes.indexOf(node); i < flow.nodes.length; i++) await Promise.resolve();
    }
    if (scenario === "partial" && (node.kind === "each" || node.optional) && n === 1) {
      const issue = `Unavailable item from ${id}`;
      handoffs.push(issue);
      throw new Error(issue);
    }
    let result = `Result for ${id} #${n}`;
    if (text.includes('End with JSON: {"items":')) {
      const items = scenario === "empty" ? [] : [result + " A", result + " B"];
      if (!items.length) handoffs.push("There was nothing to do.");
      result = JSON.stringify({ items });
    }
    if (node.kind === "each") handoffs.push(result);
    reports.set(node.name.toLowerCase(), result);
    return { text: result };
  }

  const run = {
    text: scenario === "empty" ? "Which inputs are missing?" : flow.example,
    task: { models: { main: "test/local" }, lanes: [], check: "fake check" },
    signal: new AbortController().signal,
    app: {
      tasks: {
        async askYou(_task, _lane, { question: prompt, options, about }) {
          const node = record(question, prompt);
          assert.deepEqual(options, answersOf(node));
          assert.ok(about?.trim(), `${node.name} needs context for the decision`);
          const answer = choose(options);
          if (answer === "Stop" || scenario !== "normal") return answer;
          const comment = `Keep the existing format for ${node.name} #${counts.get(question)}`;
          handoffs.push(comment);
          return answer + "\n" + comment;
        },
      },
    },
    begin(_name, _lane, id) {
      question = id;
      return { at: Date.now() };
    },
    show() {},
    note(message) {
      notes.push(message);
    },
    copy: async (name) => name,
    changes: async () => "Local change summary",
    main(text, options) {
      mainReply = options.node;
      return respond(text, options);
    },
    step: (_name, _lane, options) => respond(options.text, options),
    async judge(_name, _lane, text, { node }) {
      const answer = choose(answersOf(record(node, text)));
      return { answer, why: "Simulated decision" };
    },
    async check({ node }) {
      const outcome = choose(outsOf(record(node)));
      return { passed: outcome === "passed", output: `Check ${node} ${outcome}` };
    },
  };

  await new Flow(run, flow).go();
  const route = [scenario, ...choices].join(" → ");
  assert.equal(run.width, 0, route);
  assert.deepEqual(accessErrors, [], `Unexpected workspace access on ${route}`);
  assert.deepEqual(notes, [], `Missing fallback on ${route}`);
  for (const { id, text, needsRequest, expected } of prompts) {
    if (needsRequest) assert.ok(text.includes(run.text), `${id} lost the request on ${route}`);
    for (const report of expected) assert.ok(text.includes(report), `${id} lost a named report on ${route}`);
    assert.doesNotMatch(
      text,
      /\{\{|\(this step has not run\)|\(no check has run\)|\(no check command is set\)/,
      `${id} has a missing input on ${route}`,
    );
  }
  for (const report of handoffs)
    assert.ok(
      prompts.some(({ text }) => text.includes(report)),
      `Lost upstream result on ${route}: ${report}`,
    );
  if (last.kind === "ask" && choices.at(-1) === "Stop") return;
  assert.equal(mainReply, last.id, `${last.name} needs to answer in the task on ${route}`);
  assert.equal(from(flow, last.id).length, 0, `Unfinished path on ${route}`);
}

test("The library registers workflow examples", () => assert.ok(recipes.length));

for (const flow of recipes) {
  test(`${flow.name} completes every decision path`, async () => {
    const visited = new Set();
    const untestedLimits = new Set(flow.edges.filter((edge) => edge.max));
    for (const scenario of ["normal", "empty", "partial"]) {
      const pending = [[]];
      for (const prefix of pending)
        await execute(flow, scenario, prefix, pending, { visited, untestedLimits });
    }
    assert.deepEqual([...untestedLimits], [], "Each retry limit needs a path that exhausts it");
    for (const node of flow.nodes)
      if (!["start", "note"].includes(node.kind)) assert.ok(visited.has(node.id), `Never ran ${node.name}`);
  });
}
