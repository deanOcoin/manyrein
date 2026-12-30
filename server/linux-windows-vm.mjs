// A small Linux machine, kept in memory. No drives from Windows, no network card and
// no access to a user's WSL installation. One serial port carries files and results.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { cleanEnv } from "./engine.mjs";
import { No } from "./reach.mjs";

const URL = "https://dl-cdn.alpinelinux.org/alpine/v3.22/releases/x86_64/";
const BASE = "alpine-minirootfs-3.22.8-x86_64.tar.gz";
const FILES = [
  [
    "netboot-3.22.8/vmlinuz-virt",
    "vmlinuz",
    "8ce908a8cb28d55adcacacf8a16609fa400e07a8826f0084ae5b13b8cb91b9ab",
  ],
  [BASE, "root.tar.gz", "2d7f46af9b7e86ad64ebeba3fe9b75b62dd5b259e708afb2ab21268f627696e5"],
];

export async function download(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [from, file, hash] of FILES) {
    const dest = path.join(dir, file);
    const ok = (bytes) => createHash("sha256").update(bytes).digest("hex") === hash;
    if (fs.existsSync(dest) && ok(fs.readFileSync(dest))) continue;
    const response = await fetch(URL + from, { signal: AbortSignal.timeout(180_000) });
    if (!response.ok) throw new No(`Could not get Alpine Linux (${response.status}).`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!ok(bytes)) throw new No("The download did not match Alpine's checksum.");
    fs.writeFileSync(dest, bytes);
  }
}

// The kernel takes an initial file system in the newc format. Make it in memory
// from Alpine's archive so no Linux symlinks need to be created on Windows.
export function entry(name, mode, data, inode, uid = 0, gid = 0) {
  const fields = [inode, mode, uid, gid, 1, 0, data.length, 0, 0, 0, 0, Buffer.byteLength(name) + 1, 0];
  const header = Buffer.from(
    "070701" + fields.map((n) => n.toString(16).padStart(8, "0")).join("") + name + "\0",
  );
  const pad = (bytes) => Buffer.alloc((4 - (bytes.length % 4)) % 4);
  return [header, pad(header), data, pad(data)];
}

