// Finds the Codex engine: OpenAI's official release, or the one CODEX_ENGINE
// names. A build in this repository is not picked up by itself, because a model
// that works on this folder could have put it there.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { cleanEnv } from "./engine.mjs";

const NAME = process.platform === "win32" ? "codex-app-server.exe" : "codex-app-server";
const { version, packages } = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "../engine.json"), "utf8"),
);

export async function findEngine(dataDir) {
  if (process.env.CODEX_ENGINE) return process.env.CODEX_ENGINE;
  const folder = path.join(dataDir, `engine-${version}`);
  const installed = path.join(folder, "bin", NAME);
  if (!fs.existsSync(installed)) await download(folder);
  return installed;
}

async function download(folder) {
  const release = packages[`${process.platform}-${process.arch}`];
  if (!release) {
    throw new Error(
      `There is no ready-made engine for ${process.platform}-${process.arch}. Build it (cd codex-rs && cargo build --release -p codex-app-server), then set CODEX_ENGINE to the program.`,
    );
  }
  const megabytes = Math.round(release.size / 1e6);
  console.log(`First start: getting the Codex engine ${version} (${megabytes} MB) from\n  ${release.url}`);
  const response = await fetch(release.url);
  if (!response.ok) throw new Error(`The download failed: ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== release.sha256) {
    throw new Error("The downloaded engine does not match its checksum, so it was not installed.");
  }
  // Unpacked next to its final place, so a half-finished copy is never used.
  const partial = `${folder}.partial`;
  fs.rmSync(partial, { recursive: true, force: true });
  fs.mkdirSync(partial, { recursive: true, mode: 0o700 });
  const archive = path.join(partial, "engine.tar.gz");
  fs.writeFileSync(archive, bytes);
  await promisify(execFile)("tar", ["-xzf", archive, "-C", partial], { env: cleanEnv(process.env) });
  fs.rmSync(archive);
  fs.renameSync(partial, folder);
}
