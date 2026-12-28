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
  // Chrome can show a page as its own window, without tabs or address bar.
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const [command, ...args] = fs.existsSync(chrome)
    ? [chrome, `--app=${url}`]
    : [{ darwin: "open", win32: "explorer" }[process.platform] ?? "xdg-open", url];
  spawn(command, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    close();
    process.exit(0);
  });
}
