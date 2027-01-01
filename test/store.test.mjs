import assert from "node:assert/strict";
import test from "node:test";

globalThis.document ??= { title: "Manyrein", hasFocus: () => true, addEventListener() {} };
globalThis.addEventListener ??= () => {};
globalThis.location ??= { hash: "" };
globalThis.localStorage ??= { getItem: () => "key", setItem() {} };
globalThis.requestAnimationFrame ??= (draw) => setTimeout(draw, 0);
const { connect, openTask, state } = await import("../web/store.mjs");

test("live events reach the page without a reload", async (t) => {
  let push;
  const events = new ReadableStream({
    start: (stream) =>
      (push = (type, data) =>
        stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type, ...data })}\n\n`))),
  });
  const task = { id: "t1", title: "One", status: "running", updatedAt: 1, lanes: [] };
  const answers = {
    "/api/state": { tasks: [task], requests: [], hosts: [], settings: { theme: "light" }, findings: [] },
    "/api/conversation": { events: [], upTo: 0 },
  };
  t.mock.method(globalThis, "fetch", async (url) =>
    url === "/events" ? { status: 200, body: events } : { ok: true, json: async () => answers[url] },
  );
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  connect();
  await settle();
  await openTask("t1");

  push("patch", { patch: { settings: { theme: "dark" }, findings: [{ id: "f1" }] } });
  push("event", {
    taskId: "t1",
    lane: "main",
    at: 1,
    method: "turn/started",
    params: { turn: { id: "u1" } },
  });
  push("event", {
    taskId: "t1",
    lane: "main",
    at: 2,
    method: "app/checked",
    params: { itemId: "c1", decision: "deny", reason: "No." },
  });
  push("event", {
    taskId: "t1",
    lane: "main",
    at: 3,
    method: "item/completed",
    params: { turnId: "u1", item: { id: "c1", type: "commandExecution" } },
  });
  push("task", { task: { ...task, status: "waiting", updatedAt: 2 } });
  await settle();

  assert.equal(state.settings.theme, "dark");
  assert.equal(state.findings.length, 1);
  const [turn] = state.views.t1.lanes.main.turns;
  assert.deepEqual([turn.items[0].id, turn.checks.c1.reason], ["c1", "No."]);
  assert.equal(document.title, "(1) Manyrein");
  assert.equal(state.said, "One: needs an answer from you.");

  // Save events carry personal graphs only. Keep the built-ins in their
  // original order and preserve their cached details across remote edits.
  const preset = { id: "sample", name: "Sample", nodes: [], edges: [] };
  const bundled = { id: "flow:sample", name: "Sample" };
  state.flows = [preset];
  state.modes = [{ id: "solo" }, bundled];
  const saved = { id: "mine", name: "Mine", nodes: [], edges: [] };
  push("patch", { patch: { ownFlows: [saved] } });
  await settle();
  assert.deepEqual(
    state.modes.map((m) => m.id),
    ["solo", "flow:mine", "flow:sample"],
  );
  assert.equal(state.flows[0].own, true);
  assert.equal(state.flows[1], preset);
  assert.equal(state.modes[2], bundled);
  push("patch", { patch: { ownFlows: [{ ...saved, name: "Renamed" }] } });
  await settle();
  assert.equal(state.modes[1].name, "Renamed");
  push("patch", { patch: { ownFlows: [] } });
  await settle();
  assert.deepEqual(state.flows, [preset]);
  assert.deepEqual(state.modes, [{ id: "solo" }, bundled]);
});
