// ELF programs and libraries (Linux, BSD, firmware). The loader only uses the program
// headers, so these are preferred. Section headers can be missing or wrong.
import { hex, line, measurer, numbersIn, sizeText, textAt } from "./files-bytes.mjs";

const TYPES = { 1: "object file", 2: "program", 3: "library or program", 4: "core dump" };
const MACHINES = {
  2: "SPARC",
  3: "x86",
  4: "m68k",
  8: "MIPS",
  20: "PowerPC",
  21: "PowerPC 64",
  22: "S/390",
  40: "ARM",
  42: "SuperH",
  43: "SPARC V9",
  50: "Itanium",
  62: "x86-64",
  83: "AVR",
  93: "Tricore",
  94: "Xtensa",
  183: "ARM64",
  189: "MicroBlaze",
  195: "ARC",
  220: "Z80",
  243: "RISC-V",
  247: "eBPF",
  252: "C-SKY",
  258: "LoongArch",
};
const SYSTEMS = { 1: "HP-UX", 2: "NetBSD", 6: "Solaris", 9: "FreeBSD", 12: "OpenBSD", 97: "ARM" };
const [MOST_SECTIONS, MOST_SYMBOLS] = [5000, 100_000];

/** Reads the file header. Addresses and sizes have 4 or 8 bytes, which also moves the fields after them. */
function layout(source) {
  const head = source.slice(0, 64);
  const wide = head[4] === 2;
  const little = head[5] !== 2;
  const { u16, u32, u64 } = numbersIn(head, little);
  const [word, after] = [wide ? u64 : u32, wide ? 48 : 36];
  return {
    wide,
    little,
    type: u16(16),
    machine: u16(18),
    system: head[7],
    entry: word(24),
    programs: word(wide ? 32 : 28),
    sections: word(wide ? 40 : 32),
    programSize: u16(after + 6),
    programCount: u16(after + 8),
    sectionSize: u16(after + 10),
    sectionCount: u16(after + 12),
    names: u16(after + 14),
  };
}

function readPrograms(source, { programs, programSize, programCount, wide, little }) {
  const size = Math.max(programSize, wide ? 56 : 32);
  const bytes = source.slice(programs, Math.min(programCount, 512) * size);
  const { u32, u64 } = numbersIn(bytes, little);
  return Array.from({ length: Math.floor(bytes.length / size) }, (_, i) => {
    const at = i * size;
    return wide
      ? {
          type: u32(at),
          flags: u32(at + 4),
          offset: u64(at + 8),
          address: u64(at + 16),
          size: u64(at + 32),
          memory: u64(at + 40),
        }
      : {
          type: u32(at),
          offset: u32(at + 4),
          address: u32(at + 8),
          size: u32(at + 16),
          memory: u32(at + 20),
          flags: u32(at + 24),
        };
  });
}

function readSections(source, { sections, sectionSize, sectionCount, names, wide, little }) {
  const size = Math.max(sectionSize, wide ? 64 : 40);
  const read = (bytes, at) => {
    const { u32, u64 } = numbersIn(bytes, little);
    return wide
      ? {
          name: u32(at),
          type: u32(at + 4),
          flags: u64(at + 8),
          address: u64(at + 16),
          offset: u64(at + 24),
          size: u64(at + 32),
          link: u32(at + 40),
          entry: u64(at + 56),
        }
      : {
          name: u32(at),
          type: u32(at + 4),
          flags: u32(at + 8),
          address: u32(at + 12),
          offset: u32(at + 16),
          size: u32(at + 20),
          link: u32(at + 24),
          entry: u32(at + 36),
        };
  };
  if (!sections) return [];
  const count = sectionCount || read(source.slice(sections, size), 0).size; // above 65,000 the count is stored in the first section
  const bytes = source.slice(sections, Math.min(count, MOST_SECTIONS) * size);
  const list = Array.from({ length: Math.floor(bytes.length / size) }, (_, i) => read(bytes, i * size));
  const texts = list[names === 0xffff ? list[0]?.link : names];
  const strings = texts ? source.slice(texts.offset, Math.min(texts.size, 4 << 20)) : Buffer.alloc(0);
  return list.map((section) => ({
    ...section,
    name: line(textAt(strings, section.name, 200, "latin1"), 60),
  }));
}

