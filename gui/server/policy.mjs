// What a task may read, write and connect to. Codex enforces these profiles
// with the operating system's sandbox and its own network proxy; nothing here
// relies on the model behaving.
import { isIP } from "node:net";
import { homedir } from "node:os";
import path from "node:path";

export const ACCESS = ["look", "edit", "internet", "full"];

// Never readable by commands a model runs, whatever the access level. Keeping
// at least one "deny" entry also matters for enforcement: without it, a single
// approved command would run outside both the sandbox and the network proxy.
const PRIVATE_PATHS = [
  "~/.ssh",
  "~/.gnupg",
  "~/.aws",
  "~/.azure",
  "~/.kube",
  "~/.config/gcloud",
  "~/.config/gh",
  "~/.docker",
  "~/.netrc",
  "~/.git-credentials",
  "~/.codex",
  "~/.claude",
  "~/.zsh_history",
  "~/.bash_history",
  "~/.zshrc",
  "~/.zshenv",
  "~/.zprofile",
  "~/.bashrc",
  "~/.bash_profile",
  "~/Library/Keychains",
  "~/Library/Application Support",
  "~/Library/Cookies",
  "~/Library/Messages",
  "~/Library/Mail",
  "~/Library/Safari",
  "~/Library/Group Containers",
];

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
  const number = address
    .split(".")
    .reduce((total, octet) => total * 256 + Number(octet), 0);
  const first = number - (number % size);
  return Array.from({ length: size }, (_, i) =>
    [24, 16, 8, 0].map((shift) => Math.floor((first + i) / 2 ** shift) % 256).join("."),
  );
}

/** One scope line -> the exact host patterns Codex's network proxy accepts. */
export function parseTarget(line) {
  let text = line.trim().toLowerCase();
  if (/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(text)) return expandCidr(text);
  text = text.replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "");
  if (isIP(text)) return [text];
  text = text.replace(/:\d+$/, "").replace(/\.$/, "");
  if (isIP(text) || text === "localhost") return [text];
  const wildcard = text.match(/^\*{1,2}\./)?.[0] ?? "";
  const host = text.slice(wildcard.length);
  const label = "[a-z0-9]([a-z0-9-]*[a-z0-9])?";
  if (!new RegExp(`^(${label}\\.)+${label}$`).test(host)) {
    throw new Error(
      `"${line.trim()}" is not a host. Use names like app.example.com or *.example.com, an IP address, or a range like 10.0.0.0/24.`,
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

/** Same matching rules as the proxy, for tools that run in our own process. */
export function inScope(domains, host) {
  const name = host.toLowerCase().replace(/\.$/, "");
  const matches = (pattern) => {
    if (pattern.startsWith("**.")) {
      return name === pattern.slice(3) || name.endsWith(pattern.slice(2));
    }
    if (pattern.startsWith("*.")) return name.endsWith(pattern.slice(1));
    return name === pattern;
  };
  const rules = Object.entries(domains).filter(([pattern]) => matches(pattern));
  return rules.length > 0 && rules.every(([, rule]) => rule === "allow");
}

/**
 * Every profile a task might switch to is declared up front, because the
 * engine only knows profiles that exist when the task starts. Names carry a
 * per-task suffix: profiles that share a name across config layers merge, so a
 * guessable one could be widened by a file inside the project.
 */
export function buildPolicy({ cwd, suffix, dataDir, trusted, engagement }) {
  const walls = Object.fromEntries(
    [...PRIVATE_PATHS, dataDir].map((place) => [place, "deny"]),
  );
  const name = (kind) => `${kind}_${suffix}`;
  const offline = { enabled: false };
  const online = (domains, mode = "full") => ({
    enabled: true,
    mode,
    allow_local_binding: false,
    allow_upstream_proxy: false,
    domains,
  });
  const files = (access) => ({
    ":root": "read",
    ":workspace_roots": access === "write" ? { ".": "write", ".git": "write" } : "read",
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
    // Engagements get the tight version: only system files and the workspace.
    const filesystem = {
      ":minimal": "read",
      "/opt/homebrew": "read",
      "/usr/local": "read",
      ":workspace_roots": { ".": "write" },
      ":tmpdir": "write",
      ...walls,
    };
    const domains = parseScope(engagement.scope, engagement.exclude);
    permissions[name("scope")] = { filesystem, network: online(domains) };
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
      projects: { [cwd]: { trust_level: trusted ? "trusted" : "untrusted" } },
      features: { network_proxy: true },
    },
  };
}

/** The per-turn settings for an access level. */
export function accessSettings({ access, engagement, name }) {
  if (engagement) {
    return {
      permissions: name(engagement.passive ? "passive" : "scope"),
      // Nothing may ask to leave the scope, so there is nothing to approve.
      approvalPolicy: {
        granular: {
          sandbox_approval: false,
          rules: true,
          skill_approval: false,
          request_permissions: false,
          mcp_elicitations: true,
        },
      },
      approvalsReviewer: "user",
    };
  }
  if (access === "full") {
    return {
      permissions: ":danger-full-access",
      approvalPolicy: "untrusted", // no sandbox, so every command asks first
      approvalsReviewer: "user",
    };
  }
  return {
    permissions: name(ACCESS.includes(access) ? access : "look"),
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
  };
}

const LIMITS = {
  look: "You can read files but not change anything. There is no internet access.",
  edit: "You can change files in this folder and in temporary folders. There is no internet access.",
  internet: "You can change files in this folder and in temporary folders, and reach public internet sites. This computer's own services and private networks are blocked.",
  full: "There is no sandbox, and the user approves every command.",
};
const ASK_FOR_MORE =
  'If the task truly needs a write outside these limits, run that one command with sandbox_permissions set to "require_escalated" and a one-sentence justification; the user decides. Folders that hold credentials stay blocked.';

/** What the model is told about where it works. */
export function describeLimits({ cwd, access, engagement }) {
  const limits = engagement
    ? "You can change files in this folder and in temporary folders. The network reaches only the engagement's in-scope hosts. Nothing can be approved beyond that."
    : `${LIMITS[access]} ${access === "full" ? "" : ASK_FOR_MORE}`.trim();
  const today = new Date().toLocaleDateString("sv");
  return `Folder: ${cwd}\nShell: ${path.basename(process.env.SHELL ?? "sh")}\nToday: ${today}\n${limits}`;
}

/** Folders that would hand a model far more than one project. */
export function checkWorkspace(cwd) {
  const home = homedir();
  if (cwd === home || cwd === "/" || home.startsWith(cwd + path.sep)) {
    throw new Error(
      "Pick a project folder, not your whole home folder or disk. The model can change anything inside the folder you choose.",
    );
  }
}
