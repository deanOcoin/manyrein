import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { ENGINE, mockHost, say, testApp, until } from "./helpers.mjs";

const live = { skip: ENGINE ? false : "needs the Codex engine" };
test("delete is durable, scoped to one task, and independent of archive", live, async (t) => {
  const host = await mockHost(() => say("All done."));
  const { start, app, api, cwd, restart } = await testApp(t, { one: host });
  const first = await start({ prompt: "First" });
  const other = await start({ prompt: "Second" });
  const { store } = app;
  const sample = `training/${first.id}-main-start.json`;
  store.write(sample, {});
  await api.updateTask({ taskId: first.id, patch: { archived: true } });
  assert.equal((await api.state()).archived[0].id, first.id);
  await api.updateTask({ taskId: first.id, patch: { archived: false } });
  assert.equal((await api.state()).tasks.length, 2);
  await assert.rejects(api.deleteTask({ taskId: "../training" }));
  const reply = await api.deleteTask({ taskId: first.id });
  assert.deepEqual(reply, { deleted: true, missed: 0 });
  assert.equal(fs.existsSync(store.path(sample)), false);
  assert.equal(fs.existsSync(store.path(`tasks/${first.id}.jsonl`)), false);
  assert.equal(fs.readFileSync(path.join(cwd, "readme.md"), "utf8"), "hello\n");
  app.tasks.save(first);
  const { api: again } = await restart();
  await assert.rejects(again.history({ taskId: first.id }), /no longer exists/);
  assert.deepEqual(
    (await again.state()).tasks.map((task) => task.id),
    [other.id],
  );
  assert.ok((await again.history({ taskId: other.id })).length);
});
test("a running task cannot be deleted while its turn is in progress", live, async (t) => {
  const host = await mockHost(() => Object.assign([], { hang: true }), { usage: null });
  const { api, cwd, idle } = await testApp(t, { one: host });
  const { id: taskId } = await api.newTask({ cwd, prompt: "Wait", models: { main: "one/mock-1" } });
  await until(() => host.requests.length);
  await assert.rejects(api.deleteTask({ taskId }), /Stop this task/);
  await api.stop({ taskId });
  await idle(taskId);
  assert.ok((await api.deleteTask({ taskId })).deleted);
});
