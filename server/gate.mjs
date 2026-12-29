// Proxy for the browsers that models use. A browser resolves names by itself, so checking a
// name beforehand says nothing about where it really connects. Here one place resolves the
// name, checks the addresses, and connects to exactly those. It is an ordinary web proxy on
// localhost, one per browser profile.
import { randomBytes } from "node:crypto";
import http from "node:http";
import net from "node:net";
import { inScope } from "./policy.mjs";
import { isPrivate, pinned } from "./reach.mjs";

const READING = ["GET", "HEAD", "OPTIONS"];
const bare = (host) => host.replace(/^\[|\]$/g, "").toLowerCase();
const portOf = ({ port, protocol }) => Number(port) || (/^(?:https|wss):$/.test(protocol) ? 443 : 80);

/**
 * Returns why a page may not send this request, as far as the request itself shows, or
 * undefined if it is fine.
 * rules: `domains` is the scope of an engagement, `passive` its look-only setting, `local`
 * the local addresses this task may use, and `closed` those that only another task may use.
 */
export function refusal({ url, method = "GET" }, { domains, passive, local = [], closed = [] }) {
  const parts = URL.parse(url);
  if (["data:", "blob:", "about:"].includes(parts?.protocol)) return undefined;
  if (!/^(?:https?|wss?):$/.test(parts?.protocol)) return "Only web addresses can be opened.";
  const name = bare(parts.hostname);
  if (domains) {
    if (!inScope(domains, name)) return "It is not in the scope of the engagement.";
    return passive && !READING.includes(method)
      ? `This engagement is look-only, so no ${method} is sent.`
      : undefined;
  }
  const place = `${name}:${portOf(parts)}`;
  if (local.includes(place)) return undefined;
  const isInside = net.isIP(name) ? isPrivate(name) : /(?:^|\.)localhost$/.test(name);
  return isInside || closed.includes(place) ? "It is on this computer or in your own network." : undefined;
}

const HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "proxy-authenticate",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
/** The raw headers without the hop-by-hop ones. */
const onward = (raw) =>
  raw.flatMap((name, n) => (n % 2 || HOP.has(name.toLowerCase()) ? [] : [name, raw[n + 1]]));

/**
 * Starts the proxy. `addressesOf(host, port)` returns the addresses to use, or throws the
 * reason why not. `refused(host, port, why)` is called for every host that was not reached.
 * -> { port, name, password, close }
 */
export async function openGate({ addressesOf, refused }) {
  const [name, password] = ["browser", randomBytes(18).toString("base64url")];
  // Every program on this computer can reach this port, even one that is not allowed to go
  // online, so the proxy needs a password.
  const pass = `Basic ${Buffer.from(`${name}:${password}`).toString("base64")}`;
  const agent = new http.Agent({ keepAlive: true, maxSockets: 12, timeout: 60_000 });

  const allowed = async (host, port) => {
    try {
      return pinned(await addressesOf(host, port));
    } catch (error) {
      refused(host, port, error.message);
    }
  };
  const missed = (host, port, error) =>
    refused(host, port, `Nothing answers there (${error.code ?? error.message}).`);

  const server = http.createServer(async (request, response) => {
    if (request.headers["proxy-authorization"] !== pass)
      return void response.writeHead(407, { "proxy-authenticate": 'Basic realm="Manyrein"' }).end();
    const url = URL.parse(request.url);
    const say = (status, text) =>
      response.headersSent
        ? response.destroy()
        : response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(text);
    if (url?.protocol !== "http:") return void say(400, "This is not a web address.");
    const [host, port] = [bare(url.hostname), portOf(url)];
    const lookup = await allowed(host, port);
    if (!lookup) return void say(403, `${host} is blocked.`);
    const out = http.request(
      {
        host,
        port,
        lookup,
        agent,
        method: request.method,
        path: url.pathname + url.search,
        headers: onward(request.rawHeaders),
        setHost: false,
      },
      (answer) => {
        response.writeHead(answer.statusCode, answer.statusMessage, onward(answer.rawHeaders));
        answer.pipe(response);
        answer.on("error", () => response.destroy());
      },
    );
    out.on("error", (error) => (missed(host, port, error), say(502, `Nothing answers at ${host}:${port}.`)));
    response.on("close", () => out.destroy());
    request.pipe(out);
  });

  server.on("connect", async (request, socket, head) => {
    socket.on("error", () => {});
    const end = (line, more = "") =>
      socket.end(`HTTP/1.1 ${line}\r\n${more}Content-Length: 0\r\nConnection: close\r\n\r\n`);
    if (request.headers["proxy-authorization"] !== pass)
      return end("407 Proxy Authentication Required", 'Proxy-Authenticate: Basic realm="Manyrein"\r\n');
    const url = URL.parse(`http://${request.url}`);
    if (!url) return end("400 Bad Request");
    const [host, port] = [bare(url.hostname), portOf(url)];
    const lookup = await allowed(host, port);
    if (!lookup) return end("403 Forbidden");
    if (socket.destroyed) return;
    const out = net.connect({ host, port, lookup, autoSelectFamily: true });
    let isOpen = false;
    out.once("connect", () => {
      isOpen = true;
      socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
      if (head.length) out.write(head);
      socket.pipe(out).pipe(socket);
    });
    out.on("error", (error) => isOpen || (missed(host, port, error), end("502 Bad Gateway")));
    out.on("close", () => isOpen && socket.destroy());
    socket.on("close", () => out.destroy());
  });
  server.on("clientError", (_error, socket) => socket.destroy());

  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  server.unref();
  return {
    port: server.address().port,
    name,
    password,
    close: () => (server.closeAllConnections(), server.close(), agent.destroy()),
  };
}
