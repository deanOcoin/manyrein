// What the answers of Windows mean. Plain functions that run on any system, so they can be tested
// everywhere. The questions are in windows-facts.mjs.

/**
 * The day of the last security updates: build -> [Home and Pro, Enterprise and Education].
 * https://learn.microsoft.com/windows/release-health/supported-versions-windows-client
 */
const SUPPORT = {
  17763: ["2020-11-10", "2021-05-11"],
  18362: ["2020-12-08", "2020-12-08"],
  18363: ["2021-05-11", "2022-05-10"],
  19041: ["2021-12-14", "2021-12-14"],
  19042: ["2022-05-10", "2023-05-09"],
  19043: ["2022-12-13", "2022-12-13"],
  19044: ["2023-06-13", "2024-06-11"],
  19045: ["2025-10-14", "2025-10-14"],
  22000: ["2023-10-10", "2024-10-08"],
  22621: ["2024-10-08", "2025-10-14"],
  22631: ["2025-11-11", "2026-11-10"],
  26100: ["2026-10-13", "2027-10-12"],
  26200: ["2027-10-12", "2028-10-10"],
  26300: ["2028-10-10", "2029-10-09"],
  28000: ["2028-03-14", "2029-03-13"],
};
const RANKS = ["high", "medium", "low"];
const MOST = 8; // names in one point

const bad = (rank, title, why, fix) => ({ rank, title, why, fix });
const fine = (text) => ({ fine: text });
const hidden = (text) => ({ hidden: text });
const list = (fact) => fact?.list ?? [];
const names = (all, name = (one) => one) =>
  all.slice(0, MOST).map(name).join(", ") + (all.length > MOST ? ` and ${all.length - MOST} more` : "");
const some = (count, one, more = `${one}s`) => `${count} ${count === 1 ? one : more}`;
const registry = (key, name, value) => `reg add "HKLM\\${key}" /v ${name} /t REG_DWORD /d ${value} /f`;
/** Lets everybody read and run what is in a folder, and only administrators change it. */
const closeFolder = (place) =>
  /^[a-z]:\\users\\/i.test(place)
    ? "It is in somebody's own folder. Install it for all users instead, under Program Files."
    : `icacls "${place}" /inheritance:d /remove:g *S-1-5-11 *S-1-1-0 *S-1-5-4 /grant:r "*S-1-5-32-545:(OI)(CI)(RX)"`;
const folderOf = (file) => file.slice(0, file.lastIndexOf("\\"));

/** The name in the certificate of a signature. */
export const signerOf = (subject) => {
  const [, quoted, plain] = /CN=(?:"((?:[^"]|"")+)"|([^,]+))/.exec(subject ?? "") ?? [];
  return quoted?.replaceAll('""', '"') ?? plain;
};

export const systemName = ({ name = "Windows", release, build, patch }) =>
  // Windows 11 still calls itself Windows 10 in the registry.
  `${build >= 22000 ? name.replace("Windows 10", "Windows 11") : name}${release ? ` ${release}` : ""} (build ${build}${patch ? `.${patch}` : ""})`;

function* system({ system: { kind, edition = "", build }, updated }, today) {
  const isHome = /^(?:Core|Professional)/.test(edition);
  // Servers and the editions that stay the same for years have dates of their own.
  const end = kind === "WinNT" && !/EnterpriseS/.test(edition) && SUPPORT[build]?.[isHome ? 0 : 1];
  if (end && end < today) {
    const isExtended = build === 19045 && updated > end;
    yield bad(
      isExtended ? "low" : "high",
      isExtended
        ? "Windows 10 only gets extended security updates"
        : "Windows gets no security updates any more",
      `Support for this version ended on ${end}. ${isExtended ? "The extended updates end as well." : "Every hole found since then stays open."}`,
      "Look under Settings > Windows Update for a newer version.",
    );
  } else if (updated) {
    const days = Math.round((Date.parse(today) - Date.parse(updated)) / 86_400_000);
    yield days > 45
      ? bad(
          days > 100 ? "high" : "medium",
          `The last Windows update was installed ${days} days ago`,
          "Microsoft repairs holes every month, and attackers read what was repaired.",
          "Settings > Windows Update > Check for updates.",
        )
      : fine(`updated on ${updated}`);
  } else yield hidden("the date of the last update");
}