/** Splits symbols into imports, exports and the program's own functions. */
function readSymbols(source, { offset, size }, strings, { wide, little }) {
  const step = wide ? 24 : 16;
  const bytes = source.slice(offset, Math.min(size, MOST_SYMBOLS * step));
  const names = source.slice(strings.offset, Math.min(strings.size, 32 << 20));
  const { u8, u16, u32 } = numbersIn(bytes, little);
  const out = { imports: [], exports: [], functions: [] };
  for (let at = step; at + step <= bytes.length; at += step) {
    const name = textAt(names, u32(at), 300, "latin1").replace(/@.*$/, ""); // the part after @ is a version
    if (!name) continue;
    const [info, other, section] = wide
      ? [u8(at + 4), u8(at + 5), u16(at + 6)]
      : [u8(at + 12), u8(at + 13), u16(at + 14)];
    const [kind, isLocal] = [info & 15, info >> 4 === 0];
    if (!section) {
      if (!isLocal) out.imports.push(name);
    } else {
      if (!isLocal && (other & 3) === 0 && (kind === 1 || kind === 2 || kind === 10)) out.exports.push(name);
      if (kind === 2) out.functions.push(name);
    }
  }
  return out;
}

function readNotes(source, places, little) {
  const facts = {};
  for (const { offset, size } of places.slice(0, 20)) {
    const bytes = source.slice(offset, Math.min(size, 1 << 16));
    const { u32 } = numbersIn(bytes, little);
    for (let at = 0; at + 12 <= bytes.length;) {
      const [nameSize, dataSize, type] = [u32(at), u32(at + 4), u32(at + 8)];
      if (nameSize > 256 || dataSize > bytes.length) break;
      const owner = textAt(bytes, at + 12, nameSize, "latin1");
      const start = at + 12 + ((nameSize + 3) & ~3);
      const data = bytes.subarray(start, start + dataSize);
      if (owner === "GNU" && type === 3) facts.buildId = data.toString("hex");
      if (owner === "GNU" && type === 1)
        facts.system = `${["Linux", "Hurd", "Solaris", "FreeBSD"][u32(start)] ?? "?"} from version ${u32(start + 4)}.${u32(start + 8)}.${u32(start + 12)}`;
      if (owner === "GNU" && type === 5)
        for (let p = 0; p + 8 <= data.length; p += 8 + ((numbersIn(data, little).u32(p + 4) + 7) & ~7)) {
          const { u32: field } = numbersIn(data, little);
          if (field(p) === 0xc0000002)
            facts.cet = [field(p + 8) & 1 && "IBT", field(p + 8) & 2 && "SHSTK"].filter(Boolean);
          if (field(p) === 0xc0000000)
            facts.cet = [field(p + 8) & 1 && "BTI", field(p + 8) & 2 && "PAC"].filter(Boolean);
        }
      if (owner === "FDO" && type === 0xcafe1a7e) facts.package = line(textAt(data, 0, 4000), 300);
      if (owner === "Go") facts.isGo = true;
      at = start + ((dataSize + 3) & ~3);
    }
  }
  return facts;
}

const DYNAMIC = {
  1: "needed",
  5: "strings",
  6: "symbols",
  10: "stringSize",
  14: "soname",
  15: "rpath",
  24: "bindNow",
  29: "runpath",
  30: "flags",
  0x6ffffffb: "flags1",
  4: "hash",
};

function readDynamic(source, segment, { wide, little }, toOffset) {
  const step = wide ? 16 : 8;
  const bytes = source.slice(segment.offset, Math.min(segment.size, 1 << 16));
  const { u32, u64 } = numbersIn(bytes, little);
  const word = wide ? u64 : u32;
  const found = { needed: [] };
  for (let at = 0; at + step <= bytes.length; at += step) {
    const [tag, value] = [word(at), word(at + step / 2)];
    if (!tag) break;
    if (tag === 1) found.needed.push(value);
    else if (DYNAMIC[tag]) found[DYNAMIC[tag]] = tag === 24 ? true : value;
  }
  const strings = { offset: toOffset(found.strings), size: found.stringSize ?? 0 };
  const text = (at) =>
    at === undefined ? undefined : line(textAt(source.slice(strings.offset + at, 512), 0, 512), 200);
  const hash = found.hash && numbersIn(source.slice(toOffset(found.hash), 8), little).u32(4);
  const symbolSize = wide ? 24 : 16;
  // The number of symbols is not stored, but the string table usually follows directly after
  // them.
  const symbols = found.symbols && {
    offset: toOffset(found.symbols),
    size: (hash || Math.max(0, (found.strings - found.symbols) / symbolSize)) * symbolSize,
  };
  return {
    ...found,
    needed: found.needed.slice(0, 200).map(text),
    soname: text(found.soname),
    rpath: text(found.rpath),
    runpath: text(found.runpath),
    table: strings,
    symbols,
  };
}

