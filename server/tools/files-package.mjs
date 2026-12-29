// Detects the kind of package in an archive and what it may do once installed: Android and
// iOS apps, Java archives, packages of npm, Python and NuGet, browser extensions.
import {
  count,
  certificatesIn,
  decodeText,
  line,
  many,
  nameOf,
  numbersIn,
  sizeText,
  some,
  wideTextAt,
} from "./files-bytes.mjs";
import { textOf, xmlTokens } from "./files-xml.mjs";

const TEXT = 4 << 20; // max. bytes read of one metadata file
const LONGEST = 100_000; // max. characters of one string in it

const isDate = (value) => value instanceof Date;
/**
 * One value as text. Lists and objects are not converted, because a file can give them a
 * "toString" that throws.
 */
const word = (value) =>
  Buffer.isBuffer(value)
    ? `(${many(value.length, "byte")})`
    : value !== null && typeof value === "object" && !isDate(value)
      ? "(a list)"
      : String(value);
const words = (value) => [value].flat().map(word).join(", ");
const json = (value) => {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "(too many lists inside each other)";
  }
};

// ------------------------------------------------------- property lists

/** Parses a binary property list. The limits stop lists that contain themselves. */
function readBinaryPlist(bytes) {
  if (bytes.toString("latin1", 0, 7) !== "bplist0" || bytes.length < 40) return undefined;
  const { u8, u16, u32, u64, double } = numbersIn(bytes, false);
  const end = bytes.length - 32;
  const [offsetSize, refSize, objects, top, table] = [
    u8(end + 6),
    u8(end + 7),
    u64(end + 8),
    u64(end + 16),
    u64(end + 24),
  ];
  const whole = (at, size) => {
    let value = 0;
    for (let i = 0; i < Math.min(size, 16); i++) value = value * 256 + u8(at + i);
    return value;
  };
  let left = 50_000;
  const read = (n, depth) => {
    if (!(n < objects) || depth > 40 || --left < 0) return "…";
    const at = whole(table + n * offsetSize, offsetSize);
    if (at >= end) return "…";
    const [kind, low] = [u8(at) >> 4, u8(at) & 15];
    const long = low === 15 && kind >= 4;
    const intSize = long ? 2 ** (u8(at + 1) & 15) : 0;
    const size = Math.min(long ? whole(at + 2, intSize) : low, bytes.length);
    const start = at + 1 + (long ? 1 + intSize : 0);
    const refs = (from) =>
      Array.from({ length: Math.min(size, left, Math.floor((end - start) / (refSize || 1))) }, (_, i) =>
        whole(from + i * refSize, refSize),
      );
    if (kind === 0) return low === 8 ? false : low === 9 ? true : null;
    if (kind === 1)
      return low > 3
        ? whole(at + 1, 2 ** low)
        : low === 3
          ? Number(at + 9 <= end ? bytes.readBigInt64BE(at + 1) : 0)
          : whole(at + 1, 2 ** low);
    if (kind === 2) return low === 2 ? (at + 5 <= end ? bytes.readFloatBE(at + 1) : 0) : double(at + 1);
    if (kind === 3) return new Date(Math.min(8e15, (double(at + 1) + 978_307_200) * 1000)); // seconds since 2001-01-01
    if (kind === 4) return bytes.subarray(start, start + size);
    left -= size >> 5; // many references can point to the same long text
    if (kind === 5) return bytes.toString("latin1", start, start + Math.min(size, LONGEST));
    if (kind === 6) return wideTextAt(bytes, start, Math.min(size, LONGEST), false);
    if (kind === 8) return u32(at + 1) || u16(at + 1) || u8(at + 1);
    if (kind === 10 || kind === 12) return refs(start).map((ref) => read(ref, depth + 1));
    if (kind === 13)
      return Object.fromEntries(
        refs(start).map((ref, i) => [
          word(read(ref, depth + 1)).slice(0, 500),
          read(whole(start + (size + i) * refSize, refSize), depth + 1),
        ]),
      );
    return "…";
  };
  return read(top, 0);
}

function readXmlPlist(xml) {
  const root = [];
  const open = [{ list: root }];
  let text = "";
  let made = 0;
  const add = (value) => {
    const into = open.at(-1);
    if (into.list) into.list.push(value);
    else if (into.key !== undefined) {
      Object.defineProperty(into.map, into.key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true,
      }); // the key can be "__proto__"
      into.key = undefined;
    }
  };
  for (const token of xmlTokens(xml)) {
    if (token.text !== undefined) text += token.text;
    if (!token.tag || ++made > 100_000) continue;
    const { tag, close, empty } = token;
    if (tag === "dict" || tag === "array") {
      if (close) {
        if (open.length > 1) open.pop();
      } else {
        const next = tag === "dict" ? { map: {} } : { list: [] };
        add(next.map ?? next.list);
        if (!empty && open.length < 60) open.push(next);
      }
    } else if (tag === "true" || tag === "false") add(tag === "true");
    else if (close || empty) {
      if (tag === "key" && open.at(-1).map) open.at(-1).key = text.slice(0, 500);
      if (tag === "string") add(text);
      if (tag === "integer" || tag === "real") add(Number(text));
      if (tag === "date") add(new Date(text.trim()));
      if (tag === "data") add(Buffer.from(text, "base64"));
    }
    text = "";
  }
  return root[0];
}

