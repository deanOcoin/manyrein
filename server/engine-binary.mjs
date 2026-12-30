// Finds the Codex engine: OpenAI's official release, or the binary set in CODEX_ENGINE. A
// build inside this repository is not used automatically, because a model that works on this
// folder could have put it there.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { cleanEnv } from "./engine.mjs";
import { shellCommand } from "./engine-home.mjs";

const NAME = process.platform === "win32" ? "codex-app-server.exe" : "codex-app-server";
const { version, packages } = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "../engine.json"), "utf8"),
);
const folderOf = (dataDir) => path.join(dataDir, `engine-${version}`);
export const installedEngine = (dataDir) => path.join(folderOf(dataDir), "bin", NAME);

/**
 * Returns the path of the engine, and downloads it first if needed. `tell(text, share)`
 * reports the progress: a sentence, and the part that is done (0 to 1).
 */
export async function findEngine(dataDir, tell = () => {}) {
  if (process.env.CODEX_ENGINE) return process.env.CODEX_ENGINE;
  const installed = installedEngine(dataDir);
  if (!fs.existsSync(installed)) await download(folderOf(dataDir), tell);
  return installed;
}

async function download(folder, tell) {
  const release = packages[`${process.platform}-${process.arch}`];
  if (!release) {
    throw new Error(
      `There is no ready-made engine for ${process.platform}-${process.arch}. Build it from https://github.com/openai/codex (cd codex-rs && cargo build --release -p codex-app-server), then set CODEX_ENGINE to the program.`,
    );
  }
  const megabytes = Math.round(release.size / 1e6);
  tell(`First start: getting the Codex engine ${version} (${megabytes} MB) from\n  ${release.url}`, 0);
  const response = await fetch(release.url).catch((error) => {
    throw new Error(
      `The engine could not be downloaded: ${error.cause?.message ?? error.message}. Check the internet connection and start again.`,
    );
  });
  if (!response.ok) throw new Error(`The download failed: ${response.status}`);
  const chunks = [];
  let got = 0;
  for await (const chunk of response.body) {
    chunks.push(chunk);
    got += chunk.length;
    if (chunks.length % 200 === 0) tell("", got / release.size);
  }
  const bytes = Buffer.concat(chunks);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== release.sha256) {
    throw new Error("The downloaded engine does not match its checksum, so it was not installed.");
  }
  // Unpack to a temporary folder first, so a half-finished copy is never used.
  const partial = `${folder}.partial`;
  fs.rmSync(partial, { recursive: true, force: true });
  fs.mkdirSync(partial, { recursive: true, mode: 0o700 });
  const archive = path.join(partial, "engine.tar.gz");
  fs.writeFileSync(archive, bytes);
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot, "System32", "tar.exe") : "tar";
  // Older Windows installations have no tar of their own. Git Bash comes with one.
  const [program, ...args] =
    process.platform === "win32" && !fs.existsSync(tar)
      ? shellCommand("tar -xzf engine.tar.gz")
      : [tar, "-xzf", "engine.tar.gz"];
  await promisify(execFile)(program, args, {
    cwd: partial,
    env: cleanEnv(process.env),
    windowsHide: true,
  });
  fs.rmSync(archive);
  fs.renameSync(partial, folder);
}
