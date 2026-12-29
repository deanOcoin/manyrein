// Starting the app's server, whether from a terminal or from the desktop app.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startApp } from "./app.mjs";
import { findEngine } from "./engine-binary.mjs";

export const dataDir = process.env.MANYREIN_HOME ?? path.join(os.homedir(), ".manyrein");
const lock = path.join(dataDir, "running.json");

/** Two copies would overwrite each other's tasks. -> the address of one that is running already */
export async function runningCopy() {
  try {
    const { url } = JSON.parse(fs.readFileSync(lock, "utf8"));
    const { origin, hash } = new URL(url);
    const headers = { "content-type": "application/json", authorization: `Bearer ${hash.slice(1)}` };
    const answer = await fetch(`${origin}/api/ping`, { method: "POST", headers, body: "{}", signal: AbortSignal.timeout(3000) });
    return answer.ok ? url : undefined;
  } catch {
    return undefined; // never started, or gone
  }
}

const isFree = (port) =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });

/** `shell`: what only the desktop app can do; see desktop/main.mjs. `tell(text, share)` reports a slow first start. */
export async function launch({ shell, tell } = {}) {
  // Windows that are still open reconnect if the address stays the same.
  let port = Number(process.env.PORT ?? 4178);
  while (!(await isFree(port))) port++;
  const bin = await findEngine(dataDir, tell);
  const running = await startApp({ dataDir, bin, port, shell });
  fs.writeFileSync(lock, JSON.stringify({ url: running.url, pid: process.pid }), { mode: 0o600 });
  return running;
}
