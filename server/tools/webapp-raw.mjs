// Two things that an ordinary HTTP client cannot do: sending the same request many times at
// the same moment, and using a WebSocket. Both use connections opened by Target, so they
// stay in scope.
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { No } from "../reach.mjs";
import {
  checkHost,
  count,
  numbers,
  oneLine,
  readHeaders,
  record,
  sessionOf,
  textOf,
  trySend,
  withLogin,
} from "./webapp-traffic.mjs";

const PATIENCE = 20_000;
const LARGEST = 1_000_000; // max. bytes of one response or message

const isSecure = ({ protocol }) => protocol === "https:" || protocol === "wss:";

/** Opens a connection through Target, without its idle timeout. */
async function open(ctx, url) {
  const socket = await ctx.target.connect(url.hostname, Number(url.port) || (isSecure(url) ? 443 : 80), {
    secure: isSecure(url),
    ALPNProtocols: ["http/1.1"],
    timeout: 8000,
  });
  socket.setTimeout(0);
  socket.setNoDelay(true);
  // Node 24.24 resets about half of the TLS connections when http.request() takes one over right
  // after the handshake. 24.3 does not. After 20 ms it no longer happens.
  if (isSecure(url)) await sleep(50, undefined, { signal: ctx.signal });
  return socket;
}

/** Lets Node handle the HTTP, but over our own connection. */
const requestOver = (socket, { method = "GET", url, headers, signal }) =>
  http.request({
    createConnection: () => socket,
    method,
    path: url.pathname + url.search,
    headers: { host: url.host, ...headers },
    signal,
  });

async function readAll(response, most) {
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response) {
      chunks.push(chunk);
      size += chunk.length;
      if (size > most) break;
    }
  } catch {
    // The connection was cut. Use what arrived until then.
  }
  return Buffer.concat(chunks).subarray(0, most);
}

// ---------------------------------------------------------------- race

/** Sends a request on its own connection except for the last byte. -> { release, answer } */
function hold(socket, { method, url, headers, body, signal }) {
  const own = Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) => !["content-length", "transfer-encoding", "connection"].includes(name),
    ),
  );
  const length = (body.length || method !== "GET") && { "content-length": body.length };
  const request = requestOver(socket, {
    method,
    url,
    headers: { ...own, ...length, connection: "close" },
    signal,
  });
  let started;
  const answer = new Promise((resolve) => {
    request.on("error", ({ name, message }) => {
      const error = name === "AbortError" ? `no answer within ${PATIENCE / 1000} seconds` : message;
      resolve({ status: 0, headers: {}, bytes: Buffer.alloc(0), ms: 0, error });
    });
    request.on("response", async (response) => {
      const { statusCode: status, statusMessage: reason, headers: answered } = response;
      const bytes = await readAll(response, 200_000);
      resolve({ status, reason, headers: answered, bytes, ms: Math.round(performance.now() - started) });
    });
  });
  if (body.length > 1) request.write(body.subarray(0, -1));
  return {
    answer,
    release() {
      started = performance.now();
      request.end(body.subarray(-1));
    },
  };
}

const TELLING = /^(?:error|message|status|code|result|reason|detail|state)$/i;
/** A key for grouping similar responses: numbers and ids are ignored, the words of an error are not. */
function kindOf({ status, text }) {
  const plain = (key, value) =>
    typeof value === "number"
      ? 0
      : typeof value === "string"
        ? TELLING.test(key)
          ? value.replace(/\d+/g, "0")
          : ""
        : value;
  try {
    return `${status} ${JSON.stringify(JSON.parse(text), plain)}`;
  } catch {
    return `${status} ${/<title[^>]{0,100}>([^<]{0,200})/i.exec(text)?.[1] ?? text.slice(0, 200).replace(/\d+/g, "0")}`;
  }
}

