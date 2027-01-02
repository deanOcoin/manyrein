// Starts the app's server, from a terminal or from the desktop app.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startApp } from "./app.mjs";
import { findEngine } from "./engine-binary.mjs";
import { spellOut, spellOutTemp } from "./windows.mjs";

export const dataDir = process.env.MANYREIN_HOME ?? path.join(os.homedir(), ".manyrein");
const lock = path.join(dataDir, "running.json");

/**
 * Returns the URL of a copy that is already running, because two copies would overwrite each
 * other's tasks.
 */
export async function runningCopy() {
  try {
    const { url } = JSON.parse(fs.readFileSync(lock, "utf8"));
    const { origin, hash } = new URL(url);
    const headers = { "content-type": "application/json", authorization: `Bearer ${hash.slice(1)}` };
    const answer = await fetch(`${origin}/api/ping`, {
      method: "POST",
      headers,
      body: "{}",
      signal: AbortSignal.timeout(3000),
    });
    return answer.ok ? url : undefined;
  } catch {
    return undefined; // never started, or no longer running
  }
}

const isFree = (port) =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });

/**
 * `shell` has the features of the desktop app; see desktop/main.mjs. `tell(text, share)`
 * reports the progress of a slow first start.
 */
export async function launch({ shell, tell } = {}) {
  if (process.platform === "win32") {
    spellOutTemp();
    const relative = path.relative(os.tmpdir(), spellOut(dataDir));
    if (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== "..")
      throw new Error(
        "Windows cannot keep checkpoints in its temporary folder. Set MANYREIN_HOME to a folder outside it or remove the variable and start again.",
      );
  }
  // Open windows can reconnect if the port stays the same.
  let port = Number(process.env.PORT ?? 4178);
  while (!(await isFree(port))) port++;
  const bin = await findEngine(dataDir, tell);
  const running = await startApp({ dataDir, bin, port, shell });
  fs.writeFileSync(lock, JSON.stringify({ url: running.url, pid: process.pid }), { mode: 0o600 });
  surviveStrays(running.app);
  return running;
}

/**
 * Keeps the process alive after a stray error, for example in a connection that a tool had
 * already given up, because a crash would end every running task. Many errors in a short
 * time mean that something is really broken, and then a restart is better.
 */
function surviveStrays({ store, emit }) {
  let recent = [];
  for (const kind of ["uncaughtException", "unhandledRejection"]) {
    process.on(kind, (error) => {
      const { message = String(error), stack = "" } = error ?? {};
      console.error(stack || message);
      recent = [...recent.filter((at) => Date.now() - at < 10_000), Date.now()];
      if (recent.length > 20) process.exit(1);
      try {
        store.append("errors.jsonl", { at: Date.now(), kind, message, stack });
        emit("toast", {
          tone: "warn",
          text: `Something in the app went wrong, and it goes on: ${message.slice(0, 200)}`,
        });
      } catch {
        // Such as a full disk. There is nowhere left to report it.
      }
    });
  }
}
