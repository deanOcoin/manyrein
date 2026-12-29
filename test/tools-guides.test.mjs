// The guides, checklists and threat questions: complete, readable, and with correct CWE
// numbers.
import assert from "node:assert/strict";
import test from "node:test";
import { readWeakness } from "../server/cwe.mjs";
import CHECKLISTS from "../server/tools/guides-checklists.mjs";
import guides, { GUIDES, checklistOf, findGuide } from "../server/tools/guides.mjs";
import { toolBench } from "./helpers.mjs";

const bench = (t) => toolBench(t, {}, { packs: [guides] });
const wordsIn = (text) => text.trim().split(/\s+/).length;
const items = (area) => CHECKLISTS[area].groups.flatMap(([, list]) => list);

test("every guide is complete, short and says where it comes from", () => {
  assert.ok(GUIDES.length >= 40, `${GUIDES.length} guides`);
  assert.equal(new Set(GUIDES.map(({ id }) => id)).size, GUIDES.length);
  for (const { id, name, about, also, cwe, refs, tools, text } of GUIDES) {
    assert.match(id, /^[a-z][a-z-]{2,30}$/);
    assert.ok(name.length < 70 && about.length < 100 && /[.]$/.test(about), id);
    assert.ok(also.split(",").length >= 3, `${id}: other names`);
    assert.ok(wordsIn(text) >= 180 && wordsIn(text) <= 420, `${id} has ${wordsIn(text)} words`);
    assert.match(text, /^What it is: /, id);
    assert.match(text, /\nReal or false alarm: /, id);
    if (id !== "report-writing")
      for (const part of ["Worse together with: ", "How to fix: "])
        assert.ok(text.includes(`\n${part}`), `${id} lacks "${part}"`);
    if (!["report-writing", "incidents"].includes(id))
      for (const part of [/\nHow to test:/, /\nWhere it hides: |\nHow to recognize it:/])
        assert.match(text, part, id);
    assert.ok(cwe.length || id === "report-writing", id);
    for (const number of cwe) assert.ok(readWeakness(String(number)).weakness, `CWE-${number}`); // throws if the number does not exist
    for (const ref of refs)
      assert.match(
        ref,
        /^(?:API\d{1,2}:2023|LLM\d\d:2025|OWASP (?:M\d{1,2}:2024|SC\d\d:2025|CICD-SEC-\d{1,2}|Kubernetes K\d\d|Web Security Testing Guide)) ?/,
        id,
      );
    assert.ok(
      tools.every((tool) => /^[a-z][a-z0-9_]{2,40}$/.test(tool)),
      id,
    );
  }
});

