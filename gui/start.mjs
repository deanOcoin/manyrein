#!/usr/bin/env node
// Starts the app and opens it in the browser.
import { spawn } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { findEngine } from "./server/engine-binary.mjs";
import { startApp } from "./server/app.mjs";

const dataDir = process.env.CODEX_FORK_HOME ?? path.join(os.homedir(), ".codex-fork");

const isFree = (port) =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });

// The browser remembers the session per address, so keep the same port.
let port = Number(process.env.PORT ?? 4178);
while (!(await isFree(port))) port++;

const bin = await findEngine(dataDir);
const { url, close } = await startApp({ dataDir, bin, port });
console.log(`\n  Ready: ${url}\n\n  Keep this window open. Press Ctrl+C to quit.\n`);
if (!process.argv.includes("--no-open")) {
  const opener = { darwin: "open", win32: "explorer" }[process.platform] ?? "xdg-open";
  spawn(opener, [url], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    close();
    process.exit(0);
  });
}
