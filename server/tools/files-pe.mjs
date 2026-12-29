// Windows programs and libraries (PE), also .NET.
import { createHash } from "node:crypto";
import {
  certificatesIn,
  count,
  entropy,
  hex,
  line,
  many,
  measurer,
  nameOf,
  numbersIn,
  sizeText,
  some,
  textAt,
  time,
  wideTextAt,
} from "./files-bytes.mjs";

const MACHINES = {
  0x14c: "x86",
  0x8664: "x86-64",
  0xaa64: "ARM64",
  0x1c0: "ARM",
  0x1c4: "ARM",
  0x200: "Itanium",
  0xebc: "EFI bytecode",
  0x5032: "RISC-V 32",
  0x5064: "RISC-V 64",
};
const SUBSYSTEMS = {
  1: "driver or system part",
  2: "window program",
  3: "console program",
  9: "Windows CE program",
  10: "EFI program",
  11: "EFI boot driver",
  12: "EFI driver",
  13: "EFI ROM",
  16: "boot program",
};
const [EXPORTS, IMPORTS, RESOURCES, SECURITY, DEBUG, TLS, CONFIG, DELAYED, DOTNET] = [
  0, 1, 2, 4, 6, 9, 10, 13, 14,
];
const RESOURCE_TYPES = {
  1: "cursor",
  2: "bitmap",
  3: "icon",
  4: "menu",
  5: "dialog",
  6: "text",
  9: "shortcuts",
  10: "data (RCDATA)",
  11: "messages",
  12: "cursor group",
  14: "icon group",
  16: "version",
  23: "HTML",
  24: "manifest",
};
const PACKER_SECTIONS = [
  [/^UPX\d/, "UPX"],
  [/^\.?aspack|^\.adata/, "ASPack"],
  [/^\.MPRESS/, "MPRESS"],
  [/^\.themida|^\.winlice/i, "Themida"],
  [/^\.vmp\d/, "VMProtect"],
  [/^\.petite/, "Petite"],
  [/^\.nsp\d/, "NsPack"],
  [/^PEC2|^pec1/, "PECompact"],
  [/^\.enigma/, "Enigma"],
  [/^\.ndata$/, "NSIS installer"],
  [/^\.boom|^\.ccg/, "The Boomerang"],
  [/^\.perplex/, "Perplex"],
  [/^FSG!/, "FSG"],
  [/^\.taz/, "PESpin"],
  [/^_winzip_/, "WinZip self-extractor"],
];
const MOST_FUNCTIONS = 20_000;

/** Reads the headers and gives access by virtual address, as Windows would map the file. */
function open(source) {
  const start = numbersIn(source.slice(0, 64)).u32(60);
  const head = source.slice(start, 24 + 240);
  const { u16, u32, u64 } = numbersIn(head);
  const wide = u16(24) === 0x20b;
  const optional = u16(20);
  const directories = Array.from({ length: Math.min(16, u32(wide ? 132 : 116)) }, (_, i) => ({
    address: u32((wide ? 136 : 120) + i * 8),
    size: u32((wide ? 140 : 124) + i * 8),
  }));
  const table = source.slice(start + 24 + optional, Math.min(u16(6), 200) * 40);
  const t = numbersIn(table);
  const sections = Array.from({ length: Math.floor(table.length / 40) }, (_, i) => ({
    name: line(textAt(table, i * 40, 8, "latin1"), 20),
    memory: t.u32(i * 40 + 8),
    address: t.u32(i * 40 + 12),
    size: t.u32(i * 40 + 16),
    offset: t.u32(i * 40 + 20),
    flags: t.u32(i * 40 + 36),
  }));
  const headers = u32(84);
  const toOffset = (address) => {
    const section = sections.find(
      (one) => address >= one.address && address < one.address + Math.max(one.memory, one.size),
    );
    return section
      ? address - section.address < section.size
        ? address - section.address + section.offset
        : NaN
      : address < headers
        ? address
        : NaN;
  };
  const at = (address, size) => source.slice(toOffset(address), size);
  return {
    start,
    wide,
    sections,
    directories,
    toOffset,
    at,
    text: (address, most = 256) => textAt(at(address, most), 0, most, "latin1"),
    word: (bytes, offset) => (wide ? numbersIn(bytes).u64(offset) : numbersIn(bytes).u32(offset)),
    machine: u16(4),
    stamp: u32(8),
    isLibrary: Boolean(u16(22) & 0x2000),
    isFixed: Boolean(u16(22) & 1),
    linker: `${head[26]}.${head[27]}`,
    entry: u32(40),
    base: wide ? u64(48) : u32(52),
    subsystem: u16(92),
    traits: u16(94),
    headers,
    optional,
  };
}

