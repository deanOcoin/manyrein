// Programs and libraries for macOS and iOS (Mach-O), including universal binaries.
import {
  certificatesIn,
  count,
  hex,
  line,
  measurer,
  nameOf,
  numbersIn,
  part,
  sizeText,
  some,
  textAt,
} from "./files-bytes.mjs";
import { plainLines, readPlist } from "./files-package.mjs";

const PROCESSORS = {
  7: "x86",
  0x01000007: "x86-64",
  12: "ARM",
  0x0100000c: "ARM64",
  0x0200000c: "ARM64 (32-bit)",
  18: "PowerPC",
  0x01000012: "PowerPC 64",
};
const TYPES = {
  1: "object file",
  2: "program",
  4: "core dump",
  6: "library",
  7: "dynamic linker",
  8: "bundle",
  9: "library stub",
  10: "debug symbols",
  11: "kernel extension",
  12: "file set",
};
const PLATFORMS = {
  1: "macOS",
  2: "iOS",
  3: "tvOS",
  4: "watchOS",
  5: "bridgeOS",
  6: "Mac Catalyst",
  7: "iOS Simulator",
  8: "tvOS Simulator",
  9: "watchOS Simulator",
  10: "DriverKit",
  11: "visionOS",
  12: "visionOS Simulator",
};
const MINIMUM = { 0x24: "macOS", 0x25: "iOS", 0x2f: "tvOS", 0x30: "watchOS" };
const LIBRARIES = {
  0x0c: "",
  0x80000018: " (may be missing)",
  0x8000001f: " (passed on)",
  0x20: " (loaded when needed)",
  0x80000023: " (upward)",
};
const FLAGS = [
  [0x2, "ad hoc"],
  [0x10000, "hardened runtime"],
  [0x2000, "library validation"],
  [0x800, "restricted"],
  [0x200, "killed if invalid"],
  [0x20000, "signed by the linker"],
];
// Entitlements that switch off a protection.
const RISKY =
  /get-task-allow|disable-library-validation|allow-dyld-environment-variables|allow-unsigned-executable-memory|disable-executable-page-protection|allow-jit|cs\.debugger|private\.|temporary-exception|platform-application|no-sandbox/;
const MOST_SYMBOLS = 150_000;

const version = (value) => `${value >>> 16}.${(value >>> 8) & 255}${value & 255 ? `.${value & 255}` : ""}`;
const rights = (value) => `${value & 1 ? "r" : "-"}${value & 2 ? "w" : "-"}${value & 4 ? "x" : "-"}`;

function readSignature(source, offset, size) {
  const bytes = source.slice(offset, Math.min(size, 8 << 20));
  const { u8, u32 } = numbersIn(bytes, false);
  if (u32(0) !== 0xfade0cc0) return { broken: true, signers: [] };
  const found = { signers: [] };
  const seen = new Set();
  for (let i = 0; i < Math.min(u32(8), 50); i++) {
    const at = u32(16 + i * 8);
    const blob = bytes.subarray(at, at + Math.max(8, u32(at + 4)));
    if (seen.has(u32(at))) continue; // only the first of each kind counts
    seen.add(u32(at));
    if (u32(at) === 0xfade0c02) {
      found.id = line(textAt(blob, u32(at + 20), 200), 200);
      found.flags = u32(at + 12);
      found.hash = { 1: "SHA-1", 2: "SHA-256", 3: "SHA-256", 4: "SHA-384" }[u8(at + 37)];
      if (u32(at + 8) >= 0x20200 && u32(at + 48)) found.team = line(textAt(blob, u32(at + 48), 60), 60);
    }
    if (u32(at) === 0xfade7171) found.rights = readPlist(blob.subarray(8));
    if (u32(at) === 0xfade0b01 && blob.length > 8) found.signers = certificatesIn(blob);
  }
  return found;
}

