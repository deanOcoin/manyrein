// Programs and libraries of any system: what they are, what they are able to do and how they
// are protected. Nothing is executed. The listed abilities are a lead, not proof.
import { No } from "../reach.mjs";
import { count, finder, hex, isDense, line, numbersIn, piecesOf, sizeText, some } from "./files-bytes.mjs";
import { readElf } from "./files-elf.mjs";
import { kindOf } from "./files-kinds.mjs";
import { readMacho } from "./files-macho.mjs";
import { readPe } from "./files-pe.mjs";

const MOST = 300 << 20; // max. bytes searched for signatures of compilers and packers

// Groups imported functions by purpose. Names are matched without leading underscores and
// without the A or W suffix of Windows.
const ABILITIES = [
  [
    "network",
    /^(?:socket|connect|bind|listen|accept4?|send(?:to|msg|mmsg)?|recv(?:from|msg)?|gethostby\w{4,8}|getaddrinfo|inet_\w{3,5}|WSA\w+|closesocket|Internet\w+|Http\w+|WinHttp\w+|URLDownload\w+|URLOpen\w+|Dns\w+|Ftp\w+|NetUser\w+|NetShare\w+|curl_\w+|SSL_\w+|nw_\w+|CFSocket\w+|CFStreamCreate\w+|CFHTTP\w+|CFURLDownload\w+|SCNetwork\w+|OBJC_CLASS_\$_NSURL(?:Session|Connection|Download)\w*)$/,
  ],
  [
    "processes",
    /^(?:CreateProcess\w*|ShellExecute(?:Ex)?|WinExec|system|w?popen|exec[lv][pe]{0,2}|fexecve|v?fork|clone|posix_spawnp?|CreateToolhelp32Snapshot|Process32\w+|EnumProcesses|OpenProcess|TerminateProcess|NtOpenProcess|kill|OBJC_CLASS_\$_NS(?:Task|AppleScript)|NSAppleScript\w*|AuthorizationExecuteWithPrivileges)$/,
  ],
  [
    "code injection",
    /^(?:VirtualAllocEx\w*|WriteProcessMemory|ReadProcessMemory|CreateRemoteThread(?:Ex)?|(?:Nt|Zw)CreateThreadEx|RtlCreateUserThread|QueueUserAPC|(?:Nt|Zw)QueueApcThread\w*|SetThreadContext|(?:Nt|Zw)UnmapViewOfSection|(?:Nt|Zw)WriteVirtualMemory|(?:Nt|Zw)MapViewOfSection|SetWindowsHookEx|process_vm_\w+|task_for_pid|mach_vm_(?:write|allocate|remap)|thread_create_running)$/,
  ],
  [
    "loading code while it runs",
    /^(?:LoadLibrary\w*|LdrLoadDll|LdrGetProcedureAddress|GetProcAddress|dlopen|dlsym|NSCreateObjectFileImageFromMemory|VirtualAlloc|VirtualProtect(?:Ex)?|mprotect|pkey_mprotect|memfd_create|mach_vm_protect)$/,
  ],
  [
    "registry",
    /^(?:Reg(?:Open|Create|Set|Get|Query|Delete|Enum|Save|Load|Restore|Connect|Notify)\w+|SHGetValue|SHSetValue|SHDeleteKey|(?:Nt|Zw)(?:SetValueKey|CreateKey|OpenKey))$/,
  ],
  [
    "services and drivers",
    /^(?:OpenSCManager|CreateService|StartService\w*|ControlService|ChangeServiceConfig2?|DeleteService|(?:Nt|Zw)LoadDriver|DeviceIoControl|init_module|finit_module|SMJobBless|SMLoginItemSetEnabled)$/,
  ],
  [
    "encryption",
    /^(?:Crypt(?!oPP)\w+|BCrypt\w+|NCrypt\w+|EVP_\w+|AES_\w+|RSA_\w+|DES_\w+|RC4\w*|HMAC\w*|SHA\d*_\w+|MD5_\w+|CC(?:Crypt|Hmac|KeyDerivation)\w*|CC_\w+|SecKey\w+|crypto_\w+|gcry_\w+|mbedtls_\w+|SystemFunction0\d\d)$/,
  ],
  [
    "passwords and keys of the system",
    /^(?:SecItem\w+|SecKeychain\w+|CryptUnprotectData|CredRead|CredEnumerate|Lsa\w+|SamConnect|getspnam|pam_\w+|LogonUser)$/,
  ],
  [
    "rights",
    /^(?:AdjustTokenPrivileges|LookupPrivilegeValue|OpenProcessToken|ImpersonateLoggedOnUser|DuplicateTokenEx|setuid|seteuid|setreuid|setresuid|setgid|capset|prctl|chroot|unshare|setns)$/,
  ],
  [
    "anti-debugging",
    /^(?:IsDebuggerPresent|CheckRemoteDebuggerPresent|(?:Nt|Zw)QueryInformationProcess|(?:Nt|Zw)SetInformationThread|OutputDebugString|DebugActiveProcess|BlockInput|ptrace|(?:Nt|Zw)QuerySystemInformation)$/,
  ],
  [
    "keyboard, screen and clipboard",
    /^(?:GetAsyncKeyState|GetKeyboardState|GetKeyState|GetRawInputData|RegisterRawInputDevices|GetForegroundWindow|GetClipboardData|SetClipboardViewer|BitBlt|CGEventTapCreate|CGWindowListCreateImage|CGDisplayCreateImage|IOHIDManager\w+|XQueryKeymap|XGetImage)$/,
  ],
  [
    "files",
    /^(?:CreateFile(?:2|Mapping|Transacted)?|DeleteFile|MoveFile\w*|CopyFile\w*|FindFirstFile\w*|GetTempPath|SetFileAttributes|fopen(?:64)?|open(?:64|at)?|unlink(?:at)?|remove|rename|opendir|readdir|chmod|chown|mkstemp|nftw)$/,
  ],
  [
    "C functions that write without a limit",
    /^(?:gets|strcpy|strcat|sprintf|vsprintf|stpcpy|wcscpy|wcscat|lstrcpy|lstrcat|scanf|sscanf|fscanf|(?:isoc\d\d_)?[fs]?scanf|getwd|realpath|streadd)$/,
  ],
];
const plain = (name) => name.replace(/^_+/, "").replace(/(?<=[a-z2])[AW]$/, "");

