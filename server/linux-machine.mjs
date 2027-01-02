// One Linux machine on Windows: a QEMU process with a small Alpine system in memory and the
// disk of the system you chose. Windows' own hypervisor runs it where that is switched on.
// Files, commands and results go through serial ports. There is no drive of yours in it.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { gunzipSync } from "node:zlib";
import { cleanEnv } from "./engine.mjs";

/**
 * The network between a machine and this computer. These addresses are reserved for examples in
 * books, so no real target has one. QEMU gives this computer the 2 and its name server the 3.
 */
const NET = "192.0.2";
export const NETWORK = `${NET}.0/24`;
export const HOST = `${NET}.2`;
export const NAMES = `${NET}.3`;
const LANES = 9; // commands at the same time; the first is kept for ending the others
const LARGEST = 512 * 1024 * 1024;
const MOST = 200 * 1024 * 1024; // what is kept of the output of one command, enough for a project
const PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
export const quote = (text) => `'${String(text).replaceAll("'", `'\\''`)}'`;

/** One file for the system in memory, in the "newc" format that the kernel takes. */
export function entry(name, mode, data, inode, uid = 0, gid = 0) {
  const fields = [inode, mode, uid, gid, 1, 0, data.length, 0, 0, 0, 0, Buffer.byteLength(name) + 1, 0];
  const header = Buffer.from(`070701${fields.map((n) => n.toString(16).padStart(8, "0")).join("")}${name}\0`);
  return [header, padding(header), data, padding(data)];
}
const padding = (bytes) => Buffer.alloc((4 - (bytes.length % 4)) % 4);

// Everything in here runs outside of the chosen system, which cannot see or change it. Each
// serial port takes one command at a time, as two lengths followed by a script and its input.
// When the app is gone the ports close, and the machine switches itself off at once: a command
// that still runs could never hand over its output.
const INIT = `#!/bin/sh
export PATH=${PATH} HOME=/root
mount -t devtmpfs devtmpfs /dev
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mkdir -p /dev/pts /dev/shm /disk /drivers /run/lane
chmod 700 /run/lane
mount -t devpts devpts /dev/pts
mount -t tmpfs tmpfs /dev/shm
modprobe -a loop squashfs virtio_blk virtio_net virtio_rng
drive() { for d in /sys/class/block/vd?; do [ "$(cat $d/serial 2>/dev/null)" != "$1" ] || echo /dev/\${d##*/}; done; }
mount -t squashfs -o ro "$(drive drivers)" /drivers
mount --bind /drivers/modules /lib/modules
modprobe -a ext4 af_packet nf_conntrack iptable_filter ip6table_filter ipt_REJECT xt_conntrack xt_owner xt_tcpudp nf_tables nft_compat 2>/dev/null
ip link set lo up
ip addr add ${NET}.15/24 dev eth0
ip link set eth0 up
ip route add default via ${HOST}
echo nameserver ${NAMES} >/etc/resolv.conf
if grep -qw manual /proc/cmdline; then
  mount "$(drive system)" /disk
  for d in proc sys dev dev/pts; do mount --bind /$d /disk/$d; done
  setsid -c chroot /disk /usr/bin/env -i PATH=${PATH} HOME=/root TERM=xterm /bin/sh -c 'cd /work; [ -x /bin/bash ] && exec bash; exec sh' </dev/ttyS0 >/dev/ttyS0 2>&1
  sync
  poweroff -f
fi
keep='dd bs=64k iflag=fullblock,count_bytes count=${MOST} status=none; cat >/dev/null'
secret=$(sed -n 's/.*manyrein=\\([0-9a-f]*\\).*/\\1/p' /proc/cmdline)
serve() {
  exec 3<>"$1"
  f=/run/lane/$2
  mkfifo $f.o $f.e
  echo "$secret $2" >&3
  while read -r count size <&3; do
    dd bs=64k iflag=fullblock,count_bytes count="$count" status=none <&3 >$f.run
    dd bs=64k iflag=fullblock,count_bytes count="$size" status=none <&3 >$f.in
    setsid sh -c "$keep" <$f.o >$f.out 3>&- &
    out=$!
    setsid sh -c "$keep" <$f.e >$f.err 3>&- &
    err=$!
    setsid sh $f.run 3>&- <$f.in >$f.o 2>$f.e &
    echo $! >$f.pid
    wait $!
    code=$?
    (sleep 1; kill -- -$out -$err) >/dev/null 2>&1 3>&- & # something left running may hold on to them
    late=$!
    wait $out $err
    kill $late 2>/dev/null
    echo "$code $(wc -c <$f.out) $(wc -c <$f.err)" >&3
    cat $f.out $f.err >&3
    rm -f $f.run $f.in $f.out $f.err $f.pid
  done
  poweroff -f
}
while [ "$(ls /sys/class/virtio-ports | wc -l)" -lt ${LANES} ]; do sleep 0.02; done
n=0
for port in $(ls /sys/class/virtio-ports); do
  while [ ! -c /dev/$port ]; do sleep 0.05; done
  chmod 600 /dev/$port
  serve /dev/$port $n &
  n=$((n+1))
done
wait
poweroff -f
`;

/** Joins Alpine's own start files, its small system and our script to what the kernel starts with. */
export function startFile({ drivers, system }) {
  const source = gunzipSync(system);
  const files = [];
  let inode = 1;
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
  return Buffer.concat([drivers, padding(drivers), ...files]);
}

const CLUSTER = 65_536;
/**
 * An empty disk that only grows when something is written to it, in QEMU's qcow2 format.
 * With `base`, it starts with the contents of another disk, which stays as it is.
 */
export function emptyDisk(gigabytes, base = "") {
  const size = BigInt(gigabytes) * 1024n ** 3n;
  const bytes = Buffer.alloc(CLUSTER * 4); // header, two tables of what is in use, and the map
  const name = Buffer.from(base);
  if (name.length > 1023) throw new Error("The path of the disk is too long.");
  bytes.write("QFI\xfb", 0, "latin1");
  bytes.writeUInt32BE(3, 4);
  bytes.writeBigUInt64BE(BigInt(name.length && 136), 8);
  bytes.writeUInt32BE(name.length, 16);
  bytes.writeUInt32BE(16, 20); // clusters of 2^16 bytes
  bytes.writeBigUInt64BE(size, 24);
  bytes.writeUInt32BE(Number(size / (512n * 1024n ** 2n)) || 1, 36);
  bytes.writeBigUInt64BE(BigInt(3 * CLUSTER), 40);
  bytes.writeBigUInt64BE(BigInt(CLUSTER), 48);
  bytes.writeUInt32BE(1, 56);
  bytes.writeUInt32BE(4, 96);
  bytes.writeUInt32BE(104, 100);
  if (name.length) {
    bytes.writeUInt32BE(0xe2792aca, 104); // the format of the base, so that QEMU never guesses
    bytes.writeUInt32BE(5, 108);
    bytes.write("qcow2", 112);
    name.copy(bytes, 136);
  }
  bytes.writeBigUInt64BE(BigInt(2 * CLUSTER), CLUSTER);
  for (let n = 0; n < 4; n++) bytes.writeUInt16BE(1, 2 * CLUSTER + n * 2);
  return bytes;
}

const within = (least, most, wanted) => Math.round(Math.min(most, Math.max(least, wanted)));
const own = (text) => text.replaceAll(",", ",,"); // a comma would begin QEMU's next option

/** The command line of QEMU. Paths are relative to the folder it starts in, whatever its name. */
export function options({ share, boot, disk, parts, port, secret, log }) {
  const drive = (file, serial, more) => [
    "-drive",
    `file=${own(file)},if=none,id=${serial},${more}`,
    "-device",
    `virtio-blk-pci,drive=${serial},serial=${serial}`,
  ];
  return [
    "-nodefaults",
    "-no-user-config",
    "-no-reboot",
    "-L",
    share,
    "-machine",
    "q35",
    "-accel",
    "whpx",
    "-accel",
    "tcg", // much slower, but it works on every computer
    "-cpu",
    "max",
    "-smp",
    String(within(1, 8, os.availableParallelism() / 2)),
    "-m",
    String(within(1536, 4096, os.totalmem() / 2 ** 20 / 5)),
    "-display",
    "none",
    "-kernel",
    `${boot}/vmlinuz`,
    "-initrd",
    `${boot}/start`,
    "-append",
    `console=ttyS0 quiet panic=1 ${port ? `manyrein=${secret}` : "manual"}`,
    "-device",
    "virtio-rng-pci",
    ...drive(`${boot}/drivers`, "drivers", "format=raw,readonly=on"),
    ...drive(disk, "system", `format=qcow2,discard=unmap,detect-zeroes=unmap${port ? "" : ",snapshot=on"}`),
    ...(parts ? drive(parts, "parts", "format=raw,readonly=on") : []),
    "-netdev",
    `user,id=net,ipv6=off,net=${NETWORK},host=${HOST},dns=${NAMES}`,
    "-device",
    "virtio-net-pci,netdev=net",
    ...(port
      ? [
          "-qmp",
          "stdio",
          "-serial",
          log ? `file:${own(log)}` : "none",
          "-device",
          "virtio-serial-pci,max_ports=31",
          ...Array.from({ length: LANES }, (_, n) => [
            "-chardev",
            `socket,id=lane${n},host=127.0.0.1,port=${port}`,
            "-device",
            `virtserialport,chardev=lane${n},name=lane${n}`,
          ]).flat(),
        ]
      : ["-serial", "stdio", "-monitor", "none"]),
  ];
}

export class Machine {
  #child;
  #server;
  #failed;
  #free = [];
  #waiting = []; // commands that wait for a free port
  #running = new Set(); // ends the wait for commands when the machine is gone
  #ender; // the port that ends commands on the others
  #asked = []; // questions to QEMU itself, in order
  #start = Promise.withResolvers();
  #linked = true;

  /** `setup`: see options(). `dir` is the folder all paths are relative to. */
  constructor(program, dir, setup) {
    const secret = randomBytes(20).toString("hex");
    let error = "";
    let count = 0;
    const log = setup.log && path.join(dir, setup.log);
    const fail = (why) => {
      const said = log && fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().slice(-300) : "";
      this.close(why ?? new Error(`Linux stopped. ${`${error}\n${said}`.trim().slice(-600)}`.trim()));
    };
    this.#start.promise.catch(() => {});
    // Without Windows' hypervisor a start takes minutes instead of a second.
    const timer = setTimeout(() => fail(new Error("Linux did not start in time.")), 600_000);
    this.#start.promise.then(
      () => clearTimeout(timer),
      () => clearTimeout(timer),
    );
    this.#server = net.createServer((socket) => {
      const lane = { socket, chunks: [], size: 0 };
      socket.on("error", () => {});
      socket.once("close", () => lane.number !== undefined && fail());
      socket.on("data", (bytes) => {
        if (lane.number !== undefined) return this.#read(lane, bytes);
        lane.chunks.push(bytes);
        const text = Buffer.concat(lane.chunks).toString("latin1");
        if (!text.includes("\n") && text.length < 100) return;
        const [said, number] = text.trim().split(" ");
        // Every program on this computer can connect here. Only the machine knows the word.
        if (said !== secret || !/^\d+$/.test(number ?? "")) return socket.destroy();
        Object.assign(lane, { number: Number(number), chunks: [] });
        if (lane.number === 0) this.#ender = lane;
        else this.#give(lane);
        if (++count < LANES) return;
        this.#server.close();
        this.#start.resolve();
      });
    });
    this.#server.once("error", fail);
    this.#server.listen(0, "127.0.0.1", () => {
      if (this.#failed) return this.#server.close();
      const child = (this.#child = spawn(
        program,
        options({ ...setup, port: this.#server.address().port, secret }),
        {
          env: { ...cleanEnv(process.env), TMP: dir, TEMP: dir },
          cwd: dir,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        },
      ));
      child.stdin.on("error", () => {});
      child.stderr.on("data", (data) => (error = (error + data).slice(-2000)));
      child.once("error", fail);
      child.once("exit", () => fail());
      createInterface({ input: child.stdout }).on("line", (line) => {
        const answer = JSON.parse(line);
        if ("return" in answer || "error" in answer) this.#asked.shift()?.(answer);
      });
      this.#ask("qmp_capabilities").catch(() => {});
    });
  }

  get ready() {
    return this.#start.promise;
  }

  #ask(execute, args) {
    return new Promise((resolve, reject) => {
      if (this.#failed) return reject(this.#failed);
      this.#asked.push(({ error }) => (error ? reject(new Error(error.desc)) : resolve()));
      this.#child.stdin.write(`${JSON.stringify({ execute, arguments: args })}\n`);
    });
  }

  /** Plugs the network cable in or pulls it. Nothing inside the machine can do that. */
  async link(on) {
    if (this.#linked === on) return;
    await this.#ask("set_link", { name: "net", up: on });
    this.#linked = on;
  }

  #give(lane) {
    const next = this.#waiting.shift();
    next ? next(lane) : this.#free.push(lane);
  }

  #read(lane, bytes) {
    if (!lane.done) return this.close(new Error("Linux sent something nobody asked for."));
    lane.chunks.push(bytes);
    lane.size += bytes.length;
    if (!lane.head) {
      const all = Buffer.concat(lane.chunks);
      const end = all.indexOf(10);
      if (end < 0 && all.length < 100) return;
      const [, code, out, err] = /^(\d+) (\d+) (\d+)\r?$/.exec(all.toString("latin1", 0, end)) ?? [];
      if (!code || Number(out) + Number(err) > LARGEST)
        return this.close(new Error("Linux sent an answer that cannot be read."));
      lane.head = { code: Number(code), out: Number(out), err: Number(err) };
      lane.chunks = [all.subarray(end + 1)];
      lane.size = all.length - end - 1;
    }
    const { code, out, err } = lane.head;
    if (lane.size < out + err) return;
    const all = Buffer.concat(lane.chunks);
    const { done } = lane;
    Object.assign(lane, { head: undefined, done: undefined, chunks: [], size: 0 });
    done({ code, stdout: all.subarray(0, out), stderr: all.subarray(out, out + err) });
  }

  #send(lane, script, input) {
    const answer = new Promise((resolve) => (lane.done = resolve));
    lane.socket.write(`${Buffer.byteLength(script)} ${input.length}\n${script}`);
    if (input.length) lane.socket.write(input);
    return answer;
  }

  /**
   * Runs a script as root outside of the chosen system. -> { code, stdout, stderr }. One that
   * takes too long or is no longer wanted is ended in there too, so its port is free again.
   */
  async run(script, { input = Buffer.alloc(0), timeout = 60_000, signal } = {}) {
    await this.ready;
    signal?.throwIfAborted();
    if (this.#failed) throw this.#failed;
    const gone = Promise.withResolvers();
    this.#running.add(gone);
    let lane;
    let isOver = false;
    const answer = new Promise((resolve) => {
      const free = this.#free.pop();
      free ? resolve(free) : this.#waiting.push(resolve);
    }).then((found) => {
      if (this.#failed) throw this.#failed;
      if (isOver) return this.#give(found); // nobody waits for it any more
      lane = found;
      return this.#send(lane, script, Buffer.from(input)).finally(() => this.#give(found));
    });
    answer.catch(() => {});
    const end = () => {
      isOver = true;
      if (!lane) return;
      const kill = `p=$(cat /run/lane/${lane.number}.pid) && kill -KILL -- -$p`;
      this.#ending = (this.#ending ?? Promise.resolve()).then(() =>
        this.#failed ? undefined : this.#send(this.#ender, kill, Buffer.alloc(0)),
      );
    };
    const stop = () => (end(), gone.reject(signal.reason));
    const timer = setTimeout(
      () => (end(), gone.resolve({ code: 124, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) })),
      timeout,
    );
    signal?.addEventListener("abort", stop, { once: true });
    try {
      return await Promise.race([answer, gone.promise]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      this.#running.delete(gone);
    }
  }
  #ending;

  /** Switches the machine off after everything is on its disk. */
  async shutDown() {
    const gone = new Promise((resolve) => this.#child.once("close", resolve));
    await this.#ask("quit").catch(() => {});
    await gone;
  }

  get stopped() {
    return Boolean(this.#failed);
  }

  /** Ends the machine at once. -> a promise for when its files are no longer in use */
  close(error = new Error("The Linux machine was closed.")) {
    if (!this.#failed) {
      this.#failed = error;
      this.#start.reject(error);
      for (const wait of this.#waiting.splice(0)) wait();
      for (const { reject } of this.#running) reject(error);
      for (const answer of this.#asked.splice(0)) answer({ error: { desc: error.message } });
    }
    if (this.#server.listening) this.#server.close();
    const child = this.#child;
    if (!child?.pid || child.exitCode !== null || child.signalCode) return Promise.resolve();
    const gone = new Promise((resolve) => child.once("close", resolve));
    child.kill();
    return gone;
  }
}
