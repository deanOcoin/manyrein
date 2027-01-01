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
      <a href="https://github.com/deanOcoin/manyrein/releases/download/v1.4.0/Manyrein-1.4.0-mac-arm64.zip"><strong>Download 1.4.0 (.zip)</strong></a><br>
      <a href="https://github.com/deanOcoin/manyrein/tree/main">macOS branch</a> ·
      <a href="https://github.com/deanOcoin/manyrein/releases/tag/v1.4.0">Release notes</a>
    </td>
  </tr>
</table>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#first-steps">First steps</a> ·
  <a href="docs/flows.md">Presets and graphs</a> ·
  <a href="docs/workflow-library.md">100 workflow examples</a> ·
  <a href="docs/tools.md">Tools</a> ·
  <a href="docs/security-work.md">Security work</a> ·
  <a href="docs/architecture.md">How it is built</a>
</p>

![A documentation review across two model providers, with time, cost and the final answer](docs/images/workflow-result.png)

## Why

I wanted Codex's agent loop and sandbox with whatever model fits the job: Claude for one step, a cheap
DeepSeek for the next, a security-tuned model for a pentest, or something local through Ollama. So
Manyrein puts a small gateway between the unmodified [Codex](https://github.com/openai/codex) engine
and 23 built-in model hosts, with support for custom endpoints. You use your own API keys and pay the hosts
directly.

## What it does

The Mac app has 117 presets and 116 tools. The [Windows app](https://github.com/deanOcoin/manyrein/tree/windows#windows-app)
has 12 presets and 77 tools, including desktop control and its own Linux machine. The pictures below
show the Mac app with example projects and simulated providers.

**Checks claims against the command log.** If a model writes "all tests pass", the app looks for a
test run after the last file change and labels the claim as backed up, out of date, not true or without
proof. In security work, a finding needs a quote that a command really printed. If it comes with a
proof command, the app runs the attack three times and the normal request once, and compares the output.

**Reasoning by model and step.** Preview a planet or galaxy for each level, from Quick to Maximum.
Choose a default for the task or set a different level on a particular step. The
[reasoning guide](docs/flows.md#choose-a-reasoning-level) shows how to check which level each model supports.

**Multi-model workflows as cards or as a graph.** The [Mac workflow library](docs/workflow-library.md)
adds 100 editable examples to the 17 original presets. Search by goal or step, preview the example
and adapt it to your project. One switch turns the preset you picked into its graph and back. Steps
can be models, shell checks, loops over a list, races between models in separate copies of the folder,
decisions, direct tool calls, or questions to you. Change a graph and the card view shows the closest
preset with your changes listed. While it runs, each step lights up with its time and cost. The graph
stays at 60 fps with 60 steps on screen, and setups export as small `.manyrein` files.

**Kali without Docker.** On macOS 26, the app downloads Apple's `container` engine into its own folder
and runs Kali, Ubuntu, Debian, Alpine, Fedora, Parrot or REMnux as lightweight VMs. Every task gets a
fresh copy that sees only the project folder. What it can reach on the network is set from outside the VM.

**Pentest scopes in the sandbox.** You list the targets you are authorized to test. Everything else is
blocked by the sandbox, including for tools that ignore proxy settings, and a button tests the block
before you start. Findings get CVSS 4.0 scores, and reports export as Markdown or SARIF.

**Browser and desktop control.** Models get a page or window as a numbered outline, which works without
image input and costs a fraction of a screenshot. You approve each program first.
**Ctrl+Shift+F12** on Windows or **Cmd+Shift+Esc** on a Mac stops the model.

**Spending caps per task.** You see the estimated price before a step and the real one after it. When a
task gets close to its cap, it pauses, asks, and continues from there.

**Undo.** Each request starts with a checkpoint of the files and the conversation. Undo skips files you
edited yourself in the meantime and offers them separately.

## A look around

| | |
|---|---|
| ![Reasoning menu](docs/images/reasoning.png) **Reasoning** previews for each model family | ![A finished task](docs/images/task.png) **A task**: what the model did, the change, and the proof that the tests pass |
| ![A preset as a graph, in dark mode](docs/images/flow-dark.png) **Graph**: who does what, in which order, and what happens when something fails | ![The Tools page](docs/images/tools.png) **Tools**: 116 in 16 packs. "Check all" runs them on a sample project |
| ![Findings](docs/images/security.png) **Security work**: findings with replayed proof, a site map, coverage, checklists and reports | ![The activity log](docs/images/activity.png) **Activity**: every command, file change, tool call and approval, in a hash-chained log |
| ![Models and keys](docs/images/models.png) **Models** from connected providers, with prices where available | ![Appearance preferences](docs/images/settings.png) **Settings** with System, Light and Dark previews |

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

Under **Tools**, open **Your computer** to use other programs or **Linux machines** to set up Alpine.
Windows has [its own shortcuts](https://github.com/deanOcoin/manyrein/blob/windows/docs/tools.md#your-computer).
In **Security work** you can enter your findings by hand, score them and save a Markdown or SARIF
report. Windows leaves out engagements, scanners, proof replay and key recovery.

### Mac app

1. Download [`Manyrein-1.4.0-mac-arm64.zip`](https://github.com/deanOcoin/manyrein/releases/download/v1.4.0/Manyrein-1.4.0-mac-arm64.zip)
   for a Mac with an Apple chip, unpack it, and move Manyrein to your Applications folder.
2. Open it. The app is not notarized by Apple, so macOS blocks it the first time. Go to
   **System Settings > Privacy & Security**, scroll down, and click **Open Anyway**.

To check the download, compare the result of this command with the SHA-256 in the
[Mac release notes](https://github.com/deanOcoin/manyrein/releases/tag/v1.4.0).

```bash
shasum -a 256 ~/Downloads/Manyrein-1.4.0-mac-arm64.zip
```

You also need git (`xcode-select --install`). On the first start, the app downloads the Codex engine
(140 MB) from OpenAI's GitHub release and checks its checksum.

### In a browser

These commands are for macOS. [On Windows, use the Windows branch.](https://github.com/deanOcoin/manyrein/tree/windows#in-a-browser)

You need git and [Node.js](https://nodejs.org) 22.15 or newer.

```bash
git clone https://github.com/deanOcoin/manyrein.git
cd manyrein
node start.mjs
```

The browser and desktop app share the same data on your computer.

### Build the Mac app yourself

```bash
npm ci --prefix desktop
npm run build --prefix desktop -- --install
```

## Build a workflow on Mac

Select **New workflow**, give each step a name and instructions, and choose the model and provider for
that step. You can reorder steps and set file access before opening the canvas. In **Graph**, select
a line to insert a step or use the step list to change several model assignments together.

[See the workflow guide](docs/flows.md#build-a-workflow) for custom providers, run history, automatic
continuation, and the difference between archiving and permanently deleting a task.

| Build and reorder steps | Follow the run |
|---|---|
| ![Workflow builder](docs/images/workflow-builder.png) | ![Run monitor](docs/images/workflow-run.png) |

## First steps

1. **Add a key** under *Models and keys*. The easiest start is [NanoGPT](https://nano-gpt.com/api):
   one prepaid balance for about 600 models, including web search and pictures. OpenRouter, OpenAI,
   Audn.ai, Moonshot, DeepSeek, xAI, Mistral and others work too, and so do Ollama and LM Studio on
   your own computer. Keys in your shell, such as `OPENROUTER_API_KEY`, are found by themselves.
2. **Choose a folder** and write what should be done. Pick a model, or take one of the suggestions,
   which are worked out from today's prices and scores.
3. **Pick a way of working.** Solo is fine for most things. Try *Tests first* when it has to be right.
   Switch to **Graph** at the top to see its steps, or to change them.
4. **Press Run** and look at the panel on the right for the changes, the cost and the steps. Not what
   you wanted? Press *Undo*.

**Ctrl+K** on Windows or **Cmd+K** on a Mac finds every task, page, tool and model.
The **?** at the top explains whatever you click.

On a Mac, to see the security side without touching anyone's system, open *Security work*, start the *Practice
target* and run the *Web app test* preset. With DeepSeek V4.1 Flash, that took 15 minutes and cost
$0.18.

## How it works

```mermaid
flowchart LR
    UI["Desktop app or browser"] <--> Server["Local server"]
    Server <--> Engine["Codex engine<br/>agent loop, sandbox"]
    Engine --> Gateway["Gateway<br/>translates, meters,<br/>hides secrets"]
    Gateway --> Hosts["Any model host"]
    Server --> Tools["Tools, browser,<br/>Linux machines"]
```

Everything runs on your computer. The engine works in a sandbox and speaks only OpenAI's own API, so
a small gateway translates for every other host. All model traffic passes through it, which is why
budgets, cost tracking and secret masking work the same for every model.

The server and the interface are plain JavaScript without dependencies or a build step. Read more in
[How it is built](docs/architecture.md).

## Safety

- Commands run in the operating system's sandbox. By default they can change only the project folder
  and have no internet access.
- Passwords and keys that the app recognizes become placeholders before text leaves your computer.
- Keys are stored in one local file that only you can read, and go only to their own host.
- Two access levels switch the sandbox off. They are never remembered, and everything still lands in
  the activity log.

Still read the diff before you ship it, and use the security tools only on systems you own or are
allowed to test.

## Limits

- Tested on macOS 26 with an Apple chip and Windows 10 Home 21H2 (19044.2130) on an Intel Core i7-12700K.
  On Windows, Linux commands run offline, in a copy of up to 30,000 files and 128 MB. On a Mac,
  the built-in Linux engine needs macOS 26.
- With a ChatGPT plan, traffic goes straight from the engine to OpenAI. The budget cap, secret
  masking and a few other features do not apply there.
- Checkpoints leave out what `.gitignore` lists and installed packages.
- A key that your shell profile exports is visible to every program you start from a terminal. It is
  safer to save it in the app and remove it there.

## Development

[![Tests](https://github.com/deanOcoin/manyrein/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/deanOcoin/manyrein/actions/workflows/test.yml?query=branch%3Amain)
[![Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-17705a)](LICENSE)

```bash
npm test          # drives the real engine against scripted model hosts, costs nothing
npm run format
```

Start the app once to install the engine or set `CODEX_ENGINE` to your copy of `codex-app-server`.
Browser tests need Google Chrome. The C rename test also needs clangd. The macOS job on GitHub
prepares these dependencies and uses the same engine download and checksum as the app.
Tests that contact public services stay off by default.
Some measure time, so run them on a computer that is not busy. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to add a tool or
a host.

## Credits and licence

Apache License 2.0, see [LICENSE](LICENSE). Manyrein stands on [Codex](https://github.com/openai/codex)
by OpenAI, [Preact](https://preactjs.com), [htm](https://github.com/developit/htm),
[Electron](https://www.electronjs.org), FIRST's CVSS calculator and MITRE's CWE list. Details are in
[NOTICE](NOTICE).

Manyrein is an independent project. It is not made or endorsed by OpenAI or any of the companies whose
models it can use.
