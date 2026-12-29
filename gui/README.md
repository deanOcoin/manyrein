# Manyrein

A Mac app around the open-source Codex engine that works with almost any model: Claude,
GPT, Gemini, Kimi, GLM, DeepSeek, Mistral, security-tuned models, or one running on your
own computer. You bring the keys; the app adds no fees. It also runs in a browser window
on any system with Node.

It is an independent fork. It is not made or endorsed by OpenAI.

## Start

As a Mac app:

```bash
npm ci --prefix gui/desktop && npm run build --prefix gui/desktop -- --install
open -a Manyrein
```

Or in a browser window, with nothing to install:

```bash
node gui/start.mjs
```

You need git and Node 22.15 or newer. The first start downloads the Codex engine (140 MB)
from OpenAI's GitHub release and checks it against the checksum in `engine.json`.

Both use the same data, so you can switch. If one is running already, the other opens its
page instead of starting a second copy.

The easiest key is one from [NanoGPT](https://nano-gpt.com/api): one prepaid balance for
about 600 models, with web search and pictures. Most of this app was tested with it. Keys
that are in your shell, such as `NANOGPT_API_KEY` or `OPENROUTER_API_KEY`, are picked up by
themselves. A new key is checked first: if the host refuses it, the one you had stays.

Not sure what something does? Hover over it, or press the **?** at the top left and click
anything. **Cmd+K** finds every task, page, tool, model and command.

## Ways of working

The start page asks what matters most and offers the ways that fit.

| | Mode | What happens |
|---|---|---|
| Just do it | Solo | One model does the work |
| Spend less | Lead and helper | A strong model decides and reviews, a cheaper one does the legwork |
| | Until it passes | The app runs your check after every attempt. After two failures a stronger model starts over from a clean copy |
| Be sure | Plan, build, check | A checker that has not seen the work tries to prove it wrong, in its own copy of the folder |
| | Tests first | One model writes failing tests and you approve them. The sandbox locks them while another model makes them pass |
| | Race | Models work in private copies. The app checks each one, a judge compares them blind and in both orders, you pick |
| Get more ideas | Council | Several models answer alone. One combines them and lists the disagreements |
| | Take turns | Two models share one conversation and alternate every step |
| Security | Security sweep | A scout proposes a plan, you approve it, hunters test it side by side, and every finding must be reproduced |
| | Fix and retest | Patch a finding, replay the attack, try variations |
| | Verify a finding | A fresh model assumes the report is wrong and tries to show it |

The choices follow published measurements, not taste. For example, handing a failed attempt
to a stronger model costs more and solves less than starting clean
([arXiv 2608.24358](https://arxiv.org/abs/2608.24358)), and debates between models do not
beat plain sampling ([arXiv 2611.17610](https://arxiv.org/abs/2611.17610)), so there is no
debate mode.

### Flows

Every way of working can be opened as a graph, changed, and kept as your own. **Flows** has
more to start from: Careful change, Bug hunt, Review panel, Research, Code audit, Web app
test, Fix and retest, Puzzle team.

- **Steps**: a model step, for each, race, check, decide, ask me, tool (any tool of the app,
  without a model), reproduce findings, finish, note.
- **Lines** say what comes next. A step can have several ways out: passed or failed, the
  answers of a decision, the buttons you get to click. A line that leads back is a loop with
  a limit.
- `{{request}}`, `{{changes}}`, `{{check}}` or the name of a step puts that text into an
  instruction. Rename a step and the texts follow.
- Problems show up while you draw: a loop without an end, two steps that would change the
  same files at once, a model you have no key for.
- While a flow runs, you see every step light up, with its time and cost.

**Save** and **Import**, in the corner of the start page and in the editor, put a setup into
a small `.manyrein` file: the way of working or the whole flow, models and limits. No keys,
no folders. An import first shows everything the file brings, commands included, and never
raises the access by itself.

## Tools

Models get 116 small, exact tools instead of having to script everything. That makes steps
cheaper and helps smaller models. You can use every one of them yourself on the **Tools**
page. *Check all* uses them on a practice project and the practice website, and shows which
ones really work on your computer.

| Pack | Tools | For example |
|---|---|---|
| Software engineering | 11 | read and search with line numbers, exact edits, tests and linters with short results, definitions, references and renames through language servers |
| Understand code | 5 | what a project is made of, outlines, who calls whom, the addresses it answers |
| Check code for weaknesses | 6 | weakness scan, secrets, known holes in packages, unsafe settings, the way of user input |
| Web and pictures | 5 | web search, reading pages and repositories, describing and making pictures |
| Browser | 11 | a real browser inside the app, read as an outline with numbers instead of screenshots. You can watch it and take over |
| Your computer | 15 | windows, menus, mouse and keyboard of your Mac, asked per program |
| Linux machines | 4 | Kali, Ubuntu, Debian, Alpine, Fedora, Parrot, REMnux inside the app |
| Known scanners | 2 | Semgrep, Trivy, nmap, nuclei, sqlmap, ffuf, nikto and more, with sensible options and a short result |
| Test web apps and APIs | 13 | requests with a history, crawling, probing, access checks between accounts, races, WebSockets |
| Map a target | 8 | ports, DNS, mail protection, subdomains, encryption, old pages |
| Known vulnerabilities | 5 | CVE and package lookups, what attackers use now |
| Encoding and crypto | 7 | encodings, hashes, tokens, certificates, simple ciphers, weak RSA keys |
| Look inside files | 10 | programs, archives, PDF and Office, network captures, databases, logs |
| Security know-how | 4 | guides, checklists, a plan against threats |
| Findings | 3 | record with proof, CVSS 4.0 |
| Help and memory | 7 | ask you, ask a stronger model, notes for later tasks, find more tools |

Only a few tools are in front of a model at first. It looks others up when it needs them, or
you name one in your request. Extra tool servers over the open MCP standard work, too.

### Linux inside the app

On a Mac with an Apple chip and macOS 26, **Set up Linux** downloads Apple's own open-source
[container engine](https://github.com/apple/container) into the app's folder and checks its
signature. No administrator password, nothing installed on the system, no other app. Docker
and Podman work as well.

Each task gets its own copy of a system with only the project folder in it. What it may reach
is set from outside, and commands run as a user who cannot change that: nothing by default,
the public internet, or only the scope of an engagement. If this computer is in scope, a port
that a command names, such as `127.0.0.1:3000`, leads to your own running app, so you can
point Kali's tools at what you are building.

### Your computer

A model can read windows as text, press buttons, use menus and type. It asks for every
program first. Password managers and this app itself are off limits; terminals and system
settings ask every time. While you move the mouse, the model waits. A floating panel says
that a model is at work; its button or **Cmd+Shift+Esc** stops it.

With the access **Bypass permissions**, nothing is asked. That is chosen per task, never
remembered, and everything still lands in the activity log.

## What it adds to Codex

- **Proof check.** When a model says the tests pass, the app looks for a test run after the
  last change, and says "backed up", "out of date", "not true" or "no proof".
- **Budget that pauses.** A cap in dollars limits how long each answer may be. When too little
  is left, the task waits and asks you, and then goes on where it stopped.
- **Undo for files and conversation.** Every request gets a checkpoint, kept for 30 days.
  Undo can itself be undone. Files you worked on yourself in the meantime are left alone and
  offered to you, and your git history is never touched.
- **Locked tests**, enforced by the sandbox rather than by asking nicely.
- **Any host, any time.** Switch model in the middle of a conversation. If a host is down, the
  same model continues elsewhere.
- **Models chosen by today's numbers.** "Good value", "Strongest", "Cheapest that is good" and
  "Security" are worked out from live prices and scores.
- **Cost you can see**, before a step and after it, and what each piece of the conversation
  has cost so far.
- **Long conversations that stay affordable.** Old tool results keep only their start and end.
  That happens rarely and always in the same way, so the host's cache keeps working. A model
  can call any result back.
- **Calls that are checked.** Every argument is compared with the tool's own description. Near
  misses are put right; for the rest, the model hears exactly what to change.
- **Activity log.** Every command, file change, tool, click and permission, taken from what ran
  and not from what a model says, with every password blanked out. Each entry is locked to the
  one before it, so changes show.
- **Hidden secrets.** Passwords and keys become placeholders before text leaves the computer.
- **Tools that are proven, not promised**, per model: *Check now* lets a model use each basic
  tool once and looks at what really happened.
- **Loop breaker, silent swap alert, second opinion, track record** of how often you kept a
  model's results.
- **Training examples**, off by default: finished work with all tool calls as JSONL for a model
  of your own. Only from models whose terms allow it, never from security work.

## Security work

An engagement records who authorized the test, the targets and the dates. Without a target of
your own, start the **practice target**: a small website with deliberate mistakes that runs
only on this computer. Ideas come from tools that do this for a living; no code or prompts were
copied from them.

| Feature | Seen in |
|---|---|
| Scope lock: the sandbox blocks every other address, also for tools that ignore proxy settings. **Test the lock** proves it first | OrcaPod, XBOW |
| Every command is checked before it runs: "check for me", "ask me" or "hands-off" | XBOW, Burp AT, Strix |
| Every request with its answer, and any of them changed and sent again | Burp, Caido |
| Proof by replay: the app runs the attack three times and the normal request once, and compares the output itself | XBOW, Anthropic's harness |
| Evidence receipts: a finding is refused unless its quote was really printed | PentestGPT |
| A second model must reproduce each finding, starting from the assumption that it is wrong | Anthropic's harness, RAPTOR |
| Test plan you approve | PentestGPT, Simbian |
| Coverage worked out from what ran, a site map from the traffic, checklists for web, API, AI, mobile, cloud, code and network | Strix, Codex Security |
| Retest after a fix. A server that is down never counts as fixed | XBOW |
| Hash-chained evidence log | OrcaPod |
| CVSS 4.0, CWE and OWASP looked up, never taken from the model | Strix, Codex Security |
| Reports in Markdown and SARIF, including what was not confirmed | Shannon, OrcaPod |

The app's own tools keep to a pace you set (10 requests per second unless you change it). Look
only engagements allow nothing but reading. Load tests, password guessing, hiding traffic and
similar tools are refused in every setting.

These limits prevent mistakes and leave a record. They do not stop someone who edits the
source, and they do not make a test legal: that is what the authorization is for.

## What protects you

- **Files.** Commands run in the operating system's sandbox. By default they can change only the
  project folder and have no internet. The folder's `.git` is read-only, so a commit asks first.
  Folders with keys and passwords, such as `~/.ssh` and `~/.config`, are blocked, except with the
  two access levels that switch the sandbox off: "Everything, ask me" asks before every step,
  "Bypass permissions" does not.
- **The app itself.** The local server accepts only its own page: fixed address, no cookies, a
  new key at every start. Its own git and copy commands run in the sandbox too, each limited to
  its own project, and never open a repository that a model could have prepared.
- **The web.** Tools that open pages never reach this computer or your network, wherever a name
  or a redirect leads. The models' browser has one way out, a gate that looks up, checks and
  connects by itself. Pages are data: text in them that reads like orders is marked as such.
- **Privacy.** No telemetry. Keys are in one file that only you can read, and go only to their
  own host. "Private routing" uses only hosts that promise to keep nothing.

## How it is built

```
Mac app or browser  <-->  local server  <-->  codex-app-server (Rust, unmodified)
(desktop/, web/)          (server/)               |
                              ^                   | Responses API
                              |                   v
                              +------------  gateway  ---->  model hosts
```

Codex speaks only OpenAI's Responses API; most hosts speak only Chat Completions. The gateway
translates, and because all model traffic passes through it, it is also where keys, budgets,
secret masking, loop detection and receipts live.

| File | Job |
|---|---|
| `desktop/main.mjs`, `browse.mjs`, `build.mjs` | The Mac app: window, menus, the models' browser, packaging. The server runs in a process of its own |
| `server/app.mjs` | Puts the parts together; every action the page may ask for |
| `server/web.mjs` | Local web server and its defences |
| `server/engine.mjs`, `engine-home.mjs`, `engine-binary.mjs` | Run, configure and find the engine |
| `server/gateway.mjs`, `translate.mjs`, `recall.mjs` | Route, translate and meter model requests; shorten old results |
| `server/tuning.mjs` | What each model family needs to work well, with sources |
| `server/guards.mjs` | Secrets, planted instructions, loops, context view |
| `server/hosts.mjs`, `toolcheck.mjs` | Hosts, keys, live catalogs, prices, fallbacks; which basic tools really work with a model |
| `server/policy.mjs`, `reach.mjs` | What commands, and what the app's own tools, may read, write and reach |
| `server/tasks.mjs`, `modes.mjs`, `snapshots.mjs` | Tasks, their conversations, the ways of working, checkpoints |
| `server/flows.mjs`, `flow-library.mjs`, `web/flow-*.mjs` | Flows: running, the ready ones, rules, layout, editor |
| `server/tools/` | Every tool, one file per pack; `index.mjs` explains how to write one |
| `server/browser.mjs`, `gate.mjs`, `computer.mjs`, `linux.mjs`, `lsp.mjs` | The models' browser and its way out, your screen, Linux machines, language servers |
| `server/samples/` | A practice project in which every tool has something to find |
| `server/security.mjs`, `checks.mjs`, `cvss.mjs`, `cwe.mjs`, `practice.mjs` | Engagements, findings, evidence, reports; the check of each command; the practice target |
| `server/activity.mjs`, `chain.mjs`, `training.mjs`, `claims.mjs` | Activity log, tamper-evident logs, training examples, proof check |
| `web/words.mjs` | Every hover explanation, in one place |

The server and the page have no npm dependencies. `web/vendor` holds Preact and htm (17 KB),
`server/vendor/cvss4` FIRST's CVSS 4.0 calculator with one rounding fix, and
`server/vendor/cwe` the names from MITRE's CWE list. The Mac app adds Electron, and only the
build needs its packager. There is no Swift: the same code can be packed for Windows and Linux
with `npm run build --prefix gui/desktop -- --platform win32 --arch x64`, which is untested.

Your data is in `~/.manyrein`, with checkpoints and race copies in folders of the same name
beside it (set `MANYREIN_HOME` to move them). An existing Codex install and its `~/.codex`
folder are never touched.

## Test

```bash
npm test --prefix gui
```

The tests drive the real engine against scripted model hosts. They cost nothing. Some check that
hostile input cannot make a tool slow, so run them on a computer that is not busy.

## Keep up with Codex

Nothing outside `gui/` and `.github/README.md` differs from upstream, so merges are clean. To
move to a new version, merge its tag, then update the version, addresses and checksums in
`engine.json`. GitHub shows the checksum beside each release file.

To run your own changes to the Rust code instead, build the engine and say where it is:

```bash
(cd codex-rs && cargo build --release -p codex-app-server)
CODEX_ENGINE=$PWD/codex-rs/target/release/codex-app-server node gui/start.mjs
```

## Limits

- Built and tested on macOS 26 with an Apple chip. Linux should work in the browser; Windows is
  untested. Using your computer works on Macs only.
- macOS asks once for **Accessibility** and **Screen Recording** before a model can use other
  programs or see them.
- On a ChatGPT plan, traffic goes straight from the engine to OpenAI. Secret masking, the budget
  cap, the context view, shortened results and "Take turns" do not apply there.
- The tool checks show that a tool works, not that a model uses it well.
- A host is in or out of an engagement as a whole. Lines with a path or port are refused; describe
  such limits under "Extra rules", which models are told but the network does not enforce.
- Checkpoints leave out what `.gitignore` lists and installed packages. Changes there are not
  shown and not undone.
- The command check is done by a model, so it can be wrong. The scope lock does not depend on it.
- Commands in a Linux machine can use at most what the machine has; it is not a full desktop, and
  tools that need raw network access or a kernel module do not work.
- On a Mac, even a sandboxed command can read the arguments and the start environment of your other
  programs. The app keeps its own keys out of both. But a key that your shell profile exports is in
  every program you start from a terminal, so it is safer to save it in the app and remove it there.
- A program that detaches itself can outlive Stop, still inside the sandbox. The next request shows
  what changed in between.
