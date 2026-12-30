// The Windows app comes with the driver already built. For a checkout, use the
// C# compiler that comes with Windows and keep the result only for this run.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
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

export async function startDriver() {
  let file = path.join(here, "windows.exe");
  let dir;
  const tidy = () => {
    if (!dir) return;
    fs.unlink(file, () => fs.rmdir(dir, () => {}));
  };
  if (!fs.existsSync(file)) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "Manyrein screen-"));
    file = path.join(dir, "windows.exe");
    try {
      await buildDriver(file);
    } catch {
      tidy();
      throw new No("Windows could not build the screen driver. Check that .NET Framework is installed.");
    }
  }
  const child = spawn(file, [], {
    windowsHide: true,
    cwd: here,
    env: cleanEnv(process.env),
    stdio: ["pipe", "pipe", "ignore"],
  });
  child.once("close", tidy);
  return child;
}