/** Reads one list of functions imported from a library. */
function readNames(pe, address, names) {
  const step = pe.wide ? 8 : 4;
  const top = pe.wide ? 2 ** 63 : 2 ** 31;
  const table = pe.at(address, 4096 * step);
  for (let at = 0; at + step <= table.length && names.length < MOST_FUNCTIONS; at += step) {
    const value = pe.word(table, at);
    if (!value) return;
    names.push(value >= top ? `#${numbersIn(table).u16(at)}` : line(pe.text(value + 2), 200));
  }
}

function readImports(pe) {
  const found = [];
  const add = (nameAddress, listAddress, delayed) => {
    const library = line(pe.text(nameAddress), 100);
    const names = [];
    if (library) readNames(pe, listAddress, names);
    if (library) found.push({ library, names, delayed });
  };
  const total = () => found.reduce((sum, { names }) => sum + names.length, 0);
  const plain = pe.at(pe.directories[IMPORTS]?.address, 20 * 1000);
  const late = pe.at(pe.directories[DELAYED]?.address, 32 * 200);
  const [p, l] = [numbersIn(plain), numbersIn(late)];
  if (pe.directories[IMPORTS]?.address)
    for (let at = 0; at + 20 <= plain.length && p.u32(at + 12) && total() < MOST_FUNCTIONS; at += 20)
      add(p.u32(at + 12), p.u32(at) || p.u32(at + 16));
  if (pe.directories[DELAYED]?.address)
    for (let at = 0; at + 32 <= late.length && l.u32(at + 4) && total() < MOST_FUNCTIONS; at += 32)
      add(l.u32(at + 4), l.u32(at + 16), true);
  return found;
}

/**
 * The imphash, the usual fingerprint of the import list. Some libraries are often imported
 * by number only, and resolving these would need tables that are not included here.
 */
function importHash(imports) {
  const listed = imports.filter(({ delayed }) => !delayed);
  if (
    !listed.length ||
    listed.some(
      ({ library, names }) =>
        /^(?:ws2_32|wsock32|oleaut32)\./i.test(library) && names.some((name) => name.startsWith("#")),
    )
  )
    return undefined;
  const parts = listed.flatMap(({ library, names }) =>
    names.map(
      (name) =>
        `${library.toLowerCase().replace(/\.(?:dll|ocx|sys)$/, "")}.${name.toLowerCase().replace(/^#/, "ord")}`,
    ),
  );
  return createHash("md5").update(parts.join(",")).digest("hex");
}

function readExports(pe) {
  const { address, size } = pe.directories[EXPORTS] ?? {};
  if (!address) return { names: [] };
  const table = pe.at(address, 40);
  const { u32 } = numbersIn(table);
  const pointers = numbersIn(pe.at(u32(32), Math.min(u32(24), 10_000) * 4));
  const targets = numbersIn(pe.at(u32(28), Math.min(u32(20), 10_000) * 4));
  let forwarded = 0;
  for (let at = 0; at < targets.length; at += 4)
    if (targets.u32(at) >= address && targets.u32(at) < address + size) forwarded++;
  return {
    library: line(pe.text(u32(12)), 100),
    forwarded,
    names: Array.from({ length: Math.floor(pointers.length / 4) }, (_, i) =>
      line(pe.text(pointers.u32(i * 4)), 200),
    ).filter(Boolean),
  };
}