test("the texts are plain, and their examples point at nobody", () => {
  const texts = [
    ...GUIDES.map(({ id, text }) => [id, text]),
    ...Object.entries(CHECKLISTS).map(([area]) => [area, items(area).flat().join("\n")]),
  ];
  for (const [id, text] of texts) {
    assert.doesNotMatch(text, /[\u2014\u{1f300}-\u{1faff}]/u, `${id}: long dash or picture`);
    assert.doesNotMatch(
      text,
      /\b(?:robust|leverage|seamless|cutting-edge|comprehensive|crucial|delve)\b/i,
      id,
    );
    for (const [, host] of text.matchAll(/https?:\/\/(?:[\w.-]*@)?([\w.[\]:-]+)/g))
      assert.match(
        host.replace(/:\d+$|:?HOST|[:.]$/g, ""),
        /(?:^|\.)example(?:\.com)?$|\.example$|^(?:127\.|2130706433|\[?:|\[|169\.254\.169\.254|localhost|$)|^apache\.org$/,
        `${id}: ${host}`,
      );
  }
});

test("the subjects that were asked for are there", () => {
  for (const topic of [
    "IDOR",
    "function-level authorization",
    "authentication",
    "sessions",
    "JWT",
    "OAuth",
    "OIDC",
    "SAML",
    "password reset",
    "MFA",
    "SQL injection",
    "NoSQL injection",
    "command injection",
    "template injection",
    "XSS",
    "DOM XSS",
    "CSP",
    "CSRF",
    "CORS",
    "SSRF",
    "XXE",
    "deserialization",
    "path traversal",
    "file upload",
    "open redirect",
    "request smuggling",
    "cache poisoning",
    "host header",
    "GraphQL",
    "mass assignment",
    "WebSocket",
    "race conditions",
    "business logic",
    "rate limits",
    "subdomain takeover",
    "secrets in code",
    "supply chain",
    "CI/CD",
    "Docker",
    "Kubernetes",
    "AWS",
    "Azure",
    "GCP",
    "Terraform",
    "Active Directory",
    "Android",
    "iOS",
    "Electron",
    "thick client",
    "prototype pollution",
    "prompt injection",
    "tool abuse",
    "data leak",
    "smart contracts",
    "binary protections",
    "cryptography",
    "logging",
    "triage",
    "report writing",
  ])
    assert.ok(findGuide(topic).guide, topic);
});

test("a guide is found by its other names and in spite of a typo", () => {
  for (const [topic, id] of [
    ["bola", "access-control"],
    ["sql injecton", "sql-injection"],
    ["how do I test an upload", "file-upload"],
    ["ssrf in a webhook", "ssrf"],
    ["s3 bucket", "aws"],
    ["buffer overflow", "memory-safety"],
    ["__proto__", "prototype-pollution"],
    ["Cross-Site Scripting (XSS)", "xss"],
  ])
    assert.equal(findGuide(topic).guide?.id, id, topic);
  const { guide, near } = findGuide("quantum entanglement");
  assert.ok(!guide && near.length === 5);
});

test("reading: the list, one guide with its sources, the closest ones", async (t) => {
  const { use, app } = await bench(t);
  const list = await use("read_guide");
  for (const { id } of GUIDES) assert.ok(list.includes(`- ${id}: `), id);
  assert.ok(list.length < 6000, `${list.length} characters`);
  const one = await use("read_guide", { topic: "idor" });
  assert.match(
    one,
    /References: CWE-639 Authorization Bypass Through User-Controlled Key; CWE-862 Missing Authorization; OWASP A01:2025 Broken Access Control; OWASP API1:2023 Broken Object Level Authorization$/,
  );
  assert.doesNotMatch(one, /Tools that help here/); // none of them is in this bench
  assert.match(
    await use("read_guide", { topic: "quantum entanglement" }),
    /There is no guide on "quantum entanglement"\. These come closest:\n- /,
  );
  app.tools.get("read_guide");
});

test("a guide names the tools that this app really has", async (t) => {
  const { use, app } = await toolBench(t);
  if (!app.tools.get("read_guide")) return t.skip("the pack is not switched on in this app yet");
  assert.match(await use("read_guide", { topic: "jwt" }), /Tools that help here: [^\n]*inspect_token/);
  const unknown = [...new Set(GUIDES.flatMap(({ tools }) => tools))].filter((id) => !app.tools.get(id));
  assert.deepEqual(unknown, [], "tools that no pack has");
});

test("the checklists are long enough, and no id is used twice", () => {
  assert.deepEqual(Object.keys(CHECKLISTS), [
    "web",
    "api",
    "llm",
    "mobile",
    "cloud",
    "code review",
    "network",
  ]);
  assert.ok(items("web").length >= 55 && items("web").length <= 70);
  assert.equal(CHECKLISTS.api.groups.length, 10);
  assert.equal(CHECKLISTS.llm.groups.length, 10);
  const all = Object.keys(CHECKLISTS).flatMap(items);
  assert.equal(new Set(all.map(([id]) => id)).size, all.length);
  for (const [id, what, how] of all)
    assert.ok(
      /^[a-z]+\d*-\d+$/.test(id) &&
        what.length >= 3 &&
        what.length < 60 &&
        how.length > 20 &&
        how.length <= 100 &&
        /[.?]$/.test(how),
      id,
    );
});

test("marks are kept for each engagement, and show what is open", async (t) => {
  const { app, cwd, engagementId, use } = await bench(t);
  const inside = async (id, args) => (await app.tools.tryOut(id, args, { cwd, engagementId })).text;
  assert.match(await inside("testing_checklist", { area: "api" }), /^API: 0 of 23 done/);
  assert.equal(
    await inside("set_checklist", {
      area: "api",
      item: "api1-1",
      result: "found",
      note: "Invoice 7 of A was readable as B.\nToken ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    }),
    "api1-1 Ids in every place: found. API: 1 of 23 done, 1 with a finding.",
  );
  await inside("set_checklist", { area: "api", item: "API2-1", result: "Not applicable" });
  await inside("set_checklist", {
    area: "api",
    item: "api2-2",
    result: "open",
    note: "needs a second token",
  });
  const list = await inside("testing_checklist", { area: "api" });
  assert.match(
    list,
    /^API: 2 of 23 done, 1 with a finding\n\nDone:\n- api1-1 Ids in every place: found \(Invoice 7 of A was readable as B\. Token \[\[masked-github-token-[0-9a-f]{8}\]\]\)\n- api2-1 [^\n]*: not applicable\n/,
  );
  assert.doesNotMatch(list, /ghp_/);
  assert.match(list, /- api2-2 Tokens: [^\n]*\(needs a second token\)/);
  assert.ok(!list.includes("- api1-1 Ids in every place: Repeat"));

  const kept = checklistOf(app.store, { engagementId });
  assert.deepEqual(Object.keys(kept.api), ["api1-1", "api2-1", "api2-2"]);
  assert.equal(kept.api["api1-1"].by, "you");
  assert.ok(Math.abs(kept.api["api1-1"].at - Date.now()) < 5000);
  assert.deepEqual(checklistOf(app.store, { cwd }), {}); // other work does not see them
  assert.match(await use("testing_checklist", { area: "api" }), /0 of 23 done/);
  assert.match(
    await inside("testing_checklist", {}),
    /- web: 0 of \d+ done\n- api: 2 of 23 done, 1 with a finding/,
  );

  for (const [id] of items("llm")) await inside("set_checklist", { area: "llm", item: id, result: "clean" });
  assert.match(
    await inside("testing_checklist", { area: "llm" }),
    /19 of 19 done[\s\S]*Everything on this list was looked at\.$/,
  );
});

test("a mark that makes no sense is sent back", async (t) => {
  const { use } = await bench(t);
  await assert.rejects(
    use("set_checklist", { area: "web", item: "nothing-9", result: "clean" }),
    /has no point "nothing-9"\. Its points: info-1/,
  );
  await assert.rejects(use("set_checklist", { area: "web", item: "info-1", result: "great" }), /result/);
  await assert.rejects(use("testing_checklist", { area: "cooking" }), /area|checklist/);
  assert.match(await use("testing_checklist", { area: "code review" }), /^Code review: 0 of 27/);
});

test("threat questions fit the system that was described", async (t) => {
  const { use } = await bench(t);
  const shop = await use("plan_threats", {
    system: "A web shop with a REST API, run on Kubernetes in AWS, where customers pay by card",
  });
  assert.match(
    shop,
    /Understood as: web application, API, cloud environment, payments, several customers in one system\./,
  );
  for (const title of [
    "Spoofing",
    "Tampering",
    "Repudiation",
    "Information disclosure",
    "Denial of service",
    "Elevation of privilege",
  ])
    assert.match(shop, new RegExp(`\\n\\n${title}: `));
  assert.match(shop, /Who calculates prices/);
  assert.doesNotMatch(shop, /firmware/);
  assert.ok(shop.length < 7000, `${shop.length} characters`);
  assert.match(
    await use("plan_threats", { system: "A camera with firmware and an AI assistant" }),
    /AI application, device or IoT[\s\S]*Which texts of strangers does the model read[\s\S]*Is the firmware signed/,
  );
  assert.match(
    await use("plan_threats", { system: "Something else entirely" }),
    /names no kind of system that this tool knows/,
  );
});

test("each tool passes the check that the app runs by itself", async (t) => {
  const { app, cwd } = await bench(t);
  for (const { id } of guides.tools)
    assert.deepEqual([id, await app.tools.check(id, { cwd })], [id, { ok: true, why: undefined }]);
  assert.equal(checklistOf(app.store, { cwd }).web["info-1"].result, "open"); // the check must not mark anything as done
});