function* protection({ firewall, antivirus, defender, bitlocker, secureBoot }) {
  const profiles = list(firewall);
  const off = profiles.filter(({ on }) => !on);
  const open = profiles.filter(({ on, inbound }) => on && inbound === "Allow");
  const change = (which, to) =>
    `Set-NetFirewallProfile -Profile ${which.map(({ name }) => name).join(",")} ${to}`;
  if (!profiles.length) yield hidden("the firewall");
  if (off.length)
    yield bad(
      "high",
      `The firewall is off for ${names(off, ({ name }) => name.toLowerCase())} networks`,
      "Every program that waits for connections can be reached by other devices.",
      change(off, "-Enabled True"),
    );
  if (open.length)
    yield bad(
      "high",
      `The firewall lets everything in on ${names(open, ({ name }) => name.toLowerCase())} networks`,
      "It is on, but blocks nothing that comes from outside.",
      change(open, "-DefaultInboundAction Block"),
    );
  if (profiles.length && !off.length && !open.length) yield fine("the firewall is on for all networks");

  const guards = list(antivirus).map(({ name, state }) => ({
    name,
    on: Boolean(state & 0x1000),
    isOld: Boolean(state & 0x10),
  }));
  const active = guards.filter(({ on }) => on);
  if (!antivirus && !defender) yield hidden("the antivirus");
  else if (!active.length && !defender?.live)
    yield bad(
      "high",
      "No antivirus is running",
      "Nothing looks at a program before it starts.",
      "Windows Security > Virus & threat protection > turn on Real-time protection.",
    );
  else {
    yield fine(`${names(active, ({ name }) => name) || "Microsoft Defender"} is running`);
    if (active.some(({ isOld }) => isOld) || (defender?.live && defender.days > 7))
      yield bad(
        "medium",
        "The antivirus does not know the newest threats",
        defender?.live ? `Its list is ${defender.days} days old.` : "It says that its list is out of date.",
        "Windows Security > Virus & threat protection > Check for updates.",
      );
    if (defender?.live && defender.tamper === false)
      yield bad(
        "low",
        "Programs can switch Microsoft Defender off",
        "Tamper protection is off, so malware with administrator rights can end the antivirus first.",
        "Windows Security > Virus & threat protection > Manage settings > Tamper Protection.",
      );
  }

  if (bitlocker == null) yield hidden("the encryption of the system drive");
  else if ([1, 3, 6].includes(bitlocker)) yield fine("the system drive is encrypted");
  else
    yield bad(
      "low",
      "The system drive is not encrypted",
      "Whoever has the computer or its drive in hand can read everything on it. That matters most for a laptop.",
      "Settings > Device encryption, or BitLocker on a Pro edition.",
    );
  if (secureBoot === 1) yield fine("Secure Boot is on");
  else if (secureBoot === 0)
    yield bad(
      "low",
      "Secure Boot is off",
      "Malware can start before Windows and hide from it.",
      "Turn on Secure Boot in the firmware settings of the computer.",
    );
}

