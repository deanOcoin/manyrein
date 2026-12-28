#!/usr/bin/env node
// Starts the app and opens it in the browser.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startApp } from "./server/app.mjs";
import { cleanEnv } from "./server/engine.mjs";
import { findEngine } from "./server/engine-binary.mjs";

const dataDir = process.env.MANYREIN_HOME ?? path.join(os.homedir(), ".manyrein");
const lock = path.join(dataDir, "running.json");

// On macOS every program of yours, sandboxed or not, can read the environment
// that another one was started with. So this starts again without keys in it.
const held = path.join(dataDir, "shell-keys.json");
const clean = cleanEnv(process.env);
const keys = Object.entries(process.env).filter(([name]) => !(name in clean));
if (keys.length && process.platform === "darwin" && process.execve) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(held, JSON.stringify(Object.fromEntries(keys)), { mode: 0o600 });
  process.execve(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], clean);
}
if (fs.existsSync(held)) {
  Object.assign(process.env, JSON.parse(fs.readFileSync(held, "utf8"))); // what is set later stays private
  fs.rmSync(held);
  if (process.env.npm_command) console.log(`\n  npm keeps your shell's keys where commands of a model can read them. Better: node ${process.argv[1]}`);
}

function openWindow(url) {
  if (process.argv.includes("--no-open")) return;
  // Chrome can show a page as its own window, without tabs or address bar.
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const [command, ...args] = fs.existsSync(chrome)
    ? [chrome, `--app=${url}`]
    : [{ darwin: "open", win32: "explorer" }[process.platform] ?? "xdg-open", url];
  spawn(command, args, { stdio: "ignore", detached: true, env: clean }).on("error", () => {}).unref();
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
  openWindow(new URL(already).origin); // the browser still knows the key
  process.exit();
}

// Windows that are still open reconnect if the address stays the same.
let port = Number(process.env.PORT ?? 4178);
while (!(await isFree(port))) port++;

const bin = await findEngine(dataDir);
const { url, urlOnce, close } = await startApp({ dataDir, bin, port });
fs.writeFileSync(lock, JSON.stringify({ url }), { mode: 0o600 });
console.log(`\n  Ready: ${url}\n\n  Keep this window open. Press Ctrl+C to quit.\n`);
openWindow(urlOnce);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    close();
    process.exit(0);
  });
}
