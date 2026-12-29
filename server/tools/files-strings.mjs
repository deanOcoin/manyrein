// Readable text inside of any file, the telling parts first.
import { many, line, masked, piecesOf, sizeText, count, some } from "./files-bytes.mjs";

const MOST = 500 << 20; // bytes of a file that are searched
const LONGEST = 4096; // characters of one string
const KEPT = 400; // strings per kind that are remembered

const SECRETS = [
  [/\b((?:AKIA|ASIA)[0-9A-Z]{16})\b/, "AWS key"],
  [/\b(gh[pousr]_\w{30,255}|github_pat_\w{40,255})/, "GitHub token"],
  [/\b(xox[abprs]-[\w-]{10,250})/, "Slack token"],
  [/\b(AIza[\w-]{35})/, "Google key"],
  [/\b(sk[-_](?:live_|test_|ant-|proj-)?[\w-]{20,200})/, "API key"],
  [/\b(eyJ[\w-]{10,300}\.eyJ[\w-]{10,2000}\.[\w-]{0,1000})/, "JSON Web Token"],
  [/\b[a-z][a-z\d+.-]{1,20}:\/\/[^\s:@/"']{0,100}:([^\s@/"']{3,200})@/i, "password in an address"],
  [
    /\b(?:pass(?:w(?:or)?d|phrase)?|pwd|secret|api[_-]?key|access[_-]?key|token)["']?\s{0,3}[:=]\s{0,3}["']?([^\s"'<>&,;%{}()[\]$]{4,200})/i,
    "password or key",
  ],
];

const EVERY = SECRETS.map(([pattern]) => new RegExp(pattern, `${pattern.flags}g`));

/** Secrets keep their first letters only. */
function hideSecrets(text) {
  for (const pattern of EVERY)
    text = text.replace(pattern, (all, secret) => all.replace(secret, () => masked(secret)));
  return text;
}

const isAddress = (text) =>
  text
    .split(/[.:]/)
    .slice(0, 4)
    .every((part) => +part < 256 && !/^0\d/.test(part)) &&
  !/^(?:0|1\.0|1\.1|2\.0|1\.2)\.|(?:\.0){2}$/.test(text.split(":")[0]);
const FLAG = /\b[A-Za-z][A-Za-z0-9_]{1,24}\{([\w!@#$%&*+.,?'/=<>|~^ -]{4,150})\}/;

/** What a long base64 text says, if it says something readable. */
function decoded(text) {
  const bytes = Buffer.from(text, "base64");
  const wide = bytes.length > 8 && bytes[1] === 0 && bytes[3] === 0;
  const out = bytes.toString(wide ? "utf16le" : "latin1");
  return /^[\x09\x0a\x0d\x20-\x7e]{12,}$/.test(out)
    ? `${text.slice(0, 24)}… is base64 for: ${line(hideSecrets(out), 160)}`
    : undefined;
}

// [title, what to look for, what to show of it]
const KINDS = [
  [
    "Flags",
    FLAG,
    ([text, inside]) =>
      /flag|ctf|htb|thm|key/i.test(text) ||
      (/[_\d]/.test(inside) && !/[;=<>]|^\W|function|return/.test(inside))
        ? text
        : undefined,
  ],
  ["Private keys", /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----/, ([text]) => text],
  [
    "Keys and passwords (first letters only)",
    new RegExp(SECRETS.map(([pattern]) => pattern.source.replace(/\((?!\?)/g, "(?:")).join("|"), "i"),
    ([text]) => (hideSecrets(text) === text ? undefined : hideSecrets(text)),
  ],
  [
    "Web and network addresses",
    /\b(?:https?|ftps?|wss?|sftp|ssh|ldaps?|smb|tcp|udp|mongodb(?:\+srv)?|redis|amqps?|mysql|postgres(?:ql)?|jdbc:\w{2,20}|magnet|tor):\/\/[^\s"'<>\\^`{|}]{4,300}|\b[a-z2-7]{16}(?:[a-z2-7]{40})?\.onion\b/i,
    ([text]) => hideSecrets(text),
  ],
  [
    "Commands",
    /\b(?:cmd(?:\.exe)? ?\/[ck]|powershell|pwsh|\/bin\/(?:ba|z|da|k)?sh\b|wget |curl |nc -|ncat |chmod \+?[0-7x]|certutil|bitsadmin|schtasks|reg(?:\.exe)? (?:add|delete|query)|rundll32|mshta|wscript|cscript|regsvr32|vssadmin|bcdedit|wevtutil|wmic|net (?:user|localgroup|stop|share)|netsh |taskkill|crontab|systemctl|LD_PRELOAD|osascript|launchctl|iptables|Invoke-|IEX\b|FromBase64String|WScript\.Shell|\/dev\/tcp\/)/i,
    (match) => match.input.slice(Math.max(0, match.index - 60), match.index + 200),
  ],
  [
    "IP addresses",
    /(?<![\w.-])\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(?::\d{2,5})?(?![\w-]|\.\d)/,
    ([text]) => (isAddress(text) ? text : undefined),
  ],
  [
    "Registry keys",
    /\b(?:HKLM|HKCU|HKCR|HKU|HKEY_[A-Z_]{4,20})\\[^\0"<>|]{3,200}|\b(?:SOFTWARE|SYSTEM)\\(?:Microsoft|CurrentControlSet|Classes|Policies|Wow6432Node)\\?[^\0"<>|]{0,200}/i,
    ([text]) => text,
  ],
  [
    "Paths",
    /\b[A-Za-z]:\\[^\0-\x1f"<>|*?]{3,250}|\\\\[\w.-]{2,60}\\[\w$.\\-]{2,200}|%(?:APPDATA|TEMP|TMP|USERPROFILE|PROGRAMDATA|SYSTEMROOT|WINDIR|LOCALAPPDATA)%[^\0"<>|]{0,200}|(?<![\w.:/])\/(?:etc|home|Users|root|tmp|var|opt|dev|proc|srv|mnt|media|data|private|usr\/local|Library|System)\/[^\s"'<>|:;,()]{2,200}/,
    ([text]) => text,
  ],
  ["E-mail addresses", /\b[\w.+-]{2,64}@[a-z0-9-]{2,63}(?:\.[a-z0-9-]{2,63}){1,4}\b/i, ([text]) => text],
  [
    "Hidden in base64",
    /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{24,4000}={0,2}(?![A-Za-z0-9+/=])/,
    ([text]) => decoded(text),
  ],
];

/** Calls `found(text, offset, isWide)` for every run of readable characters. */
async function scan(source, { min, ascii, wide, end }, found, pause) {
  let [start, next, wideStart] = [-1, -1, -1]; // offsets in the whole file
  let [carry, wideText] = ["", ""];
  const closeWide = () => {
    if (wideStart >= 0 && wideText.length >= min) found(wideText, wideStart, true);
    [wideStart, next, wideText] = [-1, -1, ""];
  };
  for (const [offset, bytes] of piecesOf(source, { end, size: 1 << 17 })) {
    let from = 0; // where the current run begins in this piece
    const after = source.slice(offset + bytes.length, 1)[0];
    const close = (i) => {
      const text = carry + bytes.toString("latin1", from, i);
      if (text.length >= min) found(text, start, false);
      [start, carry] = [-1, ""];
    };
    for (let i = 0; i < bytes.length; i++) {
      const byte = bytes[i];
      const isLetter = (byte >= 32 && byte < 127) || byte === 9;
      if (ascii) {
        if (!isLetter) {
          if (start >= 0) close(i);
        } else if (start < 0) [start, from] = [offset + i, i];
        else if (i - from + carry.length >= LONGEST) {
          close(i);
          [start, from] = [offset + i, i];
        }
      }
      if (wide) {
        const at = offset + i;
        const isWide = isLetter && (i + 1 < bytes.length ? bytes[i + 1] : after) === 0;
        if (isWide && (next === at || next < 0)) {
          if (next < 0) wideStart = at;
          wideText += String.fromCharCode(byte);
          next = at + 2;
          if (wideText.length >= LONGEST) closeWide();
        } else if (next === at) closeWide();
      }
    }
    if (start >= 0) carry += bytes.toString("latin1", from);
    await pause();
  }
  if (carry.length >= min) found(carry, start, false);
  closeWide();
}

const at = (offset) => `0x${offset.toString(16)}`;

/** The part of a long string around a match. */
function around(text, index, size = 300) {
  const start = Math.max(0, Math.min(index - 80, text.length - size));
  return `${start ? "…" : ""}${text.slice(start, start + size)}${start + size < text.length ? "…" : ""}`;
}

export async function findStrings(source, { min = 4, search, encoding = "both" }, pause) {
  const end = Math.min(source.size, MOST);
  const wanted = search
    ? search
        .toLowerCase()
        .split("|")
        .map((word) => word.trim())
        .filter(Boolean)
    : [];
  const groups = KINDS.map(([title]) => ({ title, seen: new Map(), more: 0 }));
  const first = [];
  const hits = [];
  let [ascii, wide, matching, size] = [0, 0, 0, 0];
  const add = (text, offset, isWide) => {
    if (isWide) wide++;
    else ascii++;
    if (wanted.length) {
      const low = text.toLowerCase();
      const index = wanted.map((word) => low.indexOf(word)).find((n) => n >= 0);
      if (index === undefined) return;
      matching++;
      if (hits.length < 200 && size < 8000) {
        hits.push(`${at(offset)}${isWide ? " (UTF-16)" : ""} ${line(hideSecrets(around(text, index)), 400)}`);
        size += hits.at(-1).length;
      }
      return;
    }
    if (first.length < 60)
      first.push(`${at(offset)}${isWide ? " (UTF-16)" : ""} ${line(hideSecrets(text), 200)}`);
    for (const [n, [, pattern, show]] of KINDS.entries()) {
      const match = text.match(pattern);
      const shown = match && show(match);
      if (!shown) continue;
      const { seen } = groups[n];
      const key = line(shown, 300);
      if (seen.has(key)) seen.get(key).times++;
      else if (seen.size < KEPT) seen.set(key, { offset, times: 1 });
      else groups[n].more++;
    }
  };
  await scan(source, { min, ascii: encoding !== "utf16", wide: encoding !== "ascii", end }, add, pause);
  const total = ascii + wide;
  const cut =
    end < source.size ? ` Only the first ${sizeText(end)} of ${sizeText(source.size)} were searched.` : "";
  if (wanted.length)
    return `${many(matching, "string")} with "${line(search, 80)}" among ${count(total)}.${cut}\n${hits.join("\n")}${matching > hits.length ? `\n… ${count(matching - hits.length)} more. Search for something more exact.` : ""}`.trim();
  const head = `${many(total, "string")} of ${min} or more characters (${count(ascii)} ASCII, ${count(wide)} UTF-16).${cut}`;
  if (total <= first.length) return [head, ...first].join("\n");
  const parts = groups
    .filter(({ seen }) => seen.size)
    .map(({ title, seen, more }) => {
      const list = [...seen].map(
        ([text, { offset, times }]) => `${at(offset)} ${text}${times > 1 ? ` (${count(times)} times)` : ""}`,
      );
      return `${title} (${count(seen.size)}${more ? " or more" : ""}):\n${some(list, 15, "; use search to see them").join("\n")}`;
    });
  return [
    head,
    ...parts,
    `${parts.length ? "Everything else looks ordinary. The first strings" : "Nothing in them stands out. The first ones"}:\n${first.slice(0, 20).join("\n")}\nUse search to look through all of them.`,
  ].join("\n\n");
}
