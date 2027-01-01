<p align="center">
  <img src="docs/images/logo.svg" width="96" alt="">
</p>

<h1 align="center">Manyrein for Windows</h1>

<p align="center">
  Run the Codex agent engine with models from different providers.<br>
  Compare changes in separate copies of a project and check the tests each model ran.
</p>

<table align="center">
  <tr>
    <th align="center" width="360">Windows · x64</th>
    <th align="center" width="360">macOS · Apple silicon</th>
  </tr>
  <tr>
    <td align="center">
      <a href="https://github.com/deanOcoin/manyrein/releases/download/v1.4.0-windows/Manyrein-1.4.0-windows-x64.zip"><strong>Download Windows 1.4.0 (.zip)</strong></a><br>
      <a href="#windows-app">Install</a> ·
      <a href="https://github.com/deanOcoin/manyrein/releases/tag/v1.4.0-windows">Release notes</a>
    </td>
    <td align="center">
      <a href="https://github.com/deanOcoin/manyrein/releases/download/v1.4.1/Manyrein-1.4.1-mac-arm64.zip"><strong>Download Mac 1.4.1 (.zip)</strong></a><br>
      <a href="https://github.com/deanOcoin/manyrein/tree/main#mac-app">Install</a> ·
      <a href="https://github.com/deanOcoin/manyrein/releases/tag/v1.4.1">Release notes</a>
    </td>
  </tr>
</table>

<p align="center">
  <a href="#windows-140">Compare versions</a> ·
  <a href="#a-look-around">Windows screenshots</a> ·
  <a href="#first-steps">First steps</a> ·
  <a href="docs/flows.md">Presets and graphs</a> ·
  <a href="docs/tools.md">Tools</a> ·
  <a href="docs/security-work.md">Security work</a> ·
  <a href="docs/architecture.md">How it is built</a>
</p>

## Windows 1.4.0

