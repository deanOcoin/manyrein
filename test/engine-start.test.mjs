import test from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../server/engine.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test(
  "a stuck initialization releases the child and allows a clean retry",
  { skip: process.platform === "win32" },
  async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "engine-init-"));
    const bin = path.join(home, "start");
    fs.writeFileSync(bin, "#!/bin/sh\nwhile read -r line; do :; done\n", { mode: 0o700 });
    const engine = new Engine();
    t.after(() => {
      engine.stop();
      fs.rmSync(home, { recursive: true, force: true });
    });
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const pending = engine.start({ bin, home });
    t.mock.timers.tick(60001);
    await assert.rejects(pending, { code: "ENGINE_TIMEOUT", method: "initialize" });
    assert.equal(engine.running, false);
    t.mock.timers.reset();
    const ready = path.join(home, "ready");
    fs.writeFileSync(
      ready,
      `#!/bin/sh
read -r line
echo '{"id":2,"result":{"userAgent":"test/1"}}'
while read -r line; do :; done
`,
      { mode: 0o700 },
    );
    assert.equal((await engine.start({ bin: ready, home })).userAgent, "test/1");
  },
);