export function base(dir) {
  const source = gunzipSync(fs.readFileSync(path.join(dir, "root.tar.gz")));
  let inode = 1;
  const files = [];
  for (let start = 0; source[start];) {
    const word = (offset, width) =>
      source.toString("utf8", start + offset, start + offset + width).split("\0")[0];
    const number = (offset, width = 8) => parseInt(word(offset, width), 8);
    const name = word(0, 100).replace(/^\.\//, "").replace(/\/$/, "");
    const mode = { 0: 0o100000, 2: 0o120000, 5: 0o040000 }[word(156, 1)];
    const size = number(124, 12);
    const data =
      mode === 0o120000 ? Buffer.from(word(157, 100)) : source.subarray(start + 512, start + 512 + size);
    if (name) files.push(...entry(name, mode | number(100), data, inode++, number(108), number(116)));
    start += 512 + Math.ceil(size / 512) * 512;
  }
  files.push(...entry("init", 0o100755, Buffer.from(INIT), inode++));
  files.push(...entry("TRAILER!!!", 0, Buffer.alloc(0), inode));
  return Buffer.concat(files);
}

// The worker has no access to the serial port. Its standard input, output and error
// are regular files. Commands sent by this app run one at a time.
const INIT = `#!/bin/sh
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
mount -t devtmpfs devtmpfs /dev
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mkdir -p /dev/pts /dev/shm /work
chmod 755 /
mount -t devpts devpts /dev/pts
ip link set lo up
if ! id worker >/dev/null 2>&1; then adduser -D worker; fi
if grep -qw manual /proc/cmdline; then
  chown worker /work
  setsid -c su worker -s /bin/sh -c "cd /work; exec sh -i" </dev/ttyS0 >/dev/ttyS0 2>&1
  poweroff -f
fi
while [ ! -c /dev/vport0p1 ]; do sleep 0.1; done
chmod 600 /dev/vport0p1
exec 3<>/dev/vport0p1
sed -n 's/.*manyrein=\\([0-9a-f]*\\).*/\\1/p' /proc/cmdline >&3
while read -r count size <&3; do
  dd bs=64k iflag=fullblock,count_bytes count="$count" status=none <&3 >/root/run
  dd bs=64k iflag=fullblock,count_bytes count="$size" status=none <&3 >/root/input
  sh /root/run 3>&- </root/input >/root/output 2>&1
  echo "$? $(wc -c </root/output)" >&3
  cat /root/output >&3
  rm -f /root/input /root/output /root/run
done
poweroff -f
`;

export const options = (dir, image, channel) => [
  "-nodefaults",
  "-no-user-config",
  "-no-reboot",
  "-machine",
  "q35",
  "-accel",
  "tcg",
  "-cpu",
  "max",
  "-m",
  "1536",
  "-nic",
  "none",
  "-display",
  "none",
  "-monitor",
  "none",
  "-kernel",
  path.join(dir, "vmlinuz"),
  "-initrd",
  path.join(dir, image),
  "-append",
  "console=ttyS0 quiet panic=1 " + (channel ? "manyrein=" + channel.secret : "manual"),
  ...(!channel
    ? ["-serial", "stdio"]
    : [
        "-serial",
        "none",
        "-device",
        "virtio-serial-pci",
        "-chardev",
        "socket,id=stream,host=127.0.0.1,port=" + channel.port,
        "-device",
        "virtserialport,chardev=stream,name=manyrein",
      ]),
];

export class Machine {
  #child;
  #failed;
  #turn = Promise.resolve();
  #waiting;
  #chunks;
  #size;
  #socket;
  #server;
  #secret = randomBytes(20).toString("hex");

  constructor(program, dir, image) {
    let error = "";
    const fail = () => this.close(new No("Linux stopped. " + error.trim()));
    this.#turn = this.#next(90_000);
    this.#turn.catch(() => {});
    // QEMU's Windows console reads a byte at a time. A single connection on this
    // computer carries the serial port instead, with a fresh greeting at every boot.
    const server = (this.#server = net.createServer((socket) => {
      if (this.#socket || this.#failed) return socket.destroy();
      this.#socket = socket;
      server.close();
      socket.on("data", (bytes) => this.#read(bytes));
      socket.once("error", fail);
      socket.once("close", fail);
    }));
    server.once("error", (reason) => this.close(reason));
    server.listen(0, "127.0.0.1", () => {
      if (this.#failed) return server.close();
      const channel = { secret: this.#secret, port: server.address().port };
      const child = (this.#child = spawn(program, options(dir, image, channel), {
        env: cleanEnv(process.env),
        cwd: path.dirname(program),
        windowsHide: true,
        stdio: ["ignore", "ignore", "pipe"],
      }));
      child.once("error", (reason) => this.close(reason));
      child.once("close", fail);
      child.stderr.on("data", (data) => (error = (error + data).slice(-1000)));
    });
  }

  #read(data) {
    if (this.#failed) return;
    if (!this.#waiting) return this.close(new No("Unexpected reply from Linux."));
    if (this.#size === undefined) {
      const end = data.indexOf(10);
      this.#waiting.line += data.toString("ascii", 0, end < 0 ? data.length : end);
      if (this.#waiting.line.length > 50) return this.close(new No("Linux sent a bad header."));
      if (end < 0) return;
      const line = this.#waiting.line.trim();
      if (this.#secret) {
        if (line !== this.#secret) return this.close(new No("Linux did not send the expected greeting."));
        this.#secret = undefined;
        return this.#waiting.resolve();
      }
      if (!/^\d+ \d+$/.test(line)) return this.close(new No("Linux sent an incomplete result."));
      [this.#waiting.code, this.#size] = line.split(" ").map(Number);
      if (this.#size > 512 * 1024 * 1024) return this.close(new No("The result is over 512 MB."));
      this.#chunks = [];
      data = data.subarray(end + 1);
    }
    this.#chunks.push(data);
    this.#size -= data.length;
    if (this.#size < 0) return this.close(new No("Linux sent an incomplete result."));
    if (!this.#size) {
      this.#waiting.resolve({ code: this.#waiting.code, bytes: Buffer.concat(this.#chunks) });
      this.#chunks = undefined;
    }
  }

  #next(timeout, signal) {
    const { promise, resolve, reject } = Promise.withResolvers();
    this.#waiting = { line: "", resolve, reject };
    this.#size = undefined;
    const stop = () => this.close(signal.reason);
    signal?.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(() => this.close(new No("Linux did not answer in time.")), timeout);
    return promise.finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      this.#waiting = undefined;
    });
  }

  run(script, input = Buffer.alloc(0), { timeout = 120_000, signal } = {}) {
    const next = this.#turn.then(() => {
      if (this.#failed) throw this.#failed;
      signal?.throwIfAborted();
      const pending = this.#next(timeout, signal);
      this.#socket.write(`${Buffer.byteLength(script)} ${input.length}\n${script}`);
      if (input.length) this.#socket.write(input);
      return pending;
    });
    this.#turn = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  async must(...args) {
    const { code, bytes } = await this.run(...args);
    if (code) throw new No(bytes.toString().trim().slice(-1000) || `Linux returned ${code}.`);
    return bytes;
  }

  get stopped() {
    return Boolean(this.#failed);
  }

  close(error = new No("The Linux machine was closed.")) {
    this.#failed ??= error;
    this.#waiting?.reject(this.#failed);
    this.#socket?.destroy();
    if (this.#server?.listening) this.#server.close();
    if (this.#child?.exitCode === null && !this.#child.signalCode && this.#child.pid) {
      const closed = new Promise((resolve) => this.#child.once("close", resolve));
      this.#child.kill();
      return closed;
    }
  }
}
