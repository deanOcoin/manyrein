import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createWeb } from "../server/web.mjs";
import { ENGINE, freePort } from "./helpers.mjs";

test("the address on the browser's command line works once", async (t) => {
  const port = await freePort();
  const { server } = createWeb({ port, uiKey: "key", code: "code", gatewayKey: "gw", api: {} });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  t.after(() => server.close(server.closeAllConnections()));
  const enter = async (code, headers) => {
    const response = await fetch(`http://127.0.0.1:${port}/enter`, {
      method: "POST",
      headers,
      body: JSON.stringify({ code }),
    });
    return response.ok ? (await response.json()).key : response.status;
  };
  assert.deepEqual(
    [
      await enter("guess"),
      await enter("code"),
      await enter("code"),
      await enter("key"),
      await enter(undefined),
    ],
    [401, "key", 401, "key", 401],
  );
  assert.equal(await enter("key", { origin: "https://elsewhere.example" }), 403);
});

test(
  "keys from the shell work, but cannot be read from outside",
  { skip: ENGINE && process.platform === "darwin" ? false : "macOS only, and needs the engine" },
  async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gui-start-"));
    fs.writeFileSync(path.join(dataDir, "models.json"), "[]"); // no public catalogs
    const port = await freePort();
    const env = {
      HOME: os.homedir(),
      PATH: process.env.PATH,
      TMPDIR: process.env.TMPDIR,
      MANYREIN_HOME: dataDir,
      PORT: port,
      CODEX_ENGINE: ENGINE,
      OPENAI_API_KEY: "sk-marker-0123456789",
    };
    const child = spawn(process.execPath, [path.join(import.meta.dirname, "../start.mjs"), "--no-open"], {
      env,
    });
    t.after(() => {
      child.kill();
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      fs.rmSync(`${dataDir}-checkpoints`, { recursive: true, force: true });
    });
    let printed = "";
    for await (const chunk of child.stdout) if ((printed += chunk).includes("Ready:")) break;
    const visible = execFileSync("/bin/ps", ["eww", "-o", "command=", "-p", child.pid], { encoding: "utf8" });
    assert.match(visible, /MANYREIN_HOME=/);
    assert.doesNotMatch(visible, /marker/);
    assert.ok(!fs.existsSync(path.join(dataDir, "shell-keys.json")));
    const { origin, hash } = new URL(printed.match(/Ready: (\S+)/)[1]);
    const response = await fetch(`${origin}/api/state`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${hash.slice(1)}` },
      body: "{}",
    });
    assert.equal((await response.json()).hosts.find((host) => host.id === "openai").keyFrom, "environment");
  },
);
