// Old Office files are a small file system of their own (OLE, compound file).
// Macros of new Office files are kept in one as well.
import { No } from "../reach.mjs";
import { count, decodeText, line, lines, many, numbersIn, some, textAt } from "./files-bytes.mjs";

const MOST_ENTRIES = 20_000;
const MOST_CODE = 5_000_000; // characters of all macros together
const CHUNK = 4096; // bytes that one packed piece of a macro may become
const FREE = 0xfffffff0; // sector numbers from here on have a special meaning

/** -> [{ path, size, isFolder, read(most) }] */
export function readOle(source) {
  const head = numbersIn(source.slice(0, 512));
  if (head.u32(0) !== 0xe011cfd0) throw new No("This is not an old Office file.");
  const size = 1 << Math.min(12, Math.max(9, head.u16(30)));
  const small = 1 << Math.min(12, Math.max(6, head.u16(32)));
  const total = Math.ceil(source.size / size);
  const sector = (n) => source.slice((n + 1) * size, size);
  const table = (numbers) => {
    const parts = numbers
      .filter((n) => n < total)
      .slice(0, 8192)
      .map(sector);
    return numbersIn(Buffer.concat(parts));
  };
  const own = Array.from({ length: 109 }, (_, i) => head.u32(76 + i * 4));
  for (let n = head.u32(68), steps = 0; n < total && steps < 2000; steps++) {
    const more = numbersIn(sector(n));
    for (let i = 0; i < size / 4 - 1; i++) own.push(more.u32(i * 4));
    n = more.u32(size - 4);
  }
  const fat = table(own);
  /** The sectors of one stream in order; a chain that bites its own tail ends. */
  const chain = (first, links, most) => {
    const seen = new Set();
    for (
      let n = first;
      n < FREE && n * 4 < links.length && !seen.has(n) && seen.size < most;
      n = links.u32(n * 4)
    )
      seen.add(n);
    return [...seen];
  };
  const join = (numbers, want) => Buffer.concat(numbers.map(sector)).subarray(0, want);
  const listing = join(chain(head.u32(48), fat, (MOST_ENTRIES * 128) / size), MOST_ENTRIES * 128);
  const d = numbersIn(listing);
  const entry = (n) => {
    const at = n * 128;
    return {
      name: listing.subarray(at, at + Math.min(62, Math.max(0, d.u16(at + 64) - 2))).toString("utf16le"),
      type: d.u8(at + 66),
      left: d.u32(at + 68),
      right: d.u32(at + 72),
      child: d.u32(at + 76),
      start: d.u32(at + 116),
      size: d.u32(at + 120),
    };
  };
  const root = entry(0);
  const shortFat = numbersIn(join(chain(head.u32(60), fat, 8192), Infinity));
  let shared; // short streams share one long stream
  const read = ({ start, size: length }, most = 16 << 20) => {
    const want = Math.min(length, most);
    if (length >= head.u32(56)) return join(chain(start, fat, Math.ceil(want / size)), want);
    shared ??= join(chain(root.start, fat, Math.ceil((64 << 20) / size)), 64 << 20);
    return Buffer.concat(
      chain(start, shortFat, Math.ceil(want / small)).map((n) => shared.subarray(n * small, (n + 1) * small)),
    ).subarray(0, want);
  };
  const found = [];
  const seen = new Set([0]);
  const open = [[root.child, ""]];
  while (open.length && found.length < MOST_ENTRIES) {
    const [n, folder] = open.pop();
    if (n * 128 >= listing.length || seen.has(n)) continue;
    seen.add(n);
    const one = entry(n);
    if (!one.type) continue;
    const path = `${folder}${one.name}`;
    found.push({ path, size: one.size, isFolder: one.type === 1, read: (most) => read(one, most) });
    open.push([one.right, folder], [one.left, folder]);
    if (one.type === 1 && path.length < 1000) open.push([one.child, `${path}/`]);
  }
  return found;
}

