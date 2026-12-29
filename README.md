<p align="center">
  <img src="docs/images/logo.svg" width="96" alt="">
</p>

<h1 align="center">Manyrein</h1>

<p align="center">
  <b>Many models, one set of reins.</b><br>
  A desktop app for coding and security work with any AI model you like,<br>
  which shows you what really happened instead of what the model says happened.
</p>

<p align="center">
  <a href="https://github.com/deanOcoin/manyrein/releases/latest"><img src="https://img.shields.io/github/v/release/deanOcoin/manyrein?color=17705a" alt="Latest release"></a>
  <a href="https://github.com/deanOcoin/manyrein/actions/workflows/test.yml"><img src="https://github.com/deanOcoin/manyrein/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-17705a" alt="Apache 2.0"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#first-steps">First steps</a> ·
  <a href="docs/flows.md">Flows</a> ·
  <a href="docs/tools.md">Tools</a> ·
  <a href="docs/security-work.md">Security work</a> ·
  <a href="docs/architecture.md">How it is built</a>
</p>

![A web app test after its run, with the confirmed findings and every step with its time and cost](docs/images/run-dark.png)

## Why

Coding agents usually tie you to one company's models and ask you to believe them. Manyrein runs
Claude, GPT, Gemini, Kimi, GLM, DeepSeek, Mistral, security-tuned models or one on your own computer,
side by side, and checks their work. You bring the keys and pay the hosts directly. There is no
account, no telemetry and no markup.

It runs on the engine of OpenAI's open-source [Codex](https://github.com/openai/codex), unmodified,
so you get its agent loop and its sandbox with whatever model you choose.

## What makes it different

**It checks what models claim.** When a model says the tests pass, the app looks for a test run after
the last change, and marks the claim as backed up, out of date, not true or without proof. A security
finding is refused unless its evidence was really printed, and the app replays the attack itself,
three times, next to a normal request.

**You draw how models work together.** Race models against each other in private copies, lock the
tests before anyone builds, let a council disagree, or draw your own graph with loops, checks,
decisions and questions to you. It lights up as it runs, and you can share it as one small file.

**A scope that is enforced, not requested.** In a security engagement, the sandbox blocks every
address that is not covered. A model cannot talk its way out of that, and one button proves the lock
before you start.

**Kali in a click.** Kali, Ubuntu and five more Linux systems run inside the app, each task in its own
copy, with only your project folder and only the network you allow. No Docker or other app needed on a
recent Mac.

**Hands and eyes, with your permission.** Models can use a real browser that you can watch and take
over, and the programs on your Mac. You are asked per program, and Cmd+Shift+Esc stops everything.

**A budget that pauses instead of failing.** Set a cap in dollars. When it runs low, the task waits
and asks, then goes on where it stopped. You see the price before each step and the cost after it.

**Undo for files and conversation.** Every request gets a checkpoint. Undo takes back the model's
work, leaves files alone that you edited yourself in the meantime, and can be undone too.

**Hover over anything** to read what it does. Nothing in the app needs a manual.

## A look around

| | |
|---|---|
| ![Start page](docs/images/start.png) **Start** by what matters most: get it done, spend less, be sure, or get more ideas | ![A finished task](docs/images/task.png) **A task**: what the model did, the change, and the proof that the tests pass |
| ![The flow editor in dark mode](docs/images/flow-dark.png) **Flows**: draw who does what, in which order, and what happens when something fails | ![The Tools page](docs/images/tools.png) **Tools**: 116 of them in 16 packs. One button checks which work on your computer |
| ![Findings](docs/images/security.png) **Security work**: findings with replayed proof, a site map, coverage, checklists and reports | ![The activity log](docs/images/activity.png) **Activity**: every command, change, tool and permission, in a log that shows tampering |
| ![Models and keys](docs/images/models.png) **Models**: about 1,500 models from 21 hosts, with live prices | |

## Install

### Mac app

For Macs with an Apple chip:

1. Download `Manyrein-1.0.0-mac-arm64.zip` from the
   [latest release](https://github.com/deanOcoin/manyrein/releases/latest), unpack it, and move
   Manyrein to your Applications folder.
2. Open it. The app is not notarized by Apple yet, so macOS blocks it the first time. Go to
   **System Settings > Privacy & Security**, scroll down, and click **Open Anyway**.

You also need git (`xcode-select --install`). On the first start, the app downloads the Codex engine
(140 MB) from OpenAI's GitHub release and checks its checksum.

### In a browser

This needs git and [Node.js](https://nodejs.org) 22.15 or newer, and nothing to install:

```bash
git clone https://github.com/deanOcoin/manyrein.git
cd manyrein
node start.mjs
```

Both versions share the same data, so you can switch between them.

### Build the Mac app yourself

```bash
npm ci --prefix desktop
npm run build --prefix desktop -- --install
```

## First steps

1. **Add a key** under *Models and keys*. The easiest start is [NanoGPT](https://nano-gpt.com/api):
   one prepaid balance for about 600 models, including web search and pictures. OpenRouter, OpenAI,
   Audn.ai, Moonshot, DeepSeek, xAI, Mistral and others work too, and so do Ollama and LM Studio on
   your own computer. Keys in your shell, such as `OPENROUTER_API_KEY`, are found by themselves.
2. **Choose a folder** and write what should be done. Pick a model, or take one of the suggestions,
   which are worked out from today's prices and scores.
3. **Pick a way of working.** Solo is fine for most things. Try *Tests first* when it has to be right.
4. **Look at the panel on the right** for the changes, the cost and the running flow. Not what you
   wanted? Press *Undo*.

**Cmd+K** finds every task, page, tool and model. The **?** at the top explains whatever you click.

To see the security side without touching anyone's system, open *Security work*, start the *Practice
target* and run the *Web app test* flow. With DeepSeek V4.1 Flash, that took 15 minutes and cost
$0.18.

## How it works

```mermaid
flowchart LR
    UI["Mac app or browser"] <--> Server["Local server"]
    Server <--> Engine["Codex engine<br/>agent loop, sandbox"]
    Engine --> Gateway["Gateway<br/>translates, meters,<br/>hides secrets"]
    Gateway --> Hosts["Any model host"]
    Server --> Tools["116 tools, browser,<br/>Linux machines"]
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

These limits reduce risk. They cannot make a model trustworthy, so look at what it changed. Use the
security tools only on systems you own or are allowed to test.

## Limits

- Built and tested on macOS 26 with an Apple chip. The browser version should run on Linux; Windows
  is untested. Computer use works on Macs only, and the built-in Linux engine needs macOS 26.
- With a ChatGPT plan, traffic goes straight from the engine to OpenAI. The budget cap, secret
  masking and a few other features do not apply there.
- Checkpoints leave out what `.gitignore` lists and installed packages.
- A key that your shell profile exports is visible to every program you start from a terminal. It is
  safer to save it in the app and remove it there.

## Development

```bash
npm test          # drives the real engine against scripted model hosts, costs nothing
npm run format
```

The tests that need the engine are skipped until the app has started once. Some measure time, so run
them on a computer that is not busy. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to add a tool or
a host.

## Credits and licence

Apache License 2.0, see [LICENSE](LICENSE). Manyrein stands on [Codex](https://github.com/openai/codex)
by OpenAI, [Preact](https://preactjs.com), [htm](https://github.com/developit/htm),
[Electron](https://www.electronjs.org), FIRST's CVSS calculator and MITRE's CWE list. Details are in
[NOTICE](NOTICE).

Manyrein is an independent project. It is not made or endorsed by OpenAI or any of the companies whose
models it can use.
