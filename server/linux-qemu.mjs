// The built-in engine for Linux machines on Windows. It understands the same few commands as
// Apple's engine and Docker, so linux.mjs works with all three. QEMU runs as an ordinary
// program in the app's folder: no installer, no administrator and no WSL.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { cleanEnv } from "./engine.mjs";
import { pull } from "./linux-image.mjs";
import { Machine, NAMES, emptyDisk, options, quote, startFile } from "./linux-machine.mjs";

const QEMU = "qemu-20261218";
const PROGRAM = "qemu-system-x86_64.exe";
const TOOLS = [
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
// The kernel, its drivers and the small system that starts a machine, all from one release.
const ALPINE = "https://dl-cdn.alpinelinux.org/alpine/v3.22/releases/x86_64";
const BOOT = "boot-3.22.8";
const BOOT_FILES = [
  {
    url: `${ALPINE}/netboot-3.22.8/vmlinuz-virt`,
    size: 11_838_464,
    sha256: "8ce908a8cb28d55adcacacf8a16609fa400e07a8826f0084ae5b13b8cb91b9ab",
  },
  {
    url: `${ALPINE}/netboot-3.22.8/modloop-virt`,
    size: 21_164_032,
    sha256: "34e9118b3932de15962a35d3b9adc59982a577d74d25418575e1ec596f4ef969",
  },
  {
    url: `${ALPINE}/netboot-3.22.8/initramfs-virt`,
    size: 9_145_776,
    sha256: "6dde230b0e49d80c54337e2854d7cff6e8c9aa8cfa37588eaf9df4dd325a87a9",
  },
  {
    url: `${ALPINE}/alpine-minirootfs-3.22.8-x86_64.tar.gz`,
    size: 3_647_469,
    sha256: "2d7f46af9b7e86ad64ebeba3fe9b75b62dd5b259e708afb2ab21268f627696e5",
  },
];
const sum = (files) => files.reduce((total, { size }) => total + size, 0);

const DISK = 128; // GB that a machine believes to have; its file only grows with what is used
const ENV = ["PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C.UTF-8"];
const DRIVE = `drive() { for d in /sys/class/block/vd?; do [ "$(cat $d/serial 2>/dev/null)" != "$1" ] || echo /dev/\${d##*/}; done; }`;
/** Makes the chosen system usable. It gets devices of its own, without the disks and ports. */
const MOUNT = `set -e
${DRIVE}
mountpoint -q /disk || mount -o noatime "$(drive system)" /disk
cd /disk
mkdir -p proc sys dev work tmp etc
chmod 1777 tmp
mount -t proc proc proc
mount -t sysfs -o ro sysfs sys
mount -t tmpfs -o mode=755 tmpfs dev
mkdir -p dev/pts dev/shm
mount --bind /dev/pts dev/pts
mount -t tmpfs tmpfs dev/shm
for n in null:3 zero:5 full:7 random:8 urandom:9; do mknod -m 666 dev/\${n%:*} c 1 \${n#*:}; done
mknod -m 666 dev/tty c 5 0
ln -s pts/ptmx dev/ptmx
ln -s /proc/self/fd dev/fd
for n in 0:stdin 1:stdout 2:stderr; do ln -s /proc/self/fd/\${n%:*} dev/\${n#*:}; done
rm -f etc/resolv.conf
echo nameserver ${NAMES} >etc/resolv.conf`;
/** Ends what still runs in the system and takes it off the machine, so its disk is complete. */
const UNMOUNT = `cd /
for p in $(ls /proc); do [ "$(readlink /proc/$p/root 2>/dev/null)" != /disk ] || kill -KILL $p; done
sleep 0.2
for d in dev/shm dev/pts dev sys proc; do umount /disk/$d || umount -l /disk/$d; done
fstrim /disk 2>/dev/null
sync
umount /disk || mount -o remount,ro /disk`;

const text = (said) => Buffer.from(said);
const ok = (said = "") => ({ code: 0, stdout: text(said), stderr: text("") });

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

export class Qemu {
  #boxes = new Map(); // name -> { vm, disk }
  #isTidy = false;
  #hasStart = false;

  /** `dir` is the app's folder for Linux. Everything this engine has is in there. */
  constructor(dir) {
    this.dir = dir;
  }

  #at = (...parts) => path.join(this.dir, ...parts);
  get #program() {
    return this.#at(QEMU, PROGRAM);
  }

  static runsHere = process.platform === "win32" && process.arch === "x64";
  /** Without this part of Windows, machines work but take many times as long. */
  static isFast = () => fs.existsSync(path.join(process.env.SystemRoot ?? "", "System32/WinHvPlatform.dll"));

  get isInstalled() {
    return fs.existsSync(this.#program);
  }

  /** What is still missing, in bytes. */
  get size() {
    return (this.isInstalled ? 0 : sum(TOOLS)) + (fs.existsSync(this.#at(BOOT)) ? 0 : sum(BOOT_FILES));
  }

  /** Every folder appears only when it is complete, so nothing sees a partial download. */
  async #fetch(files, folder, tell, finish) {
    if (fs.existsSync(this.#at(folder))) return;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const work = fs.mkdtempSync(this.#at("install-"));
    try {
      const names = [];
      for (const file of files) names.push(await download(work, file, tell));
      await finish(work, names);
    } finally {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  async install(tell = () => {}) {
    const { size } = this;
    let got = 0;
    let last = 0;
    const progress = (bytes) => {
      got += bytes;
      if (Date.now() - last < 250) return;
      last = Date.now();
      tell("Downloading QEMU", got / size);
    };
    if (size) tell("Downloading QEMU", 0);
    await this.#fetch(TOOLS, QEMU, progress, async (work, [reader, tools, archive]) => {
      const run = (file, args) =>
        promisify(execFile)(path.join(work, file), args, {
          cwd: work,
          env: cleanEnv(process.env),
          windowsHide: true,
          timeout: 180_000,
        });
      tell("Unpacking QEMU");
      await run(reader, ["x", tools, "7z.exe", "7z.dll", "-y"]);
      await run("7z.exe", ["x", archive, PROGRAM, "*.dll", "share", "-oqemu", "-y"]);
      const { stdout } = await run(path.join("qemu", PROGRAM), ["--version"]);
      if (!stdout.startsWith("QEMU emulator version")) throw new Error("QEMU did not start.");
      fs.renameSync(path.join(work, "qemu"), this.#at(QEMU));
    });
    await this.#fetch(BOOT_FILES, BOOT, progress, async (work, names) => {
      const made = path.join(work, "made");
      fs.mkdirSync(made);
      for (const [n, name] of ["vmlinuz", "drivers", "first", "system"].entries())
        fs.renameSync(path.join(work, names[n]), path.join(made, name));
      fs.renameSync(made, this.#at(BOOT));
    });
    if (!this.#hasStart) {
      // A new version of the app can start machines in another way. A file that is right already
      // stays, because a machine that is still ending may have it open.
      const read = (name) => fs.readFileSync(this.#at(BOOT, name));
      const start = startFile({ drivers: read("first"), system: read("system") });
      if (!fs.existsSync(this.#at(BOOT, "start")) || !read("start").equals(start))
        fs.writeFileSync(this.#at(BOOT, "start"), start);
      this.#hasStart = true;
    }
    fs.rmSync(this.#at("alpine"), { recursive: true, force: true }); // the machine of earlier versions
  }

  // --------------------------------------------------------------- images

  /** Name -> file. A list that cannot be read is an error, or every image would look unwanted. */
  get #images() {
    const list = this.#at("images/list.json");
    return fs.existsSync(list) ? JSON.parse(fs.readFileSync(list, "utf8")) : {};
  }

  #saveImages(list) {
    fs.writeFileSync(this.#at("images/list.json.new"), JSON.stringify(list, null, 2));
    fs.renameSync(this.#at("images/list.json.new"), this.#at("images/list.json"));
    // A machine that still runs keeps its file open. Then the next start deletes it.
    for (const name of fs.readdirSync(this.#at("images")))
      if (name.endsWith(".qcow2") && !Object.values(list).includes(name))
        fs.rm(this.#at("images", name), { force: true }, () => {});
  }

  /** Files of machines that a crash left behind. The machines themselves end without the app. */
  #tidy() {
    if (this.#isTidy) return;
    for (const folder of ["images", "machines"]) fs.mkdirSync(this.#at(folder), { recursive: true });
    // Done before anything starts, because a task's machine gets the same name again.
    for (const name of fs.readdirSync(this.#at("machines")))
      try {
        fs.rmSync(this.#at("machines", name), { force: true });
      } catch {
        // Another copy of the app is using it.
      }
    this.#saveImages(this.#images);
    this.#isTidy = true;
  }

  // ------------------------------------------------------------ commands

  /**
   * Runs one command, written as for Apple's engine or Docker. -> { code, stdout, stderr }
   * `keep`: the machine gets a disk that can become an image. `tell(share)`: how far a
   * download is.
   */
  async call(args, { timeout = 60_000, signal, input, tell, keep } = {}) {
    try {
      this.#tidy();
      const [what, ...rest] = args;
      if (what === "run") return await this.#run(rest, { signal, tell, keep });
      if (what === "exec") return await this.#exec(rest, { timeout, signal, input });
      if (what === "commit") return await this.#commit(...rest);
      if (what === "rm") return await this.#remove(rest.filter((name) => !name.startsWith("-")));
      if (what === "image" && rest[0] === "ls")
        return ok(
          Object.keys(this.#images)
            .map((name) => `${name.replace(":", " ")}\n`)
            .join(""),
        );
      if (what === "image" && rest[0] === "rm") {
        const { [rest[1]]: gone, ...others } = this.#images;
        if (gone) this.#saveImages(others);
        return ok();
      }
      return ok([...this.#boxes.keys()].join("\n"));
    } catch (error) {
      signal?.throwIfAborted();
      return { code: 1, stdout: text(""), stderr: text(error.message) };
    }
  }

  #box(name) {
    const box = this.#boxes.get(name);
    if (!box) throw new Error(`There is no machine ${name}.`);
    return box;
  }

  async #must(vm, script, what, options) {
    const { code, stdout, stderr } = await vm.run(script, options);
    if (code)
      throw new Error(`${what}: ${(stderr.toString().trim() || stdout.toString().trim()).slice(-600)}`);
  }

  async #run(args, { signal, tell, keep }) {
    const name = args[args.indexOf("--name") + 1];
    const wanted = args[args.indexOf("--entrypoint") + 2];
    const image = /:[\w.-]+$/.test(wanted) ? wanted : `${wanted}:latest`;
    if (this.#boxes.has(name)) throw new Error(`There is a machine ${name} already.`);
    const disk = `machines/${name}.qcow2`;
    const box = { disk };
    this.#boxes.set(name, box);
    const parts = `machines/${name}.parts`;
    try {
      await this.install();
      const file = this.#images[image];
      let list;
      if (file && keep) await fs.promises.copyFile(this.#at("images", file), this.#at(disk));
      else if (file) fs.writeFileSync(this.#at(disk), emptyDisk(DISK, `../images/${file}`));
      else {
        list = await pull(image, this.#at(parts), { signal, tell });
        fs.writeFileSync(this.#at(disk), emptyDisk(DISK));
      }
      box.vm = new Machine(this.#program, this.dir, {
        share: `${QEMU}/share`,
        boot: BOOT,
        disk,
        parts: list && parts,
        log: `machines/${name}.log`,
      });
      await box.vm.ready;
      if (list) await this.#unpack(box.vm, list, name);
      await this.#must(box.vm, MOUNT, "The system could not be started");
      return ok(name);
    } catch (error) {
      await this.#remove([name]);
      throw error;
    }
  }

  /** Puts the parts of an image on top of each other. ".wh." marks what a part takes away. */
  #unpack(vm, parts, name) {
    const read = ({ at, size, zip }) =>
      `dd if="$(drive parts)" bs=1M iflag=skip_bytes,count_bytes,fullblock skip=${at} count=${size} status=none | ${zip} -dc`;
    const script = `set -e
${DRIVE}
printf '${ALPINE.replace("/releases/x86_64", "/main")}\\n${ALPINE.replace("/releases/x86_64", "/community")}\\n' >/etc/apk/repositories
apk add -q --no-progress e2fsprogs tar zstd util-linux-misc
mkfs.ext4 -q -F -E lazy_itable_init=1,lazy_journal_init=1 "$(drive system)"
mount -o noatime "$(drive system)" /disk
${parts
  .map(
    (part, n) =>
      `${n ? `${read(part)} | tar -t --quoting-style=literal | grep -E '(^|/)\\.wh\\.' | while read -r gone; do dir=$(dirname "/disk/$gone"); name=$(basename "$gone"); if [ "$name" = .wh..wh..opq ]; then find "$dir" -mindepth 1 -maxdepth 1 -exec rm -rf {} + 2>/dev/null || true; else rm -rf "$dir/\${name#.wh.}"; fi; done\n` : ""}${read(part)} | tar -x --numeric-owner --xattrs --xattrs-include='*' --exclude='.wh.*' -C /disk`,
  )
  .join("\n")}
echo ${quote(name.split("-").at(-1))} >/disk/etc/hostname
echo '127.0.0.1 localhost' >/disk/etc/hosts`;
    return this.#must(vm, script, "The system could not be unpacked", { timeout: 1_800_000 });
  }

  async #exec(args, options) {
    const env = [...ENV];
    let user;
    let dir = "/";
    let n = 0;
    for (; args[n].startsWith("-"); n++) {
      if (args[n] === "-i") continue;
      const value = args[n + 1];
      if (args[n] === "-u") user = value;
      else if (args[n] === "-w") dir = value;
      else if (args[n] === "-e") env.push(value);
      n++;
    }
    const { vm } = this.#box(args[n]);
    if (!vm) throw new Error("The machine is still starting.");
    const command = args
      .slice(n + 1)
      .map(quote)
      .join(" ");
    const as = user ? `chroot --userspec=${user}:${user} / ` : "";
    // A program may open /dev/stdout by its name, which only works if it belongs to everybody.
    return vm.run(
      `chmod 666 /proc/self/fd/1 /proc/self/fd/2; exec chroot /disk ${as}env -i ${env.map(quote).join(" ")} sh -c 'cd "$0" && exec "$@"' ${quote(dir)} ${command}`,
      options,
    );
  }

  async #commit(name, image) {
    const { vm, disk } = this.#box(name);
    await this.#must(vm, UNMOUNT, "The system could not be saved", { timeout: 300_000 });
    await vm.shutDown();
    this.#clean(name);
    const file = `${image.match(/^manyrein\/([a-z]+)/)[1]}-${randomBytes(4).toString("hex")}.qcow2`;
    fs.renameSync(this.#at(disk), this.#at("images", file));
    this.#saveImages({ ...this.#images, [image]: file });
    return ok(image);
  }

  /** What a machine has next to its disk. Windows deletes it only once the machine is gone. */
  #clean(name, ...more) {
    for (const file of [`machines/${name}.log`, `machines/${name}.parts`, ...more])
      fs.rmSync(this.#at(file), { force: true, maxRetries: 5, retryDelay: 50 });
  }

  async #remove(names) {
    for (const name of names) {
      const box = this.#boxes.get(name);
      if (!box) continue;
      this.#boxes.delete(name);
      await box.vm?.close();
      this.#clean(name, box.disk);
    }
    return ok();
  }

  /** Whether a machine was there and ended by itself. */
  isGone(name) {
    return Boolean(this.#boxes.get(name)?.vm?.stopped);
  }

  /** Plugs the network cable of a machine in or pulls it. */
  link(name, on) {
    return this.#box(name).vm.link(on);
  }

  /** A PowerShell command that opens a fresh machine in your own window. */
  async shell(image) {
    await this.install();
    const own = (arg) => `'${arg.replaceAll("'", "''")}'`;
    const args = options({ share: `${QEMU}/share`, boot: BOOT, disk: `images/${this.#images[image]}` });
    return `& { Push-Location -LiteralPath ${own(this.dir)}; try { & ${[this.#program, ...args].map(own).join(" ")} } finally { Pop-Location } }`;
  }

  /** Ends every machine at once, when the app closes. */
  close() {
    for (const { vm } of this.#boxes.values()) vm?.close();
    this.#boxes.clear();
  }
}
