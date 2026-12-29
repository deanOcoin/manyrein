import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { BUILT_IN } from "../server/flow-library.mjs";
import { listIn } from "../server/flows.mjs";
import { curveOf, distanceTo, heightOf, outPort, tidy } from "../web/flow-layout.mjs";
import { KINDS, closesLoop, problemsOf, readFlow } from "../web/flow-rules.mjs";
import { ENGINE, call, mockHost, say, testApp } from "./helpers.mjs";

const live = { skip: ENGINE ? false : "the Codex engine is not installed; start the app once" };
const MODELS = ["mock-1", "mock-2", "mock-3"];
const model = (n) => `one/mock-${n}`;
const add = (file, text) => call("apply_patch", { input: `*** Begin Patch\n*** Add File: ${file}\n+${text}\n*** End Patch` });
const asked = (body) => body.messages.filter((m) => m.role === "user" && !String(m.content).startsWith("<system_note>")).at(-1).content;
const isNew = (body) => body.messages.at(-1).role === "user";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A flow from steps by name and [from, to, out, max] lines. */
const make = (steps, lines) => ({
  name: "Test",
  nodes: [{ id: "start", kind: "start", name: "Your request" }, ...Object.entries(steps).map(([name, step]) => ({ id: name, name, kind: "model", ...step }))],
  edges: lines.map(([from, to, out = "done", max]) => ({ from, to, out, max })),
});
/** Runs a flow and gives back what happened. */
async function play(t, flow, respond, options = {}) {
  const host = await mockHost(respond, { models: MODELS });
  const lab = await testApp(t, { one: host });
  const saved = await lab.api.saveFlow(flow);
  const task = await lab.start({ prompt: "THE-REQUEST", mode: `flow:${saved.id}`, models: { main: model(1) }, ...options });
  const finished = () => lab.events(task.id, "run/finished").at(-1);
  const steps = () => lab.events(task.id, "run/step").at(-1).steps.map((step) => [step.name, step.status]);
  return { ...lab, host, task, saved, finished, steps, prompts: () => host.requests.filter(({ body }) => isNew(body)).map(({ body }) => asked(body)) };
}

test("flows that come with the app are complete and drawn without overlaps", () => {
  for (const flow of BUILT_IN) {
    const stops = problemsOf(flow, { check: "npm test", engagement: "x" }).filter(({ stops, text }) => stops && !/at least two models/.test(text));
    assert.deepEqual([flow.name, stops], [flow.name, []]);
    for (const node of flow.nodes) assert.ok(node.name && KINDS[node.kind], flow.name);
    for (const [i, a] of flow.nodes.entries()) for (const b of flow.nodes.slice(i + 1)) {
      assert.ok(a.x !== b.x || a.y + heightOf(a) <= b.y || b.y + heightOf(b) <= a.y, `${flow.name}: ${a.name} covers ${b.name}`);
    }
  }
  assert.equal(new Set(BUILT_IN.map(({ id }) => id)).size, BUILT_IN.length);
});

test("what cannot work is said before it runs", () => {
  const text = (flow, world) => problemsOf(readFlow(flow), world).map((problem) => problem.text).join("\n");
  assert.match(text(make({ A: {} }, [])), /Connect your request[\s\S]*Nothing leads to this step/);
  assert.match(text(make({ A: {}, B: {} }, [["start", "A"], ["A", "B"], ["B", "A"]])), /could go on forever/);
  assert.equal(text(make({ A: {}, B: {} }, [["start", "A"], ["A", "B"], ["B", "A", "done", 2]])), "");
  assert.match(text(make({ A: { prompt: "Use {{nobody}}" } }, [["start", "A"]])), /\{\{nobody\}\} stands for nothing/);
  assert.match(text(make({ A: { model: "x/y" } }, [["start", "A"]]), { model: () => undefined }), /"x\/y" is not available/);
  assert.match(text(make({ A: { talk: "new" }, B: { talk: "new" } }, [["start", "A"], ["start", "B"]])), /can change the same files at the same time/);
  assert.match(text(make({ A: {}, B: { files: "read" } }, [["start", "A"], ["start", "B"]])), /cannot both use the main conversation/);
  assert.match(text(make({ A: { kind: "check" } }, [["start", "A"]]), { check: "" }), /Write the command here/);
  assert.match(text(make({ A: { kind: "verify" } }, [["start", "A"]]), { engagement: undefined }), /needs a security engagement/);
  const loop = make({ A: {}, B: {} }, [["start", "A"], ["A", "B"], ["B", "A", "done", 2]]);
  assert.deepEqual(loop.edges.map((edge) => closesLoop(loop, edge)), [false, true, true]);
});

