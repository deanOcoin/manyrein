# Tools

Models get 120 small, exact tools instead of having to script everything. That makes steps cheaper
and helps smaller models most. You can run every one of them yourself on the **Tools** page. In the
desktop app, **Ctrl+Shift+T** opens it. 116 are the same as on the Mac, and four are only for Windows.

![The Tools page on Windows](images/windows/tools-142.jpg)

*Check all* uses the tools on a practice project and a practice website that come with the app, and
shows which ones really work on your computer.

| Pack | Tools | For example |
|---|---|---|
| Software engineering | 11 | read and search with line numbers, exact edits, tests and linters with short results, definitions, references and renames through language servers |
| Understand code | 5 | what a project is made of, outlines, who calls whom, the addresses it answers |
| Check code for weaknesses | 6 | weakness scan, secrets, known holes in packages, unsafe settings, tracing user input |
| Web and pictures | 5 | web search, reading pages and repositories, describing and making pictures |
| Browser | 11 | a real browser inside the app, read as a numbered outline instead of screenshots |
| [Your computer](#your-computer) | 15 | windows, menus, mouse and keyboard, and steps saved as a shortcut |
| [Windows itself](#windows-itself) | 4 | weak settings and how to repair them, who uses a port, the event log, signatures |
| [Linux machines](#linux-inside-the-app) | 4 | Kali, Ubuntu, Debian, Alpine, Fedora, Parrot and REMnux |
| Known scanners | 2 | Semgrep, Trivy, nmap, nuclei, sqlmap, ffuf, nikto and more, with sensible options and short results |
| Test web apps and APIs | 13 | requests with a history, crawling, probing, access checks between accounts, races, WebSockets |
| Map a target | 8 | ports, DNS, mail protection, subdomains, encryption, old pages |
| Known vulnerabilities | 5 | CVE and package lookups, what attackers use now |
| Encoding and crypto | 7 | encodings, hashes, tokens, certificates, simple ciphers, weak RSA keys |
| Look inside files | 10 | programs, archives, PDF and Office files, network captures, databases, logs |
| Security know-how | 4 | guides, checklists, threat planning |
| Findings | 3 | record with proof, CVSS 4.0 |
| Help and memory | 7 | ask you, ask a stronger model, notes for later tasks, find more tools |

Only a few tools are in front of a model at first, because every definition costs tokens on every
step. It finds the others when it needs them. Each pack can be set to always, when needed or off.
Extra tool servers over MCP work too.

Every call is checked against the tool's own description first. Near misses are corrected; for the
rest, the model is told exactly what to change.

## Linux inside the app

**Set up Linux** downloads [QEMU](https://www.qemu.org/download/#windows) and a small Alpine system to
start it with (250 MB) into the app's own folder and checks every file. It needs no administrator, no WSL
and no Docker. Then choose a system and its programs and click **Set up**. The systems are the official
images, the same as on the Mac. If you have Docker or a local Podman running, you can pick that instead.

![Linux machines on the Tools page](images/windows/linux-142.jpg)

Each task gets its own machine. Its network is set from the outside, and commands run as a user who cannot
change that: nothing by default, the public internet, or only the scope of an engagement. Without internet,
the app pulls the network cable of the machine. If this computer is in scope, a port that a command names,
such as `127.0.0.1:3000`, leads to your own running app, so you can point Kali's tools at what you are
building.

A machine works on a copy of the project, up to 30,000 files and 128 MB. What a command changes comes back
when it ends, and if you changed the same file meanwhile, yours stays. Left out are `.git`, `.codex`,
`.agents`, `node_modules`, Python environments and links.

With **Windows Hypervisor Platform** a machine starts in one to two seconds. You find it under **Turn Windows
features on or off**. Everything works without it too, only much more slowly, and the Tools page tells you.

**Copy shell command** gives you a fresh machine without your project. Paste the command into PowerShell.

## Your computer

A model can read windows as text, press buttons, use menus and type. It asks for every program first.
Password managers and Manyrein itself are off limits. Programs like PowerShell and File Explorer ask
every time. While you move the mouse, the model waits. In the desktop app, click **Stop** on the floating
panel or press **Ctrl+Shift+F12** to stop it.

Windows uses UI Automation. To save several steps as a shortcut, open **Run actions in Windows**
on the Tools page. For example, open Notepad first and try this in the steps field.

```json
[{"action":"look","app":"Notepad"},{"action":"menu","app":"Notepad","path":"Edit > Select All"}]
```

Use the menu names you see on your computer. Fill in **Save as** to keep the steps after they
succeed. **Run a shortcut** lists them if you leave the name empty. In the text of a `type`
step, `{{input}}` stands for the text you pass to the shortcut. Control numbers and screen positions
can change between windows, so use them for one run only. The steps are saved as plain text
in the app's data folder, so keep passwords out of them.

With the access level **Bypass permissions**, nothing is asked. You choose that per task, it is never
remembered, and everything still lands in the activity log.

## Windows itself

Four tools look at the computer you work on. They only read, need no administrator and ask you before the
result goes to a model.

- **Check Windows for weak spots** looks at updates, firewall, antivirus, sign-in, sharing, services, the
  PATH and what starts by itself. You get a short list with the worst point first, why it matters and the
  command that repairs it. What Windows keeps to itself is named, not guessed.
- **Who uses a port** helps when port 3000 is taken. It shows the program, and whether other devices can
  reach it. It also knows the ports that Windows reserves for Hyper-V, where a program gets "access denied"
  although nobody uses them.
- **Read the event log** sums up what Windows noted down, such as a failing drive, crashes, new services or
  failed sign-ins. It also reads an `.evtx` file in your project.
- **Check who signed it** looks at the programs and scripts in your project: who signed them, if they were
  changed since and where they came from.

In an engagement they are off, apart from the last one, because this computer is not what you test.

## Writing a tool

Each pack is one file in [`server/tools`](../server/tools), and the comment at the top of
[`index.mjs`](../server/tools/index.mjs) explains the format. A tool is an object with a name, a
description, its input, how far it may reach and a `run` function. Give it a `sample` and an `expect`
pattern, and *Check all* covers it.