/** The packing of macro source code. */
function unpackMacro(bytes) {
  const out = [];
  const { u8, u16 } = numbersIn(bytes);
  for (let at = 1; at + 2 < bytes.length && out.length < 1 << 20;) {
    const header = u16(at);
    const end = Math.min(bytes.length, at + (header & 0xfff) + 3);
    const start = out.length;
    at += 2;
    if (!(header & 0x8000)) for (; at < end; at++) out.push(u8(at));
    while (at < end && out.length - start < CHUNK) {
      const flags = u8(at++);
      for (let bit = 0; bit < 8 && at < end && out.length - start < CHUNK; bit++) {
        if (!((flags >> bit) & 1)) {
          out.push(u8(at++));
          continue;
        }
        const token = u16(at);
        at += 2;
        const done = out.length - start;
        const bits = Math.max(4, Math.ceil(Math.log2(done || 1)));
        const from = out.length - ((token >> (16 - bits)) + 1);
        if (from < start) return Buffer.from(out);
        for (let i = 0; i < (token & (0xffff >> bits)) + 3; i++) out.push(out[from + i]);
      }
    }
  }
  return Buffer.from(out);
}

const STARTS =
  /\b(?:Auto_?(?:Open|Exec|Close|Exit|New)|Document_?(?:Open|Close|New|BeforeClose)|Workbook_(?:Open|Activate|BeforeClose|WindowActivate)|Worksheet_(?:Activate|Change|Calculate)|UserForm_(?:Initialize|Activate)|\w{1,40}_(?:Layout|GotFocus|Painted|Painting|MouseHover|InkEdit_GotFocus))\b/gi;
const DOES = [
  [/\bShell\b|WScript\.Shell|Shell\.Application|ShellExecute|\.Run\b|\.Exec\b/i, "starts programs"],
  [
    /URLDownloadToFile|XMLHTTP|WinHttp|InternetExplorer\.Application|MSXML2|\.Navigate\b/i,
    "loads something from the internet",
  ],
  [
    /powershell|cmd(?:\.exe)?\s*\/c|mshta|certutil|bitsadmin|rundll32|regsvr32/i,
    "uses command-line tools of Windows",
  ],
  [
    /ADODB\.Stream|SaveToFile|\bOpen\b.{1,200}\bFor (?:Binary|Output)\b|CreateTextFile|FileCopy/i,
    "writes files",
  ],
  [
    /VirtualAlloc|RtlMoveMemory|CreateThread|WriteProcessMemory|EnumSystemLocales|CallWindowProc/i,
    "runs machine code in memory",
  ],
  [/\bDeclare\s+(?:PtrSafe\s+)?(?:Function|Sub)\b/i, "calls functions of Windows directly"],
  [/RegWrite|RegRead|HKEY_|HKCU|HKLM/i, "uses the registry"],
  [/StrReverse|(?:Chr[WB]?\$?\(\s*\d+\s*\)\s*&\s*){3,20}|\bXor\b|CallByName|FromBase64/i, "hides its text"],
  [/VBProject|VBComponents|AccessVBOM/i, "changes macros"],
  [/Environ\b|Application\.UserName|Win32_/i, "asks about the computer"],
];