/** Parses a binary or XML property list, or returns undefined. */
export function readPlist(bytes) {
  if (bytes.toString("latin1", 0, 7) === "bplist0") return readBinaryPlist(bytes);
  const text = decodeText(bytes.subarray(0, TEXT));
  return text.includes("<plist") ? readXmlPlist(text) : undefined;
}

/** Formats plain values as indented lines. */
export function plainLines(value, indent = "") {
  if (Buffer.isBuffer(value)) return [`${indent}(${many(value.length, "byte")})`];
  if (value === null || typeof value !== "object" || isDate(value))
    return [
      `${indent}${line(isDate(value) ? (Number.isNaN(+value) ? "impossible date" : value.toISOString()) : String(value), 1000)}`,
    ];
  const entries = Array.isArray(value)
    ? value.map((item) => ["-", item])
    : Object.entries(value).map(([key, item]) => [`${line(key, 200)}:`, item]);
  if (!entries.length) return [`${indent}(empty)`];
  return entries.flatMap(([key, item]) =>
    item !== null &&
    typeof item === "object" &&
    !Buffer.isBuffer(item) &&
    !isDate(item) &&
    Object.keys(item).length
      ? [`${indent}${key}`, ...plainLines(item, `${indent}  `)]
      : [`${indent}${key} ${plainLines(item)[0]}`],
  );
}

// ----------------------------------------------------- binary Android XML

// Android uses these resource ids, not the attribute names in the file.
const ATTRIBUTES = {
  0x01010000: "theme",
  0x01010001: "label",
  0x01010002: "icon",
  0x01010003: "name",
  0x01010006: "permission",
  0x01010007: "readPermission",
  0x01010008: "writePermission",
  0x01010009: "protectionLevel",
  0x0101000b: "sharedUserId",
  0x0101000c: "hasCode",
  0x0101000d: "persistent",
  0x0101000e: "enabled",
  0x0101000f: "debuggable",
  0x01010010: "exported",
  0x01010011: "process",
  0x01010012: "taskAffinity",
  0x01010018: "authorities",
  0x0101001b: "grantUriPermissions",
  0x0101001c: "priority",
  0x0101001d: "launchMode",
  0x01010024: "value",
  0x01010025: "resource",
  0x01010026: "mimeType",
  0x01010027: "scheme",
  0x01010028: "host",
  0x01010029: "port",
  0x0101002a: "path",
  0x0101002b: "pathPrefix",
  0x0101002c: "pathPattern",
  0x0101020c: "minSdkVersion",
  0x0101021b: "versionCode",
  0x0101021c: "versionName",
  0x01010270: "targetSdkVersion",
  0x01010271: "maxSdkVersion",
  0x01010272: "testOnly",
  0x01010280: "allowBackup",
  0x010104eb: "fullBackupContent",
  0x010104ec: "usesCleartextTraffic",
  0x010104ee: "autoVerify",
  0x01010527: "networkSecurityConfig",
};

/** -> { name, attributes, children } */
function readAxml(bytes) {
  const { u8, u16, u32, i32 } = numbersIn(bytes);
  if (u32(0) !== 0x00080003 && !(u16(0) === 3 && u16(2) === 8)) return undefined;
  let string = () => "";
  let ids = [];
  const budget = { letters: 10_000_000, attributes: 200_000 };
  const root = { name: "", attributes: {}, children: [] };
  const open = [root];
  let nodes = 0;
  const attributeName = (index) =>
    ATTRIBUTES[ids[index]] ?? (string(index) || `0x${(ids[index] ?? index).toString(16)}`);
  const value = (type, data, raw) => {
    if (type === 3 || (raw !== 0xffffffff && type === 0)) return string(type === 3 ? data : raw);
    if (type === 0x12) return data ? "true" : "false";
    if (type === 0x10) return String(data | 0);
    if (type === 1 || type === 2) return `${type === 1 ? "@" : "?"}0x${data.toString(16)}`;
    return `0x${data.toString(16)}`;
  };
  for (let at = 8, chunks = 0; at + 8 <= bytes.length && chunks < 200_000; chunks++) {
    const [type, size] = [u16(at), u32(at + 4)];
    if (size < 8) break;
    if (type === 1) string = stringPool(bytes.subarray(at, at + size), budget);
    if (type === 0x0180)
      ids = Array.from({ length: Math.min((size - 8) / 4, 5000) }, (_, i) => u32(at + 8 + i * 4));
    if (type === 0x0102 && nodes < 50_000) {
      nodes++;
      const node = { name: string(u32(at + 20)), attributes: {}, children: [] };
      const [start, step, total] = [
        at + 16 + u16(at + 24),
        Math.max(20, u16(at + 26)),
        Math.min(u16(at + 28), 500),
      ];
      for (let i = 0; i < total && start + (i + 1) * step <= at + size && budget.attributes-- > 0; i++) {
        const from = start + i * step;
        node.attributes[attributeName(u32(from + 4))] = value(u8(from + 15), u32(from + 16), u32(from + 8));
      }
      open.at(-1).children.push(node);
      if (open.length < 100) open.push(node);
    }
    if (type === 0x0103 && open.length > 1) open.pop();
    if (type === 0x0104) open.at(-1).children.push({ text: string(i32(at + 16)) });
    at += size;
  }
  return root.children[0];
}