function* accounts({ uac = {}, autoLogon = {}, users, lsa = {}, wdigest, setupFiles }) {
  const policy = "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System";
  if (uac.on === 0)
    yield bad(
      "high",
      "User Account Control is off",
      "Every program you start has all rights of an administrator at once.",
      `${registry(policy, "EnableLUA", 1)}, then restart.`,
    );
  else if (uac.asks === 0)
    yield bad(
      "high",
      "Programs become administrator without a question",
      "Windows raises their rights silently, also for malware.",
      registry(policy, "ConsentPromptBehaviorAdmin", 5),
    );
  else {
    yield fine("Windows asks before a program becomes administrator");
    if (uac.dimmed === 0)
      yield bad(
        "low",
        "The question for an administrator does not dim the screen",
        "Without the secure desktop, another program can click Yes.",
        registry(policy, "PromptOnSecureDesktop", 1),
      );
  }
  if (autoLogon.hasPassword)
    yield bad(
      autoLogon.on ? "high" : "medium",
      "A password for signing in is saved in plain text",
      "Every account on this computer can read it in the registry.",
      'reg delete "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon" /v DefaultPassword /f. Then change that password.',
    );
  else if (autoLogon.on)
    yield bad(
      "medium",
      "Windows signs in without a password",
      "Whoever turns the computer on is in.",
      "netplwiz > tick “Users must enter a user name and password”.",
    );
  const active = list(users).filter(({ on }) => on);
  const turnOff = (id) => `Get-LocalUser | Where-Object SID -like "*-${id}" | Disable-LocalUser`;
  if (!users) yield hidden("the accounts");
  if (active.some(({ id }) => id === 501))
    yield bad("medium", "The guest account is on", "Anybody can sign in with it.", turnOff(501));
  if (active.some(({ id }) => id === 500))
    yield bad(
      "low",
      "The built-in administrator is on",
      "Everybody knows that account, and User Account Control does not limit it.",
      turnOff(500),
    );
  const without = active.filter(({ id, password }) => id > 999 && !password);
  if (without.length)
    yield bad(
      "medium",
      `${some(without.length, "account")} may have an empty password`,
      "Windows does not insist on a password for them.",
      "net user NAME /passwordreq:yes, then set a password.",
    );
  const key = "SYSTEM\\CurrentControlSet\\Control";
  if (lsa.blank === 0)
    yield bad(
      "high",
      "Accounts with an empty password can sign in over the network",
      "Windows normally allows that only at the computer itself.",
      registry(`${key}\\Lsa`, "LimitBlankPasswordUse", 1),
    );
  if (lsa.old != null && lsa.old < 3)
    yield bad(
      "medium",
      "Windows answers with very old password proofs",
      "LM and NTLMv1 answers can be turned back into the password within hours.",
      registry(`${key}\\Lsa`, "LmCompatibilityLevel", 5),
    );
  if (wdigest === 1)
    yield bad(
      "high",
      "Windows keeps your password readable in memory",
      "WDigest was switched on, which attackers do to collect passwords.",
      registry(`${key}\\SecurityProviders\\WDigest`, "UseLogonCredential", 0),
    );
  if (!lsa.shielded)
    yield bad(
      "low",
      "The process that checks passwords is not shielded",
      "A program with administrator rights can read the passwords and hashes of everybody who is signed in.",
      `${registry(`${key}\\Lsa`, "RunAsPPL", 1)}, then restart.`,
    );
  else yield fine("the process that checks passwords is shielded");
  const files = [setupFiles ?? []].flat();
  if (files.length)
    yield bad(
      "high",
      "A setup file still holds a password",
      `It was used to install Windows: ${names(files)}.`,
      "Delete it and change that password.",
    );
}

