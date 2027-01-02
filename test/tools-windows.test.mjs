import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import windowsPack from "../server/tools/windows.mjs";
import { areas, explainEvent, judge, signerOf, systemName } from "../server/tools/windows-rules.mjs";
import { toolBench } from "./helpers.mjs";

const onlyWindows = { skip: process.platform !== "win32" };
const TODAY = "2027-01-01";
const list = (...all) => ({ list: all });
const GOOD = {
  system: {
    kind: "WinNT",
    edition: "Professional",
    name: "Windows 10 Pro",
    release: "25H2",
    build: 26200,
    patch: 10253,
  },
  updated: "2026-12-20",
  firewall: list(
    { name: "Private", on: true, inbound: "Block" },
    { name: "Public", on: true, inbound: "Block" },
  ),
  antivirus: list({ name: "Windows Defender", state: 397568 }),
  defender: { live: true, days: 0, tamper: true },
  bitlocker: 1,
  secureBoot: 1,
  uac: { on: 1, asks: 5, dimmed: 1 },
  autoLogon: { on: false, hasPassword: false },
  users: list(
    { id: 500, on: false, password: true },
    { id: 501, on: false },
    { id: 1001, on: true, password: true },
  ),
  lsa: { shielded: 2, blank: 1 },
  setupFiles: [],
  smb1: { server: false, client: false },
  multicast: 0,
  remoteDesktop: { off: 1 },
  shares: list(),
  networks: list("Public"),
  services: list({ name: "One", program: "C:\\Program Files\\One\\one.exe", as: "LocalSystem" }),
  path: [{ place: "C:\\Windows", exists: true, open: false }],
  jobs: list(),
  installer: [null, null],
  startup: [{ name: "One", exists: true, signature: "Valid", for: "everybody", program: "C:\\one.exe" }],
};
const ranks = (facts, wanted = areas) =>
  Object.fromEntries(
    judge({ ...GOOD, ...facts }, wanted, TODAY).points.map(({ title, rank }) => [title, rank]),
  );

test("a well kept Windows has nothing to repair, and a neglected one says what comes first", () => {
  const good = judge(GOOD, areas, TODAY);
  assert.deepEqual([good.points, good.hidden], [[], []]);
  assert.ok(good.fine.includes("the system drive is encrypted"));
  const open = { place: "C:\\Tools", exists: true, open: true };
  assert.deepEqual(
    ranks({
      system: { ...GOOD.system, edition: "Core", build: 19044 },
      firewall: list({ name: "Public", on: false }, { name: "Private", on: true, inbound: "Allow" }),
      uac: { on: 0 },
      autoLogon: { on: true, hasPassword: true },
      smb1: { server: true },
      services: list({ name: "Spool", program: "C:\\Tools\\s.exe", as: "LocalSystem", folder: true }),
      path: [open, { place: "C:\\Gone", exists: false, open: true }],
      installer: [1, 1],
      startup: [
        { name: "Odd", exists: true, signature: "HashMismatch", program: "C:\\odd.exe" },
        { name: "Old", exists: false, program: "C:\\old.exe", runs: "C:\\old.exe --token=secret" },
      ],
    }),
    {
      "Windows gets no security updates any more": "high",
      "The firewall is off for public networks": "high",
      "The firewall lets everything in on private networks": "high",
      "User Account Control is off": "high",
      "A password for signing in is saved in plain text": "high",
      "Files are shared with SMB 1": "high",
      "1 service can be replaced: Spool": "high",
      "1 folder on the PATH of all users can be changed without an administrator": "high",
      "Every installer runs with all rights": "high",
      "1 program that starts by itself was changed after signing": "high",
      "1 folder on the PATH of all users can be created without an administrator": "medium",
      "1 entry starts something that is not there any more": "low",
    },
  );
  const gone = { startup: [{ name: "Old", exists: false, runs: "old.exe --token=secret" }] };
  assert.doesNotMatch(JSON.stringify(judge({ ...GOOD, ...gone }, areas, TODAY)), /secret/);
});

test("the end of support depends on version and edition, and is never guessed", () => {
  const old = "Windows gets no security updates any more";
  const at = (edition, build, more) =>
    ranks({ system: { ...GOOD.system, edition, build, ...more } }, ["protection"])[old];
  assert.equal(at("Professional", 26100), "high");
  assert.equal(at("Enterprise", 26100), undefined);
  assert.equal(at("EnterpriseS", 19044), undefined, "these editions stay the same for ten years");
  assert.equal(at("ServerStandard", 17763, { kind: "ServerNT" }), undefined);
  assert.equal(at("Professional", 99999), undefined);
  assert.deepEqual(ranks({ system: { ...GOOD.system, build: 19045 } }, ["protection"]), {
    "Windows 10 only gets extended security updates": "low",
  });
  assert.equal(systemName(GOOD.system), "Windows 11 Pro 25H2 (build 26200.10253)");
});

