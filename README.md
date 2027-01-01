<p align="center">
  <img src="docs/images/logo.svg" width="96" alt="">
</p>

<h1 align="center">Manyrein</h1>

<p align="center">
  Run the Codex agent engine with models from different providers.<br>
  Have one plan the change, another write it and a third run the tests.
</p>

<table align="center">
  <tr>
    <th width="370">Mac · Apple silicon</th>
    <th width="370">Windows · x64</th>
  </tr>
  <tr>
    <td align="center">
      <a href="https://github.com/deanOcoin/manyrein/releases/download/v1.4.1/Manyrein-1.4.1-mac-arm64.zip"><strong>Download Mac 1.4.1 (.zip)</strong></a><br>
      <a href="#mac-app">Install</a> ·
      <a href="https://github.com/deanOcoin/manyrein/releases/tag/v1.4.1">Release notes</a> ·
      <a href="https://github.com/deanOcoin/manyrein/tree/main">main</a>
    </td>
    <td align="center">
      <a href="https://github.com/deanOcoin/manyrein/releases/download/v1.4.0-windows/Manyrein-1.4.0-windows-x64.zip"><strong>Download Windows 1.4.0 (.zip)</strong></a><br>
      <a href="#windows-app">Install</a> ·
      <a href="https://github.com/deanOcoin/manyrein/releases/tag/v1.4.0-windows">Release notes</a> ·
      <a href="https://github.com/deanOcoin/manyrein/tree/windows">windows branch</a>
    </td>
  </tr>
</table>

<p align="center">
  <a href="#which-version-do-i-need">Compare versions</a> ·
  <a href="#first-steps">First steps</a> ·
  <a href="docs/workflow-library.md">100 Mac examples</a> ·
  <a href="#build-a-workflow-on-mac">Build a graph</a> ·
  <a href="#a-look-around">Screenshots</a> ·
  <a href="#development">Development</a>
</p>

![Manyrein 1.4.1 for Mac in Simple, with a request to check the README against the quick start](docs/images/start.png)

## Which version do I need?