test("a flow from a file keeps only what belongs in one", () => {
  const flow = readFlow({ name: "x".repeat(500), evil: 1, nodes: [{ id: "s", kind: "start", name: "S" }, { id: "a", kind: "model", name: " A ", prompt: "p", files: "everything", effort: "max", together: 5, x: "12", y: NaN, onclick: "x" }], edges: [{ from: "s", to: "a", out: "nonsense", max: 9999 }, { from: "a", to: "nowhere", out: "done" }, { from: "a", to: "s", out: "done" }] });
  assert.equal(flow.name.length, 60);
  assert.deepEqual(flow.nodes[1], { id: "a", kind: "model", name: "A", x: 12, y: 0, prompt: "p", effort: "max" });
  assert.deepEqual(flow.edges, [{ from: "s", out: "done", to: "a", max: 20 }]);
  for (const bad of [null, {}, { nodes: [], edges: 1 }, { nodes: [{ id: "a", kind: "constructor" }], edges: [] }, { nodes: [{ id: "a", kind: "start" }, { id: "a", kind: "end" }], edges: [] }, { nodes: Array(100).fill({}), edges: [] }]) assert.throws(() => readFlow(bad), /flow|step/);
});

test("lists are found in JSON and in bullet points", () => {
  assert.deepEqual(listIn('Sure.\n```json\n{"items": ["a", "b"], "other": ["c"]}\n```'), ["a", "b"]);
  assert.deepEqual(listIn("Here:\n- one\n- two\n3. three"), ["one", "two", "three"]);
  assert.deepEqual(listIn("nothing"), []);
});

test("arranging a flow puts later steps to the right, and lines can be hit", () => {
  const flow = tidy(readFlow(make({ A: {}, B: { talk: "new", files: "read" }, C: {} }, [["start", "A"], ["start", "B"], ["A", "C"], ["B", "C"], ["C", "A", "done", 2]])));
  const x = Object.fromEntries(flow.nodes.map((node) => [node.name, node.x]));
  assert.ok(x.A === x.B && x.C > x.A && x["Your request"] < x.A);
  const curve = curveOf(outPort(flow.nodes[0], "done"), { x: 400, y: 200 });
  assert.ok(distanceTo(curve, { x: 400, y: 200 }) < 1 && distanceTo(curve, { x: 0, y: 900 }) > 100);
});

test("steps run in order, side by side where nothing connects them, and pass on what they said", live, async (t) => {
  const times = {};
  const flow = make({ Left: { talk: "new", files: "read", model: model(2) }, Right: { talk: "new", files: "read", model: model(3), prompt: "Only this: {{request}}" }, Join: { prompt: "Put it together. Left said {{left}}" } }, [["start", "Left"], ["start", "Right"], ["Left", "Join"], ["Right", "Join"]]);
  const { finished, steps, prompts, api, saved, events, task } = await play(t, flow, async (body) => {
    (times[body.model] ??= []).push(Date.now());
    if (body.model !== "mock-1") await wait(400);
    (times[body.model] ??= []).push(Date.now());
    return say({ "mock-1": "Joined.", "mock-2": "LEFT-SAID", "mock-3": "RIGHT-SAID" }[body.model]);
  });
  assert.equal(finished().status, "done", finished().error);
  assert.deepEqual(steps(), [["Left", "done"], ["Right", "done"], ["Join", "done"]]);
  assert.ok(times["mock-3"][0] < times["mock-2"][1], "side by side");
  const [left, right, join] = ["Left", "Right", "Join"].map((name) => prompts().find((text) => (name === "Join" ? text.includes("Put it together") : name === "Right" ? text.startsWith("Only this") : text === "THE-REQUEST")));
  assert.equal(left, "THE-REQUEST");
  assert.equal(right, "Only this: THE-REQUEST");
  assert.match(join, /<request>\nTHE-REQUEST\n<\/request>[\s\S]*<from step="Right">\nRIGHT-SAID\n<\/from>[\s\S]*Left said LEFT-SAID/);
  assert.equal(join.match(/LEFT-SAID/g).length, 1, "what the text mentions is not added again");
  assert.deepEqual(events(task.id, "run/started")[0].flow.nodes.map((node) => node.name), ["Your request", "Left", "Right", "Join"]);
  assert.ok((await api.state()).modes.some((mode) => mode.id === `flow:${saved.id}` && mode.group === "Your flows"));
});