/** Macros in an OLE file: { modules: [{ name, code }], leads } or nothing. */
export function readMacros(entries) {
  const inside = entries.filter(
    ({ path, isFolder }) =>
      !isFolder && /(?:^|\/)VBA\/[^/]+$/i.test(path) && !/\/(?:_VBA_PROJECT|dir|__SRP_\w+)$/i.test(path),
  );
  if (!inside.length) return undefined;
  let [left, room] = [16 << 20, MOST_CODE]; // bytes and characters of all modules together
  const modules = inside.slice(0, 200).map(({ path, read }) => {
    const bytes = read(Math.min(8 << 20, Math.max(0, left)));
    left -= bytes.length;
    const at = bytes.indexOf("\0Attribut", 0, "latin1"); // source code always begins with this word
    const code =
      at < 3 ? undefined : decodeText(unpackMacro(bytes.subarray(at - 3))).slice(0, Math.max(0, room));
    room -= code?.length ?? 0;
    return { name: path.split("/").at(-1), code };
  });
  const code = modules.map((module) => module.code ?? "").join("\n");
  const starts = [...new Set((code.match(STARTS) ?? []).map((name) => name))];
  const does = DOES.filter(([pattern]) => pattern.test(code)).map(([, what]) => what);
  const lost = modules.filter((module) => module.code === undefined).length;
  return {
    modules: modules.map(({ name, code: text = "" }) => ({
      name,
      code: text.replace(/^Attribute VB_[^\n]*\n?/gm, "").trim(),
    })),
    leads: [
      `It contains macros (${many(modules.length, "module")}).${starts.length ? ` These start by themselves: ${some(starts, 8).join(", ")}.` : " None of them starts by itself."}`,
      ...(does.length ? [`The macro code ${does.join(", ")}.`] : []),
      ...(lost
        ? [
            `${many(lost, "module has", "modules have")} no source code any more. That is a trick to hide what a macro does.`,
          ]
        : []),
    ],
  };
}

export const macroText = (macros) =>
  (macros?.modules ?? [])
    .filter(({ code }) => code)
    .map(({ name, code }) => `--- Macro module ${line(name, 80)} ---\n${lines(code)}`)
    .join("\n\n");

/** What an object that was put into a document really is. */
export function packedObject(bytes) {
  const { u32 } = numbersIn(bytes);
  const size = u32(0);
  const inner = size > 8 && size <= bytes.length ? bytes.subarray(4) : bytes; // some have their size in front
  if (numbersIn(inner).u16(0) !== 2) return undefined;
  const label = textAt(inner, 2, 260, "latin1");
  const source = textAt(inner, 3 + label.length, 260, "latin1");
  return label && { name: line(label, 120), from: line(source, 200) };
}

const KINDS = [
  [/^WordDocument$/, "Word document (.doc)"],
  [/^(?:Workbook|Book)$/, "Excel workbook (.xls)"],
  [/^PowerPoint Document$/, "PowerPoint presentation (.ppt)"],
  [/^__properties_version1\.0$/, "Outlook message (.msg)"],
  [/^EncryptedPackage$/, "Office document with a password"],
  [/^VisioDocument$/, "Visio drawing"],
  [/^\u0005SummaryInformation$/, "OLE file"],
];

/** What an OLE file is and what is risky in it. */
export function describeOle(source) {
  const entries = readOle(source);
  const streams = entries.filter(({ isFolder }) => !isFolder);
  const kind = KINDS.find(([pattern]) => streams.some(({ path }) => pattern.test(path)))?.[1] ?? "OLE file";
  const macros = readMacros(entries);
  const objects = streams
    .filter(({ path }) => /\x01Ole10Native$/.test(path))
    .slice(0, 50)
    .map(({ read, size }) => ({ ...packedObject(read(4096)), size }));
  const leads = [
    ...(macros?.leads ?? []),
    ...objects.map(
      ({ name, from, size }) =>
        `A file is packed inside: ${name ?? "without a name"} (${many(size, "byte")})${from ? `, from ${from}` : ""}`,
    ),
    ...(streams.some(({ path }) => /Equation Native$/i.test(path))
      ? ["It has an object of the old equation editor, which attacks have often used (CVE-2017-11882)."]
      : []),
    ...(kind.includes("password")
      ? ["The content is encrypted with a password. Nothing can be read without it."]
      : []),
  ];
  return {
    entries,
    streams,
    kind,
    macros,
    leads,
    list: some(
      streams.map(
        ({ path, size }) =>
          `${count(size)}  ${line(
            path.replace(/[\x01-\x1f]/g, (c) => `[${c.charCodeAt(0)}]`),
            120,
          )}`,
      ),
      60,
    ),
  };
}