/** The resource tree has three levels: type, name, language. */
function readResources(pe) {
  const base = pe.directories[RESOURCES]?.address;
  if (!base) return [];
  const found = [];
  let steps = 0;
  const walk = (offset, depth, type) => {
    const table = pe.at(base + offset, 16 + 8 * 500);
    const { u16, u32 } = numbersIn(table);
    const entries = Math.min(u16(12) + u16(14), 500);
    for (let i = 0; i < entries && found.length < 2000 && ++steps < 10_000; i++) {
      const [id, target] = [u32(16 + i * 8), u32(20 + i * 8)];
      const name = depth
        ? type
        : id & 0x80000000
          ? line(
              wideTextAt(
                pe.at(base + (id & 0x7fffffff) + 2, 128),
                0,
                Math.min(60, numbersIn(pe.at(base + (id & 0x7fffffff), 2)).u16(0)),
              ),
              60,
            )
          : id;
      if (target & 0x80000000) {
        if (depth < 3) walk(target & 0x7fffffff, depth + 1, name);
      } else {
        const leaf = numbersIn(pe.at(base + target, 16));
        found.push({ type: name, address: leaf.u32(0), size: leaf.u32(4) });
      }
    }
  };
  walk(0, 0);
  return found;
}

const VERSION = [
  "CompanyName",
  "ProductName",
  "FileDescription",
  "OriginalFilename",
  "InternalName",
  "FileVersion",
  "LegalCopyright",
  "Comments",
];
function versionFacts(bytes) {
  return VERSION.map((key) => {
    const at = bytes.indexOf(Buffer.from(`${key}\0`, "utf16le"));
    if (at < 0) return undefined;
    const start = (at + (key.length + 1) * 2 + 3) & ~3; // values are aligned to four bytes
    const text = line(wideTextAt(bytes, start, 200), 160);
    return text && `${key} ${JSON.stringify(text)}`;
  }).filter(Boolean);
}

function debugFacts(pe, source) {
  const { address, size } = pe.directories[DEBUG] ?? {};
  const facts = {};
  if (!address) return facts;
  const table = pe.at(address, Math.min(size, 28 * 30));
  const { u32 } = numbersIn(table);
  for (let at = 0; at + 28 <= table.length; at += 28) {
    const data = source.slice(u32(at + 24), Math.min(u32(at + 16), 1024));
    if (u32(at + 12) === 2 && data.toString("latin1", 0, 4) === "RSDS")
      facts.pdb = line(textAt(data, 24, 500), 300);
    if (u32(at + 12) === 16) facts.repeatable = true;
    if (u32(at + 12) === 20) facts.shadowStack = Boolean(data[0] & 1);
  }
  return facts;
}

/** Protections that are only listed in the load config table. */
function configFacts(pe) {
  const { address } = pe.directories[CONFIG] ?? {};
  if (!address) return {};
  const table = pe.at(address, 320);
  const size = numbersIn(table).u32(0);
  const field = (small, wide) =>
    (pe.wide ? wide + 8 : small + 4) <= Math.max(size, 64) ? pe.word(table, pe.wide ? wide : small) : 0;
  return {
    cookie: field(60, 88),
    handlers: pe.wide ? undefined : field(64, 0),
    guarded: field(84, 136),
    known: true,
  };
}

function dotnetFacts(pe) {
  const { address } = pe.directories[DOTNET] ?? {};
  if (!address) return undefined;
  const header = numbersIn(pe.at(address, 72));
  const root = pe.at(header.u32(8), 64);
  const flags = header.u32(16);
  return {
    version: line(textAt(root, 16, 32), 32),
    traits: [
      flags & 1 ? "only .NET code" : "mixed with native code",
      flags & 8 && "strong name",
      flags & 2 && "needs 32 bits",
    ]
      .filter(Boolean)
      .join(", "),
  };
}

const rights = (flags) =>
  `${flags & 0x40000000 ? "r" : "-"}${flags & 0x80000000 ? "w" : "-"}${flags & 0x20000000 ? "x" : "-"}`;

