// The Windows app comes with the driver already built. For a checkout, use the C# compiler that
// comes with Windows. The result stays next to its source, where a sandboxed command cannot
// change it, because the app also starts it outside of the sandbox.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { cleanEnv } from "../engine.mjs";
import { No } from "../reach.mjs";

const run = promisify(execFile);
const here = import.meta.dirname;
const runtime = path.join(
  process.env.SystemRoot ?? "C:\\Windows",
  "Microsoft.NET",
  "Framework64",
  "v4.0.30319",
);

export async function buildDriver(file) {
  await run(
    path.join(runtime, "csc.exe"),
    [
      "/nologo",
      "/codepage:65001",
      "/optimize+",
      "/target:exe",
      "/out:" + file,
      "/reference:System.Web.Extensions.dll",
      "/reference:System.Runtime.Serialization.dll",
      ...["UIAutomationClient", "UIAutomationTypes", "WindowsBase"].map(
        (name) => "/reference:" + path.join(runtime, "WPF", name + ".dll"),
      ),
      path.join(here, "windows.cs"),
    ],
    { cwd: here, env: cleanEnv(process.env), windowsHide: true, timeout: 30_000 },
  );
}

const file = path.join(here, "windows.exe");
let ready;
/** -> the path of the driver, built first if it is missing or older than its source */
export const driver = () =>
  (ready ??= prepare().catch((error) => {
    ready = undefined;
    throw error;
  }));

async function prepare() {
  const age = (name) => fs.statSync(name, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const isCurrent = () => age(file) + 2000 > age(path.join(here, "windows.cs")); // a zip rounds the time
  if (isCurrent()) return file;
  let dir;
  try {
    dir = fs.mkdtempSync(path.join(here, "build-"));
    await buildDriver(path.join(dir, "windows.exe"));
    fs.renameSync(path.join(dir, "windows.exe"), file);
  } catch (cause) {
    // Another copy of the app may have built it at the same time and be using it already.
    if (!isCurrent())
      throw new No("Windows could not build the driver. Check that .NET Framework is installed.", { cause });
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  return file;
}

/** Everything that runs on this computer. -> [{ id, name, file, since }] */
export const runningPrograms = async (signal) => {
  const { stdout } = await run(await driver(), ["programs"], {
    env: cleanEnv(process.env),
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    timeout: 30_000,
    signal,
  });
  return JSON.parse(stdout);
};

export const startDriver = async () =>
  spawn(await driver(), [], {
    windowsHide: true,
    cwd: here,
    env: cleanEnv(process.env),
    stdio: ["pipe", "pipe", "ignore"],
  });