/** Strings are decoded on demand, because thousands of them can point to the same place. */
function stringPool(bytes, budget) {
  const { u8, u16, u32 } = numbersIn(bytes);
  const [total, isUtf8, start] = [u32(8), Boolean(u32(16) & 0x100), u32(20)];
  const known = new Map();
  const cut = (size) => {
    const letters = Math.min(size, 5000, Math.max(0, budget.letters));
    budget.letters -= letters;
    return letters;
  };
  const read = (index) => {
    let at = start + u32(28 + index * 4);
    if (!isUtf8) {
      const size = u16(at) & 0x8000 ? ((u16(at) & 0x7fff) << 16) | u16(at + 2) : u16(at);
      at += u16(at) & 0x8000 ? 4 : 2;
      return bytes.subarray(at, at + cut(size) * 2).toString("utf16le");
    }
    at += u8(at) & 0x80 ? 2 : 1; // the length in characters comes first, then in bytes
    const size = u8(at) & 0x80 ? ((u8(at) & 0x7f) << 8) | u8(at + 1) : u8(at);
    at += u8(at) & 0x80 ? 2 : 1;
    return bytes.toString("utf8", at, at + cut(size));
  };
  return (index) => {
    if (!(index < total)) return "";
    if (!known.has(index)) known.set(index, read(index)); // cached, because many nodes can refer to the same long text
    return known.get(index);
  };
}

/** `budget.left`: characters that may still be written. */
function axmlText(node, indent = "", budget = { left: 1_000_000 }) {
  if (budget.left < 0) return "";
  budget.left -= indent.length + 10;
  if (node.text !== undefined) return `${indent}${line(node.text, 1000)}\n`;
  let attributes = "";
  for (const [name, value] of Object.entries(node.attributes)) {
    const text = ` ${line(name, 100)}="${line(value, 500)}"`;
    if ((budget.left -= text.length) < 0) break;
    attributes += text;
  }
  const inside = node.children.map((child) => axmlText(child, `${indent}  `, budget)).join("");
  return `${indent}<${line(node.name, 100)}${attributes}${inside ? `>\n${inside}${indent}</${line(node.name, 100)}>` : "/>"}\n`;
}

/** Converts binary formats that have a text form, or returns undefined. */
export function readable(bytes) {
  const xml = readAxml(bytes);
  if (xml) return axmlText(xml);
  const list = bytes.toString("latin1", 0, 7) === "bplist0" ? readBinaryPlist(bytes) : undefined;
  return list === undefined ? undefined : plainLines(list).join("\n");
}

// -------------------------------------------------------------- Android

const DANGEROUS =
  /\.(?:READ_SMS|SEND_SMS|RECEIVE_SMS|READ_CONTACTS|WRITE_CONTACTS|READ_CALL_LOG|PROCESS_OUTGOING_CALLS|CALL_PHONE|RECORD_AUDIO|CAMERA|ACCESS_(?:FINE|COARSE|BACKGROUND)_LOCATION|READ_PHONE_STATE|READ_PHONE_NUMBERS|SYSTEM_ALERT_WINDOW|REQUEST_INSTALL_PACKAGES|DELETE_PACKAGES|MANAGE_EXTERNAL_STORAGE|QUERY_ALL_PACKAGES|BIND_ACCESSIBILITY_SERVICE|BIND_DEVICE_ADMIN|BIND_NOTIFICATION_LISTENER_SERVICE|WRITE_SETTINGS|PACKAGE_USAGE_STATS|GET_ACCOUNTS|READ_CALENDAR|BODY_SENSORS|MANAGE_ACCOUNTS|USE_FULL_SCREEN_INTENT)$/;
