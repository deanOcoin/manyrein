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

test("redo during a save keeps the newest copy of a personal workflow on disk", async (t) => {
  const { keepFlow, saveFlows, removeFlow } = await import("../web/store.mjs");
  const first = { id: "redo", name: "Draft", nodes: [], edges: [] };
  const latest = { ...first, name: "Finished" };
  const delay = Promise.withResolvers();
  let saved;
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    const entry = JSON.parse(body);
    if (entry.name === first.name) await delay.promise;
    saved = url === "/api/removeFlow" ? undefined : entry;
    return Response.json(saved ?? {});
  });

  keepFlow(first);
  const inFlight = saveFlows();
  const undo = removeFlow(first.id);
  keepFlow(latest);
  delay.resolve();
  await Promise.all([inFlight, undo, saveFlows()]);
  assert.deepEqual(saved, latest);
  assert.equal(state.flows.find((f) => f.id === first.id).name, latest.name);
  await removeFlow(first.id);
  assert.equal(saved, undefined);
  assert.ok(!state.modes.some((m) => m.id === "flow:redo"));
});

test("workflow saves count the bytes of a prompt when choosing keepalive", async (t) => {
  const { keepFlow, saveFlows, removeFlow } = await import("../web/store.mjs");
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, { body, keepalive }) => {
    seen.push({ bytes: Buffer.byteLength(body), keepalive });
    return Response.json({});
  });
  const small = { id: "multi", name: "Translation", nodes: [], edges: [] };
  keepFlow(small);
  assert.ok(await saveFlows());
  const nodes = [1, 2, 3].map((id) => ({ id: String(id), kind: "model", prompt: "文".repeat(7800) }));
  keepFlow({ ...small, nodes });
  assert.ok(await saveFlows());
  await removeFlow(small.id);
  assert.ok(seen[0].keepalive);
  assert.ok(seen[1].bytes > 65536);
  assert.equal(seen[1].keepalive, false);
});