// Byte signatures of compilers, packers and built-in libraries. The second element gets the
// bytes that follow and returns the description.
const text = (pattern) => (bytes) =>
  line(bytes.toString("latin1").match(pattern)?.[0] ?? "", 100) || undefined;
const MARKS = [
  ["UPX!", () => 'Packed with UPX. Unpack it with "upx -d" in the sandbox before you look further.'],
  ["MEI\x0c\x0b\x0a\x0b\x0e", () => "Python program packed with PyInstaller. pyinstxtractor takes it apart."],
  ["NUITKA_ONEFILE_PARENT", () => "Python program compiled with Nuitka."],
  ["AU3!EA06", () => "Compiled AutoIt script."],
  ["NullsoftInst", () => "NSIS installer. 7z can list and unpack it."],
  ["Inno Setup Setup Data", () => "Inno Setup installer. innoextract can unpack it."],
  [
    "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
    () => "It can hold a Node.js program (single executable).",
  ],
  ["\n---- Bun! ----\n", () => "JavaScript program packed with Bun."],
  ["d3n0l4nd", () => "JavaScript program packed with Deno."],
  ["VMProtect begin", () => "Protected with VMProtect."],
  ["Obfuscated with", text(/^Obfuscated with [ -~]{3,60}/)],
  ["ConfusedByAttribute", () => ".NET program that was obfuscated with ConfuserEx."],
  ["Mingw-w64 runtime", () => "Compiled with MinGW (GCC for Windows)."],
  ["Borland Delphi", () => "Written in Delphi."],
  ["Embarcadero", () => "Written with a tool of Embarcadero (Delphi or C++Builder)."],
  ["@fatal.nim", () => "Written in Nim."],
  ["OpenSSL 1.", text(/^OpenSSL 1\.\d\.\d[a-z]{0,2}[^\0]{0,30}/)],
  ["OpenSSL 3.", text(/^OpenSSL 3\.\d{1,2}\.\d{1,2}[^\0]{0,30}/)],
  [
    " inflate 1.",
    (bytes) =>
      bytes.toString("latin1").match(/^ inflate (1\.[\d.]{1,8})/)
        ? `zlib ${bytes.toString("latin1").match(/^ inflate (1\.[\d.]{1,8})/)[1]}`
        : undefined,
  ],
  ["libcurl/", text(/^libcurl\/\d[\d.]{1,8}/)],
  ["BusyBox v", text(/^BusyBox v\d[\d.]{1,8}/)],
  ["Linux version ", text(/^Linux version \d[^\s]{2,40}/)],
  ["libpng version 1", text(/^libpng version \d[\d.]{1,10}/)],
  ["expat_", text(/^expat_\d\.\d{1,2}\.\d{1,2}/)],
  ["mbed TLS ", text(/^mbed TLS \d[\d.]{1,10}/)],
  ["wolfSSL ", text(/^wolfSSL \d[\d.]{1,10}/)],
  ["dropbear_", text(/^dropbear_\d{4}\.\d{2}/)],
  ["$Lua: Lua ", text(/^\$Lua: Lua \d[\d.]{1,8}/)],
  ["\x63\x7c\x77\x7b\xf2\x6b\x6f\xc5", () => "AES (its S-box)"],
  ["\x78\xa4\x6a\xd7\x56\xb7\xc7\xe8", () => "MD5 (its constants)"],
  ["\x98\x2f\x8a\x42\x91\x44\x37\x71", () => "SHA-256 (its constants)"],
  ["\x22\xae\x28\xd7\x98\x2f\x8a\x42", () => "SHA-512 (its constants)"],
  ["\x88\x6a\x3f\x24\xd3\x08\xa3\x85", () => "Blowfish (its constants)"],
  ["expand 32-byte k", () => "ChaCha20 or Salsa20 (its constant)"],
  ["\0\0\0\0\x96\x30\x07\x77\x2c\x61\x0e\xee", () => "CRC-32 (its table)"],
];
const FIRST_LIBRARY = MARKS.findIndex(([mark]) => mark.startsWith("OpenSSL"));
const [GO, RUST, CRATE] = [MARKS.length, MARKS.length + 1, MARKS.length + 2];
const findMarks = finder([...MARKS.map(([mark]) => mark), "\xff Go buildinf:", "/rustc/", "registry/src/"]);

