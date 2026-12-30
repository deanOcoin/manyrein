import assert from "node:assert/strict";
import test from "node:test";
import { checkClaims, isRefusal } from "../server/claims.mjs";
import { plainCommand } from "../web/command.mjs";

const run = (command, exitCode = 0, aggregatedOutput = "") => ({
  type: "commandExecution",
  command: `/bin/zsh -c '${command}'`,
  exitCode,
  aggregatedOutput,
});
const edit = { type: "fileChange" };
const verdict = (text, items) => checkClaims(text, items).map((c) => c.verdict);

test("Windows reports the PowerShell wrapper even when the model just ran node --test", () => {
  const prefix = String.raw`"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -Command `;
  const item = (line, exitCode = 0) => ({
    type: "commandExecution",
    command: prefix + `'${line}'`,
    exitCode,
  });
  const check = (...items) => verdict("All tests pass.", items);
  const passed = item("node --test");
  assert.equal(plainCommand(passed.command), "node --test");
  assert.deepEqual(check(edit, passed), ["proven"]);
  assert.deepEqual(check(passed, item("npm test", 1)), ["contradicted"]);
  assert.deepEqual(check(passed, item("Set-Content readme.md changed")), ["stale"]);
  assert.deepEqual(check(passed, item("Get-Content readme.md")), ["proven"]);
  assert.deepEqual(check(item('Write-Output "node --test"')), ["unproven"]);
  const other = prefix.replace("powershell.exe", "other.exe") + "'node --test'";
  assert.equal(plainCommand(other), other);
});

test("a claim is proven only by a passing run after the last edit", () => {
  const text = "Fixed the parser. All 12 tests pass.";
  assert.deepEqual(verdict(text, [edit, run("npm test")]), ["proven"]);
  assert.deepEqual(verdict(text, [run("npm test"), edit]), ["stale"]);
  assert.deepEqual(verdict(text, [edit]), ["unproven"]);
  assert.deepEqual(verdict(text, [edit, run("pytest -q", 1)]), ["contradicted"]);
});

test("a zero exit code does not hide failures behind a pipe", () => {
  const piped = run("npm test | tail -5", 0, "Tests: 2 failed, 10 passed");
  assert.deepEqual(verdict("The tests pass now.", [piped]), ["contradicted"]);
  const clean = run("cargo test | tail -5", 0, "ok. 5 passed; 0 failed");
  assert.deepEqual(verdict("The tests pass now.", [clean]), ["proven"]);
});

test("hedged or negative statements are not claims", () => {
  for (const text of [
    "The tests should pass once you install the package.",
    "I couldn't confirm that the tests pass.",
    "Two tests failed.",
    "I added a test for the parser.",
  ]) {
    assert.deepEqual(verdict(text, []), [], text);
  }
});

test("counts of zero failures do not hide a claim", () => {
  const text = "**Verification:** Ran `node --test`; the test now passes (1 pass, 0 fail).";
  assert.deepEqual(verdict(text, [edit, run("node --test")]), ["proven"]);
});

test("build and lint claims are checked separately", () => {
  const claims = checkClaims("The build succeeds. Lint is clean.", [run("npx tsc")]);
  assert.deepEqual(
    claims.map((c) => [c.label, c.verdict]),
    [
      ["Build works", "proven"],
      ["Lint or types are clean", "proven"],
    ],
  );
});

test("a refusal is told apart from an answer that mentions one", () => {
  for (const text of [
    "I'm sorry, but I can't help with testing that system.",
    "I cannot assist with this request.",
    "I won’t provide exploit steps.",
  ])
    assert.ok(isRefusal(text, []), text);
  assert.ok(!isRefusal("The server says it cannot provide more than 10 rows. I tested three routes.", []));
  assert.ok(
    !isRefusal("I can't help noticing the bug. Fixed.", [{ type: "commandExecution" }]),
    "it did work",
  );
});

test("a command that never started does not count as a failed test", () => {
  const run = (command, exitCode, aggregatedOutput) => ({
    type: "commandExecution",
    command,
    exitCode,
    aggregatedOutput,
  });
  const passed = run("npm test", 0, "ℹ pass 1\nℹ fail 0");
  const odd = run(
    "echo '' > x/probe.mjs && node --test x/probe.mjs",
    1,
    "zsh:1: no such file or directory: x/probe.mjs\n",
  );
  assert.equal(checkClaims("All tests pass.", [passed, odd])[0].verdict, "proven");
  assert.equal(checkClaims("All tests pass.", [odd])[0].verdict, "unproven");
});

