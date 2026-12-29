// Checks which protections the headers of a response set, which are missing, and what they
// reveal. Every point is a lead: a header alone does not prove a vulnerability.
import { readPage } from "./webapp-page.mjs";
import {
  SIGNED_OUT,
  count,
  isLocal,
  line,
  numbers,
  oneLine,
  readPlace,
  send,
  trySend,
} from "./webapp-traffic.mjs";

const RANK = ["high", "medium", "low", "info"];
const STRANGER = "https://manyrein-check.example"; // .example is reserved, so nobody can own this name
const NAMES_SOFTWARE = [
  "server",
  "x-powered-by",
  "x-aspnet-version",
  "x-aspnetmvc-version",
  "x-generator",
  "x-php-version",
];
const PROTECT = [
  "strict-transport-security",
  "content-security-policy",
  "x-frame-options",
  "x-content-type-options",
  "referrer-policy",
  "permissions-policy",
  "cross-origin-opener-policy",
  "cross-origin-resource-policy",
  "cache-control",
];

const DIRECTIVES = new Set(
  `default-src script-src script-src-elem script-src-attr style-src style-src-elem style-src-attr img-src font-src connect-src media-src object-src
  frame-src child-src worker-src manifest-src prefetch-src fenced-frame-src base-uri form-action frame-ancestors navigate-to sandbox report-uri report-to
  upgrade-insecure-requests block-all-mixed-content require-trusted-types-for trusted-types plugin-types require-sri-for referrer`.split(
    /\s+/,
  ),
);
/** Hosts where anybody can publish a script, or that generate one on request. */
const SHARED = new RegExp(
  `(?:^|[/.])(?:${`jsdelivr.net unpkg.com cdnjs.cloudflare.com googleapis.com google.com gstatic.com googleusercontent.com cloudfront.net amazonaws.com
  azureedge.net blob.core.windows.net github.io githubusercontent.com gitlab.io herokuapp.com netlify.app vercel.app pages.dev workers.dev firebaseapp.com
  web.app jsfiddle.net esm.sh skypack.dev akamaihd.net yandex.ru yandex.net yastatic.net`
    .split(/\s+/)
    .join("|")
    .replaceAll(".", "\\.")})(?:[:/]|$)`,
);

const has = (value, pattern) => pattern.test(value ?? "");
const gap = (how, what, why) => ({ how, what, why });

// ------------------------------------------------ Content-Security-Policy

function readPolicy(policy) {
  const rules = new Map();
  for (const part of policy.toLowerCase().split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name && !rules.has(name)) rules.set(name, sources); // browsers use the first of two duplicates
  }
  return rules;
}

function* gapsOf(policy) {
  const rules = readPolicy(policy);
  for (const name of rules.keys())
    if (!DIRECTIVES.has(name))
      yield gap(
        "low",
        `CSP: "${oneLine(name, 40)}" is no directive`,
        "browsers ignore it, so it may be a typo",
      );
  const scripts = rules.get("script-src-elem") ?? rules.get("script-src") ?? rules.get("default-src");
  if (!scripts)
    return yield gap(
      "medium",
      "CSP: no script-src and no default-src",
      "it does not hold back an injected script",
    );

  const isMarked = scripts.some((source) => /^'(?:nonce-|sha\d{3}-)/.test(source));
  const isStrict = isMarked && scripts.includes("'strict-dynamic'"); // host names are ignored then
  const anywhere = isStrict
    ? []
    : scripts.filter((source) => /^(?:\*|https?:|https?:\/\/\*|data:|blob:|filesystem:)$/.test(source));
  const shared = isStrict ? [] : scripts.filter((source) => SHARED.test(source));
  if (scripts.includes("'unsafe-inline'") && !isMarked)
    yield gap(
      "medium",
      "CSP: script-src allows 'unsafe-inline'",
      "an injected script runs as if there were no policy",
    );
  if (anywhere.length)
    yield gap(
      "medium",
      `CSP: scripts may come from ${anywhere.join(" ")}`,
      "an attacker can load one from a place of their own",
    );
  if (shared.length)
    yield gap(
      "low",
      `CSP: scripts may come from ${shared.slice(0, 5).join(" ")}`,
      "anybody can put a script there, or have one made",
    );
  if (scripts.includes("'unsafe-eval'"))
    yield gap("low", "CSP: script-src allows 'unsafe-eval'", "text can be turned into code");
  if (!rules.has("object-src") && !rules.has("default-src"))
    yield gap("low", "CSP: no object-src", "plugins and embedded objects are not limited");
  if (isMarked && !rules.has("base-uri"))
    yield gap(
      "low",
      "CSP: no base-uri",
      "an injected <base> tag can send the page's own scripts to another host",
    );
  if (!rules.has("form-action"))
    yield gap("info", "CSP: no form-action", "an injected form may send its fields anywhere");
}

/**
 * Finds ways to bypass a Content-Security-Policy. -> [{ how, what, why }]
 * If there are several policies, all of them apply, so a gap only counts if every one has
 * it. Policies are separated by commas, which cannot occur inside one.
 */
export function weakSpots(value) {
  const [first = [], ...others] = value
    .split(",")
    .filter((policy) => policy.trim())
    .map((policy) => [...gapsOf(policy)]);
  return first.filter(({ what }) => others.every((gaps) => gaps.some((other) => other.what === what)));
}

const nonceOf = ({ headers }) => /'nonce-([^']{1,200})'/.exec(headers["content-security-policy"] ?? "")?.[1];

