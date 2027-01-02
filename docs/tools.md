# Tools

The Windows app has 77 tools in 13 packs. Open **Tools** or press **Ctrl+Shift+T** in the desktop
app. Click **Try it** next to a tool to see exactly what a model would get back.

![The Tools page on Windows](images/windows/tools-141.jpg)

**Check all** runs the tools that have a sample and checks the answers. It skips anything that
costs money, needs a key you have yet to add or would take over your computer. The Linux checks
run once you have a machine ready.

| Pack | Tools | For example |
|---|---|---|
| Help and memory | 7 | ask you, ask a stronger model, notes for later tasks, find more tools |
| Software engineering | 11 | read and search with line numbers, exact edits, tests and linters with short results, definitions, references and renames through language servers |
| Understand code | 5 | what a project is made of, outlines, who calls whom, the addresses it answers |
| Web and pictures | 5 | web search, reading pages and repositories, describing and making pictures |
| Browser | 11 | a real browser inside the app, read as a numbered outline instead of screenshots |
| [Your computer](#your-computer) | 15 | use windows, menus, mouse and keyboard, save a series of steps as a shortcut |
| [Linux machines](#linux-inside-the-app) | 4 | run a command, check on a job, install programs, see which machines are ready |
| [Packages](#offline-checks) | 1 | list the packages in a project with their versions |
| Encoding and checksums | 5 | convert text, recognize encodings, calculate a checksum, read a token or certificate |
| Weaknesses and fixes | 1 | look up a weakness by name or CWE number and see how to fix it |
| [Security know-how](#offline-checks) | 1 | get questions about the design of a system you describe |
| Severity | 1 | calculate a CVSS 4.0 score |
| Look inside files | 10 | programs, archives, PDF and Office files, network captures, databases, logs |

Only a few tools are in front of a model at first, because every definition costs tokens on every
step. It finds the others when it needs them. Each pack can be set to always, when needed or off.
Extra tool servers over MCP work too.

Every call is checked against the tool's own description first. The app corrects near misses and
tells the model exactly what to change for the rest.

## Offline checks

If you are still drawing up the design, open **Security know-how** and click **Try it** next
to **Plan against threats**. Describe what you want to build and click **Run**. Try a web shop
first, then add a mobile app and card payments and see which questions change.

![Plan against threats with a web shop as an example](images/windows/threat-model.jpg)

To see what goes into a build, open **Packages** and click **Try it** next to **List all packages**.
Enter the project folder, leave **Format** on `list` and click **Run**. The app reads the lockfiles
without installing or running anything. Pick `cyclonedx` for a bill of materials in CycloneDX 1.6
JSON. If the whole project is too big for one answer, put the name of one lockfile in **Path**.

Under **Encoding and checksums** you can get the SHA-256 of a file or see who a certificate is
for and when it expires. **Look into a token** reads the contents of a JSON Web Token or a Flask
cookie. It leaves the signature unchecked.

For a report you already have, put its CWE number into **Explain a weakness** or its CVSS 4.0
vector into **Score the severity**. All nine tools in these five packs work without a model
or an internet connection when you use **Try it**.

## Linux inside the app

Under **Linux machines**, **Set up Linux** downloads [QEMU](https://www.qemu.org/download/) and
[7-Zip](https://www.7-zip.org/download.html), checks the downloads and unpacks QEMU in the app's
data folder. Under **Alpine Linux**, choose your programs and click **Set up**. You can start
there directly if you want both steps in one go. You do not need WSL or Docker.

Alpine has no network card. The app downloads packages for it, and Alpine checks and installs
them. The task runs as `worker` in `/work`. Files go in and changes come back when a command runs.
That leaves out links, `node_modules`, `.git`, `.codex` and `.agents`. The copy can hold 30,000
files and 128 MB. If you changed a file in the meantime, the Windows copy wins.

With a local Docker or Podman already running, Ubuntu, Debian and Fedora appear here too.
**Copy shell command** gives you a fresh machine without your project. Paste the command
into PowerShell.

## Your computer

A model can read windows as text, press buttons, use menus and type. By default it asks for every
program first. Password managers and Manyrein itself are off limits. Programs like PowerShell and
File Explorer ask every time. While you move the mouse, the model waits. In the desktop app,
click **Stop** on the floating panel or press **Ctrl+Shift+F12** to stop it.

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

## Writing a tool

The packs are in [`server/tools`](../server/tools). The comment at the top of
[`index.mjs`](../server/tools/index.mjs) explains the format. A tool is an object with a name, a
description, its input, how far it may reach and a `run` function. Give it a `sample` and an `expect`
pattern so the app can check the answer.