export function readPe(source) {
  const pe = open(source);
  const { sections, directories, traits, wide } = pe;
  const imports = readImports(pe);
  const { names: exported, library, forwarded } = readExports(pe);
  const resources = readResources(pe);
  const [debug, config, dotnet] = [debugFacts(pe, source), configFacts(pe), dotnetFacts(pe)];
  const resource = (type) => resources.find((one) => one.type === type);
  const version = resource(16)
    ? versionFacts(pe.at(resource(16).address, Math.min(resource(16).size, 1 << 16)))
    : [];
  const manifest = resource(24)
    ? pe.at(resource(24).address, Math.min(resource(24).size, 1 << 16)).toString("latin1")
    : "";
  const level = manifest.match(/requestedExecutionLevel[^>]{0,200}level\s?=\s?["'](\w{1,40})/)?.[1];

  const signature = directories[SECURITY]; // the only directory with a file offset instead of an address
  const signed = signature?.address > 0 && signature.size > 8 && signature.address < source.size;
  const signers = signed
    ? certificatesIn(source.slice(signature.address, Math.min(signature.size, 1 << 20)))
    : [];
  const signer =
    signers.find(
      (certificate) =>
        !signers.some((other) => other !== certificate && other.issuer === certificate.subject),
    ) ?? signers[0];

  const entrySection = sections.find(
    (one) => pe.entry >= one.address && pe.entry < one.address + Math.max(one.memory, one.size),
  );
  const end = sections.reduce(
    (last, { offset, size }) => (size ? Math.max(last, offset + size) : last),
    pe.headers,
  );
  const behind = signed && signature.address >= end ? signature.address - end : source.size - end;
  const measure = measurer();
  const measured = sections.map((one) => ({
    name: one.name || "(no name)",
    address: pe.base + one.address,
    size: one.memory || one.size,
    rights: rights(one.flags),
    ...measure(source, one.offset, one.size),
  }));

  const leads = [];
  const packer = PACKER_SECTIONS.find(([pattern]) => sections.some(({ name }) => pattern.test(name)));
  if (packer) leads.push(`Section names of ${packer[1]}: the real content is packed.`);
  const loose = sections.filter(({ flags }) => (flags & 0xa0000000) >>> 0 === 0xa0000000);
  if (loose.length)
    leads.push(
      `Writable and executable at the same time: ${some(
        loose.map(({ name }) => name || "(no name)"),
        5,
      ).join(", ")}. Packers and self-changing code need that.`,
    );
  const unpacked = sections.filter(({ size, memory, flags }) => !size && memory > 4096 && flags & 0x20000000);
  if (unpacked.length)
    leads.push(
      `Executable but empty in the file: ${unpacked.map(({ name }) => name).join(", ")}. It is filled when the program runs, as packers do.`,
    );
  if (pe.entry && !entrySection) leads.push("The entry point lies outside of every section.");
  else if (pe.entry && sections.length > 1 && entrySection === sections.at(-1))
    leads.push(
      `The entry point lies in the last section (${entrySection.name}), as with packers and infected files.`,
    );
  if (directories[TLS]?.address) {
    const table = pe.at(directories[TLS].address, wide ? 40 : 24);
    const callbacks = pe.word(table, wide ? 24 : 12) - pe.base;
    if (callbacks > 0 && pe.word(pe.at(callbacks, 8), 0))
      leads.push("It has TLS callbacks: code that runs before the entry point.");
  }
  if (behind > 512)
    leads.push(
      `${sizeText(behind)} of other data follow behind the last section at ${hex(end)}, for example an installer's files or a hidden payload.`,
    );
  if (level && level !== "asInvoker")
    leads.push(`It asks for more rights when it starts (${line(level, 40)}).`);
  const packed = resources
    .filter(({ size }) => size > 20_000)
    .slice(0, 50)
    .map((one) => ({ ...one, bytes: pe.at(one.address, Math.min(one.size, 1 << 20)) }))
    .filter(
      ({ bytes }) =>
        entropy(bytes) > 7.5 && !/^(?:\x89PNG|\xff\xd8\xff)/.test(bytes.toString("latin1", 0, 4)),
    );
  if (packed.length)
    leads.push(
      `${many(packed.length, "large resource looks", "large resources look")} packed or encrypted (${some(
        packed.map(({ type, size }) => `${RESOURCE_TYPES[type] ?? type}, ${sizeText(size)}`),
        4,
      ).join("; ")}).`,
    );
  if (!imports.length && !dotnet && pe.subsystem !== 1)
    leads.push("It imports nothing. It finds its functions while it runs, as packers and shellcode do.");
  if (!debug.repeatable && pe.stamp * 1000 > Date.now() + 86_400_000)
    leads.push("Its build date lies in the future.");

  const groups = new Map();
  for (const { type } of resources) groups.set(type, (groups.get(type) ?? 0) + 1);
  const protections = [
    ["Data not executable (DEP, NX)", traits & 0x100 ? "yes" : "NO"],
    [
      "Random load address (ASLR)",
      traits & 0x40
        ? `yes${wide ? (traits & 0x20 ? ", with high entropy" : ", without high entropy") : ""}${pe.isFixed ? ", but it cannot be moved, because its relocations were removed" : ""}`
        : "NO",
    ],
    [
      "Stack cookie (/GS)",
      config.cookie ? "yes" : dotnet ? "not needed for .NET code" : config.known ? "NO" : "not seen",
    ],
    [
      "Control Flow Guard",
      traits & 0x4000 ? `yes${config.guarded ? ` (${count(config.guarded)} functions)` : ""}` : "NO",
    ],
    ...(wide || dotnet
      ? []
      : [
          [
            "Checked exception handlers (SafeSEH)",
            traits & 0x400 ? "not needed, it uses none" : config.handlers ? "yes" : "NO",
          ],
        ]),
    ...(debug.shadowStack === undefined ? [] : [["Shadow stack (CET)", debug.shadowStack ? "yes" : "NO"]]),
    [
      "Signature",
      signed ? `present${signer ? `, by ${nameOf(signer)}` : ""} (not checked)` : "none in the file",
    ],
  ];
  return {
    title: `Windows ${pe.isLibrary ? "library (DLL)" : (SUBSYSTEMS[pe.subsystem] ?? "program")} for ${MACHINES[pe.machine] ?? `processor ${hex(pe.machine)}`} (PE32${wide ? "+" : ""})${dotnet ? `, .NET ${dotnet.version} (${dotnet.traits})` : ""}`,
    facts: [
      [
        "Entry point",
        pe.entry ? `${hex(pe.base + pe.entry)}${entrySection ? ` in ${entrySection.name}` : ""}` : "none",
      ],
      [
        "Built",
        debug.repeatable
          ? "no date (repeatable build)"
          : pe.stamp
            ? `${time(pe.stamp * 1000)} (can be faked)`
            : undefined,
      ],
      ["Linker version", pe.linker],
      ["Describes itself as", version.join(", ") || undefined],
      ["Debug file", debug.pdb],
      ["Name as a library", library],
      ["Import hash", importHash(imports)],
      [
        "Resources",
        resources.length
          ? `${count(resources.length)}: ${some(
              [...groups].map(
                ([type, n]) => `${RESOURCE_TYPES[type] ?? line(String(type), 40)}${n > 1 ? ` ${n}x` : ""}`,
              ),
              15,
            ).join(", ")}`
          : undefined,
      ],
      ["Forwards", forwarded ? `${many(forwarded, "function")} to other libraries` : undefined],
    ],
    protections,
    libraries: imports.map(
      ({ library: name, names, delayed }) =>
        `${name} (${count(names.length)}${delayed ? ", loaded when needed" : ""})`,
    ),
    imports: imports.flatMap(({ library: from, names }) =>
      names.map((name) => [from, name.startsWith("#") ? `${from}${name}` : name]),
    ),
    exports: exported,
    functions: [],
    sections: measured,
    leads,
  };
}