function* network({ smb1 = {}, signing, multicast, remoteDesktop = {}, remoteShell, shares, networks }) {
  const old = "Disable-WindowsOptionalFeature -Online -FeatureName SMB1Protocol -NoRestart";
  if (smb1.server)
    yield bad(
      "high",
      "Files are shared with SMB 1",
      "WannaCry spread through this protocol from 1983. Nothing current needs it.",
      old,
    );
  else if (smb1.client)
    yield bad(
      "low",
      "The client for SMB 1 is installed",
      "A server can talk this computer into the old, unprotected protocol.",
      old,
    );
  else if (smb1.server === false) yield fine("SMB 1 is off");
  else yield hidden("whether SMB 1 is installed");
  const shared = list(shares);
  if (shared.length)
    yield bad(
      "low",
      `${some(shared.length, "folder is", "folders are")} shared on the network`,
      `${names(shared, ({ name, path }) => `${name} (${path})`)}. Check who may read and write there.`,
      "net share NAME /delete ends a share you do not need.",
    );
  if (shared.length && signing !== 1)
    yield bad(
      "low",
      "Shared files travel without a signature",
      "Somebody in between can change them, or pass your sign-in on to another computer.",
      "Set-SmbServerConfiguration -RequireSecuritySignature $true -Force",
    );
  if (multicast !== 0)
    yield bad(
      list(networks).some((kind) => kind !== "Public") ? "medium" : "low",
      "Windows asks everybody on the network for names it cannot find",
      "Anybody there can answer to LLMNR and collect proofs of your password. A typing mistake is enough.",
      registry("SOFTWARE\\Policies\\Microsoft\\Windows NT\\DNSClient", "EnableMulticast", 0),
    );
  else yield fine("unknown names are not asked around (LLMNR is off)");
  const terminal = "SYSTEM\\CurrentControlSet\\Control\\Terminal Server";
  if (remoteDesktop.off === 0)
    yield remoteDesktop.signsIn === 0
      ? bad(
          "high",
          "Remote Desktop opens before anybody signs in",
          "Network Level Authentication is off, so holes in Remote Desktop can be used without an account.",
          registry(`${terminal}\\WinStations\\RDP-Tcp`, "UserAuthentication", 1),
        )
      : bad(
          "low",
          "Remote Desktop is on",
          "It is a favourite for guessing passwords as soon as it can be reached from the internet.",
          `If you do not use it: ${registry(terminal, "fDenyTSConnections", 1)}`,
        );
  else if (remoteDesktop.off === 1) yield fine("Remote Desktop is off");
  if (remoteShell)
    yield bad(
      "low",
      "This computer takes commands over the network",
      "PowerShell remoting (WinRM) is running. An administrator's password is enough to use it.",
      "If you do not use it: Disable-PSRemoting -Force; Stop-Service WinRM; Set-Service WinRM -StartupType Disabled",
    );
}

const OPEN = "No administrator is needed to change it, and it runs with more rights than that.";

function* programs({ services, path, jobs, installer, oldShell }) {
  const all = list(services);
  const open = all.filter((one) => one.open || one.folder);
  if (!services) yield hidden("the services");
  else if (open.length)
    yield bad(
      "high",
      `${some(open.length, "service can", "services can")} be replaced: ${names(open, ({ name }) => name)}`,
      `${OPEN} ${names(open, ({ program, as }) => `${program} runs as ${as}`)}.`,
      closeFolder(folderOf(open[0].program)),
    );
  else yield fine(`only administrators can replace the programs of ${all.length} services`);
  const bare = all.filter((one) => one.bare);
  if (bare.length)
    yield bad(
      "high",
      `${some(bare.length, "service has", "services have")} a path with spaces and no quotes: ${names(bare, ({ name }) => name)}`,
      `Windows tries shorter names first, such as ${bare[0].program.split(" ")[0]}.exe for ${bare[0].program}, and no administrator is needed to put one there.`,
      `Put quotes around the path in ImagePath, under HKLM\\SYSTEM\\CurrentControlSet\\Services\\${bare[0].name}.`,
    );
  const places = path ?? [];
  const writable = places.filter((one) => one.exists && one.open);
  const missing = places.filter((one) => !one.exists && one.open);
  if (writable.length)
    yield bad(
      "high",
      `${some(writable.length, "folder", "folders")} on the PATH of all users can be changed without an administrator`,
      `An administrator or a service may start a program that somebody put into ${names(writable, ({ place }) => place)}.`,
      `Move it to your own PATH: sysdm.cpl > Advanced > Environment Variables. Or close it: ${closeFolder(writable.find(({ place }) => !/^[a-z]:\\users\\/i.test(place))?.place ?? writable[0].place)}`,
    );
  if (missing.length)
    yield bad(
      "medium",
      `${some(missing.length, "folder", "folders")} on the PATH of all users can be created without an administrator`,
      `${names(missing, ({ place }) => place)} ${missing.length === 1 ? "does" : "do"} not exist, and whoever makes it decides what is in it.`,
      "Take it out of the system's PATH: sysdm.cpl > Advanced > Environment Variables.",
    );
  if (places.length && !writable.length && !missing.length)
    yield fine("only administrators can put programs on the PATH of all users");
  const risky = list(jobs).filter((one) => one.open);
  if (risky.length)
    yield bad(
      "high",
      `${some(risky.length, "scheduled task runs", "scheduled tasks run")} a program that can be replaced: ${names(risky, ({ name }) => name)}`,
      `${OPEN} ${names(risky, ({ program }) => program)}.`,
      closeFolder(folderOf(risky[0].program)),
    );
  if (installer?.length === 2 && installer.every((value) => value === 1))
    yield bad(
      "high",
      "Every installer runs with all rights",
      "AlwaysInstallElevated makes an administrator of anybody who can write an .msi file.",
      registry("SOFTWARE\\Policies\\Microsoft\\Windows\\Installer", "AlwaysInstallElevated", 0),
    );
  if (oldShell)
    yield bad(
      "low",
      "PowerShell 2 is still installed",
      "Malware uses it, because the antivirus does not see the scripts that run in it.",
      "Disable-WindowsOptionalFeature -Online -FeatureName MicrosoftWindowsPowerShellV2Root -NoRestart",
    );
}