const rights = (flags) => `${flags & 2 ? "r" : "-"}${flags & 1 ? "w" : "-"}${flags & 4 ? "x" : "-"}`;
const OWN_START =
  /^(?:_start|_init|_fini|main\.\.inittask|frame_dummy|register_tm_clones|deregister_tm_clones|__do_global_\w{3,20}|_dl_relocate_static_pie|__libc_csu_\w{4}|__x86\.\w{1,40}|call_weak_fn|_sbrk|__\w{1,60})$/;

export function readElf(source) {
  const head = layout(source);
  const { wide, little, type, machine, entry } = head;
  const programs = readPrograms(source, head);
  const sections = readSections(source, head);
  const loads = programs.filter((program) => program.type === 1);
  const toOffset = (address) => {
    const load = loads.find((one) => address >= one.address && address < one.address + one.size);
    return load ? address - load.address + load.offset : NaN;
  };
  const segment = (kind) => programs.find((program) => program.type === kind);
  const interpreter = segment(3) && textAt(source.slice(segment(3).offset, 256), 0, 256);
  const dynamic = segment(2) && readDynamic(source, segment(2), head, toOffset);
  const notes = readNotes(
    source,
    [
      ...programs.filter((program) => program.type === 4),
      ...sections.filter((section) => section.type === 7),
    ],
    little,
  );

  const table = sections.find((section) => section.type === 2);
  const own = table && readSymbols(source, table, sections[table.link] ?? { offset: 0, size: 0 }, head);
  const dynamicTable = sections.find((section) => section.type === 11);
  const place =
    dynamicTable && sections[dynamicTable.link]
      ? [dynamicTable, sections[dynamicTable.link]]
      : dynamic?.symbols
        ? [dynamic.symbols, dynamic.table]
        : undefined;
  const shared = place && readSymbols(source, ...place, head);
  const imports = [...new Set((shared ?? own)?.imports ?? [])];
  const names = [...imports, ...(own ? own.functions : [])];

  const isLibrary = type === 3 && !(dynamic?.flags1 & 0x08000000) && Boolean(dynamic?.soname || !interpreter);
  const comment = sections.find((section) => section.name === ".comment");
  const compiler =
    comment &&
    [
      ...new Set(
        source
          .slice(comment.offset, Math.min(comment.size, 4096))
          .toString("latin1")
          .split("\0")
          .filter(Boolean),
      ),
    ].map((text) => line(text, 100));
  const glibc =
    place &&
    [
      ...new Set(
        source
          .slice(place[1].offset, Math.min(place[1].size, 32 << 20))
          .toString("latin1")
          .match(/\bGLIBC_2\.\d{1,3}/g) ?? [],
      ),
    ]
      .sort((a, b) => a.slice(8) - b.slice(8))
      .at(-1);

  const stack = segment(0x6474e551);
  const relro = Boolean(segment(0x6474e552));
  const now = dynamic?.bindNow || dynamic?.flags & 8 || dynamic?.flags1 & 1;
  const hasNames = names.length > 0;
  const fortified = names.filter((name) => /^__\w{2,40}_chk$/.test(name) && !/stack_chk/.test(name));
  const linked = type === 2 || type === 3;
  const protections = !linked
    ? []
    : [
        [
          "Stack and heap not executable (NX)",
          !stack
            ? "not stated in the file, so it depends on the system"
            : stack.flags & 1
              ? "NO, the stack is executable"
              : "yes",
        ],
        [
          "Random load address (PIE, ASLR)",
          type === 2 ? "NO, it always loads at the same address" : isLibrary ? "yes (library)" : "yes",
        ],
        [
          "Read-only relocations (RELRO)",
          !dynamic
            ? relro
              ? "partial (static program)"
              : "NO"
            : relro
              ? now
                ? "full"
                : "partial, the GOT stays writable"
              : "NO",
        ],
        [
          "Stack canary",
          names.some((name) =>
            /^_{0,2}(?:stack_chk_(?:fail|guard)|stack_smash_handler|intel_security_cookie)(?:_local)?$/.test(
              name,
            ),
          )
            ? "yes"
            : hasNames
              ? "not seen: no function for it is used"
              : "cannot be told without symbols",
        ],
        [
          "Checked string functions (FORTIFY)",
          fortified.length
            ? `yes (${fortified.length}: ${fortified.slice(0, 4).join(", ")}${fortified.length > 4 ? ", …" : ""})`
            : hasNames
              ? "not seen"
              : "cannot be told without symbols",
        ],
        ...(notes.cet ? [["Checked jumps and returns", notes.cet.length ? notes.cet.join(", ") : "NO"]] : []),
      ];

  const leads = [];
  for (const [name, value] of [
    ["RPATH", dynamic?.rpath],
    ["RUNPATH", dynamic?.runpath],
  ]) {
    if (value)
      leads.push(
        `${name} is ${value}: libraries are searched there first.${/(?:^|:)(?:\.|\/tmp|\/home|\/var\/tmp|$)|(?:^|:)(?![/$])/.test(value) ? " Somebody else may be able to write to that place." : ""}`,
      );
  }
  if (loads.some(({ flags }) => (flags & 3) === 3))
    leads.push(
      "A part of memory is writable and executable at the same time, which packers and self-changing code need.",
    );
  if (linked && !sections.length)
    leads.push("There are no section headers. Packers and some malware remove them.");
  if (head.sections >= source.size && head.sectionCount)
    leads.push("The section headers lie outside of the file: it is cut off or was changed.");
  const end = Math.max(
    ...programs.map(({ offset, size }) => offset + size),
    ...sections.filter((section) => section.type !== 8).map(({ offset, size }) => offset + size),
    head.sections + head.sectionCount * head.sectionSize,
    0,
  );
  if (end && end < source.size)
    leads.push(
      `${sizeText(source.size - end)} of other data follow at ${hex(end)}, behind the end of the program.`,
    );

  const measure = measurer();
  const section = sections.find(
    (one) => entry >= one.address && entry < one.address + one.size && one.address,
  );
  const offered =
    shared?.exports.filter(
      (name) => !/^(?:_init|_fini|_edata|_end|__bss_start|_IO_stdin_used)$/.test(name),
    ) ?? [];
  return {
    title: `ELF ${wide ? "64" : "32"}-bit ${type === 3 ? (isLibrary ? "library" : "program") : (TYPES[type] ?? "file")} for ${MACHINES[machine] ?? `processor ${machine}`}${little ? "" : " (big endian)"}${SYSTEMS[head.system] ? `, ${SYSTEMS[head.system]}` : ""}`,
    facts: [
      ["Entry point", entry ? `${hex(entry)}${section ? ` in ${section.name}` : ""}` : undefined],
      [
        "Linked",
        !linked
          ? undefined
          : interpreter
            ? `dynamically, started by ${line(interpreter, 100)}`
            : dynamic?.needed.length || isLibrary
              ? "dynamically"
              : "statically: everything is inside",
      ],
      ["Name as a library", dynamic?.soname],
      ["Symbols", table ? "not stripped" : "stripped"],
      [
        "Debug information",
        sections.some(({ name }) => name.startsWith(".debug_") || name.startsWith(".zdebug_"))
          ? "yes"
          : undefined,
      ],
      ["Compiler", compiler?.slice(0, 4).join("; ")],
      ["Build id", notes.buildId],
      ["Made for", notes.system],
      ["Package", notes.package],
      ["Newest glibc version it needs", glibc?.slice(6)],
    ],
    protections,
    libraries: dynamic?.needed ?? [],
    imports: imports.map((name) => [undefined, name]),
    exports: offered,
    functions: own ? [...new Set(own.functions)].filter((name) => !OWN_START.test(name)) : [],
    sections: sections
      .filter((one) => one.name && one.type !== 0)
      .map((one) => ({
        name: one.name,
        address: one.address,
        size: one.size,
        rights: one.flags & 2 ? rights((one.flags & 7) | 2) : "",
        ...measure(source, one.offset, one.type === 8 ? 0 : one.size),
      })),
    leads,
    isGo: notes.isGo,
  };
}
