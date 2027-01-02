// Tests that share one Windows sandbox have to take turns.
import { spawnSync } from "node:child_process";

const reporters = ["spec", ...(process.env.GITHUB_ACTIONS ? ["./test/annotations.mjs"] : [])];
const isSandboxed = process.platform === "win32" && process.env.MANYREIN_TEST_APP === "1";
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
  { stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
