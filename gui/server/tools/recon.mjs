// What a target looks like from outside. Everything here stays in the scope of an engagement.
import net from "node:net";
import { No } from "../reach.mjs";

const MAX_PORTS = 1000;

export function parsePorts(text) {
  const ports = new Set();
  for (const part of String(text).split(",")) {
    const [, from, to = from] = part.trim().match(/^(\d+)(?:-(\d+))?$/) ?? [];
    if (!from || +from < 1 || +to > 65535 || +from > +to) throw new No(`"${part.trim()}" is not a port or range.`);
    for (let port = +from; port <= +to; port++) ports.add(port);
    if (ports.size > MAX_PORTS) throw new No(`At most ${MAX_PORTS} ports per check.`);
  }
  return [...ports];
}

const isOpen = (address, port) =>
  new Promise((resolve) => {
    const socket = net.connect({ host: address, port, timeout: 2500 });
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.on("connect", () => done(true));
    socket.on("timeout", () => done(false));
    socket.on("error", () => done(false));
  });

const AT_ONCE = 25; // gentle enough for fragile targets

export default {
  id: "recon",
  name: "Map a target",
  icon: "target",
  about: "Finds out what a target offers: names, ports, encryption, technology. Only hosts in the scope of an engagement.",
  when: ({ engagement }) => (engagement ? "always" : "off"),
  tools: [
    {
      id: "check_ports",
      name: "Check ports",
      about: "Finds the open TCP ports of a host in scope, gently.",
      description: "Check which TCP ports are open on one in-scope host. Use this instead of nmap, which gives false results in this sandbox.",
      input: { host: { type: "string" }, ports: { type: "string", description: "For example 22,80,443,8000-8100" } },
      required: ["host", "ports"],
      reach: "target",
      sample: { host: "127.0.0.1", ports: "22,80,443,8000-8100" },
      expect: /Checked 104 TCP ports/,
      shown: ({ host, ports }) => `${host} ${ports}`,
      async run({ host, ports: wanted }, { target, signal }) {
        if (target.engagement.passive) throw new No("This engagement is look-only. Port checks are not allowed.");
        const [{ address }] = await target.addresses(host);
        const ports = parsePorts(wanted);
        const open = [];
        for (let i = 0; i < ports.length; i += AT_ONCE) {
          signal?.throwIfAborted();
          const batch = ports.slice(i, i + AT_ONCE);
          const results = await Promise.all(batch.map((port) => isOpen(address, port)));
          open.push(...batch.filter((_, n) => results[n]));
        }
        return `${host} (${address}): ${open.length ? `open: ${open.join(", ")}` : "none open"}. Checked ${ports.length} TCP ports.`;
      },
    },
  ],
};
