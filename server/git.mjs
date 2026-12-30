import fs from "node:fs";
import path from "node:path";

// Windows looks in the current folder before PATH. Never let a project's own git.exe
// take checkpoints, or its rg.exe do a search.
export function onPath(name) {
  for (const part of (process.env.PATH ?? "").split(path.delimiter)) {
    const dir = part.replace(/^"|"$/g, "");
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, name);
    if (fs.existsSync(file)) return file;
  }
}

/** Git for Windows comes with Bash, even when only git is on PATH. */
export function gitForWindows() {
  const git =
    onPath("git.exe") ??
    [
      process.env.ProgramFiles,
      process.env.ProgramW6432,
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs"),
    ]
      .filter(Boolean)
      .map((dir) => path.join(dir, "Git", "cmd", "git.exe"))
      .find((file) => fs.existsSync(file));
  if (!git) return;
  const root = path.resolve(git, "../..");
  const bash = [root, path.dirname(root)]
    .map((dir) => path.join(dir, "bin", "bash.exe"))
    .find((file) => fs.existsSync(file));
  return { git, bash };
}
