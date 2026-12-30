// QEMU runs as an ordinary program. Extract just the parts we use, without running
// either installer, asking for an administrator or changing the system search path.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { cleanEnv } from "./engine.mjs";

const files = [
  {
    url: "https://github.com/ip7z/7zip/releases/download/26.06/7zr.exe",
    size: 600_064,
    sha256: "e80db2dad715a6c5adabe292d31ed54e11f4e9b99ca349827b50573b175891bc",
  },
  {
    url: "https://github.com/ip7z/7zip/releases/download/26.06/7z2606-x64.exe",
    size: 1_659_704,
    sha256: "9b697f65ecc2d9b0152f5ee96d72dde522a7827690349d9307935dacf40f42ec",
  },
  {
    url: "https://qemu.weilnetz.de/w64/2026/qemu-w64-setup-20261218.exe",
    size: 199_224_856,
    sha512:
      "ce9e978ccf715a9cb987c7097ce7e99eb60567af771672eb215895943e89e3e0fa86dafa21394cd4dcfcb9b3f796515c43daa3dd1bef8983917bcc0466a6d2c8",
  },
];
export const SIZE = files.reduce((sum, entry) => sum + entry.size, 0);
const folder = "qemu-20261218";
const executable = "qemu-system-x86_64.exe";

export function program(dir) {
  const file = path.join(dir, folder, executable);
  if (fs.existsSync(file)) return file;
}

async function download(dir, { url, size, sha256, sha512 }, tell) {
  const name = path.basename(url);
  // A large download can break off even in the last few bytes. Retry just the
  // missing part and check the checksum of the complete file before using it.
  const chunk = 8 * 1024 * 1024;
  const read = async (start) => {
    const end = Math.min(start + chunk, size) - 1;
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await fetch(url, {
          headers: size > chunk ? { Range: `bytes=${start}-${end}` } : {},
          signal: AbortSignal.timeout(180_000),
        });
        if (!response.ok || (size > chunk && response.status !== 206)) {
          await response.body?.cancel();
          throw new Error(`HTTP ${response.status}`);
        }
        const part = Buffer.from(await response.arrayBuffer());
        if (part.length !== end - start + 1) throw new Error("Incomplete download");
        tell(part.length);
        return part;
      } catch (error) {
        if (attempt === 3) throw new Error(`Could not download ${name}: ${error.message}. Try again.`);
        await sleep(attempt * 1000);
      }
    }
  };
  const hash = createHash(sha512 ? "sha512" : "sha256");
  const file = path.join(dir, name);
  for (let first = 0; first < size; first += chunk * 3) {
    const next = [first, first + chunk, first + chunk * 2].filter((at) => at < size);
    for (const part of await Promise.all(next.map(read))) {
      hash.update(part);
      fs.appendFileSync(file, part);
    }
  }
  if (hash.digest("hex") !== (sha512 ?? sha256))
    throw new Error(`The download of ${name} did not match its checksum. Nothing was installed.`);
  return name;
}

/** Installs into a fresh folder. No other part of the app sees a partial download. */
export async function install(dir, tell = () => {}) {
  if (program(dir)) return program(dir);
  fs.mkdirSync(dir, { recursive: true });
  const work = fs.mkdtempSync(path.join(dir, "install-"));
  let bytes = 0;
  let last = 0;
  const progress = (length) => {
    bytes += length;
    if (Date.now() - last < 250) return;
    last = Date.now();
    tell("Downloading QEMU and 7-Zip", bytes / SIZE);
  };
  const run = (file, args) =>
    promisify(execFile)(path.join(work, file), args, {
      cwd: work,
      env: cleanEnv(process.env),
      windowsHide: true,
      timeout: 180_000,
    });
  try {
    tell("Downloading QEMU and 7-Zip", 0);
    const names = [];
    for (const file of files) names.push(await download(work, file, progress));
    const [reader, tools, archive] = names;
    tell("Unpacking QEMU");
    await run(reader, ["x", tools, "7z.exe", "7z.dll", "-y"]);
    await run("7z.exe", ["x", archive, executable, "*.dll", "share", "-oqemu", "-y"]);
    const { stdout } = await run(path.join("qemu", executable), ["--version"]);
    if (!stdout.startsWith("QEMU emulator version")) throw new Error("QEMU did not start.");
    fs.renameSync(path.join(work, "qemu"), path.join(dir, folder));
    return program(dir);
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
}
