// What a task may read, write and connect to. Codex enforces these profiles with the
// operating system's sandbox and its own network proxy; nothing here relies on the model
// following instructions.
import fs from "node:fs";
import { isIP } from "node:net";
import { homedir } from "node:os";
import path from "node:path";

export const ACCESS = ["look", "edit", "internet", "full", "bypass"];

// Never readable by commands a model runs, whatever the access level. Keeping
// at least one "deny" entry also matters for enforcement: without it, a single
// approved command would run outside both the sandbox and the network proxy.
export const PRIVATE_PATHS = [
  "~/.ssh",
  "~/.gnupg",
  "~/.config", // most command-line tools store their logins here
  "~/.config/git/credentials",
  "~/.aws",
  "~/.azure",
  "~/.oci",
  "~/.kube",
  "~/.docker",
  "~/.fly",
  "~/.railway",
  "~/.supabase",
  "~/.wrangler",
  "~/.terraform.d",
  "~/.vault-token",
  "~/.databrickscfg",
  "~/.modal.toml",
  "~/.kaggle",
  "~/.runpod",
  "~/.vast_api_key",
  "~/.huggingface",
  "~/.cache/huggingface/token",
  "~/.s3cfg",
  "~/.boto",
  "~/.netrc",
  "~/.git-credentials",
  "~/.npmrc", // npm works without it
  "~/.pypirc",
  "~/.cargo/credentials.toml",
  "~/.gem/credentials",
  "~/.composer/auth.json",
  "~/.sentryclirc",
  "~/.pgpass",
  "~/.my.cnf",
  "~/.password-store",
  "~/.gemini",
  "~/.cursor",
  "~/.local/share/opencode",
  "~/.codex",
  "~/.claude",
  "~/.claude.json",
  "~/.zsh_history",
  "~/.zsh_sessions",
  "~/.python_history",
  "~/.node_repl_history",
  "~/.psql_history",
  "~/.bash_history",
  "~/.zshrc",
  "~/.zshenv",
  "~/.zprofile",
  "~/.bashrc",
  "~/.bash_profile",
  "~/.profile",
  "~/.zlogin",
  "~/Library/LaunchAgents", // programs that start automatically
  "~/Library/Keychains",
  "~/Library/Application Support",
  "~/Library/Preferences/netlify",
  "~/Library/Preferences/.wrangler",
  "~/Library/Cookies",
  "~/Library/Messages",
  "~/Library/Mail",
  "~/Library/Safari",
  "~/Library/Group Containers",
  "~/Library/Containers",
  ...(process.platform === "win32"
    ? [
        "~/AppData/Roaming/gh",
        "~/AppData/Roaming/Microsoft/Credentials",
        "~/AppData/Roaming/Microsoft/Protect",
        "~/AppData/Roaming/Microsoft/Windows/PowerShell/PSReadLine",
        "~/AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup",
        "~/AppData/Roaming/Mozilla/Firefox",
        "~/AppData/Local/Microsoft/Credentials",
        "~/AppData/Local/Microsoft/Edge/User Data",
        "~/AppData/Local/Google/Chrome/User Data",
      ]
    : []),
];

// Windows creates a folder for every missing deny entry, even one meant for a file
// such as .npmrc. Check again when a new profile is made.
const privatePaths = () =>
  process.platform === "win32"
    ? PRIVATE_PATHS.filter((place) => fs.existsSync(path.join(homedir(), place.slice(2))))
    : PRIVATE_PATHS;

// System files and installed programs, but none of the user's own files. The Windows sandbox
// only works if it may read the disk, so there the private folders are what is left out.
const PROGRAMS =
  process.platform === "win32"
    ? { ":root": "read" }
    : {
        ":minimal": "read",
        "/opt/homebrew": "read",
        "/usr/local": "read",
        "/Applications": "read", // Apple's git and python3 live inside Xcode
        "/Library/Developer": "read",
      };

/**
 * Checkpoints are stored next to the data folder, not in it, because access to the data
 * folder is denied and that would block our own git too.
 */
export const checkpointsOf = (dataDir) => `${dataDir}-checkpoints`;

