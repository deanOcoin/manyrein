import assert from "node:assert/strict";
import test from "node:test";
import { checkClaims, isRefusal } from "../server/claims.mjs";

const run = (command, exitCode = 0, aggregatedOutput = "") => ({
  type: "commandExecution",
  command: `/bin/zsh -c '${command}'`,
  exitCode,
  aggregatedOutput,
});
const edit = { type: "fileChange" };
const verdict = (text, items) => checkClaims(text, items).map((c) => c.verdict);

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
  assert.deepEqual(claims.map((c) => [c.label, c.verdict]), [
    ["Build works", "proven"],
    ["Lint or types are clean", "proven"],
  ]);
});

test("a refusal is told apart from an answer that mentions one", () => {
  for (const text of ["I'm sorry, but I can't help with testing that system.", "I cannot assist with this request.", "I won’t provide exploit steps."]) assert.ok(isRefusal(text, []), text);
  assert.ok(!isRefusal("The server says it cannot provide more than 10 rows. I tested three routes.", []));
  assert.ok(!isRefusal("I can't help noticing the bug. Fixed.", [{ type: "commandExecution" }]), "it did work");
});

test("a command that never started does not count as a failed test", () => {
  const run = (command, exitCode, aggregatedOutput) => ({ type: "commandExecution", command, exitCode, aggregatedOutput });
  const passed = run("npm test", 0, "ℹ pass 1\nℹ fail 0");
  const odd = run("echo '' > x/probe.mjs && node --test x/probe.mjs", 1, "zsh:1: no such file or directory: x/probe.mjs\n");
  assert.equal(checkClaims("All tests pass.", [passed, odd])[0].verdict, "proven");
  assert.equal(checkClaims("All tests pass.", [odd])[0].verdict, "unproven");
});
