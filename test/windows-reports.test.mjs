import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SecretShield } from "../server/guards.mjs";
import { LocalReports } from "../server/local-reports.mjs";
import { Store } from "../server/store.mjs";

const project = "Notebook";
const title = "Remove addresses from the log";
const vector = "CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N";

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "manyrein-reports-"));
  t.after(() => {
    fs.rmSync(path.join(dir, "local-reports.json"), { force: true });
    fs.rmdirSync(dir);
  });
  const store = new Store(dir);
  const shield = new SecretShield("test salt");
  const reports = new LocalReports(store, (text) => shield.mask(text));
  return { reports, store, shield };
}

test("you can come back after a restart and mark a finding fixed", (t) => {
  const { reports, store } = setup(t);
  const first = reports.save({ project, title, vector, cwe: "532", score: 0, weakness: "guess" });
  assert.equal(first.status, "open");
  assert.equal(first.score, 9.3);
  assert.equal(first.severity, "critical");
  assert.equal(first.cwe, "CWE-532");
  assert.match(first.weakness, /Log File/i);
  const again = new LocalReports(new Store(store.dir));
  assert.deepEqual(again.list(), [first]);
  const { id } = first;
  const fixed = again.save({ id, status: "fixed", fix: "Log the number of entries.", vector: "", cwe: "" });
  assert.equal(fixed.title, title);
  assert.equal(fixed.score, undefined);
  assert.equal(fixed.severity, undefined);
  assert.equal(fixed.weakness, "");
  assert.deepEqual(reports.list(), [fixed]);
  assert.match(reports.export(project, "markdown"), /Fixed[\s\S]*Log the number/);
  assert.deepEqual(JSON.parse(reports.export(project, "sarif")).runs[0].results, []);
  again.remove(id);
  assert.deepEqual(reports.list(), []);
  assert.throws(() => reports.save(first), /no longer/);
  assert.throws(() => reports.remove(id), /no longer/);
  assert.throws(() => reports.export(project, "markdown"), /no findings/);
});

test("SARIF has only open findings for this project and keeps Windows file names relative", (t) => {
  const { reports } = setup(t);
  reports.save({ project: "Another", title: "Leave out the other project" });
  reports.save({ project, title: "Leave out the fixed one", status: "fixed" });
  reports.save({ project, title: "Keep {0} as written", cwe: "CWE-532" });
  reports.save({ project, title, cwe: "532", vector, file: "src\\tâches #1.js", line: "12" });
  const text = reports.export(project, "sarif");
  assert.doesNotMatch(text, /Leave out/);
  const data = JSON.parse(text);
  assert.equal(data.version, "2.1.0");
  const [{ tool, results }] = data.runs;
  assert.equal(results.length, 2);
  assert.equal(tool.driver.rules.length, 1);
  assert.equal(tool.driver.rules[0].properties["security-severity"], "9.3");
  assert.equal(results[0].ruleId, "CWE-532");
  assert.equal(results[0].level, "error");
  assert.deepEqual(results[0].locations[0].physicalLocation, {
    artifactLocation: { uri: "src/t%C3%A2ches%20%231.js" },
    region: { startLine: 12 },
  });
  assert.equal(results[1].locations, undefined);
  assert.equal(results[1].message.text, "Keep {{0}} as written");
  assert.doesNotMatch(reports.export(project, "markdown"), /other project/);
});

test("the notes stay plain text and recognized keys never reach the file or the exports", (t) => {
  const { reports, store, shield } = setup(t);
  const key = "private-example-key";
  shield.protect("key", key);
  const image = "![image](https://example.org/example.png)";
  const detail = `<img>\r\n\r\n${image}\r\n${key}`;
  reports.save({ project, title: image, detail, fix: key, file: key });
  const md = reports.export(project, "markdown");
  for (const text of [
    fs.readFileSync(store.path("local-reports.json"), "utf8"),
    md,
    reports.export(project, "sarif"),
  ]) {
    assert.ok(!text.includes(key));
    assert.match(text, /masked-key/);
  }
  assert.ok(!md.includes("## " + image));
  assert.ok(md.includes("    <img>\n    \n    " + image));
});

test("bad input leaves the saved copy alone", (t) => {
  const { reports } = setup(t);
  const first = reports.save({ project, title });
  for (const change of [
    { title: " " },
    { project: "" },
    { title: "one\ntwo" },
    { status: "verified" },
    { detail: "x".repeat(12001) },
    { line: "2" },
    { file: "a.js", line: 0 },
    { file: "a.js", line: "1.2" },
    { file: "a.js", line: [1] },
    { cwe: "unknown" },
    { cwe: "999999" },
    { vector: "CVSS:4.0/AV:N" },
    { vector: vector + "/AV:L" },
  ])
    assert.throws(() => reports.save({ id: first.id, ...change }));
  for (const file of [
    "../a",
    "src\\..\\a",
    "D:\\a",
    "C:a",
    "/x",
    "//host/x",
    "a:stream",
    "nul.txt",
    "a/.. /b",
  ])
    assert.throws(() => reports.save({ id: first.id, file }), /relative/);
  assert.throws(() => reports.export(project, "html"), /Markdown/);
  assert.deepEqual(reports.list(), [first]);
});