function readSymbols(source, { offset, total, strings, stringSize }, { wide, little }) {
  const step = wide ? 16 : 12;
  const bytes = source.slice(offset, Math.min(total, MOST_SYMBOLS) * step);
  const names = source.slice(strings, Math.min(stringSize, 48 << 20));
  const { u8, u16, u32 } = numbersIn(bytes, little);
  const out = { imports: [], exports: [], functions: [] };
  for (let at = 0; at + step <= bytes.length; at += step) {
    const type = u8(at + 4);
    if (type & 0xe0) continue; // debugging symbol
    const name = textAt(names, u32(at), 300, "latin1").replace(/^_/, "");
    if (!name) continue;
    if ((type & 0x0e) === 0 && type & 1) out.imports.push(name);
    else if ((type & 0x0e) === 0x0e) {
      if (type & 1 && !(type & 0x10)) out.exports.push(name);
      if (!(u16(at + 6) & 0x10) || !(type & 1)) out.functions.push(name);
    }
  }
  return out;
}

function readSlice(source) {
  const magic = source.slice(0, 4).toString("hex");
  const little = magic === "cffaedfe" || magic === "cefaedfe";
  const wide = magic === "cffaedfe" || magic === "feedfacf";
  if (!little && !wide && magic !== "feedface") return undefined;
  const head = numbersIn(source.slice(0, 32), little);
  const [processor, variant, type, commandCount, flags] = [
    head.u32(4),
    head.u32(8),
    head.u32(12),
    head.u32(16),
    head.u32(24),
  ];
  const commands = source.slice(wide ? 32 : 28, Math.min(head.u32(20), 8 << 20));
  const { u32, u64 } = numbersIn(commands, little);
  const word = wide ? u64 : u32;
  const about = { libraries: [], paths: [], sections: [], segments: [], places: [] };
  for (let at = 0, n = 0; at + 8 <= commands.length && n < Math.min(commandCount, 20_000); n++) {
    const [command, size] = [u32(at), u32(at + 4)];
    if (size < 8) break;
    const text = (offset) => line(textAt(commands.subarray(at, at + size), offset, 500), 300);
    if (command === 1 || command === 0x19) {
      const is64 = command === 0x19;
      const segment = {
        name: line(textAt(commands, at + 8, 16, "latin1"), 16),
        address: is64 ? u64(at + 24) : u32(at + 24),
        size: is64 ? u64(at + 32) : u32(at + 28),
        offset: is64 ? u64(at + 40) : u32(at + 32),
        stored: is64 ? u64(at + 48) : u32(at + 36),
        most: u32(at + (is64 ? 56 : 40)),
        rights: u32(at + (is64 ? 60 : 44)),
      };
      about.segments.push(segment);
      const [start, step] = is64 ? [72, 80] : [56, 68];
      for (let i = 0; i < Math.min(u32(at + (is64 ? 64 : 48)), 300) && start + (i + 1) * step <= size; i++) {
        const from = at + start + i * step;
        if (about.sections.length < 2000)
          about.sections.push({
            name: line(textAt(commands, from, 16, "latin1"), 16),
            segment: line(textAt(commands, from + 16, 16, "latin1"), 16),
            address: is64 ? u64(from + 32) : u32(from + 32),
            size: is64 ? u64(from + 40) : u32(from + 36),
            offset: u32(from + (is64 ? 48 : 40)),
            kind: u32(from + (is64 ? 64 : 56)) & 255,
            rights: rights(segment.rights),
          });
      }
    }
    if (command in LIBRARIES)
      about.libraries.push(`${text(u32(at + 8))} ${version(u32(at + 16))}${LIBRARIES[command]}`);
    if (command === 0x0d) about.name = text(u32(at + 8));
    if (command === 0x0e) about.linker = text(u32(at + 8));
    if (command === 0x8000001c) about.paths.push(text(u32(at + 8)));
    if (command === 0x80000028) about.entry = u64(at + 8);
    if (command === 5) about.oldEntry = true;
    if (command === 2)
      about.table = {
        offset: u32(at + 8),
        total: u32(at + 12),
        strings: u32(at + 16),
        stringSize: u32(at + 20),
      };
    if (command === 0x1b)
      about.uuid = commands
        .subarray(at + 8, at + 24)
        .toString("hex")
        .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5")
        .toUpperCase();
    if (command === 0x32)
      about.made = `${PLATFORMS[u32(at + 8)] ?? "?"} ${version(u32(at + 12))} or newer, SDK ${version(u32(at + 16))}`;
    if (MINIMUM[command])
      about.made ??= `${MINIMUM[command]} ${version(u32(at + 8))} or newer, SDK ${version(u32(at + 12))}`;
    if (command === 0x1d) about.signature ??= readSignature(source, u32(at + 8), u32(at + 12));
    if (command === 0x21 || command === 0x2c) about.encrypted = u32(at + 16);
    at += size;
  }
  return { ...about, wide, little, processor, variant, type, flags, word };
}