/** Go writes its version and all modules into every program. */
function readGo(source, at) {
  const bytes = source.slice(at, 1 << 20);
  if (!(bytes[15] & 2))
    return {
      version: bytes.toString("latin1").match(/go1\.\d{1,2}(?:\.\d{1,2})?/)?.[0] ?? "of an old version",
    };
  let place = 32;
  const read = () => {
    let [size, shift] = [0, 0];
    while (place < bytes.length && shift < 28) {
      const byte = bytes[place++];
      size |= (byte & 127) << shift;
      shift += 7;
      if (!(byte & 128)) break;
    }
    const found = bytes.subarray(place, place + size).toString("utf8");
    place += size;
    return found;
  };
  const version = line(read(), 60);
  const rows = read()
    .slice(16, -16)
    .split("\n")
    .map((row) => row.split("\t"));
  const names = (kind) =>
    rows.filter(([first]) => first === kind).map(([, name, number]) => line(`${name} ${number ?? ""}`, 120));
  return {
    version,
    main: names("mod")[0] ?? names("path")[0],
    parts: names("dep"),
    settings: rows
      .filter(
        ([first, value]) =>
          first === "build" && /^(?:vcs\.revision|vcs\.time|-ldflags|GOOS|GOARCH)=/.test(value ?? ""),
      )
      .map(([, value]) => line(value, 200)),
  };
}