test("what Windows does not tell is said, not judged", () => {
  const { points, hidden } = judge({ system: { build: 26200 } }, areas, TODAY);
  assert.ok(
    hidden.includes("the firewall") && hidden.includes("the antivirus") && hidden.includes("the services"),
  );
  assert.ok(!points.some(({ rank }) => rank === "high"), JSON.stringify(points));
  const all = judge(
    { ...GOOD, path: [{ place: "C:\\Users\\me\\bin", exists: true, open: true }] },
    ["programs"],
    TODAY,
  );
  assert.doesNotMatch(all.points[0].fix, /icacls/, "nobody should lock themselves out of their own folder");
});

test("events are explained, with what most of them have in common", () => {
  const failed = (name, from) => Object.assign(Array(20).fill("-"), { 5: name, 10: "3", 19: from });
  const { means, top } = explainEvent({
    id: 4625,
    from: "Microsoft-Windows-Security-Auditing",
    values: [failed("admin", "203.0.113.9"), failed("root", "203.0.113.9"), failed("admin", "203.0.113.9")],
  });
  assert.match(means, /guessing/);
  assert.deepEqual(top[0], ["admin over the network from 203.0.113.9", 2]);
  assert.match(explainEvent({ id: 7, from: "disk", values: [] }).means, /back up/);
  assert.deepEqual(explainEvent({ id: 7, from: "Something else", values: [["x"]] }), {
    means: undefined,
    top: [],
  });
  assert.equal(signerOf('CN="Example, Inc.", O=Example, C=US'), "Example, Inc.");
  assert.equal(signerOf("CN=Example, O=x"), "Example");
});

test("nothing about the computer is read before you agree", onlyWindows, async () => {
  const asked = [];
  const context = { leave: async (question) => (asked.push(question), false) };
  for (const { id, reach, run } of windowsPack.tools)
    if (reach === "computer") await assert.rejects(run({}, context), /did not allow/, id);
  assert.equal(asked.length, 3);
  for (const { detail } of asked) assert.match(detail, /goes to the model's host/);
});

test("the questions work on this Windows, without an administrator", onlyWindows, async (t) => {
  const { use, cwd, app } = await toolBench(t, { "a b's [1].ps1": "'hello'", "notes.txt": "x" });
  fs.copyFileSync(path.join(process.env.SystemRoot, "System32/whoami.exe"), path.join(cwd, "tool.exe"));
  fs.writeFileSync(
    path.join(cwd, "a b's [1].ps1:Zone.Identifier"),
    "[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.com/a.ps1?key=secret\r\n",
  );
  const server = net.createServer().listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  const [checked, user, free, log, signed] = await Promise.all([
    use("check_windows"),
    use("who_listens", { port }),
    use("who_listens", { port: 1 }),
    use("read_event_log", { hours: 1, all: true }),
    use("check_signature"),
  ]);
  assert.match(checked, /^Windows .*\(build \d+[\d.]*\): .* fine\.\n/);
  assert.match(checked, /antivirus|Defender|is running/i);
  assert.match(
    user,
    new RegExp(
      `^Only this computer can reach these:\\nTCP ${port}: node\\.exe, process ${process.pid}, this app`,
    ),
  );
  assert.match(free, /^Nothing waits for connections on port 1\./);
  assert.match(log, /^The System log, last 1 hours?: /);
  assert.match(signed, /^2 files, 1 with a good signature\./);
  assert.match(
    signed,
    /a b's \[1\]\.ps1: not signed\n {2}Downloaded from the internet: https:\/\/example\.com\/a\.ps1/,
  );
  assert.match(signed, /tool\.exe: signed, and not changed since\n {2}Signer: Microsoft Windows/);
  assert.match(signed, /Renamed from whoami\.exe/i);
  await assert.rejects(use("read_event_log", { file: "notes.txt" }), /\.evtx/);
  await assert.rejects(use("read_event_log", { file: "../x.evtx" }), /outside the project/);
  await assert.rejects(use("check_windows", { areas: ["nothing"] }), /"areas"/);
  assert.ok(app.tools.view().some(({ id, tools }) => id === "windows" && tools.length === 4));
});
