// On a Mac an app opened with a double-click does not get the environment of your shell, such as the
// PATH to your tools and the API keys of model hosts.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import os from "node:os";

const PATIENCE = 6000; // ms; some shells load a lot

/** -> the variables of a login shell, or {} if it does not answer in time */
export function shellEnv() {
  // Windows gives the app the keys. The server starts without them and gets them in a message.
  if (process.platform === "win32") return Promise.resolve({ ...process.env });
  const shell = process.env.SHELL || os.userInfo().shell || "/bin/zsh";
  const mark = randomUUID(); // startup files may print things too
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
    child.stdin.end(); // so that startup files cannot wait for input
  });
}
