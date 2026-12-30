# Tools

There are 116 tools on the Mac and 76 on Windows. You can try them yourself on the **Tools** page.

Both versions have the software engineering, code, web, browser, computer, Linux, file and help
packs. Windows also has the bill of materials, text conversions, checksums, a token reader,
certificate details, the dictionary of weaknesses and the severity calculator. The full list
below is for the Mac.

![The Tools page](images/tools.png)

*Check all* uses the tools on a practice project and a practice website that come with the app, and
shows which ones really work on your computer.

| Pack | Tools | For example |
|---|---|---|
| Software engineering | 11 | read and search with line numbers, exact edits, tests and linters with short results, definitions, references and renames through language servers |
| Understand code | 5 | what a project is made of, outlines, who calls whom, the addresses it answers |
| Check code for weaknesses | 6 | weakness scan, secrets, known holes in packages, unsafe settings, tracing user input |
| Web and pictures | 5 | web search, reading pages and repositories, describing and making pictures |
| Browser | 11 | a real browser inside the app, read as a numbered outline instead of screenshots |
| Your computer | 15 | windows, menus, mouse and keyboard of your Mac |
| Linux machines | 4 | Kali, Ubuntu, Debian, Alpine, Fedora, Parrot and REMnux |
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

On Windows, **Set up Linux** downloads [QEMU](https://www.qemu.org/download/) and
[7-Zip](https://www.7-zip.org/download.html), checks the downloads and unpacks QEMU in the app's
data folder. Under **Alpine Linux**, choose your programs and click **Set up**. You can start
there directly if you want both steps in one go. You do not need WSL or Docker.

Alpine has no network card. The app downloads packages for it, and Alpine checks and installs
them. The task runs as `worker` in `/work`. Files go in and changes come back when a command runs.
That leaves out links, `node_modules`, `.git`, `.codex` and `.agents`. The copy can hold 30,000
files and 128 MB. If you changed a file in the meantime, the Windows copy wins. With a local
Docker or Podman already running, Ubuntu, Debian and Fedora appear here too. **Copy shell
command** gives you a fresh machine without your project. Paste the command into PowerShell.

On a Mac with an Apple chip and macOS 26, **Set up Linux** downloads Apple's open-source
[container](https://github.com/apple/container) engine into the app's own folder and checks its
signature. It needs no administrator password and installs nothing on the system. Docker and Podman
work as well.

On the Mac each task gets its own copy of a system with only the project folder in it. Its network is set from
the outside, and commands run as a user who cannot change that: nothing by default, the public
internet, or only the scope of an engagement. If this computer is in scope, a port that a command
names, such as `127.0.0.1:3000`, leads to your own running app, so you can point Kali's tools at what
you are building.

## Your computer

A model can read windows as text, press buttons, use menus and type. It asks for every program first.
Password managers and Manyrein itself are off limits; terminals and System Settings ask every time.
While you move the mouse, the model waits. A floating panel says that a model is at work, and its
button or **Ctrl+Shift+F12** on Windows, **Cmd+Shift+Esc** on a Mac, stops it.

Windows uses UI Automation. To save several steps as a shortcut, open **Run actions in Windows**
on the Tools page. For example, open Notepad first and try this in the steps field.

```json
[{"action":"look","app":"Notepad"},{"action":"menu","app":"Notepad","path":"Edit > Select All"}]
```

Use the menu names you see on your computer. Fill in **save_as** to keep the steps after they
succeed. **Run a shortcut** lists them if you leave the name empty. In the text of a `type`
step, `{{input}}` stands for the text you pass to the shortcut. Control numbers and screen positions
can change between windows, so use them for one run only. The steps are saved as plain text
in the app's data folder, so keep passwords out of them.

macOS asks once for **Accessibility** and, for pictures, **Screen Recording**.

With the access level **Bypass permissions**, nothing is asked. You choose that per task, it is never
remembered, and everything still lands in the activity log.

## Writing a tool

Each pack is one file in [`server/tools`](../server/tools), and the comment at the top of
[`index.mjs`](../server/tools/index.mjs) explains the format. A tool is an object with a name, a
description, its input, how far it may reach and a `run` function. Give it a `sample` and an `expect`
pattern, and *Check all* covers it.