The `windows` branch builds the **x64 Windows app**. The latest Windows release is
[1.4.0 from December 30, 2026](https://github.com/deanOcoin/manyrein/releases/tag/v1.4.0-windows).
The two platforms ship separately. GitHub's **Latest** label can point to the Mac download.
[Windows changelog](CHANGELOG.md) · [Compare the two apps](https://github.com/deanOcoin/manyrein/tree/main#which-version-do-i-need)

| | Windows 1.4.0 | [Mac 1.4.1](https://github.com/deanOcoin/manyrein/tree/main) |
|---|---|---|
| Source | [windows](https://github.com/deanOcoin/manyrein/tree/windows) | [main](https://github.com/deanOcoin/manyrein/tree/main) |
| Workflows | [12 presets](docs/flows.md), editable in Graph | [117 presets](https://github.com/deanOcoin/manyrein/blob/main/docs/flows.md), including 100 examples |
| Tools | [77 in 13 packs](docs/tools.md) | [116 in 16 packs](https://github.com/deanOcoin/manyrein/blob/main/docs/tools.md) |
| Built-in model hosts | 21 | 23 |
| Custom endpoints | Chat Completions and Responses | Chat Completions, Responses and Messages |
| Optional Linux | [Offline Alpine via QEMU](docs/tools.md#linux-inside-the-app) | [Apple container on macOS 26](https://github.com/deanOcoin/manyrein/blob/main/docs/tools.md#linux-inside-the-app) |

**New in Windows 1.4.0** · Under **Tools → Security know-how**, choose **Plan against threats**.
Describe the app you want to build to get questions about its design. It runs offline and needs
neither a model nor a project folder. [Try an offline check](docs/tools.md#offline-checks)

![Windows 1.4.0 showing design questions for a sample web shop](docs/images/windows/threat-model.jpg)

The larger example library, interactive reasoning scenes and the January 1 fixes in
[Mac 1.4.1](https://github.com/deanOcoin/manyrein/releases/tag/v1.4.1) are specific to the Mac branch.

## Why

I wanted Codex's agent loop and sandbox with whatever model fits the job. I can have Claude plan a
change, a cheaper model do the work and something local through Ollama look it over. So Manyrein
puts a small gateway between the unmodified [Codex](https://github.com/openai/codex) engine and
21 model hosts, and builds a desktop app around it. You use your own API keys and pay the hosts
directly.

## What it does

**Checks claims against the command log.** If a model writes "all tests pass", the app looks for a
test run after the last file change. It tells you if the tests passed, if they failed, if the files
changed since or if it has no proof either way. Rest the mouse on the label to see why.

**12 ways of working, as cards or as a graph.** Pick *Solo* for one model or *Tests first* to have
one write the tests and another make them pass. In a *Race* each model gets its own copy of the
folder and you choose the result. Switch to **Graph** to see the steps and change them. While it
runs, each step lights up with its time and cost. Share a setup as a small `.manyrein` file.

**Linux without WSL or Docker.** Manyrein gets QEMU and runs Alpine inside the Windows app. Each task
gets its own machine with a copy of your project. A command can keep running while you do something
else. Changes come back with a diff and you can undo them. The machine works offline.

**Security work.** Before you build something, describe it to [Plan against threats](docs/tools.md#offline-checks)
for a set of questions about the design. See which packages went into a build, make a bill of materials, check a file's
checksum or read a certificate. Keep your own findings by project. Give the app a CWE number or a
CVSS 4.0 vector and it looks up the name or calculates the score. Save everything as Markdown or
just the open findings as SARIF. All of that works without a model.

**Browser and desktop control.** Models get a page or window as a numbered outline, which works
without image input. You can save several actions as a shortcut. The app asks before using a
program unless you chose *Bypass permissions*. The floating Stop button and **Ctrl+Shift+F12**
stop desktop control.

**Spending caps per task.** If the model has a listed price, you can set a limit in dollars. When
there is too little left for another answer, the task pauses and asks you. If the host leaves out
the token count, Manyrein works out the cost from the length of the text and marks it *Estimate*.

**Undo.** Each request starts with a checkpoint of the files and the conversation. Undo skips files you
edited yourself in the meantime and offers them separately.

## A look around

**Windows 10 · December 30, 2026**

The Tools page and the design questions above are from 1.4.0. The run below and the other
pictures are from 1.3.0. *Field notes* is a sample project. A scripted model supplied the
replies. The app made the changes and ran the tests. The findings are examples too.

![The steps and times for a finished run in Manyrein 1.3.0 on Windows](docs/images/windows/run-dark.jpg)

| | |
|---|---|
| ![Start page](docs/images/windows/start.jpg) **Start** with what matters most to you | ![The changes and the passing tests](docs/images/windows/task.jpg) **A task** with the diff and the proof that the tests pass |
| ![Tests first as a graph](docs/images/windows/flow-dark.jpg) **Graph** shows who does what and where a failed check leads | ![The Tools page](docs/images/windows/tools.jpg) **Tools** groups 77 tools into 13 packs |
| ![Three open findings and two fixed ones](docs/images/windows/security.jpg) **Security work** keeps track of what you found and what you fixed | ![The command log](docs/images/windows/activity.jpg) **Activity** shows the commands, file changes, tool calls and approvals |
| ![Models and keys](docs/images/windows/models.jpg) **Models and keys** lists the models, what they can do and what they cost | ![Tests first in light mode](docs/images/windows/flow-light.jpg) **Tests first** waits for you to approve the tests and locks them while the code is written |

## Install

### Windows app

1. Install [Git for Windows](https://git-scm.com/downloads/win) if you do not have it yet.
2. Download [`Manyrein-1.4.0-windows-x64.zip`](https://github.com/deanOcoin/manyrein/releases/download/v1.4.0-windows/Manyrein-1.4.0-windows-x64.zip).
   The app is unsigned. Compare the SHA-256 from PowerShell below with the
   [Windows release notes](https://github.com/deanOcoin/manyrein/releases/tag/v1.4.0-windows).
3. Choose **Extract All** and open **Manyrein.exe** in the folder you unpacked. Keep the folder together.
4. The first start downloads and verifies the Codex engine (about 167 MB). If prompted, choose
   **Set up sandbox**. Windows can ask for administrator approval when setting up the sandbox
   or changing its network rules.

When upgrading, quit Manyrein and extract the new version into its own folder. Tasks, workflows,
keys and settings stay under `%USERPROFILE%\.manyrein` by default. Keep that folder private.

```powershell
Get-FileHash "$HOME\Downloads\Manyrein-1.4.0-windows-x64.zip" -Algorithm SHA256
```

Under **Tools**, open [Your computer](docs/tools.md#your-computer) to use other programs or
[Linux machines](docs/tools.md#linux-inside-the-app) to set up Alpine.
[On a Mac, start here.](https://github.com/deanOcoin/manyrein/tree/main#mac-app)

### In a browser

You need git and [Node.js](https://nodejs.org) 22.15 or newer.

```powershell
git clone -b windows https://github.com/deanOcoin/manyrein.git
cd manyrein
node start.mjs
```

The browser and desktop app share the same data on your computer.

### Build the app yourself

To make the Windows zip from this branch, run

```powershell
npm ci --prefix desktop
npm run release --prefix desktop
```

The zip is in `desktop/out`.

## First steps

1. **Connect a provider** in *Models and keys*. Use a hosted model with your own key or a local
   server such as Ollama or LM Studio. Choose **Your own host** for a compatible Chat Completions
   or Responses endpoint.
2. **Choose a folder** and write what should be done. In a browser, type the full path to the folder.
   Pick a model with tool support if you want it to change files or run tests.
3. **Pick a way of working.** Solo is fine for most things. Try *Tests first* when it has to be right.
   Press **Ctrl+G** to switch to **Graph** and inspect the steps or change them.
4. **Press Run** and check the changes, cost and steps on the right. **Ctrl+.** stops the task.
   **Undo** lets you go back to the checkpoint.

**Ctrl+K** finds tasks, pages, tools and suggested models. To search the catalog, open **Models and
keys**. Clear **Ready to use** to include hosts you have yet to set up. The **?** at the top
explains whatever you click.

To try something without a key, open **Tools > Packages** and click **Try it** next to *List all
packages*. Give it a folder with a lockfile and click **Run**.

## How it works

```mermaid
flowchart LR
    UI["Desktop app or browser"] <--> Server["Local server"]
    Server <--> Engine["Codex engine<br/>agent loop, sandbox"]
    Engine --> Gateway["Gateway<br/>translates, meters,<br/>hides secrets"]
    Gateway --> Hosts["Local or hosted models"]
    Engine --> Plan["OpenAI via ChatGPT plan"]
    Server --> Tools["Tools, browser,<br/>Linux machines"]
```

The app, engine and gateway run on your computer. The engine speaks OpenAI's API. The gateway
translates for the other hosts, keeps track of the cost and masks secrets. When you use a hosted
model, your request goes to that host.

The server and the interface are plain JavaScript without dependencies or a build step. Read more in
[How it is built](docs/architecture.md).

## Safety

- Commands run in the Windows sandbox. By default they can change files in the project and in
  temporary folders and have no internet access.
- The gateway masks recognized passwords and keys. Review what you send, as it can miss secrets.
- Keys you save in the app stay in a file under your Windows profile. Each goes only to its own host.
- Two access levels switch the sandbox off. They are never remembered, and everything still lands in
  the activity log.

Still read the diff before you ship it, and use the security tools only on systems you own or are
allowed to test.

## Limits

- Tested on Windows 10 Home 21H2, build 19044.2130, Intel Core i7-12700K, 32 GB of RAM,
  Git for Windows 2.47.0.
- Windows supports manual findings, scoring and reports. It leaves out engagements, scanners,
  automatic proof replay and key recovery.
- Linux commands run offline, in a copy of up to 30,000 files and 128 MB.
- With a ChatGPT plan, traffic goes straight from the engine to OpenAI. The budget cap, secret
  masking and a few other features do not apply there.
- Checkpoints leave out what `.gitignore` lists and installed packages. On Windows, checkpoints and
  copies also leave out junctions, symbolic links and files with more than one hard link.
- A key that your shell profile exports is visible to every program you start from a terminal. It is
  safer to save it in the app and remove it there.

## Development

[![Tests](https://github.com/deanOcoin/manyrein/actions/workflows/test.yml/badge.svg?branch=windows)](https://github.com/deanOcoin/manyrein/actions/workflows/test.yml?query=branch%3Awindows)
[![Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-17705a)](LICENSE)

```powershell
npm test          # runs the tests for this system, costs nothing
npm run format
```

Start the app once for the engine and ripgrep. Tests that need a prepared sandbox, a Linux machine
or a desktop of their own are skipped by default. See [CONTRIBUTING.md](CONTRIBUTING.md) for how
to add a tool or a host.

## Credits and licence

Apache License 2.0, see [LICENSE](LICENSE). Manyrein stands on [Codex](https://github.com/openai/codex)
by OpenAI, [Preact](https://preactjs.com), [htm](https://github.com/developit/htm),
[Electron](https://www.electronjs.org), FIRST's CVSS calculator and MITRE's CWE list. Details are in
[NOTICE](NOTICE).

Manyrein is an independent project. It is not made or endorsed by OpenAI or any of the companies whose
models it can use.