async function readMarks(source, pause) {
  const [marks, crates] = [new Map(), new Set()];
  let [go, rust] = [undefined, undefined];
  for (const [offset, bytes] of piecesOf(source, { end: Math.min(source.size, MOST), overlap: 300 })) {
    findMarks(bytes, Math.min(bytes.length, 1 << 20), (n, at) => {
      if (n === GO) go ??= offset + at;
      else if (n === RUST)
        rust ??= bytes.toString("latin1", at, at + 60).match(/^\/rustc\/([0-9a-f]{40}|[\w.-]{5,40})\//)?.[1];
      else if (n === CRATE) {
        const name =
          crates.size < 400 &&
          bytes
            .toString("latin1", at, at + 200)
            .match(
              /^registry\/src\/[^/\\]{1,80}[/\\]([\w-]{1,60}-\d{1,4}\.\d{1,4}\.\d{1,4}[\w.+-]{0,30})[/\\]/,
            )?.[1];
        if (name) crates.add(name);
      } else if (!marks.has(n)) {
        const found = MARKS[n][1](bytes.subarray(at, at + 200));
        if (found) marks.set(n, found);
      }
    });
    await pause();
  }
  return {
    go: go === undefined ? undefined : readGo(source, go),
    rust,
    crates: [...crates],
    tools: [...marks].filter(([n]) => n < FIRST_LIBRARY).map(([, found]) => found),
    libraries: [...marks].filter(([n]) => n >= FIRST_LIBRARY).map(([, found]) => found),
  };
}

// --------------------------------------------------------------- showing

const row = ([name, value]) => `${name}: ${value}`;
const known = (facts) => facts.filter(([, value]) => value);

function importLines(imports) {
  if (!imports.length) return [];
  const rest = new Set(imports.map(([, name]) => name));
  const groups = ABILITIES.map(([title, pattern]) => {
    const names = [...rest].filter((name) => pattern.test(plain(name)));
    for (const name of names) rest.delete(name);
    return [title, names];
  }).filter(([, names]) => names.length);
  return [
    `Imported functions (${count(imports.length)}) by what they are for. These are leads: ordinary programs use many of them too.`,
    ...groups.map(
      ([title, names]) =>
        `- ${title}: ${some(
          names.map((name) => line(name, 80)),
          16,
        ).join(", ")}`,
    ),
    ...(rest.size
      ? [
          `- others: ${some(
            [...rest].map((name) => line(name, 60)),
            40,
            "; find_strings with search finds a name",
          ).join(", ")}`,
        ]
      : []),
  ];
}

const sectionLine = ({ name, address, size, rights, entropy: bits, stored }) =>
  `${name}  ${hex(address)}  ${sizeText(size)}  ${rights || "-"}${stored ? `  entropy ${bits.toFixed(1)}${isDense(bits, stored) ? " (packed or encrypted?)" : ""}` : "  not in the file"}`;

function binaryLines(about, extra = {}) {
  const list = (title, names, most, more) =>
    names.length
      ? [
          "",
          `${title} (${count(names.length)}): ${some(
            names.map((name) => line(name, 100)),
            most,
            more,
          ).join(", ")}`,
        ]
      : [];
  const leads = [...(extra.leads ?? []), ...about.leads];
  return [
    ...known([...about.facts, ...(extra.facts ?? [])]).map(row),
    ...(about.protections.length
      ? ["", "Protections:", ...about.protections.map((protection) => `- ${row(protection)}`)]
      : []),
    ...(leads.length ? ["", "Worth a look:", ...leads.map((lead) => `- ${lead}`)] : []),
    ...list("Libraries it needs", about.libraries, 40),
    ...(about.imports.length ? ["", ...importLines(about.imports)] : []),
    ...list("Offers to others", about.exports, 40),
    ...ownFunctions(about.functions),
    ...sectionLines(about.sections),
  ];
}

/**
 * C++, Rust and Swift encode the whole signature in the name. These mangled names are only
 * counted, not listed.
 */
function ownFunctions(names) {
  const readable = names.filter((name) => !/^_{0,3}(?:Z[NSTLKGV\d]|R[INMXYC][A-Za-z]|\$[sS]\d)/.test(name));
  if (!names.length) return [];
  const encoded = names.length - readable.length;
  return [
    "",
    `Its own functions (${count(names.length)}${encoded ? `, ${count(encoded)} of them with encoded names of C++, Rust or Swift` : ""}): ${some(
      readable.map((name) => line(name, 80)),
      60,
      "; find_strings with search finds a name",
    ).join(", ")}`,
  ];
}

function sectionLines(sections) {
  const debug = sections.filter(({ name }) => /^\.z?debug_|^__DWARF,/.test(name)).length;
  const shown = sections.filter(({ name }) => !/^\.z?debug_|^__DWARF,/.test(name)).map(sectionLine);
  return shown.length
    ? [
        "",
        "Sections (name, address, size, rights):",
        ...some(shown, 45, " sections"),
        ...(debug ? [`and ${count(debug)} sections with debug information`] : []),
      ]
    : [];
}

/** Lists what the slice for another processor has that the main one does not. */
function differences(about, main) {
  const bare = (name) => name.replace(/\$(?:INODE64|UNIX2003|NOCANCEL|1050)/g, "").replace(/^_+/, "");
  const known = new Set(main.imports.map(([, name]) => bare(name)));
  const own = about.imports.map(([, name]) => name).filter((name) => !known.has(bare(name)));
  const lines = (part) => binaryLines({ ...part, sections: [], functions: [], imports: [], exports: [] });
  const seen = new Set(lines(main));
  const changed = lines(about).filter(
    (text) => text && !seen.has(text) && !/^(?:UUID|Entry point|Symbols):/.test(text),
  );
  return [
    "",
    `${about.title}, where it differs:`,
    ...some(changed, 20),
    ...(own.length
      ? [
          `Also needs these functions: ${some(
            own.map((name) => line(name, 80)),
            30,
          ).join(", ")}`,
        ]
      : []),
    ...(changed.length || own.length ? [] : ["nothing that matters here"]),
  ];
}

const READERS = [
  [(head) => head.readUInt32BE(0) === 0x7f454c46, (source) => [readElf(source)]],
  [
    (head) => head.toString("latin1", 0, 2) === "MZ",
    (source) => {
      if (source.slice(numbersIn(source.slice(60, 4)).u32(0), 4).toString("latin1") !== "PE\0\0")
        throw new No("This is an old DOS program without a Windows part. Use find_strings and view_bytes.");
      return [readPe(source)];
    },
  ],
  [
    (head) =>
      [0xcffaedfe, 0xcefaedfe, 0xfeedfacf, 0xfeedface, 0xcafebabf].includes(head.readUInt32BE(0)) ||
      (head.readUInt32BE(0) === 0xcafebabe && head.readUInt32BE(4) < 40),
    readMacho,
  ],
];
const INSTEAD = {
  "Java class": "In the sandbox, javap -c -p shows its code.",
  "Android DEX code": "In the sandbox, jadx or baksmali shows its code.",
  "Unix static library": "In the sandbox, ar -t lists its parts and nm -A their functions.",
  WebAssembly: "In the sandbox, wasm2wat or wasm-objdump shows its code.",
  "ZIP archive": "Use inspect_archive for it.",
  "Python bytecode": "In the sandbox, pycdc or python -m dis shows its code.",
};

export function readBinary(source) {
  const head = source.slice(0, 64);
  const read = head.length >= 20 && READERS.find(([fits]) => fits(head))?.[1];
  const { name } = kindOf(source);
  if (!read)
    throw new No(
      `This is not a program in the format of Linux, Windows or macOS, but: ${name}. ${INSTEAD[name] ?? "Use inspect_file to see what it is."}`,
    );
  const parts = read(source);
  if (!parts.length)
    throw new No(
      "The headers of this program are damaged, so nothing can be read from it. Use inspect_file and view_bytes.",
    );
  return parts;
}

export async function describeBinary(source, pause) {
  const [first, ...others] = readBinary(source);
  const { go, rust, crates, tools, libraries } = await readMarks(source, pause);
  const main = [first, ...others].find(({ title }) => title.includes("ARM64")) ?? first;
  const facts = [
    ["Compiler or packer", tools.join(" ") || undefined],
    [
      "Go",
      go &&
        `${go.version}${go.main ? `, module ${go.main}` : ""}${go.settings?.length ? `, ${go.settings.join(", ")}` : ""}`,
    ],
    ["Go modules inside", go?.parts?.length ? some(go.parts, 40).join(", ") : undefined],
    ["Rust", rust || crates.length ? `compiler ${rust ?? "unknown"}` : undefined],
    [
      "Rust crates inside",
      crates.length
        ? some(
            crates.map((name) => line(name, 80)),
            60,
          ).join(", ")
        : undefined,
    ],
    ["Built-in libraries and methods", libraries.join(", ") || undefined],
  ];
  const lines = binaryLines(main, { facts });
  const rest = others.length ? [first, ...others].filter((about) => about !== main) : [];
  const title = others.length
    ? `${main.title}. The file has parts for ${count(rest.length + 1)} processors`
    : main.title;
  return [
    `${line(source.name, 120)}: ${title}, ${sizeText(source.size)}`,
    ...lines,
    ...rest.flatMap((about) => differences(about, main)),
  ].join("\n");
}
