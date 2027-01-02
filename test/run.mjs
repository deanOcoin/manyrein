// Tests that share one Windows sandbox have to take turns.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";

const reporters = ["spec", ...(process.env.GITHUB_ACTIONS ? ["./test/annotations.mjs"] : [])];
const isSandboxed = process.platform === "win32" && process.env.MANYREIN_TEST_APP === "1";
// The sandbox leaves a rule on the temporary folder for every new app, and Windows repeats it for
// each file in there. So these tests get a folder of their own, which is gone afterwards.
let temp;
if (isSandboxed && process.env.MANYREIN_TEST_HOME) {
  mkdirSync(process.env.MANYREIN_TEST_HOME, { recursive: true });
  temp = mkdtempSync(path.join(process.env.MANYREIN_TEST_HOME, "temp-"));
}
const result = spawnSync(
  process.execPath,
  [
    "--test",
    `--test-concurrency=${isSandboxed ? 1 : 3}`,
    `--test-timeout=${isSandboxed ? 1_800_000 : 120_000}`, // it counts for a whole file as well
    ...reporters.flatMap((name) => [`--test-reporter=${name}`, "--test-reporter-destination=stdout"]),
    ...process.argv.slice(2),
    "test/*.test.mjs",
  ],
  { stdio: "inherit", env: { ...process.env, ...(temp && { TEMP: temp, TMP: temp }) } },
);
if (temp) rmSync(temp, { recursive: true, force: true, maxRetries: 10 });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