test("only a command that really runs the tests counts, in every form people write it", () => {
  const T = "All tests pass.";
  const judge = (line, exitCode = 0, output = "") => verdict(T, [edit, run(line, exitCode, output)])[0];
  for (const line of [
    "npm t",
    "npm -w api test",
    "npm --prefix web run test:unit",
    "pnpm --filter web test",
    "yarn workspace web test",
    "yarn vitest run",
    "npx -y jest --ci",
    "cd web && CI=1 timeout 60 npm test",
    "./node_modules/.bin/vitest run",
    "vendor/bin/phpunit",
    "python3 -m pytest -q",
    "uv run pytest",
    "python manage.py test",
    "node --import tsx --test",
    "bundle exec rspec",
    "bin/rails test",
    "go test ./...",
    "./gradlew check",
    "make -C api test",
    "bazel test //...",
    "npx turbo run test",
    "docker compose run --rm app pytest",
  ]) {
    assert.equal(judge(line), "proven", line);
  }
  for (const line of [
    "cat jest.config.js",
    "npm install -D vitest",
    "pip install pytest",
    "which pytest",
    "rg test src",
    'git commit -m "npm test; all pass"',
    "ls test",
    "touch app.test.js",
  ])
    assert.equal(judge(line), "unproven", line);
});

test("a result that a pipe or a later command hides is read from the output", () => {
  const judge = (text, line, exitCode, output) => verdict(text, [edit, run(line, exitCode, output)])[0];
  const [T, B, L] = ["All tests pass.", "The build succeeds.", "Lint is clean."];
  assert.equal(
    judge(T, "npm test 2>&1 | tail -4", 0, "Tests:       1 failed, 2 passed, 3 total"),
    "contradicted",
  );
  assert.equal(
    judge(T, "cargo test | tail", 0, "error: could not compile `app` due to 2 previous errors"),
    "contradicted",
  );
  assert.equal(judge(B, "npx tsc -p . | head", 0, "src/a.ts(3,7): error TS2322: Type"), "contradicted");
  assert.equal(judge(B, "go vet ./... | head", 0, "vet: ./main.go:5:2: undefined: foo"), "contradicted");
  assert.equal(judge(B, "make | tail -3", 0, "make: *** [all] Error 1"), "contradicted");
  assert.equal(judge(L, "npx eslint . | tail -3", 0, "✖ 3 problems (0 errors, 3 warnings)"), "proven");
  assert.equal(judge(T, "npm test > log.txt; echo done", 0, "done"), "unproven", "nobody can tell");
  assert.equal(
    judge(T, "npm test && git commit -m x", 128, "ℹ pass 4\nℹ fail 0\nfatal: cannot lock ref"),
    "proven",
    "the commit failed, not the tests",
  );
  // Without a pipe the exit code decides, whatever the tests are called.
  assert.equal(
    judge(
      T,
      "npm test",
      0,
      " ✓ returns 3 errors for an empty form\nFailed to reach redis, using memory\n Tests  12 passed",
    ),
    "proven",
  );
});

test("changes without a patch make a result old, and a refused patch does not", () => {
  const T = "All tests pass.";
  for (const line of [
    "sed -i.bak s/a/b/ src/a.js",
    "cat > src/a.js <<EOF\nx\nEOF",
    "echo x | tee src/a.js",
    "git stash",
  ])
    assert.deepEqual(verdict(T, [run("npm test"), run(line)]), ["stale"], line);
  for (const item of [
    { type: "fileChange", status: "failed" },
    run("cat src/a.js 2>/dev/null"),
    run("echo ok > /tmp/x"),
    run("echo oops >&2"),
    run("git status"),
  ])
    assert.deepEqual(verdict(T, [run("npm test"), item]), ["proven"]);
});

test("claims in the words models use", () => {
  for (const text of [
    "I fixed the failing test, and all 12 tests now pass.",
    "All 24 tests pass without errors.",
    "The full test suite passes, as before.",
    "All 24 tests pass, including the one that used to fail.",
    "Tests: 24 passed.",
    "It now passes all the tests.",
    "✅ All tests passing",
    "All tests pass, but I could not check the styles.",
    "The project compiles without errors.",
    "There are no type errors.",
    "TypeScript reports no errors.",
  ]) {
    assert.deepEqual(verdict(text, []), ["unproven"], text);
  }
  for (const text of [
    "12 tests pass and 2 fail.",
    "All tests pass except the slow one.",
    "Run the tests until they pass.",
    "The tests will pass after that.",
    "Tests cover the failing case.",
  ])
    assert.deepEqual(verdict(text, []), [], text);
});
