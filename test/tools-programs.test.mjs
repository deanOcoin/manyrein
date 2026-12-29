// The scanners behind one tool, and the small tools for encodings and ciphers.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { decodeBytes } from "../server/tools/charset.mjs";
import { toolBench } from "./helpers.mjs";

/** A fake Kali machine. `answer(command)` returns { code, output }, and the commands are recorded. */
const kali = (app, answer) => {
  const commands = [];
  app.linux = {
    assertReady: async () => {},
    add: async () => "",
    exec: async (_task, _lane, _id, command) => (
      commands.push(command),
      command.startsWith("command -v") ? { code: 0, output: "" } : { code: 0, output: "", ...answer(command) }
    ),
  };
  return commands;
};

test("a scanner runs on the project without an engagement", async (t) => {
  const { app, cwd } = await toolBench(t, {
    "src/a.py": "x = 1\n",
    "rules/a.yar": "rule a { condition: true }",
  });
  const commands = kali(app, () => ({ output: "a ./src/a.py" }));
  const before = process.env.PATH;
  process.env.PATH = "/nowhere"; // so that programs installed here are not found
  t.after(() => (process.env.PATH = before));
  const { text } = await app.tools.tryOut(
    "run_scanner",
    { scanner: "yara", target: "src", extra: "rules/a.yar" },
    { cwd },
  );
  assert.match(text, /^yara in Kali: 1 result\n- \[medium\] a \.\/src\/a\.py$/);
  assert.equal(commands.at(-1), "yara -r -w './rules/a.yar' './src'");
  await assert.rejects(
    app.tools.tryOut("run_scanner", { scanner: "yara", target: "../..", extra: "rules/a.yar" }, { cwd }),
    /outside/,
  );
});

test("a scan that was cut off or failed never reads like a clean one", async (t) => {
  const { app, cwd, engagementId } = await toolBench(t, {}, { scope: ["app.example.test"] });
  let answer = { code: 124 };
  const commands = kali(app, () => answer);
  const scan = async (args) => (await app.tools.tryOut("run_scanner", args, { cwd, engagementId })).text;
  assert.match(
    await scan({ scanner: "nuclei", target: "https://app.example.test/" }),
    /^Stopped after 300 seconds, so this is NOT complete[^]*nothing found until then/,
  );
  answer = { code: 0 };
  assert.match(
    await scan({ scanner: "nuclei", target: "https://app.example.test/", seconds: 900 }),
    /^nuclei in Kali: nothing found\.$/,
  );
  answer = { code: 2, output: "could not connect to the target" };
  await assert.rejects(
    scan({ scanner: "ffuf", target: "https://app.example.test/FUZZ" }),
    /ffuf failed \(exit code 2\): could not connect/,
  );
  answer = { code: 0, output: "TLSv1.2 enabled" };
  await scan({ scanner: "sslscan", target: "https://app.example.test:8443/" });
  assert.match(commands.at(-1), /'app\.example\.test:8443'$/);
  const asked = [];
  app.tasks.mayRun = async (_task, command) => (asked.push(command), { decision: "deny", reason: "No." });
  const task = { id: "t", cwd, access: "edit", engagementId, lanes: [], models: {} };
  await assert.rejects(
    app.tools.call(
      task,
      { key: "main", cwd, model: "m" },
      "run_scanner",
      { scanner: "nuclei", target: "https://app.example.test/" },
      { signal: AbortSignal.timeout(5000) },
    ),
    /did not do that/,
  );
  assert.match(asked[0], /^nuclei -u 'https:\/\/app\.example\.test\/' .*-rate-limit \d+ /);
});

test("texts keep their accents, emoji, euro signs and quotes", async (t) => {
  const { use } = await toolBench(t);
  const change = (text, ...steps) => use("transform_text", { text, steps });
  assert.equal(
    await change(
      "d\\u00e9cembre d\\u00e9but \\u{1F600} \\ud83d\\ude00 \\U0001F600 \\xc3\\xa9 \\xe9 \\101",
      "unescape",
    ),
    "décembre début 😀 😀 😀 é é A",
  );
  assert.equal(await change("é😀", "escape-unicode"), "\\u00e9\\ud83d\\ude00");
  assert.equal(decodeBytes(Buffer.from([0x80, 0x20, 0x96, 0x20, 0x92, 0xe4]), "windows-1252"), "€ – ’ä");
  assert.equal(decodeBytes(Buffer.from("€ ä")), "€ ä");
  await assert.rejects(change("a".repeat(2000), ...Array(6).fill("to-binary")), /takes at most/);
});

test("ciphers, keys and large files do not hold up the app", async (t) => {
  const { use, cwd } = await toolBench(t);
  const english = "It was a bright cold day in April, and the clocks were striking thirteen. ".repeat(270);
  const key = Buffer.from("s3cr3t!");
  let last;
  let longest;
  const tick = () => ((longest = Math.max(longest, performance.now() - last)), (last = performance.now()));
  const timer = setInterval(tick, 5);
  t.after(() => clearInterval(timer));
  /** Runs a tool and checks that it never blocks the event loop for a second. */
  const stall = async (id, args) => {
    [last, longest] = [performance.now(), 0];
    const text = await use(id, args);
    tick();
    assert.ok(longest < 1000, `${id} stood still for ${longest} ms`);
    return text;
  };
  assert.match(
    await stall("break_cipher", {
      text: Buffer.from(Buffer.from(english).map((byte, i) => byte ^ key[i % key.length])).toString("hex"),
      form: "hex",
    }),
    /^1\. XOR with "s3cr3t!" \(reads like language\)\nIt was a bright/,
  );
  let n = 0;
  const shifted = english
    .slice(0, 3000)
    .replace(/[a-z]/gi, (letter) =>
      String.fromCharCode(
        ((letter.charCodeAt(0) - (letter <= "Z" ? 65 : 97) + "lemon".charCodeAt(n++ % 5) - 97) % 26) +
          (letter <= "Z" ? 65 : 97),
      ),
    );
  assert.match(await stall("break_cipher", { text: shifted }), /^1\. Vigenère with the key "lemon"/);
  const { n: modulus } = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({
    format: "jwk",
  });
  assert.match(
    await stall("solve_rsa", { n: `0x${Buffer.from(modulus, "base64url").toString("hex")}`, e: "65537" }),
    /No quick weakness found/,
  );
  await assert.rejects(
    use("inspect_certificate", { pem: "-----BEGIN CERTIFICATE-----\n".repeat(37_000) }),
    /no PEM block/,
  );
  fs.writeFileSync(path.join(cwd, "big.bin"), Buffer.alloc(20_000_000, 7));
  assert.match(await stall("hash_data", { file: "big.bin", algorithm: "md5" }), /md5 of 20000000 bytes/);
});