/**
 * Profile for the app's own git and cp commands. A process that a model left behind can
 * replace a file with a symlink at any moment, so these commands must not be able to reach
 * more than the model could: with `tight`, that is the project, installed programs and the
 * paths in `read`.
 */
export const helperProfile = ({ cwd, dataDir, tight, read, write }) => ({
  filesystem: {
    ...(tight ? PROGRAMS : { ":root": "read" }), // the sandbox starts slower with the short list
    // Skip the project itself and paths inside it, which must stay writable.
    ...Object.fromEntries(
      read.filter((place) => !(place + path.sep).startsWith(cwd + path.sep)).map((place) => [place, "read"]),
    ),
    ...Object.fromEntries([...privatePaths(), dataDir].map((place) => [place, "deny"])),
    ":workspace_roots": "write", // the project folder; written as a path, a [ or * in its name would be a pattern
    ...Object.fromEntries(write.map((place) => [place, "write"])),
  },
  network: { enabled: false },
});

const MAX_ADDRESSES = 4096;

function expandCidr(text) {
  const [address, bits] = text.split("/");
  const size = 2 ** (32 - Number(bits));
  if (isIP(address) !== 4 || !(bits >= 0 && bits <= 32)) {
    throw new Error(`"${text}" is not a valid IPv4 range.`);
  }
  if (size > MAX_ADDRESSES) {
    throw new Error(`"${text}" covers ${size} addresses. The largest range is /20.`);
  }
  const number = address.split(".").reduce((total, octet) => total * 256 + Number(octet), 0);
  const first = number - (number % size);
  return Array.from({ length: size }, (_, i) =>
    [24, 16, 8, 0].map((shift) => Math.floor((first + i) / 2 ** shift) % 256).join("."),
  );
}

// A wildcard on one of these would cover the sites of people who never agreed to a test.
const SHARED =
  /^(?:(?:co|com|net|org|gov|edu|ac|go|gob|or|ne|mil)\.[a-z]{2}|(?:.+\.)?amazonaws\.com|(?:github|gitlab)\.io|(?:vercel|netlify|web|run)\.app|(?:pages|workers|fly)\.dev|(?:herokuapp|firebaseapp|appspot|onrender|myshopify|wordpress|blogspot)\.com|(?:azurewebsites|windows|cloudfront)\.net)$/;