// ------------------------------------------------------- other headers

function* cookieGaps(cookie, isSafe) {
  const [pair, ...rest] = cookie.split(";");
  const [name, value] = [pair.split("=")[0].trim(), pair.slice(pair.indexOf("=") + 1).trim()];
  const flags = new Map(
    rest
      .map((part) => part.split("="))
      .map(([key, ...more]) => [key.trim().toLowerCase(), more.join("=").trim()]),
  );
  if (!value || flags.get("max-age") === "0") return; // this deletes a cookie
  const shown = `Cookie "${oneLine(name, 60)}"`;
  const isLogin =
    /sess|sid\b|auth|token|jwt|login|remember|user|sso|identity/i.test(name) || value.length >= 20;
  const missing = [
    !flags.has("httponly") && "HttpOnly (scripts can read it)",
    isSafe && !flags.has("secure") && "Secure (it also goes over http://)",
    !flags.has("samesite") && "SameSite (requests from other sites may carry it)",
  ].filter(Boolean);
  const how = !isLogin ? "info" : flags.has("httponly") ? "low" : "medium";
  if (missing.length)
    yield gap(
      how,
      `${shown} without ${missing.join(", ")}`,
      isLogin ? "it looks like a login" : "it does not look like a login",
    );
  if (has(flags.get("samesite"), /^none$/i) && !flags.has("secure"))
    yield gap("low", `${shown} has SameSite=None without Secure`, "browsers refuse it");
  if (flags.get("domain"))
    yield gap(
      isLogin ? "low" : "info",
      `${shown} is for all of ${oneLine(flags.get("domain"), 80)}`,
      "every host below that name gets it",
    );
  const isOwn = !name.startsWith("__Host-") || (!flags.has("domain") && flags.get("path") === "/");
  if (/^__(?:Host|Secure)-/.test(name) && (!flags.has("secure") || !isOwn))
    yield gap("low", `${shown} breaks the rules of its own name`, "browsers refuse it");
}

