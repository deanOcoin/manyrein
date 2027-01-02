// The Windows app has fewer packs. The real sandbox tests there share one setup.
import { spawnSync } from "node:child_process";

const tests =
  process.platform === "win32"
    ? "test/{claims,continuation,cvss,engine-start,flows,gateway,graphs,menu,orbit-*,page,provider-formats,reasoning,recipe-*,shared,snapshots,space,start,store,task-*,tools-code,tools-files,tools-work,tuning,untrusted-text,windows-*,words,workflow-library,workflows,workspace}.test.mjs"
    : "test/*.test.mjs";
const result = spawnSync(
  process.execPath,
  [
    "--test",
    process.env.MANYREIN_TEST_APP === "1" ? "--test-concurrency=1" : "--test-concurrency=3",
    "--test-timeout=120000",
    ...process.argv.slice(2),
    tests,
  ],
  { stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
