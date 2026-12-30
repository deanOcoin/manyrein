<p align="center">
  <img src="docs/images/logo.svg" width="96" alt="">
</p>

<h1 align="center">Manyrein</h1>

<p align="center">
  Run the Codex agent engine with any model on Windows or macOS.<br>
  Give each model a copy of your project, chain them in a graph,<br>
  and see which of their test results really hold up.
</p>

<table align="center">
  <tr>
    <th align="center" width="360">Windows · x64</th>
    <th align="center" width="360">macOS · Apple silicon</th>
  </tr>
  <tr>
    <td align="center">
      <a href="https://github.com/deanOcoin/manyrein/releases/download/v1.4.0-windows/Manyrein-1.4.0-windows-x64.zip"><strong>Download 1.4.0 (.zip)</strong></a><br>
      <a href="https://github.com/deanOcoin/manyrein/tree/windows">Windows branch</a> ·
      <a href="https://github.com/deanOcoin/manyrein/releases/tag/v1.4.0-windows">Release notes</a>
    </td>
    <td align="center">
      <a href="https://github.com/deanOcoin/manyrein/releases/download/v1.1.0/Manyrein-1.1.0-mac-arm64.zip"><strong>Download 1.1.0 (.zip)</strong></a><br>
      <a href="https://github.com/deanOcoin/manyrein/tree/main">macOS branch</a> ·
      <a href="https://github.com/deanOcoin/manyrein/releases/tag/v1.1.0">Release notes</a>
    </td>
  </tr>
</table>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#first-steps">First steps</a> ·
  <a href="docs/flows.md">Presets and graphs</a> ·
  <a href="docs/tools.md">Tools</a> ·
  <a href="docs/security-work.md">Security work</a> ·
  <a href="docs/architecture.md">How it is built</a>
</p>

![A finished run in Manyrein on Windows with the time of each step](docs/images/windows/run-dark.jpg)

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

The Tools page is from 1.4.0 and the other pictures are from 1.3.0. *Field notes* is a small
example project. The replies come from a scripted model on this computer.
The app made the changes and ran the tests. The findings are examples too.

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
   Choose **Extract All** and open **Manyrein.exe** in the folder you unpacked. Keep the folder together.
3. The first start downloads the Codex engine (167 MB) and checks it. If **Set up sandbox** appears,
   click it before the first task. Windows asks for an administrator. It can ask again when
   the sandbox changes its network rules.

The app is unsigned. Run this in PowerShell and compare the result with the SHA-256 in the
[Windows release notes](https://github.com/deanOcoin/manyrein/releases/tag/v1.4.0-windows).

```powershell
Get-FileHash "$HOME\Downloads\Manyrein-1.4.0-windows-x64.zip"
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

1. **Add a key** under *Models and keys*. [NanoGPT](https://nano-gpt.com/api) has one prepaid
   balance for about 600 models, including web search and pictures. OpenRouter, OpenAI,
   Audn.ai, Moonshot, DeepSeek, xAI, Mistral and others work too, and so do Ollama and LM Studio on
   your own computer. Keys in your shell, such as `OPENROUTER_API_KEY`, are found by themselves.
2. **Choose a folder** and write what should be done. In a browser, type the full path to the folder.
   Pick a model, or take one of the suggestions, which are worked out from today's prices and scores.
3. **Pick a way of working.** Solo is fine for most things. Try *Tests first* when it has to be right.
   Switch to **Graph** at the top to see its steps, or to change them.
4. **Press Run** and look at the panel on the right for the changes, the cost and the steps. Not what
   you wanted? Press *Undo*.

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
    Gateway --> Hosts["Any model host"]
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
- Passwords and keys that the app recognizes become placeholders before text leaves your computer.
- Keys you save in the app stay in a file under your Windows profile. Each goes only to its own host.
- Two access levels switch the sandbox off. They are never remembered, and everything still lands in
  the activity log.

Still read the diff before you ship it, and use the security tools only on systems you own or are
allowed to test.

## Limits

- Tested on Windows 10 Home 21H2, build 19044.2130, Intel Core i7-12700K, 32 GB of RAM,
  Git for Windows 2.47.0.
- The Windows app has 12 presets and 77 tools. The [Mac app](https://github.com/deanOcoin/manyrein/tree/main)
  has 17 and 116. Windows leaves out engagements, scanners, automatic proof replay and key recovery.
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