function* startup({ startup: entries = [] }) {
  const here = entries.filter((one) => one.exists);
  const changed = here.filter((one) => one.signature === "HashMismatch");
  const open = here.filter((one) => one.open && one.for === "everybody");
  const unsigned = here.filter((one) => one.signature && !["Valid", "HashMismatch"].includes(one.signature));
  const gone = entries.filter((one) => !one.exists);
  const what = ({ name, program }) => `${name} (${program})`;
  if (changed.length)
    yield bad(
      "high",
      `${some(changed.length, "program that starts by itself was", "programs that start by themselves were")} changed after signing`,
      `Somebody or something rewrote it: ${names(changed, what)}.`,
      "Scan it, and install the program again from its maker.",
    );
  if (open.length)
    yield bad(
      "high",
      `${some(open.length, "program", "programs")} that everybody starts can be replaced`,
      `${names(open, what)}. Whoever changes it runs as the next person who signs in.`,
      closeFolder(folderOf(open[0].program)),
    );
  if (unsigned.length)
    yield bad(
      "low",
      `${some(unsigned.length, "program that starts by itself is", "programs that start by themselves are")} not signed`,
      `Nobody vouches for ${names(unsigned, what)}. That is normal for small tools, but worth a look.`,
      "Switch off what you do not know in Task Manager > Startup.",
    );
  if (gone.length)
    yield bad(
      "low",
      `${some(gone.length, "entry starts", "entries start")} something that is not there any more`,
      `${names(gone, ({ name, program, runs }) => `${name} (${program || runs.split(" ")[0]})`)}.`,
      "Remove what you do not need in Task Manager > Startup.",
    );
}

const AREAS = { protection, accounts, network, programs, startup };
export const areas = Object.keys(AREAS);

/**
 * -> { points: [{ rank, title, why, fix }], fine: [text], hidden: [text] }, the worst point first.
 * `facts`: the answers of check_windows. `today`: "2027-01-01"
 */
export function judge(facts, wanted, today) {
  const all = [
    ...(wanted.includes("protection") ? system(facts, today) : []),
    ...wanted.flatMap((area) => [...AREAS[area](facts)]),
  ];
  return {
    points: all.filter(({ rank }) => rank).sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank)),
    fine: all.flatMap((one) => one.fine ?? []),
    hidden: all.flatMap((one) => one.hidden ?? []),
  };
}

// ------------------------------------------------------------- event log

