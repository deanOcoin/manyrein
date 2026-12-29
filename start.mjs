#!/usr/bin/env node
// Starts the app and opens it in the browser.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { cleanEnv } from "./server/engine.mjs";
import { dataDir, launch, runningCopy } from "./server/launch.mjs";

// On macOS any program of the same user, sandboxed or not, can read the environment that a
// process was started with. So this restarts itself without the keys in it.
const held = path.join(dataDir, "shell-keys.json");
const clean = cleanEnv(process.env);
const keys = Object.entries(process.env).filter(([name]) => !(name in clean));
if (keys.length && process.platform === "darwin" && process.execve) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(held, JSON.stringify(Object.fromEntries(keys)), { mode: 0o600 });
  process.execve(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], clean);
}
if (fs.existsSync(held)) {
  Object.assign(process.env, JSON.parse(fs.readFileSync(held, "utf8"))); // not visible to others, because it is set after the start
  fs.rmSync(held);
  if (process.env.npm_command)
    console.log(
      `\n  npm keeps your shell's keys where commands of a model can read them. Better: node ${process.argv[1]}`,
    );
}

function openWindow(url) {
  if (process.argv.includes("--no-open")) return;
  // Chrome can show a page as its own window, without tabs or address bar.
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const [command, ...args] = fs.existsSync(chrome)
    ? [chrome, `--app=${url}`]
    : [{ darwin: "open", win32: "explorer" }[process.platform] ?? "xdg-open", url];
  spawn(command, args, { stdio: "ignore", detached: true, env: clean })
    .on("error", () => {})
    .unref();
}

const already = await runningCopy();
if (already) {
  console.log(`\n  Already running: ${already}\n`);
  openWindow(new URL(already).origin); // the browser still has the key
  process.exit();
}

const { url, urlOnce, close } = await launch({ tell: (text) => console.log(text) });
console.log(`\n  Ready: ${url}\n\n  Keep this window open. Press Ctrl+C to quit.\n`);
openWindow(urlOnce);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    close();
    process.exit(0);
  });
}