function describeSlice(source, slice, measure) {
  const { flags, type, signature, sections, segments, libraries } = slice;
  const table = slice.table && readSymbols(source, slice.table, slice);
  const imports = [...new Set(table?.imports ?? [])];
  const has = (name) =>
    imports.some((one) => name.test(one)) || table?.functions.some((one) => name.test(one));
  const languages = [
    [/^__objc_/, "Objective-C"],
    [/^__swift5?_/, "Swift"],
    [/^__gopclntab|^__go_buildinfo/, "Go"],
  ]
    .filter(([pattern]) => sections.some(({ name }) => pattern.test(name)))
    .map(([, name]) => name);
  if (imports.some((name) => /^(?:_ZN|_Z[NS]t|_ZTV)/.test(name))) languages.push("C++");
  const isProgram = type === 2;
  const team = signature?.team && `, team ${signature.team}`;
  const kinds = signature && FLAGS.filter(([bit]) => signature.flags & bit).map(([, name]) => name);
  const signer =
    signature?.signers.find(
      (certificate) =>
        !signature.signers.some((other) => other.issuer === certificate.subject && other !== certificate),
    ) ?? signature?.signers[0];
  const entitlements = signature?.rights && typeof signature.rights === "object" ? signature.rights : {};
  const risky = Object.entries(entitlements)
    .filter(([name, value]) => RISKY.test(name) && value !== false)
    .map(([name]) => name);
  const entry = slice.entry;
  const leads = [];
  if (risky.length)
    leads.push(
      `Entitlements that switch off a protection or give special rights: ${some(
        risky.map((name) => line(name, 100)),
        10,
      ).join(", ")}`,
    );
  if (segments.some((one) => (one.rights & 6) === 6))
    leads.push("A part of memory is writable and executable at the same time.");
  const relative = slice.paths.filter(
    (path) => !path.startsWith("@") && !/^\/(?:usr\/lib|System)\//.test(path),
  );
  if (relative.length && isProgram)
    leads.push(
      `Libraries are also searched in ${some(relative, 5).join(", ")}. If somebody else can write there, they can load code into the program.`,
    );
  const own = libraries.filter((path) => !/^(?:@|\/usr\/lib\/|\/System\/)/.test(path));
  if (own.length && isProgram) leads.push(`Libraries outside of the system: ${some(own, 6).join(", ")}`);
  if (signature?.broken) leads.push("The code signature is damaged.");
  const end = Math.max(0, ...segments.map(({ offset, stored }) => offset + stored));
  if (end && source.size > end)
    leads.push(
      `${sizeText(source.size - end)} of other data follow at ${hex(end)}, behind the end of the program.`,
    );
  return {
    title: `Mach-O ${slice.wide ? "64" : "32"}-bit ${TYPES[type] ?? `file of type ${type}`} for ${PROCESSORS[slice.processor] ?? `processor ${slice.processor}`}${slice.processor === 0x0100000c && (slice.variant & 0xffffff) === 2 ? " (arm64e)" : ""}`,
    facts: [
      [
        "Entry point",
        entry !== undefined
          ? `file offset ${hex(entry)}`
          : slice.oldEntry
            ? "set the old way (LC_UNIXTHREAD)"
            : undefined,
      ],
      ["Made for", slice.made],
      ["Written in", languages.join(", ") || undefined],
      ["Name as a library", slice.name],
      ["Library paths", slice.paths.join(", ") || undefined],
      [
        "Symbols",
        table
          ? `${count(table.exports.length)} offered, ${count(imports.length)} needed${table.functions.length > table.exports.length + 20 ? ", not stripped" : ""}`
          : "none",
      ],
      ["UUID", slice.uuid],
      [
        "Entitlements",
        Object.keys(entitlements).length
          ? `\n${some(plainLines(entitlements, "  "), 40).join("\n")}`
          : undefined,
      ],
    ],
    protections: [
      ...(isProgram ? [["Random load address (PIE)", flags & 0x200000 ? "yes" : "NO"]] : []),
      ["Stack not executable", flags & 0x20000 ? "NO, the stack is executable" : "yes"],
      [
        "Stack canary",
        has(/^_{0,2}stack_chk_(?:fail|guard)$/)
          ? "yes"
          : imports.length
            ? "not seen: no function for it is used"
            : "cannot be told without symbols",
      ],
      ...(languages.includes("Objective-C")
        ? [
            [
              "Automatic memory management (ARC)",
              has(/^objc_(?:release|retain|storeStrong|autoreleaseReturnValue)/) ? "yes" : "not seen",
            ],
          ]
        : []),
      [
        "Code signature",
        !signature
          ? "none"
          : `${signature.id ?? "?"}${team ?? ""}${signer ? `, by ${nameOf(signer)}` : ""} (not checked)`,
      ],
      ...(signature
        ? [
            ["Hardened runtime", signature.flags & 0x10000 ? "yes" : "NO"],
            ["Signature flags", kinds.join(", ") || "none"],
          ]
        : []),
      ...(slice.encrypted === undefined
        ? []
        : [["Encrypted by the App Store", slice.encrypted ? "yes: its code cannot be read here" : "no"]]),
    ],
    libraries,
    imports: imports.map((name) => [undefined, name]),
    exports: type === 2 ? [] : (table?.exports ?? []),
    functions:
      type === 2 && table && table.functions.length > 3
        ? table.functions.filter(
            (name) =>
              !/^(?:_mh_execute_header|dyld_stub_binder|_?GCC_except_table\d{0,9}|l_?_?OBJC_|_OBJC_|OBJC_|__?swift_|symbolic |radr:)/.test(
                name,
              ),
          )
        : [],
    // Sections of these types have no data in the file.
    sections: sections.map((one) => ({
      name: `${one.segment},${one.name}`,
      address: one.address,
      size: one.size,
      rights: one.rights,
      ...measure(source, one.offset, [1, 12, 18].includes(one.kind) ? 0 : one.size),
    })),
    leads,
  };
}

/** Returns one description per processor architecture. */
export function readMacho(source) {
  const measure = measurer(); // shared by all slices, because they can all point to the same place
  const head = source.slice(0, 8);
  const n = numbersIn(head, false);
  if (n.u32(0) !== 0xcafebabe && n.u32(0) !== 0xcafebabf) {
    const slice = readSlice(source);
    return slice ? [describeSlice(source, slice, measure)] : [];
  }
  const step = n.u32(0) === 0xcafebabf ? 32 : 20;
  const table = numbersIn(source.slice(8, Math.min(n.u32(4), 8) * step), false);
  return Array.from({ length: Math.floor(table.length / step) }, (_, i) => {
    const at = i * step;
    const inner =
      step === 32
        ? part(source, table.u64(at + 8), table.u64(at + 16))
        : part(source, table.u32(at + 8), table.u32(at + 12));
    const slice = readSlice(inner);
    return slice && describeSlice(inner, slice, measure);
  }).filter(Boolean);
}