export async function race(ctx, request, times) {
  const url = new URL(request.url);
  const headers = withLogin(sessionOf(ctx, request.session), url, request.headers);
  if (headers.host !== undefined) checkHost(headers.host, ctx.target);
  const body = Buffer.from(request.body ?? "");
  const sockets = await Promise.allSettled(Array.from({ length: times }, () => open(ctx, url)));
  const ready = sockets.flatMap(({ value }) => (value ? [value] : []));
  try {
    const broken = sockets.find(({ status }) => status === "rejected");
    if (broken)
      throw broken.reason instanceof No
        ? broken.reason
        : new Error(
            `${url.host} accepted only ${ready.length} of ${times} connections (${broken.reason.message}).`,
          );
    const signal = AbortSignal.any([AbortSignal.timeout(PATIENCE), ...(ctx.signal ? [ctx.signal] : [])]);
    const held = ready.map((socket) => hold(socket, { method: request.method, url, headers, body, signal }));
    await sleep(150, undefined, { signal }); // until everything except the last byte has arrived
    for (const { release } of held) release();
    const answers = await Promise.all(held.map(({ answer }) => answer));
    ctx.signal?.throwIfAborted();
    for (const answer of answers) {
      const type = String(answer.headers["content-type"] ?? "");
      const text = answer.error ? `(no answer) ${answer.error}` : textOf(answer.bytes, type);
      Object.assign(answer, {
        method: request.method,
        url: url.href,
        session: request.session,
        sent: { headers, body: request.body },
        type,
        text,
        length: answer.bytes.length,
      });
      answer.n = record(ctx, "race_requests", answer);
    }
    return describeRace(request, answers, await trySend(ctx, "race_requests", request, { learn: false }));
  } finally {
    for (const socket of ready) socket.destroy();
  }
}

