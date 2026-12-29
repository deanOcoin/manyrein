import assert from "node:assert/strict";
import test from "node:test";
import { plainCommand, visible } from "../web/command.mjs";

globalThis.document ??= { title: "", addEventListener() {} };
globalThis.addEventListener ??= () => {};
globalThis.location ??= { hash: "" };
globalThis.localStorage ??= { getItem() {}, setItem() {} };
const { markdown } = await import("../web/markdown.mjs");

test("hostile nesting in a message cannot take the page down", () => {
  for (const text of [
    ">".repeat(20_000),
    Array.from({ length: 300 }, (_, i) => `${" ".repeat(i * 2)}- a`).join("\n"),
  ]) {
    assert.ok(markdown(text).length);
  }
});

test("characters that reorder or hide a command are spelled out", () => {
  assert.equal(visible("ls -la\n\tcafé 日本 🙂"), "ls -la\n\tcafé 日本 🙂");
  assert.equal(visible(plainCommand("/bin/zsh -lc 'ls # \u202etxt\u200b'")), "ls # ⟨U+202E⟩txt⟨U+200B⟩");
});

test("the engine's shell quoting is undone exactly", () => {
  // Recorded from the engine: each pair is what it reports and what the model wrote.
  for (const [reported, written] of [
    ["/bin/zsh -c ls", "ls"],
    [String.raw`/bin/zsh -c "echo it's"`, "echo it's"],
    [
      String.raw`/bin/zsh -c "echo \"it's\" '"'$HOME'"' "'` + '`id` \'"\\\\x"',
      "echo \"it's\" '$HOME' `id` \\x",
    ],
  ])
    assert.equal(plainCommand(reported), written);
});