test("a check sends the work back a limited number of times, then the other way is taken", live, async (t) => {
  let tries = 0;
  const flow = make({ Try: {}, Check: { kind: "check" }, Rescue: { model: model(2), clean: true } }, [["start", "Try"], ["Try", "Check"], ["Check", "Try", "failed", 2], ["Check", "Rescue", "failed"]]);
  const { finished, steps, prompts, cwd } = await play(t, flow, (body) => {
    if (!isNew(body)) return say("Done.");
    return body.model === "mock-2" ? add("done.txt", "ok") : add(`junk-${++tries}.txt`, "x");
  }, { check: "test -f done.txt" });
  assert.equal(finished().status, "done", finished().error);
  assert.deepEqual(steps().map(([name]) => name.replace(/:.*/, "")), ["Try", "Check", "Try", "Check", "Try", "Check", "Start over", "Rescue"]);
  assert.deepEqual(fs.readdirSync(cwd).sort(), ["done.txt", "readme.md"], "the failed attempts were put aside");
  assert.match(prompts()[1], /<from step="Check">\nFailed: test -f done\.txt/);
  assert.ok(!prompts()[1].includes("<request>") && prompts().at(-1).includes("THE-REQUEST"), "a fresh start needs the request again");
});

test("decisions and your answers pick the way", live, async (t) => {
  const flow = make({ Work: {}, "Good?": { kind: "decide", prompt: "Is it good?", model: model(2) }, Me: { kind: "ask", prompt: "Really?", answers: ["Ship it", "Change it"] }, Change: { prompt: "The user wants: {{comment}}" }, End: { kind: "end", prompt: "Shipped." } }, [["start", "Work"], ["Work", "Good?"], ["Good?", "Me", "yes"], ["Good?", "Work", "no", 3], ["Me", "Change", "Change it", 1], ["Me", "End", "Ship it"], ["Change", "Me"]]);
  let judged = 0;
  const { api, app, idle, task, finished, steps, prompts } = await play(t, flow, (body) => (body.model === "mock-2" ? say(++judged === 1 ? '{"answer": "No", "why": "Not yet."}' : '{"answer": "yes", "why": "Fine."}') : say("I worked.")));
  assert.equal(app.tasks.get(task.id).status, "waiting");
  const question = () => app.tasks.pending()[0];
  assert.deepEqual([question().params.question, question().params.options, question().params.about], ["Really?", ["Ship it", "Change it"], "I worked.\n\nyes. Fine."]);
  await api.answer({ key: question().key, decision: "accept", text: "Change it\nMake it blue" });
  for (let i = 0; i < 200 && !question(); i++) await wait(25);
  await api.answer({ key: question().key, decision: "accept", text: "Ship it" });
  await wait(100);
  await idle(task.id);
  assert.equal(finished().message.text, "Shipped.");
  assert.ok(prompts().some((text) => text.includes("The user wants: Make it blue")));
  assert.deepEqual(steps().map(([name]) => name), ["Work", "Good?", "Work", "Good?", "Me", "Change", "Me"]);
});

