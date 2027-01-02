import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pull, readName } from "../server/linux-image.mjs";
import { emptyDisk, options } from "../server/linux-machine.mjs";
import { Qemu } from "../server/linux-qemu.mjs";

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "engine test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

test("a damaged download leaves no Linux engine behind", async (t) => {
  const qemu = new Qemu(scratch(t));
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(Buffer.alloc(600_064)));
  await assert.rejects(qemu.install(), /checksum/);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(qemu.isInstalled, false);
  assert.deepEqual(fs.readdirSync(qemu.dir), []);
});

test("a broken connection retries only the failed download", async (t) => {
  const qemu = new Qemu(scratch(t));
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(url);
    if (asked.length === 1) throw new Error("connection closed");
    return new Response(Buffer.alloc(600_064));
  });
  await assert.rejects(qemu.install(), /checksum/);
  assert.equal(asked.length, 2);
  assert.equal(asked[1], asked[0]);
  assert.equal(qemu.isInstalled, false);
});

/** A registry with one image for two kinds of processors. */
function registry(t, layers, { change = (bytes) => bytes, cut } = {}) {
  const digest = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  const manifest = Buffer.from(
    JSON.stringify({
      layers: layers.map((bytes) => ({ mediaType: "x.tar+gzip", digest: digest(bytes), size: bytes.length })),
    }),
  );
  const index = Buffer.from(
    JSON.stringify({
      manifests: [
        { digest: digest(Buffer.from("arm")), platform: { os: "linux", architecture: "arm64" } },
        { digest: digest(manifest), platform: { os: "linux", architecture: "amd64" } },
      ],
    }),
  );
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url, { headers = {} } = {}) => {
    asked.push([new URL(url).pathname.split("/").at(-1), headers.range]);
    if (url.startsWith("https://auth.docker.io/")) return Response.json({ token: "t" });
    assert.equal(headers.authorization, "Bearer t");
    if (url.endsWith("/manifests/latest")) return new Response(index);
    if (url.includes("/manifests/")) return new Response(manifest);
    const whole = change(layers.find((bytes) => url.endsWith(digest(bytes))));
    const from = Number(headers.range?.match(/\d+/)[0] ?? 0);
    const part = cut && !from ? whole.subarray(0, cut) : whole.subarray(from);
    return new Response(part, { status: from ? 206 : 200 });
  });
  return asked;
}
const IMAGE = "docker.io/example/system:latest";

test("the parts of a system are joined block by block, and each is checked", async (t) => {
  const file = path.join(scratch(t), "parts");
  const layers = [Buffer.alloc(700, 1), Buffer.alloc(300, 2)];
  registry(t, layers);
  const shares = [];
  const parts = await pull(IMAGE, file, { tell: (share) => shares.push(share) });
  assert.deepEqual(parts, [
    { at: 0, size: 700, zip: "gzip" },
    { at: 1024, size: 300, zip: "gzip" },
  ]);
  const bytes = fs.readFileSync(file);
  assert.equal(bytes.length, 1536, "a disk has whole blocks");
  for (const [n, { at, size }] of parts.entries()) assert.deepEqual(bytes.subarray(at, at + size), layers[n]);
  assert.equal(shares.at(-1), 1);
});

test("a download that broke off goes on where it stopped", async (t) => {
  const file = path.join(scratch(t), "parts");
  const asked = registry(t, [Buffer.alloc(900, 7)], { cut: 400 });
  await pull(IMAGE, file);
  assert.deepEqual(asked.at(-1)[1], "bytes=400-");
  assert.deepEqual(fs.readFileSync(file).subarray(0, 900), Buffer.alloc(900, 7));
});

test("a changed part is refused, and so is a name that is no image", async (t) => {
  const file = path.join(scratch(t), "parts");
  registry(t, [Buffer.alloc(700, 1)], { change: () => Buffer.alloc(700, 9) });
  await assert.rejects(pull(IMAGE, file), /does not match its checksum/);
  for (const name of ["manyrein/kali", "docker.io/../x:latest?", "https://example.com/x:latest"])
    assert.throws(() => readName(name), /not the name of an image/, name);
});

test("a machine has no drive of yours, and only its own two ways out", () => {
  const args = options({ share: "q/share", boot: "b", disk: "machines/a,b.qcow2", port: 123, secret: "abc" });
  const drives = args.filter((arg) => arg.startsWith("file=") && arg.includes("if=none"));
  assert.deepEqual(
    drives.map((arg) => arg.match(/^file=((?:[^,]|,,)*)/)[1]),
    ["b/drivers", "machines/a,,b.qcow2"],
    "a comma in a name begins no new option",
  );
  assert.ok(args.includes("-nodefaults") && args.includes("-no-user-config"));
  // An address that no target can have. Otherwise a scope with it would open this computer.
  const net = "user,id=net,ipv6=off,net=192.0.2.0/24,host=192.0.2.2,dns=192.0.2.3";
  assert.equal(args[args.indexOf("-netdev") + 1], net);
  assert.ok(!args.some((arg) => /hostfwd|guestfwd|smb=|virtfs|vvfat/.test(arg)));
  assert.ok(args.indexOf("whpx") < args.indexOf("tcg"), "the slow way is only the spare");
});

test("an empty disk names what it starts from", () => {
  const disk = emptyDisk(128, "../images/kali.qcow2");
  assert.equal(disk.toString("latin1", 0, 4), "QFI\xfb");
  assert.equal(disk.readBigUInt64BE(24), 128n * 1024n ** 3n);
  const at = Number(disk.readBigUInt64BE(8));
  assert.equal(disk.toString("utf8", at, at + disk.readUInt32BE(16)), "../images/kali.qcow2");
  assert.equal(emptyDisk(1).readUInt32BE(16), 0);
});

test("a list of images that cannot be read deletes nothing", async (t) => {
  const qemu = new Qemu(scratch(t));
  const images = path.join(qemu.dir, "images");
  fs.mkdirSync(images);
  fs.writeFileSync(path.join(images, "kali-1.qcow2"), "x");
  fs.writeFileSync(path.join(images, "list.json"), "{ broken");
  assert.equal((await qemu.call(["image", "ls"])).code, 1);
  assert.ok(fs.existsSync(path.join(images, "kali-1.qcow2")));
  fs.writeFileSync(path.join(images, "list.json"), '{"manyrein/kali:latest": "kali-1.qcow2"}');
  const { code, stdout } = await qemu.call(["image", "ls"]);
  assert.deepEqual([code, stdout.toString()], [0, "manyrein/kali latest\n"]);
});
