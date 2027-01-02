// Gets the official images of Linux systems for the machines on Windows, from the same
// place as Docker and Apple's engine. Every part is checked against its checksum while it
// is written, and a broken connection goes on where it stopped.
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

const REGISTRY = "https://registry-1.docker.io/v2";
const KINDS = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");
const BLOCK = 512; // a disk consists of blocks, so each part begins at the next one
const TRIES = 4;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

const sha256 = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** "docker.io/kalilinux/kali-rolling:latest" -> { repo, tag } */
export function readName(image) {
  const [, repo, tag] = /^docker\.io\/([a-z0-9._/-]+):([\w.-]+)$/.exec(image) ?? [];
  if (!repo) throw new Error(`"${image}" is not the name of an image.`);
  return { repo, tag };
}

async function ask(url, { headers, signal, json } = {}) {
  for (let tries = 1; ; tries++) {
    try {
      const response = await fetch(url, {
        headers,
        signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)].filter(Boolean)),
      });
      if (!response.ok) throw new Error(`${new URL(url).hostname} answered ${response.status}.`);
      return json ? await response.json() : Buffer.from(await response.arrayBuffer());
    } catch (error) {
      signal?.throwIfAborted();
      if (tries === TRIES) throw error;
      await sleep(tries * 1000, undefined, { signal });
    }
  }
}

/** Writes one part of an image to `file`, from byte `at` on. */
async function fetchPart(file, at, { digest, size }, url, { login, signal, tell }) {
  const hash = createHash("sha256");
  let got = 0;
  for (let tries = 1; got < size;) {
    // Downloads of gigabytes outlive the login and sometimes the connection.
    const quiet = new AbortController();
    let timer;
    const alive = () => (clearTimeout(timer), (timer = setTimeout(() => quiet.abort(), 60_000)));
    try {
      alive();
      const response = await fetch(url, {
        headers: { ...(await login()), ...(got && { range: `bytes=${got}-` }) },
        signal: AbortSignal.any([signal, quiet.signal].filter(Boolean)),
      });
      if (response.status !== (got ? 206 : 200)) {
        await response.body?.cancel();
        throw new Error(`The server answered ${response.status}.`);
      }
      for await (const chunk of response.body) {
        alive();
        if (got + chunk.length > size) throw new Error("The server sent more than it should.");
        await file.write(chunk, 0, chunk.length, at + got);
        hash.update(chunk);
        got += chunk.length;
        tries = 1;
        tell(chunk.length);
      }
      if (got < size) throw new Error("The connection ended early.");
    } catch (error) {
      signal?.throwIfAborted();
      if (tries++ === TRIES) throw new Error(`The download broke off: ${error.message} Try again.`);
      await sleep(tries * 1000, undefined, { signal });
    } finally {
      clearTimeout(timer);
    }
  }
  if (`sha256:${hash.digest("hex")}` !== digest)
    throw new Error("A part of the system does not match its checksum, so it was not used.");
}

/**
 * Downloads an image for 64-bit Intel and AMD processors into one file.
 * -> the parts in the order they belong on top of each other: [{ at, size, zip }]
 */
export async function pull(image, place, { signal, tell = () => {} } = {}) {
  const { repo, tag } = readName(image);
  let pass;
  let passAt = 0;
  const login = async () => {
    if (Date.now() - passAt > 200_000) {
      const scope = `service=registry.docker.io&scope=repository:${repo}:pull`;
      pass = (await ask(`https://auth.docker.io/token?${scope}`, { signal, json: true })).token;
      passAt = Date.now();
    }
    return { authorization: `Bearer ${pass}`, accept: KINDS };
  };
  const manifest = async (ref) => {
    const bytes = await ask(`${REGISTRY}/${repo}/manifests/${ref}`, { headers: await login(), signal });
    if (DIGEST.test(ref) && sha256(bytes) !== ref)
      throw new Error("The description of the system does not match its checksum.");
    return JSON.parse(bytes);
  };
  let found = await manifest(tag);
  if (found.manifests) {
    const fits = found.manifests.find(
      ({ platform }) => platform?.os === "linux" && platform.architecture === "amd64",
    );
    if (!fits || !DIGEST.test(fits.digest)) throw new Error(`There is no ${repo} for this processor.`);
    found = await manifest(fits.digest);
  }
  const layers = found.layers ?? [];
  if (!layers.length || layers.some(({ digest, size }) => !DIGEST.test(digest) || !(size > 0)))
    throw new Error("The description of the system is not complete.");
  const total = layers.reduce((sum, { size }) => sum + size, 0);
  const parts = [];
  let done = 0;
  let end = 0;
  const file = await fs.open(place, "w", 0o600);
  try {
    for (const layer of layers) {
      await fetchPart(file, end, layer, `${REGISTRY}/${repo}/blobs/${layer.digest}`, {
        login,
        signal,
        tell: (bytes) => tell((done += bytes) / total),
      });
      parts.push({ at: end, size: layer.size, zip: /zstd$/.test(layer.mediaType) ? "zstd" : "gzip" });
      end += Math.ceil(layer.size / BLOCK) * BLOCK;
    }
    await file.truncate(end);
  } finally {
    await file.close();
  }
  return parts;
}
