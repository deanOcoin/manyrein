import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { WORDS } from "../web/words.mjs";

const web = path.join(import.meta.dirname, "../web");
const code = fs
  .readdirSync(web)
  .filter((name) => name.endsWith(".mjs") && name !== "words.mjs")
  .map((name) => fs.readFileSync(path.join(web, name), "utf8"))
  .join("\n");

test("every explanation a control asks for exists", () => {
  const asked = [...code.matchAll(/\b(?:quietT|t)ip\(\s*"(\w+)"|tipKey="(\w+)"/g)].map(
    (match) => match[1] ?? match[2],
  );
  assert.ok(asked.length > 80);
  assert.deepEqual(
    asked.filter((key) => !WORDS[key]),
    [],
  );
});

test("every explanation is used, short and plain", () => {
  const isBuilt = (key) => key.startsWith("flow_"); // put together from the name of a field
  const unused = Object.keys(WORDS).filter((key) => !code.includes(`"${key}"`) && !isBuilt(key));
  assert.deepEqual(unused, []);
  for (const [key, [title, text]] of Object.entries(WORDS)) {
    assert.ok(title.length <= 32 && text.length <= 330, `${key} is too long: ${text.length}`);
    assert.match(text, /[.!]$/, `${key} should end a sentence`);
  }
});

test("every button, field and menu has an explanation or a visible label", () => {
  const bare = [
    ...code.matchAll(/<(button|select)\b((?:[^<>]|=>|<\$\{)*?)>\s*(?=<\$\{Icon\}[^>]*\/>\s*<\/button>)/g),
  ].filter(([, , attributes]) => !/tip\(|customTip\(|aria-label/.test(attributes));
  assert.deepEqual(
    bare.map(([all]) => all.slice(0, 120)),
    [],
  );
});
