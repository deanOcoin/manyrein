import test from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../server/engine.mjs";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("a stuck initialization releases the child and allows a clean retry", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "engine-init-"));
  const engine = new Engine();
  t.after(async () => {
    if (engine.running) {
      const stopped = once(engine, "exit");
      engine.stop();
      await stopped;
    }
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  });
  // Node waits for the input pipe to close. Only the second process answers.
  const bin = process.execPath;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = engine.start({ bin, home });
  t.mock.timers.tick(60001);
  await assert.rejects(pending, { code: "ENGINE_TIMEOUT", method: "initialize" });
  assert.equal(engine.running, false);
  t.mock.timers.reset();
  fs.writeFileSync(
    path.join(home, "ready.cjs"),
    `require("node:readline").createInterface({ input: process.stdin }).once("line", (line) => {
      const { id } = JSON.parse(line);
      console.log(JSON.stringify({ id, result: { userAgent: "test/1" } }));
    });`,
  );
  const env = { NODE_OPTIONS: "--require=./ready.cjs" };
  assert.equal((await engine.start({ bin, home, env })).userAgent, "test/1");
});
