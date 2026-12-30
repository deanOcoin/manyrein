// The Windows app has fewer packs. The real sandbox tests there share one setup.
import { spawnSync } from "node:child_process";

const tests =
  process.platform === "win32"
    ? "test/{claims,flows,gateway,graphs,shared,snapshots,start,store,tools-code,tools-files,tools-work,tuning,windows-*,words}.test.mjs"
    : "test/*.test.mjs";
const result = spawnSync(
  process.execPath,
  ["--test", "--test-concurrency=3", "--test-timeout=120000", ...process.argv.slice(2), tests],
  { stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
