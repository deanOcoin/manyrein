import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkClaims } from "../server/claims.mjs";
import { LanguageServers } from "../server/lsp.mjs";
import { condense, detectChecks, detectTests } from "../server/tools/work-output.mjs";
import { applyEdits, shortDiff } from "../server/tools/work.mjs";
import { Folder } from "../server/reach.mjs";
import { toolBench } from "./helpers.mjs";

const CODE =
  "function add(a, b) {\n  return a - b;\n}\n\nfunction twice(a) {\n  return add(a, a);\n}\n\nmodule.exports = { add, twice };\n";

test("several files and parts of files come back in one answer, with line numbers", async (t) => {
  const { use } = await toolBench(t, {
    "src/a.js": CODE,
    "long.txt": Array.from({ length: 900 }, (_, i) => `line ${i + 1}`).join("\n"),
    "bin.dat": Buffer.from([1, 0, 2, 3]),
  });
  const text = await use("read_files", {
    files: ["src/a.js:1-3", "long.txt", "bin.dat", "nope.js", "src/a.js:500"],
  });
  assert.match(text, /^src\/a\.js \(9 lines\)\n1: function add\(a, b\) \{\n2: {3}return a - b;\n3: \}/);
  assert.match(text, /400: line 400\n\(Go on with "long\.txt:401-800"\)/);
  assert.match(text, /bin\.dat: not a text file/);
  assert.match(text, /nope\.js: There is no file "nope\.js"/);
  assert.match(text, /src\/a\.js: it has only 9 lines/);
  assert.ok(
    (await use("read_files", { files: "src/a.js" })).includes("9: module.exports"),
    "a single name works, too",
  );
});