const FRAMEWORKS = [
  [/^assets\/index\.android\.bundle$/, "React Native"],
  [/libflutter\.so$/, "Flutter"],
  [/^assets\/www\/cordova\.js$/, "Cordova"],
  [/^assets\/(?:public|capacitor)/, "Capacitor"],
  [/^assemblies\/|libmonodroid\.so$/, "Xamarin or .NET"],
  [/libunity\.so$/, "Unity"],
  [/^assets\/www\//, "web pages"],
];

function manifestFacts(root) {
  const app = root.children.find(({ name }) => name === "application") ?? { attributes: {}, children: [] };
  const sdk = root.children.find(({ name }) => name === "uses-sdk")?.attributes ?? {};
  const [min, target] = [
    Number(sdk.minSdkVersion) || 1,
    Number(sdk.targetSdkVersion) || Number(sdk.minSdkVersion) || 1,
  ];
  const asked = root.children
    .filter(({ name }) => /^uses-permission/.test(name ?? ""))
    .map(({ attributes }) => attributes.name ?? "");
  const own = new Map(
    root.children
      .filter(({ name }) => name === "permission")
      .map(({ attributes }) => [attributes.name ?? "?", attributes.protectionLevel ?? "normal"]),
  );
  const isStrong = (level = "") =>
    /signature/.test(level) || (parseInt(level) & 15) === 2 || (parseInt(level) & 15) === 3;
  const short = (name = "") =>
    line(name.slice(0, 500).replace((root.attributes.package ?? "\0").slice(0, 300), ""), 120);
  const components = app.children
    .filter(({ name }) => /^(?:activity|activity-alias|service|receiver|provider)$/.test(name ?? ""))
    .map(({ name, attributes, children }) => {
      const filters = children.filter((child) => child.name === "intent-filter");
      const byDefault = name === "provider" ? target < 17 : filters.length > 0; // from Android 12 on `exported` has to be set explicitly
      const links = filters.flatMap((filter) => {
        const data = filter.children
          .filter((child) => child.name === "data")
          .slice(0, 50)
          .map((child) => child.attributes);
        const hosts = data.map(({ host }) => host).filter(Boolean);
        return data
          .map(({ scheme }) => scheme)
          .filter(Boolean)
          .flatMap((scheme) =>
            hosts.length ? hosts.map((host) => `${scheme}://${host}`) : [`${scheme}://`],
          );
      });
      const isLauncher = filters.some((filter) =>
        filter.children.some((child) => child.attributes?.name === "android.intent.category.LAUNCHER"),
      );
      return {
        kind: name,
        name: short(attributes.name),
        exported: attributes.exported === "true" || (attributes.exported === undefined && byDefault),
        guard: attributes.permission ?? attributes.readPermission ?? attributes.writePermission,
        links: [...new Set(links)],
        isLauncher,
        authorities: attributes.authorities,
      };
    });
  const reachable = components.filter(({ exported }) => exported);
  const { debuggable, allowBackup, usesCleartextTraffic, testOnly, networkSecurityConfig } = app.attributes;
  const facts = [
    `Package: ${line(root.attributes.package ?? "?", 200)}, version ${line(root.attributes.versionName ?? "?", 60)} (${line(root.attributes.versionCode ?? "?", 20)})`,
    `Android versions: from API ${min}, made for API ${target}`,
    ...(asked.length
      ? [
          `Permissions (${count(asked.length)}), sensitive ones first: ${some(
            [...new Set([...asked.filter((name) => DANGEROUS.test(name)), ...asked])].map((name) =>
              line(name.replace(/^android\.permission\./, ""), 80),
            ),
            40,
          ).join(", ")}`,
        ]
      : ["No permissions"]),
    `Components: ${many(components.length, "component")}, ${count(reachable.length)} that other apps can reach${
      reachable.length
        ? `:\n${some(
            reachable.map(
              ({ kind, name, guard, links, isLauncher, authorities }) =>
                `  ${kind} ${name}${isLauncher ? " (start screen)" : ""}${authorities ? ` ${line(authorities, 100)}` : ""}${guard ? `, needs ${line(guard, 100)}${own.has(guard) && !isStrong(own.get(guard)) ? " (any app can get it)" : ""}` : isLauncher ? "" : ", no permission needed"}${
                  links.length
                    ? `, opens ${some(
                        links.map((link) => line(link, 80)),
                        4,
                      ).join(" ")}`
                    : ""
                }`,
            ),
            40,
          ).join("\n")}`
        : ""
    }`,
  ];
  const open = reachable.filter(({ guard, isLauncher }) => !guard && !isLauncher);
  const leads = [
    debuggable === "true" &&
      "debuggable is on: anyone with the device can run code in the app and read its data.",
    testOnly === "true" && "testOnly is on: this is a test build.",
    allowBackup !== "false" &&
      `Backup of the app's data is ${allowBackup === "true" ? "allowed" : "not switched off (allowBackup)"}.`,
    usesCleartextTraffic === "true"
      ? "Unencrypted traffic (HTTP) is allowed for the whole app."
      : usesCleartextTraffic === undefined &&
        !networkSecurityConfig &&
        target < 28 &&
        "Unencrypted traffic (HTTP) is allowed, because that is the default for this target version.",
    open.length && `${many(open.length, "component")} can be used by any other app without a permission.`,
    min < 24 &&
      `It also runs on Android versions before 7 (API ${min}), which trust certificates that the user added.`,
    ...[...own]
      .filter(([, level]) => !isStrong(level))
      .map(
        ([name]) =>
          `Its own permission ${line(name, 100)} can be had by any app (protection level is not "signature").`,
      ),
  ];
  return { facts, leads: leads.filter(Boolean) };
}

const SIGNATURES = { 0x7109871a: "v2", 0xf05368c0: "v3", 0x1b93ad61: "v3.1" };

/** Signatures from v2 on are stored between the entries and the central directory. */
function signatureBlock(source, listStart) {
  const foot = source.slice(listStart - 24, 24);
  if (foot.toString("latin1", 8) !== "APK Sig Block 42") return [];
  const size = Math.min(numbersIn(foot).u64(0), 16 << 20);
  const bytes = source.slice(listStart - size, size - 24);
  const { u32, u64 } = numbersIn(bytes);
  const found = [];
  for (let at = 0; at + 12 <= bytes.length && found.length < 20; at += 8 + u64(at)) {
    if (SIGNATURES[u32(at + 8)]) found.push(SIGNATURES[u32(at + 8)]);
    if (u64(at) < 4) break;
  }
  return found;
}

async function describeApk(entries, read, { source, listStart }) {
  const manifest = readAxml(
    (
      await read(
        entries.find(({ name }) => name === "AndroidManifest.xml"),
        TEXT,
      )
    ).bytes,
  );
  const { facts, leads } = manifest
    ? manifestFacts(manifest)
    : { facts: [], leads: ["AndroidManifest.xml cannot be decoded."] };
  const signed = entries.find(({ name }) => /^META-INF\/[^/]{1,200}\.(?:RSA|DSA|EC)$/i.test(name));
  const schemes = [...(signed ? ["v1"] : []), ...signatureBlock(source, listStart)];
  const signer = signed && certificatesIn((await read(signed, 1 << 20)).bytes)[0];
  const processors = [
    ...new Set(entries.map(({ name }) => name.match(/^lib\/([^/]{1,40})\//)?.[1]).filter(Boolean)),
  ];
  const frameworks = FRAMEWORKS.filter(([pattern]) => entries.some(({ name }) => pattern.test(name))).map(
    ([, name]) => name,
  );
  facts.push(
    schemes.length
      ? `Signature: ${schemes.join(", ")}${signer ? `, by ${nameOf(signer)}` : ""} (not checked)`
      : "No signature found",
  );
  if (/CN=Android Debug/.test(signer?.subject ?? ""))
    leads.push("It is signed with the debug key that every developer's computer has.");
  if (schemes.join() === "v1")
    leads.push("It only has the old signature (v1), which older Android versions let others change (Janus).");
  if (processors.length)
    facts.push(`Native code for: ${processors.map((name) => line(name, 40)).join(", ")}`);
  if (frameworks.length) facts.push(`Made with: ${frameworks.join(", ")}`);
  for (const entry of entries
    .filter(({ name }) => /^res\/[^/]{1,40}\/[^/]{0,80}(?:network|security)[^/]{0,80}\.xml$/i.test(name))
    .slice(0, 3)) {
    const text = readable((await read(entry, 1 << 20)).bytes) ?? "";
    if (/cleartextTrafficPermitted="true"/.test(text))
      leads.push(`${line(entry.name, 100)} allows unencrypted traffic for some hosts.`);
    if (/src="user"/.test(text))
      leads.push(`${line(entry.name, 100)} trusts certificates that the user added.`);
  }
  return { name: "Android app (APK)", facts, leads };
}

// ------------------------------------------------------------------ iOS

/** Describes an app by its Info.plist. */
function appFacts(info) {
  if (!info || typeof info !== "object") return { facts: [], leads: ["Info.plist cannot be read."] };
  const text = (key) => (info[key] === undefined ? undefined : line(word(info[key]), 200));
  const asks = Object.keys(info)
    .filter((key) => /UsageDescription$/.test(key))
    .map((key) => line(key.replace(/^NS|UsageDescription$/g, ""), 60));
  const schemes = [info.CFBundleURLTypes]
    .flat()
    .flatMap((type) => type?.CFBundleURLSchemes ?? [])
    .map((scheme) => line(word(scheme), 80));
  const ats = info.NSAppTransportSecurity ?? {};
  const loose = Object.entries(ats.NSExceptionDomains ?? {})
    .filter(
      ([, rules]) =>
        rules?.NSExceptionAllowsInsecureHTTPLoads || rules?.NSTemporaryExceptionAllowsInsecureHTTPLoads,
    )
    .map(([host]) => line(host, 80));
  const facts = [
    `App: ${text("CFBundleDisplayName") ?? text("CFBundleName") ?? "?"}, ${text("CFBundleIdentifier") ?? "no identifier"}, version ${text("CFBundleShortVersionString") ?? "?"} (${text("CFBundleVersion") ?? "?"})`,
    (text("MinimumOSVersion") ?? text("LSMinimumSystemVersion")) &&
      `Needs at least: ${text("MinimumOSVersion") ?? text("LSMinimumSystemVersion")}`,
    text("DTXcode") && `Built with: Xcode ${text("DTXcode")}, SDK ${text("DTSDKName") ?? "?"}`,
    asks.length && `Asks to use: ${some(asks, 30).join(", ")}`,
    schemes.length &&
      `Opens addresses that begin with: ${some(
        schemes.map((scheme) => `${scheme}://`),
        20,
      ).join(", ")}`,
    info.UIBackgroundModes && `Works in the background: ${line(words(info.UIBackgroundModes), 200)}`,
  ];
  const leads = [
    ats.NSAllowsArbitraryLoads === true &&
      "Unencrypted traffic is allowed to every host (NSAllowsArbitraryLoads).",
    ats.NSAllowsArbitraryLoadsInWebContent === true && "Unencrypted traffic is allowed in web views.",
    loose.length && `Unencrypted traffic is allowed to: ${some(loose, 10).join(", ")}`,
    info.UIFileSharingEnabled === true &&
      "The app's documents can be read over a cable (UIFileSharingEnabled).",
    schemes.length &&
      "Other apps can call it through its own addresses. Look at what it does with what they send.",
  ];
  return { facts: facts.filter(Boolean), leads: leads.filter(Boolean) };
}

async function describeIpa(entries, read) {
  const app = entries.map(({ name }) => name.match(/^Payload\/[^/]{1,200}\.app\//)?.[0]).find(Boolean);
  const own = (name) => entries.find((entry) => entry.name === `${app}${name}`);
  const info = own("Info.plist");
  const { facts, leads } = appFacts(info && readPlist((await read(info, TEXT)).bytes));
  const profile = own("embedded.mobileprovision");
  if (profile) {
    const text = (await read(profile, TEXT)).bytes.toString("latin1");
    const list =
      readPlist(
        Buffer.from(text.slice(Math.max(0, text.indexOf("<?xml")), text.indexOf("</plist>") + 8), "latin1"),
      ) ?? {};
    facts.push(
      `Profile: ${line(word(list.Name ?? "?"), 100)}, team ${line(word(list.TeamName ?? "?"), 100)}, until ${isDate(list.ExpirationDate) && !Number.isNaN(+list.ExpirationDate) ? list.ExpirationDate.toISOString().slice(0, 10) : "?"}${Array.isArray(list.ProvisionedDevices) ? `, ${many(list.ProvisionedDevices.length, "device")}` : ""}`,
    );
    if (list.Entitlements?.["get-task-allow"] === true)
      leads.push("get-task-allow is on: a debugger can attach, so this is a development build.");
  }
  return { name: "iOS app (IPA)", facts, leads };
}

// ------------------------------------------------------------- packages

/** The main section of a Java manifest. Long lines continue on the next line. */
const readManifest = (text) =>
  Object.fromEntries(
    text
      .replace(/\r\n?/g, "\n")
      .replace(/\n /g, "")
      .split("\n\n")[0]
      .split("\n")
      .map((row) => [row.slice(0, row.indexOf(":")), row.slice(row.indexOf(":") + 1).trim()])
      .filter(([key]) => key),
  );

async function describeJar(entries, read) {
  const manifest = readManifest(
    decodeText(
      (
        await read(
          entries.find(({ name }) => name.toUpperCase() === "META-INF/MANIFEST.MF"),
          TEXT,
        )
      ).bytes,
    ),
  );
  const shown = [
    "Main-Class",
    "Start-Class",
    "Implementation-Title",
    "Implementation-Version",
    "Bundle-SymbolicName",
    "Bundle-Version",
    "Created-By",
    "Build-Jdk",
    "Build-Jdk-Spec",
    "Class-Path",
    "Premain-Class",
    "Agent-Class",
    "Launcher-Agent-Class",
    "Automatic-Module-Name",
  ]
    .filter((key) => manifest[key])
    .map((key) => `${key}: ${line(manifest[key], 300)}`);
  const first = entries.find(({ name }) => name.endsWith(".class") && !/module-info|META-INF/.test(name));
  const version = first && numbersIn((await read(first, 64)).bytes, false).u16(6);
  const libraries = entries
    .filter(({ name }) => /\.jar$/.test(name))
    .map(({ name }) => line(name.split("/").at(-1), 80));
  const ids = [];
  for (const entry of entries
    .filter(({ name }) => /^META-INF\/maven\/.{1,300}\/pom\.properties$/.test(name))
    .slice(0, 40)) {
    const text = decodeText((await read(entry, 1 << 16)).bytes);
    const [group, artifact, number] = ["groupId", "artifactId", "version"].map((key) =>
      text.match(new RegExp(`^${key}=(.{1,100})$`, "m"))?.[1].trim(),
    );
    if (artifact) ids.push(`${group}:${artifact}:${number}`);
  }
  const signed = entries.some(({ name }) => /^META-INF\/[^/]{1,100}\.SF$/i.test(name));
  return {
    name: "Java archive (JAR)",
    facts: [
      ...shown,
      ...(version >= 45 ? [`Compiled for: Java ${version - 44}`] : []),
      ...(ids.length
        ? [
            `Contains: ${some(
              ids.map((id) => line(id, 120)),
              20,
            ).join(", ")}`,
          ]
        : []),
      ...(libraries.length
        ? [`Libraries inside (${count(libraries.length)}): ${some(libraries, 60).join(", ")}`]
        : []),
      signed ? "Signed (not checked)" : "Not signed",
    ],
    leads:
      manifest["Premain-Class"] || manifest["Agent-Class"]
        ? ["It is a Java agent: it can change other code while that runs."]
        : [],
  };
}

const parseJson = (bytes) => {
  try {
    const value = JSON.parse(decodeText(bytes).replace(/^\ufeff/, ""));
    return value && typeof value === "object" ? value : {};
  } catch {
    return undefined;
  }
};

function npmFacts(info) {
  const scripts = Object.entries(info.scripts ?? {})
    .filter(([name]) => /^(?:pre|post)?install$|^prepare$/.test(name))
    .map(([name, script]) => `${name}: ${line(word(script), 300)}`);
  return {
    name: "npm package",
    facts: [
      `Name: ${line(word(info.name), 100)} ${line(word(info.version), 40)}`,
      info.description && `About: ${line(word(info.description), 200)}`,
      info.repository && `Source: ${line(word(info.repository.url ?? info.repository), 200)}`,
      info.dependencies &&
        `Needs: ${some(
          Object.entries(info.dependencies).map(([name, version]) => line(`${name}@${word(version)}`, 80)),
          30,
        ).join(", ")}`,
    ].filter(Boolean),
    leads: scripts.length ? [`It runs commands when it is installed: ${scripts.join("; ")}`] : [],
  };
}

function extensionFacts(info, name) {
  const list = (value) =>
    [value]
      .flat()
      .filter((item) => typeof item === "string")
      .map((item) => line(item, 100));
  const rights = [
    ...list(info.permissions),
    ...list(info.host_permissions),
    ...list(info.optional_permissions),
  ];
  const pages = [...new Set([info.content_scripts].flat().flatMap((script) => list(script?.matches)))];
  const strong = rights.filter((right) =>
    /^(?:<all_urls>|\*:\/\/\*\/|https?:\/\/\*\/|debugger|nativeMessaging|cookies|webRequest|webRequestBlocking|management|proxy|history|tabs|scripting|declarativeNetRequest|clipboardRead|desktopCapture|downloads|privacy)/.test(
      right,
    ),
  );
  return {
    name,
    facts: [
      `Name: ${line(word(info.name), 100)} ${line(word(info.version), 40)}, manifest version ${line(word(info.manifest_version), 4)}`,
      rights.length && `Rights: ${some(rights, 40).join(", ")}`,
      pages.length && `Runs inside of: ${some(pages, 20).join(", ")}`,
      info.externally_connectable &&
        `Other pages may talk to it: ${line(json(info.externally_connectable), 300)}`,
    ].filter(Boolean),
    leads: [
      strong.length && `Far-reaching rights: ${some(strong, 20).join(", ")}`,
      /unsafe-eval|https?:/.test(json(info.content_security_policy)) &&
        `Its content security policy allows code from elsewhere: ${line(json(info.content_security_policy), 300)}`,
    ].filter(Boolean),
  };
}

const mailFields = (text, names) =>
  names
    .map((name) => [name, text.match(new RegExp(`^${name}: ([^\\r\\n]{1,300})`, "m"))?.[1]])
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}: ${line(value, 200)}`);

// [name, usual extensions, a file that only this kind contains, a function that describes
// it]
const PACKAGES = [
  ["Android app (APK)", "apk", /^AndroidManifest\.xml$/, describeApk],
  ["Android app bundle", "aab", /^base\/manifest\/AndroidManifest\.xml$/],
  ["iOS app (IPA)", "ipa", /^Payload\/[^/]{1,200}\.app\//, describeIpa],
  ["Word document", "docx docm dotx dotm", /^word\/document\d{0,3}\.xml$/, office],
  ["Excel workbook", "xlsx xlsm xltx xltm xlsb xlam", /^xl\/workbook\.(?:xml|bin)$/, office],
  ["PowerPoint presentation", "pptx pptm potx ppsx ppsm potm", /^ppt\/presentation\.xml$/, office],
  ["Visio drawing", "vsdx vsdm", /^visio\/document\.xml$/, office],
  [
    "EPUB book",
    "epub",
    /^META-INF\/container\.xml$/,
    () => ({ facts: ["Use read_document to read the text."] }),
  ],
  [
    "OpenDocument file",
    "odt ods odp odg ott ots odf",
    /^META-INF\/manifest\.xml$/,
    () => ({ facts: ["Use read_document to read the text."] }),
  ],
  [
    "Python wheel",
    "whl",
    /^[^/]{1,200}\.dist-info\/METADATA$/,
    async (entries, read, _place, found) => ({
      facts: mailFields(decodeText((await read(found, TEXT)).bytes), [
        "Name",
        "Version",
        "Summary",
        "Author",
        "Author-email",
        "Home-page",
        "License",
      ]),
      leads: entries.some(({ name }) => /\.pth$/.test(name))
        ? ["It brings a .pth file, which runs whenever Python starts."]
        : [],
    }),
  ],
  [
    "Python source package",
    "gz",
    /^[^/]{1,200}\/PKG-INFO$/,
    async (_entries, read, _place, found) => ({
      facts: mailFields(decodeText((await read(found, TEXT)).bytes), [
        "Name",
        "Version",
        "Summary",
        "Author",
        "Author-email",
        "Home-page",
        "License",
      ]),
      leads: ["Its setup.py runs when it is installed. Read it first."],
    }),
  ],
  [
    "NuGet package",
    "nupkg snupkg",
    /^[^/]{1,200}\.nuspec$/,
    async (entries, read, _place, found) => {
      const xml = decodeText((await read(found, TEXT)).bytes);
      const scripts = entries.filter(({ name }) =>
        /(?:^|\/)(?:install|init|uninstall)\.ps1$|^build(?:Transitive)?\/.{1,200}\.(?:targets|props)$/i.test(
          name,
        ),
      );
      return {
        facts: ["id", "version", "authors", "description"].map(
          (tag) => `${tag}: ${line(textOf(xml, tag), 200)}`,
        ),
        leads: scripts.length
          ? [
              `These run in the developer's tools: ${some(
                scripts.map(({ name }) => line(name, 100)),
                8,
              ).join(", ")}`,
            ]
          : [],
      };
    },
  ],
  [
    "VS Code extension",
    "vsix",
    /^extension\.vsixmanifest$/,
    async (entries, read) => {
      const info =
        parseJson(
          (
            await read(
              entries.find(({ name }) => name === "extension/package.json"),
              TEXT,
            )
          ).bytes,
        ) ?? {};
      return {
        facts: [
          `Name: ${line(`${word(info.publisher)}.${word(info.name)} ${word(info.version)}`, 150)}`,
          `Starts on: ${line(words(info.activationEvents ?? "its own commands"), 300)}`,
        ],
        leads: [],
      };
    },
  ],
  [
    "npm package",
    "tgz",
    /^package\/package\.json$/,
    async (_entries, read, _place, found) => npmFacts(parseJson((await read(found, TEXT)).bytes) ?? {}),
  ],
  ["Java archive (JAR)", "jar war ear aar jmod", /^META-INF\/MANIFEST\.MF$/i, describeJar],
  ["Windows app package", "msix appx msixbundle appxbundle", /^Appx(?:Bundle)?Manifest\.xml$/i],
  [
    "Model of PyTorch",
    "pt pth ckpt bin zip",
    /(?:^|\/)data\.pkl$/,
    () => ({
      leads: [
        "It contains a pickle, which can run any code when it is loaded. Load it with weights_only, or convert it to safetensors in a sandbox.",
      ],
    }),
  ],
  ["NumPy arrays", "npz", /\.npy$/],
  ["Map (KMZ)", "kmz", /^doc\.kml$/],
  ["3D model (3MF)", "3mf", /^3D\/3dmodel\.model$/i],
  ["Pages, Numbers or Keynote document", "pages numbers key", /^Index\/Document\.iwa$/],
  [
    "Docker image",
    "tar",
    /^(?:manifest\.json|repositories|oci-layout)$/,
    async (entries, read, _place, found) => {
      const [image] = [parseJson((await read(found, TEXT)).bytes) ?? []].flat();
      return Array.isArray(image?.Layers)
        ? { facts: [`Image: ${line(words(image.RepoTags), 200)}, ${many(image.Layers.length, "layer")}`] }
        : describeExtension(entries, read);
    },
  ],
];

/** The only sign of a browser extension is its manifest.json, which many other archives also have. */
async function describeExtension(entries, read) {
  const entry = entries.find(({ name }) => name === "manifest.json");
  const info = entry && parseJson((await read(entry, TEXT)).bytes);
  return info?.manifest_version ? extensionFacts(info, "Browser extension") : undefined;
}

function office(entries) {
  const macros = entries.find(({ name }) => /vbaProject\.bin$/i.test(name));
  return {
    facts: ["Use read_document to read the text."],
    leads: macros ? [`It contains macros (${line(macros.name, 100)}).`] : [],
  };
}

/** -> { name, extensions } for the usual kinds of packages, or undefined */
export function packageKind(entries) {
  const found = PACKAGES.find(([, , pattern]) => entries.some(({ name }) => pattern.test(name)));
  return found && { name: found[0], extensions: found[1].split(" ") };
}

/** `read(entry, most)` -> { bytes }. -> { name, facts, leads }, or undefined */
export async function describePackage(entries, read, place) {
  for (const [name, , pattern, describe] of PACKAGES) {
    const found = entries.find((entry) => pattern.test(entry.name));
    if (!found) continue;
    const said = describe ? await describe(entries, read, place, found) : {};
    if (said) return { name, facts: [], leads: [], ...said };
  }
  return describeExtension(entries, read);
}

/** Describes an app folder of macOS or iOS, or a standalone property list. */
export function describePlist(bytes, name) {
  const info = readPlist(bytes);
  if (info === undefined) return undefined;
  if (!info?.CFBundleIdentifier)
    return `${line(name, 120)}: property list, ${sizeText(bytes.length)}\n\n${plainLines(info).join("\n")}`;
  const { facts, leads } = appFacts(info);
  return [
    `${line(name, 120)}: description of an app`,
    ...facts,
    ...(leads.length ? ["", "Worth a look:", ...leads.map((lead) => `- ${lead}`)] : []),
    "",
    "Everything in it:",
    ...some(plainLines(info), 200),
  ].join("\n");
}
