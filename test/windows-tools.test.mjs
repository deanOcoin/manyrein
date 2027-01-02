import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { readKeys } from "../server/computer.mjs";
import { LanguageServers } from "../server/lsp.mjs";
import { Folder } from "../server/reach.mjs";
import { toolBench } from "./helpers.mjs";

test("when a tool cannot be used, looking it up explains why", async (t) => {
  const { use, app } = await toolBench(t);
  app.settings.tools = { hash_data: "off" };
  app.hosts.host = () => ({ name: "NanoGPT" });
  const answer = await use("find_tools", { need: "hash_data or make_picture or find_symbol" });
  assert.match(answer, /^Not available in this task[^\n]*\nhash_data: It is switched off here\.\n/);
  assert.match(answer, /make_picture: It needs a key for NanoGPT\./);
  assert.match(answer, /You can call these now:[\s\S]*find_symbol:/);
  assert.doesNotMatch(answer, /You can call these now:[\s\S]*hash_data:/);
});

test("the old name after a rename is a whole word in the same language", async (t) => {
  const { app, cwd } = await toolBench(t, {
    "main.c": "int add_tax(void) { return 1; }",
    "notes/old name.h": "// see add_tax\n",
    "price.c": "int add_tax_twice(void) { return 2; }",
    "main.py": "add_tax()",
  });
  const languages = new LanguageServers(app);
  const folder = new Folder(cwd);
  const found = await languages.mentions({ folder }, "main.c", "add_tax");
  assert.deepEqual(found.sort(), ["main.c", "notes/old name.h"]);
  const signal = AbortSignal.abort();
  await assert.rejects(languages.mentions({ folder, signal }, "main.c", "add_tax"), { name: "AbortError" });
});

test(
  "a rename in C reaches headers and files that nobody has opened",
  {
    skip:
      process.platform !== "win32" ||
      (spawnSync("clangd.exe", ["--version"], { windowsHide: true }).status !== 0 && "needs clangd"),
  },
  async (t) => {
    const { app, cwd, use } = await toolBench(t, {
      "price.h": "double add_tax(double price);\n",
      "price.c": '#include "price.h"\ndouble add_tax(double price) { return price * 1.2; }\n',
      "main.c": '#include "price.h"\n// add_tax is tested\nint main(void) { return (int)add_tax(1); }\n',
    });
    const run = app.tasks.exec;
    app.tasks.exec = (task, script, options) => {
      assert.equal(options.access, "look");
      return run(task, script, options);
    };
    app.languages = new LanguageServers(app);
    const read = (name) => fs.readFileSync(path.join(cwd, name), "utf8");
    const found = await use("code_intel", { action: "references", file: "price.c", symbol: "add_tax" });
    assert.match(found, /^3 places in 3 files/);
    const said = await use("rename_symbol", { file: "price.c", symbol: "add_tax", new_name: "with_tax" });
    assert.match(said, /in 3 files/);
    assert.match(said, /add_tax is still in main\.c\./, "in the comment");
    assert.match(read("price.h"), /with_tax/);
    assert.match(read("main.c"), /\)with_tax\(1\)/);
    assert.ok(!fs.existsSync(path.join(cwd, ".cache")), "nothing else is left in the project");
  },
);

test("a picture gets the ending of what it is", async (t) => {
  const { app, use, cwd } = await toolBench(t, { "old.jpg": "x" });
  app.hosts.key = () => "key-0123456789";
  let paid = 0;
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let picture = jpeg;
  t.mock.method(globalThis, "fetch", async () => {
    paid++;
    return Response.json({ data: [{ b64_json: picture.toString("base64") }] });
  });
  const make = (file) => use("make_picture", { description: "a leaf", file });
  assert.match(await make("leaf.png"), /^Saved as leaf\.jpg .*JPEG/);
  assert.deepEqual(fs.readFileSync(path.join(cwd, "leaf.jpg")), jpeg);
  assert.ok(!fs.existsSync(path.join(cwd, "leaf.png")));
  assert.match(await make("tree.jpg"), /^Saved as tree\.jpg \([^)]*\)\.$/);
  assert.equal(paid, 2);
  await assert.rejects(make("old.png"), /"old\.jpg" exists already/);
  assert.equal(paid, 2, "nothing is paid for a name that is taken");
  picture = png;
  assert.match(await make("flower.jpeg"), /^Saved as flower\.png .*PNG/);
  assert.deepEqual(fs.readFileSync(path.join(cwd, "flower.png")), png);
  await assert.rejects(make("flower.jpg"), /"flower\.png" exists already/);
  assert.equal(paid, 3);
});

test("keys can be named by the character they type", () => {
  const [shift, cmd] = [0x20000, 0x100000];
  assert.deepEqual(readKeys("*"), { code: readKeys("8").code, flags: shift });
  assert.deepEqual(readKeys("+"), { code: readKeys("=").code, flags: shift });
  assert.deepEqual(readKeys("?"), { code: readKeys("/").code, flags: shift });
  assert.deepEqual(readKeys("cmd++"), { code: readKeys("=").code, flags: cmd });
  assert.deepEqual(readKeys("cmd+shift+s"), { code: readKeys("s").code, flags: cmd | shift });
  assert.deepEqual(readKeys("ctrl++"), readKeys("ctrl+="));
  assert.deepEqual(readKeys("ctrl+?"), readKeys("ctrl+shift+/"));
  assert.throws(() => readKeys("hello"), /is not a key/);
  assert.throws(() => readKeys("constructor"), /is not a key/);
});
