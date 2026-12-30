import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { deflateSync } from "node:zlib";
import packs from "../server/tools/portable.mjs";
import { toolBench } from "./helpers.mjs";

test("every local tool in the specialist packs works with its own sample", async (t) => {
  const { app } = await toolBench(t, {}, { packs });
  const cwd = path.join(import.meta.dirname, "../server/samples");
  for (const { tools } of packs) {
    for (const { id, reach } of tools) {
      assert.ok(["none", "folder"].includes(reach), id);
      assert.equal(app.tools.usesPractice(id), false, id);
      const { ok, why } = await app.tools.check(id, { cwd });
      assert.ok(ok, `${id}: ${why}`);
    }
  }
});

test("a design review needs no folder, model, key or connection", async (t) => {
  const { app } = await toolBench(t, {}, { packs });
  const id = "plan_threats";
  const pack = app.tools.view().find((pack) => pack.id === "guides");
  const tool = pack.tools.find((tool) => tool.id === id);
  assert.equal(tool.engagement, false);
  assert.equal(tool.reach, "none");
  assert.deepEqual(tool.required, ["system"]);
  assert.equal(app.tools.modeOf(app.tools.get(id), { access: "look" }), "needed");
  assert.equal(app.tools.modeOf(app.tools.get(id), { packs: { guides: "off" } }), "off");
  const { text } = await app.tools.tryOut(id, { system: "  An Electron\r\n  app for notes  " }, {});
  assert.match(text, /^Threat model for: An Electron app for notes\n/);
  assert.match(text, /Understood as: desktop program\./);
  assert.match(text, /Are updates signed and checked\?/);
  assert.doesNotMatch(text, /refund or invoice/);
  await assert.rejects(app.tools.tryOut(id, {}, {}), /system/);
});

test("the questions follow the parts of the design, even when it has no name for one of them", async (t) => {
  const { use } = await toolBench(t, {}, { packs });
  const unknown = await use("plan_threats", { system: "A notebook" });
  assert.match(unknown, /general questions/);
  const known = await use("plan_threats", {
    system: "Web, API, Android, desktop, cloud, AI, sensors, payments and several customers",
  });
  assert.match(
    known,
    /web application, API, mobile app, desktop program, cloud environment, AI application, device or IoT, payments, several customers in one system/,
  );
  for (const text of [known, unknown])
    for (const topic of [
      "Spoofing",
      "Tampering",
      "Repudiation",
      "Information disclosure",
      "Denial of service",
      "Elevation of privilege",
    ])
      assert.equal(text.split("\n").filter((line) => line.startsWith(topic + ":")).length, 1);
});

test("a weakness can be looked up by number and by its usual name", async (t) => {
  const { use } = await toolBench(t, {}, { packs });
  const byName = await use("explain_weakness", { weakness: "SQL injection" });
  const byNumber = await use("explain_weakness", { weakness: "CWE-89" });
  assert.equal(byName, byNumber);
  assert.match(byNumber, /Typical fix: Use prepared statements/);
  await assert.rejects(use("explain_weakness", { weakness: "xxxxxxx" }), /Nothing here/);
});

test("a bill of materials names the project without giving away the path", async (t) => {
  const lock = {
    lockfileVersion: 3,
    packages: { "": { dependencies: { abc: "1.0.0" } }, "node_modules/abc": { version: "1.0.0" } },
  };
  const { use, cwd } = await toolBench(t, { "package-lock.json": JSON.stringify(lock) }, { packs });
  const bom = JSON.parse(await use("make_sbom"));
  assert.equal(bom.metadata.component.name, path.basename(cwd));
  assert.equal(bom.components[0].purl, "pkg:npm/abc@1.0.0");
  assert.deepEqual(bom.dependencies[0].dependsOn, [bom.components[0].purl]);
});

test("conversions and checksums keep the original bytes of a Windows text file", async (t) => {
  const file = "données/one file.txt";
  const text = "déjà vu\r\n";
  const { use } = await toolBench(t, { [file]: text }, { packs });
  const hash = createHash("sha256").update(text).digest("hex");
  assert.ok((await use("hash_data", { file })).includes(hash));
  await assert.rejects(use("hash_data", { file: "../outside" }), /outside the project/);
  const steps = ["utf16-encode", "gzip", "to-base64", "from-base64", "gunzip", "utf16-decode"];
  assert.equal(await use("transform_text", { text, steps }), text);
});

test("reading a token or a cookie makes no claim about the signature", async (t) => {
  const { app, use } = await toolBench(t, {}, { packs });
  const { input, sample } = app.tools.get("inspect_token");
  assert.deepEqual(Object.keys(input), ["token"]);
  const jwt = await use("inspect_token", { token: `Bearer ${sample.token}` });
  assert.match(jwt, /"sub": "example"/);
  assert.match(jwt, /signature has not been checked/);
  const data = deflateSync('{"name":"Ada"}').toString("base64url");
  const cookie = await use("inspect_token", { token: `.${data}.ZgAAAA.abcdefghijklmnopqrstuvw` });
  assert.match(cookie, /"name":"Ada"/);
  assert.match(cookie, /signature has not been checked/);
  await assert.rejects(use("inspect_token", { token: "?" }), /neither/);
});