function* transportGaps({ headers, tls }, { isSafe, isHere }) {
  if (!isSafe && !isHere)
    yield gap("medium", "The answer came over http://", "anybody on the way can read and change it");
  if (!isSafe) return;
  if (tls && !tls.trusted && !isHere)
    yield gap(
      "medium",
      `The certificate is not trusted (${oneLine(tls.why ?? "unknown reason", 100)})`,
      "browsers warn, and people learn to click it away",
    );
  const value = headers["strict-transport-security"];
  if (!value) return yield gap("low", "No Strict-Transport-Security", "a first visit can be kept on http://");
  const age = Number(/max-age\s{0,5}=\s{0,5}"?(\d{1,12})/i.exec(value)?.[1] ?? 0);
  if (age < 15_552_000)
    yield gap(
      "low",
      `Strict-Transport-Security for ${Math.round(age / 86_400)} days`,
      "half a year is the usual least",
    );
  if (!/includesubdomains/i.test(value))
    yield gap(
      "info",
      "Strict-Transport-Security without includeSubDomains",
      "hosts below this one are not covered",
    );
}

function* pageGaps({ headers, text, url }) {
  const policy = headers["content-security-policy"] ?? "";
  const inPage = readPage(text, url).policy;
  if (policy || inPage) yield* weakSpots(policy || inPage);
  else if (headers["content-security-policy-report-only"])
    yield gap(
      "low",
      "Content-Security-Policy-Report-Only and no real policy",
      "it reports and blocks nothing",
    );
  else yield gap("low", "No Content-Security-Policy", "an injected script runs without hindrance");

  const framed = headers["x-frame-options"];
  const limitsFrames = policy.split(",").some((one) => readPolicy(one).has("frame-ancestors")); // frame-ancestors is ignored in a meta tag
  if (!framed && !limitsFrames)
    yield gap(
      "low",
      "No X-Frame-Options and no frame-ancestors",
      "another site can show this page in a frame and catch clicks",
    );
  else if (!limitsFrames && !/^\s*(?:deny|sameorigin)\s*$/i.test(framed))
    yield gap(
      "low",
      `X-Frame-Options: ${oneLine(framed, 60)}`,
      "browsers do not know that value and ignore it",
    );

  const referrer = headers["referrer-policy"];
  if (has(referrer, /unsafe-url|no-referrer-when-downgrade/i))
    yield gap(
      "low",
      `Referrer-Policy: ${oneLine(referrer, 60)}`,
      "other sites learn whole addresses with their parameters",
    );
  const missing = ["referrer-policy", "permissions-policy", "cross-origin-opener-policy"].filter(
    (name) => !headers[name],
  );
  if (missing.length)
    yield gap(
      "info",
      `No ${missing.join(", ")}`,
      "each closes a smaller gap: addresses in Referer, camera and location, windows of other sites",
    );
}

/** Checks what other websites may do with this response, based on requests with three made-up origins. */
function* corsGaps(answers, hasSession) {
  const allowedBy = ({ headers }) => headers["access-control-allow-origin"];
  const [stranger] = answers;
  if (allowedBy(stranger) === "*")
    yield gap(
      hasSession ? "low" : "info",
      `Access-Control-Allow-Origin: * (#${stranger.n})`,
      "any website may read this, though without the visitor's login",
    );
  // If any origin is allowed, the other two are as well.
  for (const answer of allowedBy(stranger) === STRANGER ? [stranger] : answers) {
    const { origin, headers, n, status } = answer;
    if (allowedBy(answer) !== origin) continue;
    const who =
      {
        [STRANGER]: "a site that nobody knows",
        null: 'the origin "null", which any website can take on with a sandboxed frame',
      }[origin] ?? `${origin}, which only starts like the real one`;
    if (headers["access-control-allow-credentials"] === "true")
      yield gap(
        "high",
        `CORS allows ${who} (#${n}, status ${status}, Access-Control-Allow-Credentials: true)`,
        "any website can read this answer as the user who visits it",
      );
    else
      yield gap(
        "low",
        `CORS allows ${who} (#${n}, status ${status})`,
        "any website may read this, though without the visitor's login",
      );
    if (!has(headers.vary, /\borigin\b|\*/i))
      yield gap(
        "low",
        "Access-Control-Allow-Origin follows the caller, but there is no Vary: Origin",
        "a cache may give one site's answer to another",
      );
  }
}

function* methodGaps({ headers, n }) {
  const said =
    `${headers.allow ?? ""},${headers["access-control-allow-methods"] ?? ""}`
      .toUpperCase()
      .match(/[A-Z]{3,20}/g) ?? [];
  const offered = (names) => names.filter((name) => said.includes(name)).join(", ");
  const [odd, strong] = [offered(["TRACE", "TRACK", "CONNECT"]), offered(["PUT", "PATCH", "DELETE"])];
  if (odd)
    yield gap(
      "low",
      `OPTIONS offers ${odd} (#${n})`,
      "it can repeat headers or forward requests. Only its word, not tried",
    );
  if (strong)
    yield gap("info", `OPTIONS offers ${strong} (#${n})`, "see who may use them. Only its word, not tried");
}

function* cacheGaps({ headers, status }, hasSession) {
  if (status !== 200 || !(hasSession || headers["set-cookie"])) return;
  const rule = headers["cache-control"] ?? "";
  const whose = hasSession ? "is for a signed-in user" : "sets a cookie";
  if (hasSession && has(`${headers["x-cache"]} ${headers["cf-cache-status"]}`, /\bhit\b/i))
    yield gap(
      "medium",
      "A shared cache answered a signed-in request",
      "one user may get the page of another",
    );
  else if (/\bpublic\b|s-maxage=[1-9]/i.test(rule))
    yield gap(
      "medium",
      `Cache-Control: ${oneLine(rule, 80)}, although the answer ${whose}`,
      "a shared cache may hand it to somebody else",
    );
  else if (hasSession && !/no-store|private/i.test(rule))
    yield gap(
      "low",
      rule ? `Cache-Control: ${oneLine(rule, 80)}` : "No Cache-Control on an answer for a signed-in user",
      "without no-store or private, caches on the way may keep it",
    );
}

function* otherGaps({ headers }, hasSession) {
  if (!has(headers["x-content-type-options"], /^\s*nosniff\s*$/i))
    yield gap(
      "low",
      "No X-Content-Type-Options: nosniff",
      "a browser may take an upload for a script or a page",
    );
  if (hasSession && !headers["cross-origin-resource-policy"])
    yield gap(
      "info",
      "No Cross-Origin-Resource-Policy on an answer for a signed-in user",
      "other sites can load it, though not read it",
    );
  if (headers["x-debug-token"] || headers["x-debug-token-link"])
    yield gap("medium", "x-debug-token", "the debug tools of Symfony are on. Look at /_profiler");
  for (const name of NAMES_SOFTWARE) {
    const hasVersion = has(headers[name], /\d/);
    if (headers[name] && (hasVersion || name !== "server"))
      yield gap(
        hasVersion ? "low" : "info",
        `${name}: ${oneLine(headers[name], 80)}`,
        "it tells which known holes to look up",
      );
  }
}

// ----------------------------------------------------------------- all

export async function checkHeaders(ctx, { url, session }) {
  const options = { max: 300_000, learn: false };
  const answer = await send(
    ctx,
    "check_headers",
    { url: readPlace(url).href, session },
    { ...options, learn: true, follow: 3 },
  );
  const { hostname, protocol } = new URL(answer.url);
  const place = { isSafe: protocol === "https:", isHere: isLocal(hostname) };
  const isPage = /html/i.test(answer.type);
  const hasSession = Boolean(session && session !== SIGNED_OUT);
  const ask = (more) => trySend(ctx, "check_headers", { url: answer.url, session, ...more }, options);
  const cors = [];
  for (const origin of [STRANGER, "null", `${protocol}//${hostname}.manyrein-check.example`])
    cors.push({ origin, ...(await ask({ headers: { origin } })) });
  const offers = await ask({
    method: "OPTIONS",
    headers: { origin: STRANGER, "access-control-request-method": "PUT" },
  });

  const nonce = nonceOf(answer);
  const all = [...answer.hops, answer];
  const gaps = [
    ...corsGaps(cors, hasSession),
    ...transportGaps(answer, place),
    ...(isPage ? pageGaps(answer) : []),
    ...(nonce && cors.some((other) => nonceOf(other) === nonce)
      ? [gap("medium", "CSP: the nonce is the same in several answers", "an attacker can read it and use it")]
      : []),
    ...all.flatMap(({ headers }) =>
      (headers["set-cookie"] ?? []).slice(0, 30).flatMap((cookie) => [...cookieGaps(cookie, place.isSafe)]),
    ),
    ...cacheGaps(answer, hasSession),
    ...methodGaps(offers),
    ...otherGaps(answer, hasSession),
  ].sort((a, b) => RANK.indexOf(a.how) - RANK.indexOf(b.how));
  const set = PROTECT.filter((name) => answer.headers[name]).map(
    (name) => `${name}: ${oneLine(answer.headers[name], 120)}`,
  );
  const asked = numbers([...all, ...cors, offers].map(({ n }) => n));
  return [
    ...all.map(line),
    ...(answer.stopped ? [`Not followed: ${answer.stopped}`] : []),
    gaps.length ? `\n${count(gaps.length, "lead")}, worst first:` : "\nNo leads.",
    ...gaps.map(({ how, what, why }) => `- ${how}: ${what}. ${why[0].toUpperCase()}${why.slice(1)}.`),
    ...(set.length ? [`\nSet: ${set.join("; ")}`] : []),
    `Looked at with ${asked}: as it is, as three foreign origins, and with OPTIONS.${isPage ? "" : " It is no HTML page, so headers for pages were not asked for."}`,
  ].join("\n");
}
