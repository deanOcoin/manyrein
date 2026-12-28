#!/usr/bin/env node
// Starts the app and opens it in the browser.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { findEngine } from "./server/engine-binary.mjs";
import { startApp } from "./server/app.mjs";

const dataDir = process.env.MANYREIN_HOME ?? path.join(os.homedir(), ".manyrein");
const lock = path.join(dataDir, "running.json");

function openWindow(url) {
  if (process.argv.includes("--no-open")) return;
  // Chrome can show a page as its own window, without tabs or address bar.
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const [command, ...args] = fs.existsSync(chrome)
    ? [chrome, `--app=${url}`]
    : [{ darwin: "open", win32: "explorer" }[process.platform] ?? "xdg-open", url];
  spawn(command, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

/** Two copies would overwrite each other's tasks, so a second start only opens the window. */
async function runningCopy() {
  try {
    const { url } = JSON.parse(fs.readFileSync(lock, "utf8"));
    const { origin, hash } = new URL(url);
    const headers = { "content-type": "application/json", authorization: `Bearer ${hash.slice(1)}` };
    const answer = await fetch(`${origin}/api/ping`, { method: "POST", headers, body: "{}", signal: AbortSignal.timeout(3000) });
    return answer.ok && url;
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

const already = await runningCopy();
if (already) {
  console.log(`\n  Already running: ${already}\n`);
  openWindow(already);
  process.exit();
}

// Windows that are still open reconnect if the address stays the same.
let port = Number(process.env.PORT ?? 4178);
while (!(await isFree(port))) port++;

const bin = await findEngine(dataDir);
const { url, close } = await startApp({ dataDir, bin, port });
fs.writeFileSync(lock, JSON.stringify({ url }), { mode: 0o600 });
console.log(`\n  Ready: ${url}\n\n  Keep this window open. Press Ctrl+C to quit.\n`);
openWindow(url);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    close();
    process.exit(0);
  });
}
