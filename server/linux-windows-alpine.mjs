// apk checks the signed indexes, chooses the dependencies, and verifies all the
// packages. Manyrein fetches only those files. The machine can stay offline.
import fs from "node:fs";
import path from "node:path";
import { No } from "./reach.mjs";
import { Machine, base, download } from "./linux-windows-vm.mjs";
import { archive } from "./linux-windows-files.mjs";

const CDN = "https://dl-cdn.alpinelinux.org/alpine/v3.22/";
export const ALPINE = {
  id: "alpine",
  name: "Alpine Linux",
  about: "A Linux machine for building and testing offline. Each task has its own copy.",
  size: "about 50 MB",
  sets: [
    { id: "basics", name: "Basics", start: true, packages: "bash git curl python3 jq ripgrep file" },
    { id: "build", name: "Compilers", packages: "build-base cmake ninja pkgconf" },
    { id: "node", name: "Node.js", packages: "nodejs npm" },
  ],
};

async function get(name, signal) {
  const timeout = AbortSignal.timeout(180_000);
  const response = await fetch(CDN + name, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: "error",
  });
  if (!response.ok) throw new No(`Alpine could not send ${name} (${response.status}).`);
  return [name, Buffer.from(await response.arrayBuffer())];
}

export async function packages(vm, names, signal, tell = () => {}) {
  if (
    !Array.isArray(names) ||
    !names.length ||
    names.length > 40 ||
    names.some((name) => typeof name !== "string" || !/^[a-z0-9][a-z0-9+._-]{0,80}$/i.test(name))
  )
    throw new No("Use up to 40 Alpine package names.");
  const list = names.join(" ");
  const options = { signal, timeout: 900_000 };
  const apk = "apk --no-network --repositories-file /root/repos";
  const unpack = "mkdir -p /root/pkg && cd /root/pkg && cpio -idu 2>/dev/null";
  try {
    tell("Checking the list of programs");
    const indexes = await Promise.all(
      ["main", "community"].map((repo) => get(`${repo}/x86_64/APKINDEX.tar.gz`, signal)),
    );
    const script = `set -e
${unpack}
printf '%s\\n' /root/pkg/main /root/pkg/community >/root/repos
${apk} fetch --recursive --url --simulate ${list}`;
    const plan = await vm.must(script, archive(indexes), options);
    const wanted = [...new Set(plan.toString().trim().split("\n"))].map((line) => {
      const match = /^\/root\/pkg\/((main|community)\/x86_64\/[a-zA-Z0-9_+.@-]+\.apk)$/.exec(line);
      if (!match) throw new No("Alpine did not return a list of packages.");
      return match[1];
    });
    if (wanted.length > 350) throw new No("That many programs will not fit in this machine.");
    let size = 0;
    for (let i = 0; i < wanted.length; i += 8) {
      tell(`Downloading programs (${i + 1} of ${wanted.length})`, i / wanted.length);
      const files = await Promise.all(wanted.slice(i, i + 8).map((name) => get(name, signal)));
      for (const [, data] of files) size += data.length;
      if (size > 200 * 1024 * 1024) throw new No("The download is over 200 MB. Choose fewer programs.");
      await vm.must(unpack, archive(files), options);
    }
    tell("Installing the programs in Linux");
    return (await vm.must(`${apk} add ${list}`, undefined, options)).toString();
  } finally {
    await vm.run("rm -rf /root/pkg /root/repos").catch(() => {});
  }
}

/** Save only a machine that has never seen any of the user's files or commands. */
export async function prepare(dir, program, wanted, tell) {
  tell("Getting Alpine Linux");
  await download(dir);
  const image = path.join(dir, "image");
  const next = path.join(dir, "new");
  const fresh = !fs.existsSync(image);
  if (fresh) fs.writeFileSync(next, base(dir));
  const vm = new Machine(program, dir, fresh ? "new" : "image");
  try {
    const groups = ALPINE.sets.filter((set) => (wanted ? wanted.includes(set.id) : set.start));
    const names = groups.flatMap((set) => set.packages.split(" "));
    if (names.length) await packages(vm, names, undefined, tell);
    tell("Saving Alpine Linux");
    // The copy lives in the same memory as the system while we save it. A
    // machine with compilers can fill the default half of RAM twice over.
    const { code, bytes } = await vm.run(
      `set -eo pipefail
cd /
mount -o remount,size=1200m /
save=cat
if [ "$(du -sk /usr | cut -f1)" -gt 300000 ]; then save="gzip -1"; fi
find . \\( -path ./dev -o -path ./sys -o -path ./proc -o -path ./tmp -o -path ./root -o -path ./work \\) -prune -print0 -o -print0 | cpio -0 -o -H newc 2>/dev/null | $save`,
      undefined,
      { timeout: 600_000 },
    );
    if (code || !bytes.length) throw new No("The machine was too large to save. Choose fewer programs.");
    await vm.close();
    fs.writeFileSync(next, bytes);
    fs.renameSync(next, image);
  } finally {
    vm.close();
  }
}
