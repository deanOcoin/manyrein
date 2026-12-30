import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { install, program } from "../server/linux-qemu.mjs";

test("a damaged download leaves no Linux engine behind", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "engine test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(Buffer.alloc(600_064)));
  await assert.rejects(install(dir), /checksum/);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(program(dir), undefined);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("a broken connection retries only the failed download", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "engine test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(url);
    if (asked.length === 1) throw new Error("connection closed");
    return new Response(Buffer.alloc(600_064));
  });
  await assert.rejects(install(dir), /checksum/);
  assert.equal(asked.length, 2);
  assert.equal(asked[1], asked[0]);
  assert.equal(program(dir), undefined);
});