test("a list is worked on side by side, and a tool costs no model time", live, async (t) => {
  let most = 0;
  let now = 0;
  const flow = make({ Notes: { kind: "tool", tool: "transform_text", args: { text: "{{request}}", steps: ["upper"] } }, List: { talk: "new", files: "read" }, Each: { kind: "each", prompt: "Do {{item}}", together: 2, model: model(2) }, Sum: { files: "read" } }, [["start", "Notes"], ["Notes", "List"], ["List", "Each"], ["Each", "Sum"]]);
  const { finished, steps, prompts, host } = await play(t, flow, async (body) => {
    if (body.model !== "mock-2") return say(asked(body).includes("End with JSON") ? '{"items": ["ONE", "TWO", {"name": "THREE", "file": "c.js"}]}' : "Summed up.");
    most = Math.max(most, ++now);
    await wait(150);
    now--;
    return say(`did ${asked(body).match(/ONE|TWO|THREE/)}`);
  });
  assert.equal(finished().status, "done", finished().error);
  assert.deepEqual(steps().map(([name]) => name), ["Notes", "List", "Each: ONE", "Each: TWO", "Each: THREE", "Sum"]);
  assert.equal(most, 2);
  assert.match(prompts()[0], /<from step="Notes">\nTHE-REQUEST\n<\/from>/);
  assert.ok(prompts().some((text) => text.includes("Do TWO") && !text.includes("ONE")), "an item does not drag the whole list along");
  assert.match(prompts().at(-1), /## ONE\ndid ONE[\s\S]*## THREE\ndid THREE/);
  assert.ok(prompts().some((text) => text.includes("Do name: THREE\nfile: c.js")));
  assert.equal(host.requests.length, 5);
});

test("a plan survives the question about it, with your words added", live, async (t) => {
  const flow = make({ Plan: { talk: "new", files: "read" }, OK: { kind: "ask", prompt: "Good?" }, Each: { kind: "each", prompt: "Do {{item}}. Note: {{comment}}", model: model(2) }, Build: {} }, [["start", "Plan"], ["Plan", "OK"], ["OK", "Each", "Go on"], ["OK", "Build", "Go on"]]);
  const { api, app, idle, task, finished, prompts } = await play(t, flow, (body) => say(asked(body).includes("End with JSON") ? 'The plan.\n{"items": ["first", "second"]}' : "Done."));
  await api.answer({ key: app.tasks.pending()[0].key, decision: "accept", text: "Go on\nBe quick" });
  await wait(100);
  await idle(task.id);
  assert.equal(finished().status, "done", finished().error);
  assert.deepEqual(prompts().filter((text) => text.includes("Do ")).map((text) => text.match(/Do .*/)[0]).sort(), ["Do first. Note: Be quick", "Do second. Note: Be quick"]);
  assert.match(prompts().find((text) => text.includes('step="Plan"')), /The plan\.[\s\S]*<from step="OK">\nThe user adds: Be quick/);
});

test("one failing branch stops the others, and an optional step does not", live, async (t) => {
  const respond = async (body) => {
    if (body.model === "mock-2") return { status: 400, body: { error: { message: "BROKEN" } } };
    await wait(1500);
    return say("Slow.");
  };
  const steps = { Bad: { talk: "new", files: "read", model: model(2) }, Slow: { talk: "new", files: "read" } };
  const one = await play(t, make(steps, [["start", "Bad"], ["start", "Slow"]]), respond);
  assert.equal(one.finished().status, "failed");
  assert.match(one.finished().error, /BROKEN/);
  const two = await play(t, make({ ...steps, Bad: { ...steps.Bad, optional: true }, After: { files: "read" } }, [["start", "Bad"], ["start", "Slow"], ["Bad", "After", "failed"]]), respond);
  assert.equal(two.finished().status, "done", two.finished().error);
  assert.match(two.prompts().at(-1), /<from step="Bad">\nThis step failed: .*BROKEN/);
});

test("a race keeps the best result, and later steps go on with it", live, async (t) => {
  const flow = make({ Race: { kind: "race", models: [model(1), model(2)], pick: "judge" }, After: { prompt: "Go on." } }, [["start", "Race"], ["Race", "After"]]);
  const { finished, cwd, host, app, task } = await play(t, flow, (body) => (isNew(body) && !asked(body).includes("Go on.") ? add(body.model === "mock-1" ? "wrong.txt" : "right.txt", "x") : say("Done.")), { check: "test -f right.txt" });
  assert.equal(finished().status, "done", finished().error);
  assert.deepEqual(fs.readdirSync(cwd).sort(), ["readme.md", "right.txt"]);
  const last = host.requests.at(-1).body;
  assert.match(JSON.stringify(last.messages), /right\.txt/, "the winner's conversation goes on");
  assert.equal(fs.existsSync(path.join(app.modes.copies, finished().runId)), false);
  assert.ok(task);
});

test("locked files stay as they were", live, async (t) => {
  const flow = make({ Tests: { talk: "new", lock: true, model: model(2) }, Build: {}, Check: { kind: "check" } }, [["start", "Tests"], ["Tests", "Build"], ["Build", "Check"]]);
  const { finished, cwd, app, task, steps } = await play(t, flow, (body) => {
    if (body.model === "mock-2") return isNew(body) ? add("check.sh", "test -f app.txt") : say("One test.");
    return [call("exec_command", { cmd: "echo true > check.sh" }), add("app.txt", "real")][body.messages.filter((m) => m.role === "tool").length] ?? say("Done.");
  }, { check: "sh check.sh" });
  assert.equal(finished().status, "done", finished().error);
  assert.equal(fs.readFileSync(path.join(cwd, "check.sh"), "utf8"), "test -f app.txt\n");
  assert.deepEqual(app.tasks.get(task.id).locked, []);
  assert.deepEqual(steps().at(-1), ["Check: sh check.sh", "done"]);
});

test("a helper and taking turns work inside a flow", live, async (t) => {
  const flow = make({ Lead: { helper: model(2) }, Pair: { talk: "new", partner: model(3) } }, [["start", "Lead"], ["Lead", "Pair"]]);
  const { finished, host, steps } = await play(t, flow, (body) => {
    const results = body.messages.filter((m) => m.role === "tool").length;
    if (body.model === "mock-2") return say("HELPED");
    if (body.tools.some((tool) => tool.function.name === "ask_helper")) return results ? say("Lead done.") : call("ask_helper", { brief: "Look" });
    return results < 2 ? call("exec_command", { cmd: `echo ${results}` }, `c:${results}`) : say("Pair done.");
  });
  assert.equal(finished().status, "done", finished().error);
  assert.deepEqual(steps().map(([name]) => name), ["Lead", "Helper", "Pair"]);
  assert.deepEqual(host.requests.slice(3).map(({ body }) => body.model), ["mock-1", "mock-3", "mock-1"]);
});
