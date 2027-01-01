import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { ENGINE, mockHost, say, testApp, until } from "./helpers.mjs";

const live = { skip: ENGINE ? false : "needs the local Codex engine" };

// Start by registered mode ID, with a real engine and a loopback provider. Match
// requests by step instructions since independent readers can arrive in any order.
async function runRecipe(t, id, replies) {
  const calls = [];
  let instructions;
  const host = await mockHost(({ messages }) => {
    const prompt = messages
      .filter((m) => m.role === "user" && !String(m.content).startsWith("<system_note>"))
      .at(-1).content;
    const name = instructions.find((step) => prompt.includes(step.clue))?.name;
    calls.push({ name, prompt, messages });
    const reply = replies[name];
    return say(typeof reply === "function" ? reply(prompt) : (reply ?? "Unexpected step"));
  });
  const lab = await testApp(t, { local: host });
  const mode = "flow:" + id;
  const entry = (await lab.api.state()).modes.find((m) => m.id === mode);
  assert.ok(entry?.example, id + " must be registered with an example");
  instructions = entry.flow.nodes
    .filter((n) => ["model", "decide", "each"].includes(n.kind))
    .map((node) => ({
      name: node.name,
      clue: node.prompt
        .split(/\{\{[^}]+\}\}|\n/)
        .map((s) => s.trim())
        .find(Boolean),
    }));
  const task = await lab.start({ mode, prompt: entry.example, access: "look" });
  const events = (name) => lab.events(task.id, name);
  const completed = async (expected) => {
    await until(() => events("run/finished").length > 0, 30000);
    const [end] = events("run/finished");
    assert.equal(end.status, "done", end.error);
    assert.equal(events("run/started")[0].mode, mode);
    assert.equal(
      events("item/completed")
        .map((e) => e.item)
        .filter((item) => item.type === "agentMessage")
        .at(-1)?.text,
      expected,
    );
    const { steps } = events("run/step")
      .filter((e) => e.steps)
      .at(-1);
    assert.equal(steps.at(-1).lane, "main");
    assert.ok(steps.every((step) => step.status === "done"));
    assert.deepEqual(new Set(calls.map((c) => c.name)), new Set(Object.keys(replies)));
    assert.deepEqual(readdirSync(lab.cwd), ["readme.md"]);
    assert.equal(readFileSync(path.join(lab.cwd, "readme.md"), "utf8"), "hello\n");
    for (const { prompt } of calls) assert.doesNotMatch(prompt, /\{\{|\(this step has not run\)/);
    return steps;
  };
  const sent = (name) => calls.find((c) => c.name === name).prompt;
  return { ...lab, task, calls, sent, completed };
}

test("Schema migration pauses at approval and keeps the project unchanged on Keep plan", live, async (t) => {
  const final = "Plan only. Retain the original display name.";
  const { app, api, task, sent, completed } = await runRecipe(t, "code-schema", {
    "Stored data": "One original field and two proposed fields.",
    "Readers and writers": "Legacy importers still use display_name.",
    "Rollout plan": "Keep display_name during the transition.",
    "Plan handoff": final,
  });
  assert.equal(task.status, "waiting");
  const [question] = app.tasks.pending();
  assert.deepEqual(question.params.options, ["Prepare files", "Keep plan", "Stop"]);
  assert.match(question.params.about, /Keep display_name during the transition/);
  assert.match(sent("Rollout plan"), /two proposed fields/);
  assert.match(sent("Rollout plan"), /Legacy importers/);
  await api.answer({
    key: question.key,
    decision: "accept",
    text: "Keep plan\nInclude the compatibility window.",
  });
  const steps = await completed(final);
  assert.match(sent("Plan handoff"), /Include the compatibility window/);
  assert.deepEqual(
    steps
      .slice(0, 2)
      .map((s) => s.name)
      .sort(),
    ["Readers and writers", "Stored data"],
  );
  assert.deepEqual(
    steps.slice(2).map((s) => s.name),
    ["Rollout plan", "Approve files", "Plan handoff"],
  );
});

test("Fact check gives each claim a fresh conversation and joins the named reports", live, async (t) => {
  const final = "Replace the annual figure with the weekday figure.";
  const { calls, sent, completed } = await runRecipe(t, "study-claims", {
    "Pick claims": JSON.stringify({ items: ["C1 annual count", "C2 weekday count"] }),
    "Trace each claim": (text) =>
      text.includes("C1 annual count") ? "Table A gives annual totals." : "Table B gives weekday means.",
    "Source families": "One shared transit survey.",
    "Check the wording": "Two different time units.",
    "Review findings": "The draft conflates the units.",
    "Worth another look?": JSON.stringify({ answer: "Finish", why: "Both tables are available." }),
    "Correction sheet": final,
  });
  const steps = await completed(final);
  const workers = calls.filter((c) => c.name === "Trace each claim");
  assert.equal(workers.length, 2);
  for (const { prompt, messages } of workers) {
    assert.notEqual(prompt.includes("C1 annual count"), prompt.includes("C2 weekday count"));
    assert.ok(!messages.some((m) => m.role === "assistant"), "a worker inherited a sibling's conversation");
  }
  const lanes = steps.filter((s) => s.node === "trace-each-claim").map((s) => s.lane);
  assert.equal(lanes.length, 2);
  assert.equal(new Set(lanes).size, 2);
  assert.ok(!lanes.includes("main"));
  for (const name of ["Source families", "Check the wording", "Review findings"]) {
    assert.match(sent(name), /Table A gives annual totals/);
    assert.match(sent(name), /Table B gives weekday means/);
  }
  assert.match(sent("Review findings"), /One shared transit survey/);
  assert.match(sent("Review findings"), /Two different time units/);
  assert.match(sent("Correction sheet"), /The draft conflates the units/);
  assert.match(sent("Correction sheet"), /Both tables are available/);
});

test(
  "Restore evidence sends an unknown outcome to the missing-proof branch without an engagement",
  live,
  async (t) => {
    const final = "Restore usability remains unverified.";
    const { task, sent, completed } = await runRecipe(t, "defense-restore", {
      "Recovery targets": "Four hour recovery goal.",
      "Drill results": "Only backup completion is logged.",
      "Compute gaps": "No verified end time for the restore.",
      "Goals met?": JSON.stringify({ answer: "unknown", why: "Unrecorded recovery time." }),
      "Missing proof": "Request the first successful read after recovery.",
      "Drill scorecard": final,
    });
    const steps = await completed(final);
    assert.ok(!task.engagementId);
    assert.equal(steps.at(-2).name, "Missing proof");
    assert.match(sent("Compute gaps"), /Four hour recovery goal/);
    assert.match(sent("Compute gaps"), /Only backup completion/);
    assert.match(sent("Missing proof"), /Unrecorded recovery time/);
    assert.match(sent("Drill scorecard"), /No verified end time/);
    assert.match(sent("Drill scorecard"), /first successful read/);
  },
);
