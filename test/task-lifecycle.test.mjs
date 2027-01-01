import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Store } from "../server/store.mjs";
import { Tasks } from "../server/tasks.mjs";
import { ENGINE, mockHost, say, testApp, until } from "./helpers.mjs";

const live = { skip: ENGINE ? false : "needs the Codex engine" };

for (const action of ["Stop", "Archive"]) {
  test(`${action} during a summary leaves queued messages for the user`, live, async (t) => {
    const host = await mockHost((_, n) => (n === 2 ? Object.assign([], { hang: true }) : say("Ready.")), {
      usage: null,
    });
    const { api, app, start, idle } = await testApp(t, { one: host });
    const { id: taskId } = await start({ prompt: "First message" });
    const summary = api.compact({ taskId });
    await until(() => host.requests.length === 2);
    await api.queue({ taskId, text: "Only when I ask" });
    if (action === "Stop") await api.stop({ taskId });
    else await api.updateTask({ taskId, patch: { archived: true } });
    await summary;
    const task = await idle(taskId);
    assert.equal(host.requests.length, 2);
    assert.equal(task.queue[0].text, "Only when I ask");
    if (action === "Archive") {
      await assert.rejects(api.send({ taskId, text: "From another window" }), /archived/);
      await assert.rejects(api.compact({ taskId }), /archived/);
      await assert.rejects(api.sendWaiting({ taskId, id: task.queue[0].id }), /archived/);
      await api.updateTask({ taskId, patch: { archived: false } });
    }
    await api.sendWaiting({ taskId, id: task.queue[0].id });
    await idle(taskId);
    assert.equal(host.requests.length, 3);
    assert.deepEqual(app.tasks.get(taskId).queue, []);
  });
}

test("a completed summary sends the queued message exactly once", live, async (t) => {
  const host = await mockHost(() => say("Ready."));
  const { api, start, idle } = await testApp(t, { one: host });
  const { id: taskId } = await start({ prompt: "First message" });
  const summary = api.compact({ taskId });
  await api.queue({ taskId, text: "Next message" });
  await summary;
  const task = await idle(taskId);
  assert.deepEqual(task.queue, []);
  assert.equal(host.requests.length, 3);
  assert.match(JSON.stringify(host.requests[2].body.messages), /Next message/);
});

test("archiving a task still stopping does not let another task restore its folder yet", async () => {
  const tasks = new Tasks({
    store: {
      read: () => ["first", "second"].map((id) => ({ id, cwd: "/example", lanes: [], status: "idle" })),
      write() {},
    },
    emit() {},
    browsers: { close() {} },
    linux: { async forget() {} },
  });
  const first = tasks.get("first");
  const second = tasks.get("second");
  const { promise, resolve } = Promise.withResolvers();
  const stopping = tasks.alone(first, () => promise);
  try {
    tasks.update(first.id, { archived: true });
    assert.throws(() => tasks.assertFolderFree(second), /working in the same folder/);
  } finally {
    resolve();
    await stopping;
  }
  tasks.assertFolderFree(second);
});

test("the next transcript entry survives a partial write in the same session", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-log-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const name = "tasks/example.jsonl";
  store.append(name, { message: "first" });
  const append = fs.appendFileSync;
  t.mock.method(
    fs,
    "appendFileSync",
    (file, line, options) => {
      append(file, line.slice(0, 5), options);
      throw new Error("Out of space");
    },
    { times: 1 },
  );
  assert.throws(() => store.append(name, { message: "interrupted" }), /Out of space/);
  store.append(name, { message: "next" });
  assert.deepEqual(store.lines(name), [{ message: "first" }, { message: "next" }]);
});

test("a failed save cannot archive a task or remove its queued message on the next save", async () => {
  const message = { id: "next", text: "Keep this" };
  const saved = [{ id: "one", status: "idle", background: [], lanes: [], queue: [message] }];
  let full = true;
  const tasks = new Tasks({
    store: {
      read: () => structuredClone(saved),
      write(name, entries) {
        if (full) throw new Error("Out of space");
        assert.deepEqual(entries, saved);
      },
    },
    emit() {},
  });
  const task = tasks.get("one");
  await assert.rejects(tasks.sendWaiting(task.id, message.id), /Out of space/);
  assert.deepEqual(task.queue, [message]);
  assert.throws(() => tasks.unqueue(task.id, message.id), /Out of space/);
  assert.throws(() => tasks.update(task.id, { archived: true }), /Out of space/);
  assert.equal(tasks.list().length, 1);
  full = false;
  tasks.save(task);
});

function taskStore(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "task-save-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const store = new Store(path.join(cwd, "data"));
  const tasks = new Tasks({
    store,
    emit() {},
    tools: { learn() {} },
    modes: { assertCanRun() {} },
  });
  const failNextSave = () =>
    t.mock.method(
      store,
      "write",
      () => {
        throw new Error("Out of space");
      },
      { times: 1 },
    );
  return { tasks, store, failNextSave, create: (prompt) => tasks.create({ cwd, prompt }) };
}

test("a failed first save leaves no task for a later save to bring back", (t) => {
  const { tasks, store, failNextSave, create } = taskStore(t);
  failNextSave();
  assert.throws(() => create("Failed"), /Out of space/);
  assert.deepEqual(tasks.list(), []);
  const next = create("Retry");
  assert.deepEqual(store.read("tasks.json"), [next]);
});

for (const action of ["send", "alone"]) {
  test(`a failed save at the start of ${action} leaves the task idle and ready to retry`, async (t) => {
    const { tasks, store, failNextSave, create } = taskStore(t);
    const task = create("Original");
    task.updatedAt = 1;
    tasks.save(task);
    failNextSave();
    await assert.rejects(
      action === "send"
        ? tasks.send(task.id, { text: "Follow up" })
        : tasks.alone(task, () => assert.fail("The job must wait for a successful save")),
      /Out of space/,
    );
    assert.equal(tasks.signalOf(task), undefined);
    assert.equal(task.status, "idle");
    assert.equal(task.updatedAt, 1);
    assert.deepEqual(store.read("tasks.json"), [task]);
    await tasks.alone(task, () => assert.equal(task.status, "running"));
    assert.equal(task.status, "idle");
  });
}
