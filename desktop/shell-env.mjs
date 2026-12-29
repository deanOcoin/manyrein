// A program that is opened with a double-click does not know what your shell
// sets up: where your tools are installed, and the keys of model hosts.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import os from "node:os";

const PATIENCE = 6000; // some shells load a lot

/** -> the variables of a login shell, or {} if it does not answer in time. */
export function shellEnv() {
  if (process.platform === "win32") return Promise.resolve({}); // Windows gives every program the same ones
  const shell = process.env.SHELL || os.userInfo().shell || "/bin/zsh";
  const mark = randomUUID(); // start-up files may print things of their own
  return new Promise((resolve) => {
    const child = execFile(
      shell,
      ["-ilc", `printf '%s' ${mark}; /usr/bin/env -0; printf '%s' ${mark}`],
      { timeout: PATIENCE, maxBuffer: 4_000_000, env: { ...process.env, TERM: "dumb" } },
      (_error, stdout = "") => {
        const [, block] = stdout.split(mark);
        const pairs = (block ?? "")
          .split("\0")
          .filter((line) => line.includes("="))
          .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]);
        resolve(
          Object.fromEntries(
            pairs.filter(([name]) => !["TERM", "SHLVL", "PWD", "OLDPWD", "_"].includes(name)),
          ),
        );
      },
    );
    child.stdin.end(); // one that asks something gets no answer
  });
}