/** Converts one scope line to the exact host patterns that Codex's network proxy accepts. */
export function parseTarget(line) {
  let text = line.trim().toLowerCase();
  if (/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(text)) return expandCidr(text);
  text = text.replace(/^[a-z]+:\/\//, "");
  const [place, ...rest] = text.split(/(?=[/?#])/);
  if (isIP(place) && !rest.length) return [place];
  const port = place.match(/:\d+$/)?.[0] ?? "";
  text = place.slice(0, place.length - port.length).replace(/\.$|[[\]]/g, "");
  // Reject it, because allowing more than what was written would widen the scope.
  if (port || !["", "/"].includes(rest.join(""))) {
    throw new Error(
      `"${line.trim()}" names one ${port ? "port" : "path"}, but the network lock works for a whole host. Write ${text} to cover all of it, and describe the narrower limit under "Extra rules".`,
    );
  }
  if (isIP(text) || text === "localhost") return [text];
  const wildcard = text.match(/^\*{1,2}\./)?.[0] ?? "";
  const host = text.slice(wildcard.length);
  const label = "[a-z0-9]([a-z0-9-]*[a-z0-9])?";
  if (!new RegExp(`^(${label}\\.)+${label}$`).test(host)) {
    throw new Error(
      `"${line.trim()}" is not a host. Use names like app.example.com or *.example.com, an IP address, or a range like 10.0.0.0/24.`,
    );
  }
  if (wildcard && SHARED.test(host)) {
    throw new Error(
      `"${line.trim()}" would include sites that belong to other people. List the exact names instead.`,
    );
  }
  return [wildcard + host];
}

export function parseScope(scope, exclude = []) {
  const domains = {};
  for (const line of scope) for (const host of parseTarget(line)) domains[host] = "allow";
  for (const line of exclude) for (const host of parseTarget(line)) domains[host] = "deny";
  return domains;
}

/** The rules that apply to a host, matched like in the proxy, for tools that run in our own process. */
function rulesFor(domains, host) {
  const name = host.toLowerCase().replace(/\.$/, "");
  const matches = (pattern) => {
    if (pattern.startsWith("**.")) {
      return name === pattern.slice(3) || name.endsWith(pattern.slice(2));
    }
    if (pattern.startsWith("*.")) return name.endsWith(pattern.slice(1));
    return name === pattern;
  };
  return Object.entries(domains)
    .filter(([pattern]) => matches(pattern))
    .map(([, rule]) => rule);
}
export function inScope(domains, host) {
  const rules = rulesFor(domains, host);
  return rules.length > 0 && rules.every((rule) => rule === "allow");
}
/**
 * Whether the engagement excludes a host, which then may not be contacted at all, not even
 * to read about it.
 */
export const isExcluded = (domains, host) => rulesFor(domains, host).includes("deny");

/**
 * Builds the sandbox config of a task. Every profile the task might switch to is declared up
 * front, because the engine only knows profiles that exist when the task starts. Names have
 * a per-task suffix: profiles with the same name are merged across config layers, so a file
 * inside the project could widen one with a guessable name. `proxy`: see proxyPlace in
 * windows.mjs.
 */
export function buildPolicy({
  cwd,
  suffix,
  dataDir,
  trusted,
  engagement,
  servers = {},
  locked = [],
  proxy = {},
}) {
  // On Windows this rule would not hide the checkpoints, because the app's own git works there
  // with the same account. Commands still cannot change them, and they hold nothing that could
  // not be read in the projects themselves.
  const ours = process.platform === "win32" ? [dataDir] : [dataDir, checkpointsOf(dataDir)];
  const walls = Object.fromEntries([...privatePaths(), ...ours].map((place) => [place, "deny"]));
  walls["~/.config/git"] = "read"; // git fails if it cannot read this
  const name = (kind) => `${kind}_${suffix}`;
  // Settings and hooks in .git would run later, outside the sandbox, when the user uses git.
  // Locked files need exact paths: the engine takes no patterns here, and it reads a name like
  // app/[slug] as one. Such files are compared after the work instead.
  const workspace = {
    ".": "write",
    ".git": "read",
    ...Object.fromEntries(locked.filter((file) => !/[*?[\]{}]/.test(file)).map((file) => [file, "read"])),
  };
  const offline = { enabled: false };
  const online = (domains, mode = "full") => ({
    enabled: true,
    mode,
    ...proxy,
    allow_local_binding: false,
    allow_upstream_proxy: false,
    domains,
  });
  const files = (access) => ({
    ":root": "read",
    ":workspace_roots": access === "write" ? workspace : "read",
    ...(access === "write" && { ":tmpdir": "write", ":slash_tmp": "write" }),
    ...walls,
  });
  const permissions = {
    [name("look")]: { filesystem: files("read"), network: offline },
    [name("edit")]: { filesystem: files("write"), network: offline },
    [name("internet")]: {
      filesystem: files("write"),
      network: online({ "*": "allow" }),
    },
  };
  if (engagement) {
    // Engagements get a stricter profile: only programs and the workspace.
    const filesystem = {
      ...PROGRAMS,
      ":workspace_roots": workspace,
      ":tmpdir": "write",
      ...walls,
    };
    const domains = parseScope(engagement.scope, engagement.exclude);
    permissions[name("scope")] = { filesystem, network: online(domains) };
    permissions[name("read")] = {
      filesystem: { ...filesystem, ":workspace_roots": "read" },
      network: offline,
    };
    permissions[name("passive")] = {
      filesystem,
      network: online(domains, "limited"),
    };
  }
  return {
    name,
    config: {
      permissions,
      default_permissions: name("look"),
      // A folder under test must not bring its own instructions or settings for the agent.
      projects: { [cwd]: { trust_level: trusted && !engagement ? "trusted" : "untrusted" } },
      // Typing into a live shell would bypass the approval of each command.
      features: { network_proxy: true, unified_exec_tty: false },
      ...(engagement && {
        // git fails when it cannot read the user's own settings.
        shell_environment_policy: { set: { GIT_CONFIG_GLOBAL: "/dev/null" } },
        // Off, because tool servers run outside the sandbox and could reach hosts that are out of
        // scope.
        mcp_servers: Object.fromEntries(
          Object.entries(servers).map(([server, setup]) => [server, { ...setup, enabled: false }]),
        ),
      }),
    },
  };
}

/** The per-turn settings for an access level. */
export function accessSettings({ access, readOnly, engagement, name, locked }) {
  if (engagement) {
    return {
      permissions: name(readOnly ? "read" : engagement.passive ? "passive" : "scope"),
      approvalPolicy: "untrusted", // checks.mjs reviews every command first
      approvalsReviewer: "user",
    };
  }
  const level = readOnly ? "look" : access;
  if (level === "full" || level === "bypass") {
    return {
      permissions: ":danger-full-access",
      approvalPolicy: level === "bypass" ? "never" : "untrusted", // no sandbox here, so ask before every command, except with "bypass"
      approvalsReviewer: "user",
    };
  }
  return {
    permissions: name(ACCESS.includes(level) ? level : "look"),
    // An approved command could write anywhere, including locked files.
    approvalPolicy: locked
      ? {
          granular: {
            sandbox_approval: false,
            rules: true,
            skill_approval: false,
            request_permissions: false,
            mcp_elicitations: true,
          },
        }
      : "on-request",
    approvalsReviewer: "user",
  };
}

const LIMITS = {
  look: "You can read files but not change anything. There is no internet access.",
  edit: "You can change files in this folder and in temporary folders, but a git commit needs approval. There is no internet access.",
  internet:
    "You can change files in this folder and in temporary folders, but a git commit needs approval. You can reach public internet sites. This computer's own services and private networks are blocked.",
  full: "There is no sandbox, and the user approves every command.",
  bypass:
    "There is no sandbox and nobody is asked: what you do happens at once, on the user's real computer. Before you delete, overwrite, send, buy or publish anything that the request does not clearly ask for, ask with ask_you. Never touch passwords, keys or files that have nothing to do with the request.",
};
const ASK_FOR_MORE =
  'If the task truly needs a write outside these limits, run that one command with sandbox_permissions set to "require_escalated" and a one-sentence justification; the user decides. Folders that hold credentials stay blocked.';

/** Describes the task's folder and limits for the model. */
export function describeLimits({ cwd, access, readOnly, engagement }) {
  let limits = ["full", "bypass"].includes(access) ? LIMITS[access] : `${LIMITS[access]} ${ASK_FOR_MORE}`;
  if (engagement)
    limits =
      "You can change files in this folder and in temporary folders. The network reaches only the engagement's in-scope hosts. Nothing can be approved beyond that.";
  if (readOnly) limits = LIMITS.look;
  const today = new Date().toLocaleDateString("sv");
  const windows = process.platform === "win32";
  const shell = windows
    ? "Windows PowerShell 5.1 (it has no &&, and > writes UTF-16, so write files with apply_patch)"
    : path.basename(process.env.SHELL ?? "sh");
  // Windows PowerShell has a curl of its own. That and everything else of .NET ignores the proxy in
  // the environment, and uses the encryption of Windows, which does not work in the sandbox.
  const isOnline = windows && !readOnly && (engagement || access === "internet");
  const proxy = isOnline
    ? "\nThe network works through the proxy in $env:HTTP_PROXY, and programs started from Git Bash cannot use it. For https take curl.exe, git, npm or Python; curl, Invoke-WebRequest and .NET cannot open it here."
    : "";
  return `Folder: ${cwd}\nShell: ${shell}\nToday: ${today}\n${limits}${proxy}`;
}

/** Rejects folders that would give a model access to far more than one project. */
export function checkWorkspace(cwd) {
  const toHome = path.relative(cwd, homedir());
  if (cwd === path.parse(cwd).root || (!path.isAbsolute(toHome) && toHome.split(path.sep)[0] !== "..")) {
    throw new Error(
      "Pick a project folder, not your whole home folder or disk. The model can change anything inside the folder you choose.",
    );
  }
  if (cwd.includes('"'))
    throw new Error("The sandbox cannot handle a double quote in a folder's path. Rename the folder first.");
}