function describeRace({ method, url }, answers, after) {
  const show = ({ status, error, text }) =>
    error ? `no answer (${error})` : `${status} ${oneLine(text, 100) || "(empty)"}`;
  const groups = [...Map.groupBy(answers, kindOf).values()].sort((a, b) => b.length - a.length);
  // The single request sent afterwards shows how the target answers once the limit is used up.
  const early = answers.filter(
    (answer) => !answer.error && answer.status < 400 && kindOf(answer) !== kindOf(after),
  );
  const judge = () => {
    if (after.error)
      return "Without an answer to the last one, nothing can be said. Check that the target still runs.";
    if (early.length > 1 && after.status !== 429) {
      return `Lead (high): ${early.length} of ${answers.length} got through together, and right after that the same request is answered differently. If it may work only once, looking and changing are not locked together.
To confirm: look at the result behind it (the balance, the list, the counter) and compare it with what one use may do.`;
    }
    if (early.length === 1) return "Exactly one got through. No sign of a missing lock.";
    if (answers.some((answer) => kindOf(answer) !== kindOf(after)))
      return "No sign of a missing lock in these answers.";
    return "One alone afterwards gets the same answer, so nothing here limits how often it works. That shows no race. If it should work only once, start from a state where it was not used yet.";
  };
  /** Two examples are enough to see whether a number counts up. */
  const describe = (group) => {
    const shown = [...new Set(group.map(show))];
    return `${group.length} x ${shown.slice(0, 2).join(" | ")}${shown.length > 2 ? " | …" : ""}`;
  };
  return [
    `${count(answers.length, "request")} at the same moment: ${method} ${url} (${numbers(answers.map(({ n }) => n))}).`,
    ...groups.map(describe),
    `One alone afterwards: ${show(after)}${after.n ? ` (#${after.n})` : ""}`,
    `\n${judge()}`,
  ].join("\n");
}

// ----------------------------------------------------------- WebSocket

const MOST_RECEIVED = 50;
const MOST_SENT = 20;
const LONGEST_SENT = 60_000; // bytes, so that two length bytes are enough
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"; // from RFC 6455

function frame(kind, content) {
  const bytes = Buffer.from(content);
  const head =
    bytes.length < 126
      ? [0x80 | kind, 0x80 | bytes.length]
      : [0x80 | kind, 0xfe, bytes.length >> 8, bytes.length & 255];
  const mask = randomBytes(4);
  return Buffer.concat([Buffer.from(head), mask, bytes.map((byte, i) => byte ^ mask[i % 4])]);
}

/** Takes the complete frames from the start of the buffer. -> { frames: [{ isLast, kind, data }], rest } */
export function takeFrames(bytes) {
  const frames = [];
  while (bytes.length >= 2) {
    let [size, at] = [bytes[1] & 0x7f, 2];
    if (size === 126) {
      if (bytes.length < 4) break;
      [size, at] = [bytes.readUInt16BE(2), 4];
    } else if (size === 127) {
      if (bytes.length < 10) break;
      [size, at] = [Number(bytes.readBigUInt64BE(2)), 10];
    }
    if (size > LARGEST) throw new Error("it announced a message larger than 1 MB");
    const mask = bytes[1] & 0x80 ? bytes.subarray(at, at + 4) : undefined;
    const start = at + (mask ? 4 : 0);
    if (bytes.length < start + size) break;
    const data = bytes.subarray(start, start + size);
    frames.push({
      isLast: Boolean(bytes[0] & 0x80),
      kind: bytes[0] & 0x0f,
      data: mask ? data.map((byte, i) => byte ^ mask[i % 4]) : data,
    });
    bytes = bytes.subarray(start + size);
  }
  return { frames, rest: bytes };
}

/** Listens until the time is over, enough messages arrived, or the other side closes. -> why it ended */
function listen(stream, head, { until, signal, onMessage }) {
  return new Promise((resolve, reject) => {
    let [rest, pings, message] = [Buffer.alloc(0), 0, { isBinary: false, parts: [], size: 0 }];
    const stop = () => {
      clearTimeout(timer);
      stream.off("data", take);
      signal?.removeEventListener("abort", onAbort);
    };
    const done = (why) => (stop(), resolve(why));
    const onAbort = () => (stop(), reject(signal.reason));
    const timer = setTimeout(done, until, "");
    signal?.addEventListener("abort", onAbort);
    const take = (chunk) => {
      let frames;
      try {
        ({ frames, rest } = takeFrames(Buffer.concat([rest, chunk])));
      } catch (error) {
        return done(error.message);
      }
      for (const { isLast, kind, data } of frames) {
        if (kind === 9 && ++pings < 100) stream.write(frame(10, data.subarray(0, 125)));
        if (kind === 8)
          return done(
            `the server closed it${data.length >= 2 ? ` (${data.readUInt16BE(0)}${data.length > 2 ? `, ${oneLine(data.subarray(2).toString("utf8"), 100)}` : ""})` : ""}`,
          );
        if (kind > 2) continue;
        if (kind) message = { isBinary: kind === 2, parts: [], size: 0 };
        if (data.length) message.parts.push(data);
        message.size += data.length;
        if (message.size > LARGEST) return done("it sent a message larger than 1 MB");
        if (isLast && onMessage(message.isBinary, Buffer.concat(message.parts)))
          return done(`${MOST_RECEIVED} messages came, that is enough`);
      }
    };
    stream.on("data", take);
    stream.on("close", () => done("the connection ended"));
    stream.on("error", () => done("the connection broke"));
    if (head.length) take(head);
  });
}

export async function chat(
  ctx,
  { url: address, messages = [], wait_ms: wanted = 2000, session, headers: given },
) {
  const url = URL.parse(address.trim().replace(/^http/i, "ws"));
  if (!url || !["ws:", "wss:"].includes(url.protocol) || url.username)
    throw new No(
      `"${address.slice(0, 100)}" is not an address of a WebSocket. Start it with ws:// or wss://.`,
    );
  url.hash = "";
  if (messages.length > MOST_SENT || messages.some((text) => Buffer.byteLength(text) > LONGEST_SENT))
    throw new No(`At most ${MOST_SENT} messages with ${LONGEST_SENT.toLocaleString("en")} bytes each.`);
  const wait = Math.min(20_000, Math.max(100, wanted));
  const web = new URL(url.href.replace(/^ws/, "http")); // cookies are matched by http and https
  const headers = { origin: web.origin, ...withLogin(sessionOf(ctx, session), web, readHeaders(given)) };
  if (headers.host !== undefined) checkHost(headers.host, ctx.target);

  const socket = await open(ctx, url);
  const started = performance.now();
  const entry = (more) =>
    record(ctx, "websocket_chat", {
      method: "GET",
      url: url.href,
      type: "websocket",
      ms: Math.round(performance.now() - started),
      session,
      sent: { headers, body: messages.join("\n") },
      ...more,
    });
  try {
    const key = randomBytes(16).toString("base64");
    const request = requestOver(socket, {
      url,
      headers: {
        ...headers,
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": key,
      },
    });
    const late = setTimeout(() => request.destroy(new Error("no answer within 10 seconds")), 10_000);
    const { response, stream, head } = await new Promise((resolve, reject) => {
      request.on("upgrade", (response, stream, head) => resolve({ response, stream, head }));
      request.on("response", (response) => resolve({ response }));
      request.on("error", (error) =>
        reject(
          ctx.signal?.aborted ? error : new Error(`${url.host} gave no usable answer (${error.message}).`),
        ),
      );
      request.end();
    }).finally(() => clearTimeout(late));
    if (!stream) {
      const bytes = await readAll(response, 100_000);
      const type = String(response.headers["content-type"] ?? "");
      const text = textOf(bytes, type);
      const n = entry({
        status: response.statusCode,
        type,
        length: bytes.length,
        headers: response.headers,
        text,
      });
      return `No WebSocket at ${url.href}: it answered ${response.statusCode} ${oneLine(response.statusMessage, 60)} instead of switching (#${n}).${text ? `\n${oneLine(text, 300)}` : ""}`;
    }
    const said = [];
    const received = [];
    const heard = listen(stream, head, {
      until: wait,
      signal: ctx.signal,
      onMessage(isBinary, bytes) {
        received.push(
          isBinary
            ? `(binary, ${bytes.length} bytes) ${bytes.subarray(0, 100).toString("hex")}`
            : bytes.toString("utf8"),
        );
        said.push(`< ${oneLine(received.at(-1), 500)}`);
        return received.length >= MOST_RECEIVED;
      },
    });
    for (const text of messages) {
      stream.write(frame(1, text));
      said.push(`> ${oneLine(text, 500)}`);
    }
    const why = await heard;
    if (!stream.destroyed)
      await Promise.race([
        new Promise((resolve) => stream.end(frame(8, Buffer.from([3, 232])), resolve)),
        sleep(300),
      ]); // 1000: normal closure
    const n = entry({
      status: 101,
      length: received.join("").length,
      headers: response.headers,
      text: received.join("\n"),
    });
    const isOdd =
      response.headers["sec-websocket-accept"] !==
      createHash("sha1")
        .update(key + GUID)
        .digest("base64");
    const isForeign = URL.parse(headers.origin)?.host !== web.host;
    return [
      `WebSocket ${url.href} open (#${n}): ${count(messages.length, "message")} sent, ${received.length} received${why ? `. It ended because ${why}` : ` in ${wait} ms`}.`,
      ...(isOdd ? ["The server's answer to the key is wrong, so it may not be a real WebSocket."] : []),
      ...(isForeign
        ? [
            `Lead (medium): it takes a connection with the foreign origin ${oneLine(headers.origin, 100)}. If it knows its users by cookies, any website can open it as whoever visits.`,
          ]
        : []),
      ...said,
    ].join("\n");
  } finally {
    socket.destroy();
  }
}