**Mac and Windows ship separately.** This branch (`main`) builds the Mac app. The
[Windows branch](https://github.com/deanOcoin/manyrein/tree/windows) has its own source, tests,
[workflow guide](https://github.com/deanOcoin/manyrein/blob/windows/docs/flows.md) and
[install instructions](https://github.com/deanOcoin/manyrein/tree/windows#windows-app).
Choose the ZIP for your computer, even when GitHub marks the other one **Latest**.

| | Mac | Windows |
|---|---|---|
| Current release | [1.4.1](https://github.com/deanOcoin/manyrein/releases/tag/v1.4.1) · Jan 1, 2027 | [1.4.0](https://github.com/deanOcoin/manyrein/releases/tag/v1.4.0-windows) · Dec 30, 2026 |
| Desktop build | Apple silicon · macOS 13 or later | x64 · tested on Windows 10 Home 21H2 |
| Built-in workflows | [117 presets](docs/flows.md), including 100 editable examples | [12 presets](https://github.com/deanOcoin/manyrein/blob/windows/docs/flows.md) |
| Model hosts | 23 built in | 21 built in |
| Custom endpoints | Chat Completions, Responses, Messages | Chat Completions, Responses |
| Tools | [116 in 16 packs](docs/tools.md) | [77 in 13 packs](https://github.com/deanOcoin/manyrein/blob/windows/docs/tools.md) |
| Optional Linux | [Apple container on macOS 26](docs/tools.md#linux-inside-the-app) | [Offline Alpine with QEMU](https://github.com/deanOcoin/manyrein/blob/windows/docs/tools.md#linux-inside-the-app) |

Both apps have Simple and Graph views, editable workflows, Race, file diffs, Undo and desktop control.
Windows 1.4.0 added **Plan against threats**, an offline design review you can use without a model.
The larger workflow library, interactive reasoning scenes and the fixes below are on Mac.

### What changed in Mac 1.4.1

- Switching between Simple and Graph keeps your search and text selection. Choosing an example
  preserves a request you have already started.
- Rapid Undo and Redo now save in order. Large workflows with multilingual text save correctly.
  A late import preview can no longer close the next one.
- Stop or archive during a manual summary and your queued messages stay put. Once a summary
  finishes normally, the next message goes out once.
- Manyrein keeps the end of an answer when a provider sends it only in the final update.
  A partial reply can still show a failure. Missing usage is estimated.

[Full changelog](CHANGELOG.md) · [Mac release notes and checksum](https://github.com/deanOcoin/manyrein/releases/tag/v1.4.1)

## Install

### Mac app

1. Install Git if needed with `xcode-select --install`. Download
   [Manyrein-1.4.1-mac-arm64.zip](https://github.com/deanOcoin/manyrein/releases/download/v1.4.1/Manyrein-1.4.1-mac-arm64.zip).
2. Check the ZIP against the SHA-256 in the [release notes](https://github.com/deanOcoin/manyrein/releases/tag/v1.4.1).
3. Quit Manyrein, unzip the download and move **Manyrein.app** to **Applications**. When upgrading,
   replace the old app. Tasks, saved workflows, settings and keys live separately in `~/.manyrein`
   by default. Keep that folder private.
4. The public app is ad hoc signed and has no Apple notarization. If macOS blocks it and you have
   verified the download, open **System Settings → Privacy & Security** and choose **Open Anyway**.
   A fresh install downloads the Codex engine (about 140 MB) and checks its checksum.

```bash
shasum -a 256 ~/Downloads/Manyrein-1.4.1-mac-arm64.zip
```

### Windows app

1. Install [Git for Windows](https://git-scm.com/downloads/win). Download
   [Manyrein-1.4.0-windows-x64.zip](https://github.com/deanOcoin/manyrein/releases/download/v1.4.0-windows/Manyrein-1.4.0-windows-x64.zip).
2. The ZIP contains an unsigned app. Compare its SHA-256 with the
   [Windows release notes](https://github.com/deanOcoin/manyrein/releases/tag/v1.4.0-windows).
3. Choose **Extract All**, keep the folder together and open **Manyrein.exe**. The first start
   downloads and verifies the engine (about 167 MB). If prompted, choose **Set up sandbox**.
   Windows can ask for administrator approval when setting up the sandbox or changing its network rules.

```powershell
Get-FileHash "$HOME\Downloads\Manyrein-1.4.0-windows-x64.zip" -Algorithm SHA256
```

**Tools → Linux machines** can set up Alpine without WSL or Docker. Commands run offline in a copy
of up to 30,000 files and 128 MB. [See which files are copied](https://github.com/deanOcoin/manyrein/blob/windows/docs/tools.md#linux-inside-the-app).

### In a browser

Install Git and [Node.js](https://nodejs.org) 22.15 or newer. The desktop app and browser share
the local profile. For Windows, follow the [Windows source instructions](https://github.com/deanOcoin/manyrein/tree/windows#in-a-browser).
On a Mac, run

```bash
git clone --branch main https://github.com/deanOcoin/manyrein.git
cd manyrein
node start.mjs
```

## First steps

1. In **Models and keys**, connect your provider or use a local server such as Ollama or LM Studio.
   You pay hosted providers directly. A model needs tool support to edit files or run commands.
2. Choose a project folder and try **Solo**. Ask for something you can check, such as
   *Compare the two import examples in the README. Fix any difference and run the tests.*
3. Review file access, the selected model and the spending cap, then press **Run**.
4. Open **Changes** to read the diff. Hover over **Tests pass** to see the evidence.
   Manyrein checks for a test run after the last edit. **Undo** offers to restore the
   checkpoint and puts files you changed yourself aside for review.

![The example project in Chat with one changed import, the diff and two successful test runs](docs/images/task.png)

**Find anything** (⌘K on Mac, Ctrl+K on Windows) searches tasks, pages, tools and suggested models.
Use **Models and keys** for the full catalog. Switch views with ⌘G or Ctrl+G.

## Build a workflow on Mac

Start from a card in **Simple** or choose **New workflow**. One model can run a whole example.
To split up the work, assign a provider and model to each step. For a documentation review,
let the planner read the files, give the builder edit access and have the reviewer check the result.

| Pick a starting point | Assign the work |
|---|---|
| ![Research cards with Literature map selected](docs/images/library-research.png) | ![Plan, Build and Review assigned to models from Lumen and Atlas](docs/images/workflow-builder.png) |

Browse [34 coding examples](docs/workflow-library.md#coding), [33 research examples](docs/workflow-library.md#research)
and [33 defensive security examples](docs/workflow-library.md#security). Search by goal or step.
**Use example** fills an empty draft. **View graph** shows where the workflow asks you a question,
runs a check or takes a different path. Editing a preset saves your own version under **Yours**.

| Trace a decision | Choose how much a model thinks |
|---|---|
| ![Feature from a brief branches after you choose the scope](docs/images/flow-light.png) | ![Reasoning choices for one step in Graph](docs/images/step-reasoning.png) |

In **Graph**, select a connection to insert a step. Use **Set all models** or Shift-drag to
update a group. A step can inherit the task's reasoning level or have its own. Manyrein shows
the closest level the model supports. [Build a graph](docs/flows.md#build-a-workflow) ·
[Share it as a .manyrein file](docs/flows.md#sharing-a-setup)

### While it runs

**Following** keeps the active step on screen. Pan to look around, select a step to read its
output and choose **Follow live** to catch up. Afterward, **Read the answer** opens Chat.
**Edit workflow** takes you back to the graph.

| Follow the reviewer | Check the result |
|---|---|
| ![Two completed steps and one active review with times and costs](docs/images/workflow-run.png) | ![The reviewer's final answer and all three completed steps](docs/images/workflow-result.png) |

If a provider reports an output limit, Manyrein asks for the next part with a smaller context.
The saved transcript stays intact. Each request can cost money. A refusal, a context too small
for the instructions or repeated cutoffs without progress can still end an attempt.
[How continuation works](docs/flows.md#when-a-model-reaches-its-output-limit) ·
[Archive or delete a task](docs/flows.md#archive-or-delete-a-task)

## A look around

### Mac 1.4.1

These screenshots use a sample project, scripted providers and example prices. The documentation
review changed the import in *Field notes* and ran `node --test` twice.

| Dark | Light |
|---|---|
| ![Hovering over Maximum for a GPT model](docs/images/reasoning.png) | ![Deep selected for a Claude model](docs/images/reasoning-light.png) |

Hover to change the view. Drag the artwork on Simple or use the arrow keys to look around.
Press **0** to reset. Reduce Motion pauses the automatic camera movement.
[Choose a reasoning level](docs/flows.md#choose-a-reasoning-level)

<details>
<summary>Models, tools, activity, spending and settings</summary>

| | |
|---|---|
| ![Two connected providers in Models and keys](docs/images/models.png) **Models and keys** | ![Tool packs with controls for when to use them](docs/images/tools.png) **Tools** |
| ![The edit and both test commands](docs/images/activity.png) **Activity** | ![Example costs by day and model](docs/images/spending.png) **Spending** |

![Settings with System, Light and Dark themes](docs/images/settings.png)

</details>

### Windows 1.4.0

The Windows gallery was captured on Windows 10 on December 30, 2026. The Tools page shows
1.4.0. The completed run shows 1.3.0. [See the rest of the Windows gallery](https://github.com/deanOcoin/manyrein/tree/windows#a-look-around).

| Tools · Windows 1.4.0 | Graph · Windows 1.3.0 |
|---|---|
| ![Tools on Windows with 77 tools available](docs/images/windows/tools.jpg) | ![A completed workflow in the Windows app](docs/images/windows/run-dark.jpg) |

## How it works

The app, local server, [Codex](https://github.com/openai/codex) engine and gateway run on your
computer. The gateway translates requests, masks recognized secrets and records usage. Hosted
models receive the requests you send them. Review the providers on every step that shares context.

```mermaid
flowchart LR
    UI["Desktop or browser"] <--> Server["Local server"]
    Server <--> Engine["Codex engine"]
    Engine <--> Gateway["Local gateway"]
    Gateway <--> Hosts["Local or hosted models"]
    Engine <--> Plan["OpenAI via ChatGPT plan"]
```

[How it is built](docs/architecture.md) · [Mac tools](docs/tools.md) · [Security work](docs/security-work.md)

## Safety

- Review commands, permissions and changes before accepting them. Use tools only where you have
  authorization. Some access levels turn off sandboxing.
- Keep provider keys private. Secret masking can miss credentials. A signed-in ChatGPT plan sends
  requests directly to OpenAI, outside gateway masking and spending caps.
- Press **⌘.** to stop a Mac task. To stop desktop control, use **⌘⇧Esc** on Mac or
  **Ctrl+Shift+F12** on Windows.

## Limits

- Spending can include estimates. Unpriced requests and plan usage may be missing from totals.
- Checkpoints leave out ignored files and installed packages. Keep your own backups.
- Providers differ in tool support, context size and reasoning levels. Check a model's capabilities
  before assigning it a step that edits files or needs a long conversation.

## Development

[![Mac tests](https://github.com/deanOcoin/manyrein/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/deanOcoin/manyrein/actions/workflows/test.yml?query=branch%3Amain)
[![Windows tests](https://github.com/deanOcoin/manyrein/actions/workflows/test.yml/badge.svg?branch=windows)](https://github.com/deanOcoin/manyrein/actions/workflows/test.yml?query=branch%3Awindows)
[![Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-17705a)](LICENSE)

Start the app once to install the engine or point `CODEX_ENGINE` at `codex-app-server`.
The Mac job prepares the pinned engine, ripgrep, Google Chrome and clangd. The tests use
scripted model hosts. Tests that call public services are opt-in.

```bash
npm test
```

### Build the Mac app yourself

```bash
npm ci --prefix desktop
npm run release --prefix desktop
```

The ZIP lands in `desktop/out`. For Windows, use the
[Windows build instructions](https://github.com/deanOcoin/manyrein/tree/windows#build-the-app-yourself).
See [CONTRIBUTING.md](CONTRIBUTING.md) for adding a tool or a model host.

## Credits and licence

Apache License 2.0, see [LICENSE](LICENSE). Manyrein stands on [Codex](https://github.com/openai/codex)
by OpenAI, [Preact](https://preactjs.com), [htm](https://github.com/developit/htm),
[Electron](https://www.electronjs.org), FIRST's CVSS calculator and MITRE's CWE list. Details are in
[NOTICE](NOTICE).

Manyrein is an independent project. It is not made or endorsed by OpenAI or any of the companies whose
models it can use.