const SIGN_IN = {
  2: "at the computer",
  3: "over the network",
  4: "by a job",
  5: "by a service",
  7: "to unlock",
  10: "by Remote Desktop",
  11: "offline",
};

/**
 * Events worth explaining: "source id" -> [what it means, what the values of one event say].
 */
const EVENTS = {
  "disk 7": ["A drive cannot read parts of itself. It may be failing: back up what is on it soon."],
  "disk 51": ["Windows had trouble writing to a drive. Check its cable and its health."],
  "disk 153": ["A drive answered too late and Windows asked again."],
  "ntfs 55": ["The file system of a drive is damaged. Run chkdsk on it."],
  "kernel-power 41": ["The computer went off without shutting down: a crash, a power cut or the button."],
  "eventlog 6008": ["The last shutdown was unexpected."],
  "wer-systemerrorreporting 1001": ["Windows itself crashed (blue screen)."],
  "application error 1000": [
    "A program crashed.",
    ([name, , , part]) => name && `${name}${part ? ` in ${part}` : ""}`,
  ],
  "application hang 1002": ["A program stopped answering.", ([name]) => name],
  ".net runtime 1026": ["A .NET program ended because of an error."],
  "service control manager 7031": ["A service ended unexpectedly.", ([name]) => name],
  "service control manager 7034": ["A service ended unexpectedly.", ([name]) => name],
  "service control manager 7045": [
    "A new service was installed. Malware does that too, to start with Windows.",
    ([name, file]) => `${name}: ${file}`,
  ],
  "security-auditing 4697": [
    "A new service was installed. Malware does that too, to start with Windows.",
    (v) => `${v[4]}: ${v[5]}`,
  ],
  "security-auditing 4625": [
    "A sign-in failed. Many of them in a short time mean that somebody is guessing.",
    (v) => `${v[5]} ${SIGN_IN[v[10]] ?? ""}${/[\d:]/.test(v[19] ?? "") ? ` from ${v[19]}` : ""}`,
  ],
  "security-auditing 4624": [
    "Somebody signed in.",
    (v) => `${v[5]} ${SIGN_IN[v[8]] ?? ""}${/[\d:]/.test(v[18] ?? "") ? ` from ${v[18]}` : ""}`,
  ],
  "security-auditing 4698": ["A scheduled task was created.", (v) => v[4]],
  "security-auditing 4720": ["An account was created.", (v) => v[0]],
  "security-auditing 4724": ["Somebody set the password of an account.", (v) => v[0]],
  "security-auditing 4732": ["An account was added to a group.", (v) => v[2]],
  "security-auditing 4740": ["An account was locked after too many wrong passwords.", (v) => v[0]],
  "eventlog 1102": ["The security log was emptied. Attackers do that to hide."],
  "eventlog 104": ["A log was emptied. Attackers do that to hide.", (v) => v[2]],
  "windows defender 1116": [
    "Microsoft Defender found malware.",
    (v) => `${v[7]}${v[21] ? ` in ${v[21]}` : ""}`,
  ],
  "windows defender 1117": ["Microsoft Defender dealt with malware.", (v) => v[7]],
  "windows defender 5001": ["Real-time protection was switched off."],
  "powershell 4104": [
    "PowerShell ran a script that Windows noted down.",
    (v) => v[2]?.replace(/\s+/g, " ").slice(0, 120),
  ],
  "terminalservices-localsessionmanager 21": [
    "Somebody signed in to a session.",
    (v) => `${v[0]}${/^\d/.test(v[2] ?? "") ? ` from ${v[2]}` : ""}`,
  ],
};

/** What a group of events means, and what its values have in common. -> { means, top } */
export function explainEvent({ id, from, values }) {
  const source = from.replace(/^Microsoft-Windows-/i, "").toLowerCase();
  const [means, read] = EVENTS[`${source} ${id}`] ?? [];
  const counts = new Map();
  for (const one of read ? values : []) {
    const text = read([one].flat())?.trim();
    if (text) counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return { means, top: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5) };
}