test("a search is grouped by file and never leaves the folder", async (t) => {
  const { use } = await toolBench(t, {
    "src/a.js": CODE,
    "src/b.js": "add(1, 2); // [odd (signs\n",
    "node_modules/x/add.js": "add()",
    ".gitignore": "node_modules\n",
    ".git/config": "add",
  });
  const text = await use("search_files", { pattern: "\\badd\\(", glob: "*.js" });
  assert.match(text, /^3 matches in 2 files/);
  assert.match(text, /src\/a\.js\n {2}1: function add\(a, b\) \{\n {2}6: {3}return add\(a, a\);/);
  assert.ok(!text.includes("node_modules"));
  assert.match(await use("search_files", { pattern: "[odd (signs", exact: true }), /1 match in 1 file/);
  await assert.rejects(use("search_files", { pattern: "[odd (signs" }), /regex|unclosed/i);
  await assert.rejects(use("search_files", { pattern: "x", path: "../.." }), /outside the project folder/);
  assert.match(await use("search_files", { pattern: "--pre=sh" }), /Nothing matches/);
  assert.match(await use("find_files", { name: "*.js" }), /^2 files\n/);
  assert.match(await use("find_files", {}), /src\/ \(2\)/);
});

test("edits are exact, all or nothing, and a miss shows the closest place", async (t) => {
  const { use, cwd } = await toolBench(t, {
    "a.js": CODE,
    "win.txt": "one\r\ntwo\r\nthree\r\n",
    "latin.txt": Buffer.from([0x67, 0xfc, 0x6e, 0x0a]),
  });
  const read = (name) => fs.readFileSync(path.join(cwd, name), "utf8");
  fs.chmodSync(path.join(cwd, "a.js"), 0o755);
  const mode = fs.statSync(path.join(cwd, "a.js")).mode;
  const said = await use("edit_file", {
    file: "a.js",
    edits: [
      { old: "  return a - b;", new: "  return a + b;" },
      { old: "module.exports = { add, twice };", new: "module.exports = { add, twice, $1: 1 };" },
    ],
  });
  assert.match(said, /^Changed a\.js in 2 places\.[\s\S]*-2: {3}return a - b;\n\+2: {3}return a \+ b;/);
  assert.ok(read("a.js").includes("$1: 1"), "a dollar sign is only a dollar sign");
  assert.equal(fs.statSync(path.join(cwd, "a.js")).mode, mode);
  const before = read("a.js");
  await assert.rejects(
    use("edit_file", {
      file: "a.js",
      edits: [
        { old: "return a + b", new: "return b + a" },
        { old: "function twice(a)  {\n return add(a,a);", new: "x" },
      ],
    }),
    /Edit 2: These lines are not in a\.js exactly like this\. The closest place:\n5: function twice\(a\) \{\n6: {3}return add\(a, a\);[\s\S]*Nothing was changed/,
  );
  assert.equal(read("a.js"), before);
  await assert.rejects(
    use("edit_file", { file: "a.js", edits: [{ old: "(a", new: "(x" }] }),
    /appear 3 times, at lines 1, 5, 6/,
  );
  await use("edit_file", { file: "a.js", edits: [{ old: "add", new: "sum", all: true }] });
  assert.ok(!read("a.js").includes("add") && read("a.js").includes("sum(a, a)"));
  await use("edit_file", { file: "win.txt", edits: { old: "one\ntwo", new: "1\n2" } });
  assert.equal(read("win.txt"), "1\r\n2\r\nthree\r\n");
  await assert.rejects(use("edit_file", { file: "latin.txt", edits: [{ old: "g", new: "h" }] }), /not UTF-8/);
});

test("nothing is written outside the folder, through a link, into git or into a locked file", async (t) => {
  const { use, cwd, root, app } = await toolBench(t, { "a.txt": "a\n", ".git/config": "[core]\n" });
  fs.mkdirSync(path.join(root, "elsewhere"));
  fs.symlinkSync(path.join(root, "elsewhere"), path.join(cwd, "link"));
  fs.writeFileSync(path.join(root, "elsewhere/x.txt"), "x");
  fs.symlinkSync(path.join(root, "elsewhere/x.txt"), path.join(cwd, "x.txt"));
  for (const file of [
    "../y.txt",
    "/tmp/y.txt",
    "link/y.txt",
    "x.txt",
    ".git/config",
    ".GIT/hooks/pre-commit",
    ".codex/config.toml",
  ])
    await assert.rejects(
      use("write_file", { file, content: "y", replace: true }),
      /outside the project folder|protected|through a link/,
      file,
    );
  assert.deepEqual(fs.readdirSync(path.join(root, "elsewhere")), ["x.txt"]);
  assert.match(
    await use("write_file", { file: "new/deep/b.txt", content: "b\n" }),
    /Created new\/deep\/b\.txt/,
  );
  await assert.rejects(use("write_file", { file: "a.txt", content: "b" }), /exists already/);
  const task = { id: "t", cwd, access: "edit", lanes: [], locked: ["a.txt"] };
  const call = (more, id = "write_file") =>
    app.tools.call(
      { ...task, ...more.task },
      { key: "main", cwd, ...more.lane },
      id,
      { file: "a.txt", content: "b", replace: true },
      {},
    );
  await assert.rejects(call({}), /is locked/);
  await assert.rejects(call({ task: { locked: [], access: "look" } }), /may not change files/);
  await assert.rejects(call({ task: { locked: [] }, lane: { readOnly: true } }), /may not change files/);
  await call({ task: { locked: [] } });
  assert.equal(fs.readFileSync(path.join(cwd, "a.txt"), "utf8"), "b");
});

// Stands in for typescript-language-server. The second rename asks to change a
// protected file too. Neither change may be applied.
function exampleServer() {
  const answer = (body) => {
    const text = JSON.stringify({ jsonrpc: "2.0", ...body });
    process.stdout.write(`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
  };
  let buffer = Buffer.alloc(0);
  process.stdin.on("data", (bytes) => {
    buffer = Buffer.concat([buffer, bytes]);
    while (buffer.includes("\r\n\r\n")) {
      const start = buffer.indexOf("\r\n\r\n") + 4;
      const size = Number(
        buffer
          .subarray(0, start)
          .toString()
          .match(/Content-Length: (\d+)/)[1],
      );
      if (buffer.length < start + size) return;
      const { id, method, params } = JSON.parse(buffer.subarray(start, start + size));
      buffer = buffer.subarray(start + size);
      const uri = params.textDocument?.uri;
      if (method === "initialize") answer({ id, result: { capabilities: {} } });
      if (method === "textDocument/didOpen")
        answer({ method: "textDocument/publishDiagnostics", params: { uri, diagnostics: [] } });
      if (method === "textDocument/hover") answer({ id, result: { contents: "adds two numbers" } });
      if (method === "textDocument/rename") {
        const range = {
          start: params.position,
          end: { ...params.position, character: params.position.character + 3 },
        };
        const changes = { [uri]: [{ range, newText: params.newName }] };
        if (params.newName === "bad") changes[new URL(".git/config", uri).href] = changes[uri];
        answer({ id, result: { changes } });
      }
    }
  });
}

test(
  "on Windows a language server runs with Look and its changes are checked",
  { skip: process.platform !== "win32" },
  async (t) => {
    const file = "a file's name.js";
    const { app, use, cwd } = await toolBench(t, {
      [file]: CODE,
      ".git/config": "[core]\n",
      "node_modules/.bin/typescript-language-server": "#!/bin/sh\nexec node example.cjs\n",
      "example.cjs": `(${exampleServer})();`,
    });
    const run = app.tasks.exec;
    app.tasks.exec = (task, script, options) => {
      assert.equal(options.access, "look");
      assert.equal(options.cwd, cwd);
      return run(task, script, options);
    };
    app.languages = new LanguageServers(app);
    const describe = () => use("code_intel", { file, action: "describe", symbol: "add" });
    const rename = (new_name) => use("rename_symbol", { file, symbol: "add", new_name });
    assert.equal(await describe(), "adds two numbers");
    assert.match(await use("code_intel", { file, action: "problems" }), /No problems/);
    await rename("sum");
    const changed = CODE.replace("add", "sum");
    assert.equal(fs.readFileSync(path.join(cwd, file), "utf8"), changed);
    await assert.rejects(rename("bad"), /protected/);
    assert.equal(fs.readFileSync(path.join(cwd, file), "utf8"), changed);
    assert.equal(fs.readFileSync(path.join(cwd, ".git/config"), "utf8"), "[core]\n");
    app.tasks.exec = async () => ({ exitCode: 0, stdout: "{" });
    await assert.rejects(describe(), /cut short/);
  },
);

test("a small diff shows small edits, not one big block", () => {
  const before = Array.from({ length: 40 }, (_, i) => `line ${i}`);
  const after = before.with(3, "changed").toSpliced(20, 1).toSpliced(30, 0, "added");
  const diff = shortDiff(before.join("\n"), after.join("\n"));
  assert.deepEqual(
    diff.split("\n").filter((line) => /^[+-]/.test(line)),
    ["-4: line 3", "+4: changed", "-21: line 20", "+31: added"],
  );
  assert.ok(diff.split("\n").length < 22);
  assert.throws(() => applyEdits("a", "x", [{ old: "", new: "y" }]), /"old" is empty/);
});

test("long test output is boiled down to the failures", () => {
  const passing = Array.from({ length: 500 }, (_, i) => `✓ works ${i} (2 ms)`);
  const failing = [
    "✗ adds numbers",
    "  AssertionError: expected 3 to equal 4",
    "      at test/add.test.js:12:9",
    "",
  ];
  const text = condense(
    [
      ...passing.slice(0, 250),
      ...failing,
      ...passing.slice(250),
      "Tests: 1 failed, 500 passed",
      "\x1b[31mDone\x1b[0m",
    ].join("\n"),
    1,
  );
  assert.match(
    text,
    /✗ adds numbers\n {2}AssertionError: expected 3 to equal 4\n {6}at test\/add\.test\.js:12:9/,
  );
  assert.match(text, /1 failed, 500 passed\nDone$/);
  assert.ok(text.split("\n").length < 40, text);
});

test("the usual commands of a project are found", async (t) => {
  const { cwd } = await toolBench(t, {
    "js/package.json": '{"scripts":{"test":"vitest"}}',
    "js/pnpm-lock.yaml": "",
    "rust/Cargo.toml": "[package]",
    "py/pyproject.toml": "[tool.ruff]\nx=1\n",
    "py/a.py": "",
    "none/a.txt": "",
  });
  const at = (name) => new Folder(path.join(cwd, name));
  assert.deepEqual(
    ["js", "rust", "py", "none"].map((name) => detectTests(at(name))),
    [
      "pnpm test",
      "cargo test",
      process.platform === "win32" ? "python -m pytest -q" : "python3 -m pytest -q",
      undefined,
    ],
  );
  assert.deepEqual(
    detectChecks(at("py"), ["a.py"]).map(({ name }) => name),
    ["Ruff"],
  );
  assert.deepEqual(detectChecks(at("none"), []), []);
});

test("tests and checks run for real, and a claim about them is proven by it", async (t) => {
  const { use } = await toolBench(t, {
    "package.json": '{"scripts":{"test":"node test.js"}}',
    "test.js": 'console.log("1 passed"); process.exit(0)',
    "bad.js": "function (",
    "good.js": "let a = 1;",
    "bad.py": "def x(:\n",
  });
  const tests = await use("run_tests", {});
  assert.match(tests, /^npm test\n\(exit code 0\)\n[\s\S]*1 passed/);
  const checked = await use("check_code", { files: ["bad.js", "good.js", "bad.py"] });
  assert.match(checked, /Syntax of JavaScript: exit code 1[\s\S]*bad\.js:1[\s\S]*SyntaxError/);
  assert.match(checked, /Syntax of Python: exit code 1[\s\S]*bad\.py/);
  await assert.rejects(use("check_code", { files: ["$(touch x).js"] }), /There is no file/);

  const item = (tool, text) => ({
    type: "dynamicToolCall",
    tool,
    success: true,
    contentItems: [{ type: "inputText", text }],
  });
  const verdict = (items) => checkClaims("All tests pass.", items).map((claim) => claim.verdict);
  assert.deepEqual(verdict([item("edit_file", "Changed"), item("run_tests", tests)]), ["proven"]);
  assert.deepEqual(verdict([item("run_tests", tests), item("edit_file", "Changed")]), ["stale"]);
  assert.deepEqual(verdict([item("run_tests", tests.replace("exit code 0", "exit code 1"))]), [
    "contradicted",
  ]);
  assert.deepEqual(verdict([]), ["unproven"]);
});

test("one look at a repository, and at one commit", async (t) => {
  const { use, cwd, root } = await toolBench(t, { "a.txt": "one\n" });
  execFileSync("git", ["init", "-q"], { cwd: root }); // a repository above the project is off limits
  assert.match(await use("git_overview", {}), /not a git repository/);
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
      cwd,
      stdio: "pipe",
    });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "First");
  fs.writeFileSync(path.join(cwd, "a.txt"), "two\n");
  assert.match(await use("git_overview", {}), /## main\n M a\.txt[\s\S]*a\.txt \| 2 \+-[\s\S]*T: First/);
  assert.match(await use("git_overview", { file: "a.txt" }), /-one\n\+two/);
  assert.match(await use("git_overview", { commit: "HEAD" }), /First[\s\S]*\+one/);
  await assert.rejects(use("git_overview", { commit: "HEAD; touch x" }), /not the name of a commit/);
  await assert.rejects(use("show_changes", {}), /no checkpoint/);
});
