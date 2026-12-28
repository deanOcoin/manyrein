# Manyrein

A desktop-style GUI for the open-source Codex engine that works with almost any
model: GPT, Kimi, GLM, DeepSeek, Qwen, security-tuned models, or one running on
your own computer. You bring the keys; the app adds no fees.

It is an independent fork. It is not made or endorsed by OpenAI.

## Start

```bash
node gui/start.mjs
```

You need git and Node 22.15 or newer. There is nothing to install. The first start
downloads the Codex engine (140 MB) from OpenAI's GitHub release and checks it against
the checksum in `engine.json`.

The app opens in its own window. If you close it, run the command again: it opens
the window of the copy that is already running. Keys that are already in your shell,
such as `OPENROUTER_API_KEY` or `AUDN_API_KEY`, are picked up by themselves. Add or
change keys under **Models and keys**. A new key is checked first: if the host refuses
it, the one you had stays in use.

`npm start --prefix gui` works too. But npm keeps running beside the app with your
shell's keys, where commands could read them; see [Limits](#limits).

Not sure what something does? Hover over it, or press the **?** at the top left
and click anything.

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

The choices follow published measurements, not taste. For example, handing a failed
attempt to a stronger model costs more and solves less than starting clean
([arXiv 2608.24358](https://arxiv.org/abs/2608.24358)), and debates between models do
not beat plain sampling ([arXiv 2611.17610](https://arxiv.org/abs/2611.17610)), so
there is no debate mode. How much each mode saves with your models is not measured;
the app shows you what your own requests cost.

## What it adds to Codex

- **Proof check.** When a model says the tests pass, the app looks for a test run
  after the last change, and says "backed up", "out of date", "not true" or "no proof".
- **Budget that pauses.** A cap in dollars limits how long each answer may be. When too
  little is left for a useful one, the task waits and asks you, and then goes on where it
  stopped.
- **Undo for files and conversation.** Every request gets a checkpoint, kept for 30 days.
  Undo can itself be undone. Your own edits to other files and your git history are never touched.
- **Locked tests**, enforced by the sandbox rather than by asking nicely.
- **Any host, any time.** Switch model in the middle of a conversation, also to another
  host. If a host is down, the same model continues elsewhere.
- **Cost you can see.** What the next step costs, what similar requests usually cost,
  what switching models costs, and what each piece of the conversation has cost so far.
- **Hidden secrets.** Passwords and keys become placeholders before text leaves the
  computer. Commands still get the real values.
- **Loop breaker.** A model that repeats the same failing call is told so, then stopped.
- **Silent swap alert.** Warns when a host puts another model behind the same name.
- **Second opinion** from any other model, without letting it change anything.
- **Tools that are proven, not promised.** The button beside the model lists what it can
  do here: run commands, edit files, keep a plan, look at pictures, go online, use extra
  tools. *Check now* lets the model use each one once in a practice folder and looks at
  what really happened. Your own tasks count too, with the failed calls that models
  rarely mention.
- **Track record.** How often did you keep a model's results, and what did they cost?
- **Extra tools** over the open MCP standard, on any host. Each use asks first.

## Security work

An engagement records who authorized the test, the targets and the dates. Ideas come
from tools that do this for a living; no code or prompts were copied from them.

| Feature | Seen in |
|---|---|
| Scope lock: the sandbox blocks every other address, also for tools that ignore proxy settings. **Test the lock** proves it first | OrcaPod, XBOW |
| Every command is checked before it runs: "check for me", "ask me" or "hands-off" | XBOW, Burp AT, Strix |
| Proof by replay: the app runs the attack three times and the normal request once, and compares the output itself | XBOW, Anthropic's harness |
| Evidence receipts: a finding is refused unless its quote was really printed | PentestGPT |
| A second model must reproduce each finding, starting from the assumption that it is wrong | Anthropic's harness, RAPTOR |
| Test plan you approve | PentestGPT, Simbian |
| Coverage worked out from what ran, including what nobody looked at | Strix, Codex Security |
| Retest after a fix. A server that is down never counts as fixed | XBOW |
| Hash-chained evidence log | OrcaPod |
| CVSS 4.0, CWE and OWASP looked up, never taken from the model | Strix, Codex Security |
| Reports in Markdown and SARIF, including what was not confirmed | Shannon, OrcaPod |

These limits prevent mistakes and leave a record. They do not stop someone who edits
the source, and they do not make a test legal: that is what the authorization is for.
Load tests, hiding traffic and similar tools are refused in every setting.

## What protects you

- **Files.** Commands run in the operating system's sandbox. By default they can
  change only the project folder and have no internet. The folder's `.git` is
  read-only, so a commit asks first. Folders with keys and passwords, such as `~/.ssh`
  and `~/.config`, are blocked at every access level except "Everything", which has no
  sandbox and asks you before every command.
- **The app itself.** The local server accepts only its own page: fixed address, no
  cookies, a new key at every start. Its own git and copy commands run in the sandbox
  too, each limited to its own project, and never open a repository that a model could
  have prepared.
- **Privacy.** No telemetry. Keys are in one file that only you can read, and go only
  to their own host. "Private routing" uses only hosts that promise to keep nothing.

## How it is built

```
browser UI  <-->  local server  <-->  codex-app-server (Rust, unmodified)
(web/)            (server/)               |
                      ^                   | Responses API
                      |                   v
                      +------------  gateway  ---->  model hosts
```

Codex speaks only OpenAI's Responses API; most hosts speak only Chat Completions.
The gateway translates, and because all model traffic passes through it, it is also
where keys, budgets, secret masking, loop detection and receipts live.

| File | Job |
|---|---|
| `server/app.mjs` | Puts the parts together; every action the browser may ask for |
| `server/web.mjs` | Local web server and its defences |
| `server/engine.mjs`, `engine-home.mjs`, `engine-binary.mjs` | Run, configure and find the engine |
| `server/gateway.mjs`, `translate.mjs` | Route, translate and meter model requests |
| `server/tuning.mjs` | What each model family needs to work well, with sources |
| `server/guards.mjs` | Secrets, planted instructions, loops, context view |
| `server/hosts.mjs` | Hosts, keys, live catalogs, prices, fallbacks |
| `server/toolcheck.mjs`, `web/toolbox.mjs` | Which tools a model gets, and which really work with it |
| `server/policy.mjs` | What a task may read, write and reach |
| `server/tasks.mjs`, `modes.mjs`, `snapshots.mjs` | Tasks, their conversations, the ways of working, checkpoints |
| `server/claims.mjs` | Proof check: compares what a model says with what really ran |
| `server/security.mjs`, `checks.mjs`, `cvss.mjs`, `cwe.mjs` | Engagements, findings, evidence, reports; the check of each command |
| `web/words.mjs` | Every hover explanation, in one place |

There are no npm dependencies. `web/vendor` holds Preact and htm (17 KB),
`server/vendor/cvss4` FIRST's CVSS 4.0 calculator with one rounding fix, and
`server/vendor/cwe` the names from MITRE's CWE list.

Your data is in `~/.manyrein`, with checkpoints and race copies in folders of the same
name beside it (set `MANYREIN_HOME` to move them). An existing Codex install and its `~/.codex` folder are
never touched.

## Test

```bash
npm test --prefix gui
```

The tests drive the real engine against scripted model hosts. They cost nothing.

## Keep up with Codex

Nothing outside `gui/` and `.github/README.md` differs from upstream, so merges are
clean. To move to a new version, merge its tag, then update the version, addresses
and checksums in `engine.json`. GitHub shows the checksum beside each release file.

To run your own changes to the Rust code instead, build the engine and say where it is:

```bash
(cd codex-rs && cargo build --release -p codex-app-server)
CODEX_ENGINE=$PWD/codex-rs/target/release/codex-app-server node gui/start.mjs
```

## Limits

- Built and tested on macOS. Linux should work; Windows is untested.
- On a ChatGPT plan, traffic goes straight from the engine to OpenAI. Secret
  masking, the budget cap, the context view and "Take turns" do not apply there, and
  a tool counts as working once the model has used it.
- The tool check shows that a tool works with a model, not that the model uses it well.
  In "Take turns", tool calls are not counted per model.
- A host is in or out of an engagement as a whole. Lines with a path or port are
  refused; describe such limits under "Extra rules", which models are told but the
  network does not enforce.
- Checkpoints leave out what `.gitignore` lists and installed packages. Changes there are
  not shown and not undone.
- The command check is done by a model, so it can be wrong. The scope lock does not
  depend on it.
- On a Mac, even a sandboxed command can read the arguments and the start environment
  of your other programs. The app keeps its own keys out of both. But a key that your
  shell profile exports is in every program you start from a terminal, so it is safer
  to save it in the app and remove it there. The same goes for a token that you give an
  extra tool in its command or environment; one in a file under `~/.config` is safe.
- A program that detaches itself can outlive Stop, still inside the sandbox. The next
  request shows what changed in between.
- Hiding secrets prevents accidents. A dishonest model could still encode a value that
  it uses in a command.
- `nmap` gives false results inside the sandbox. Models get a scoped port check
  instead.
- Prices marked "from" are a host's cheapest route. Receipts show the real charge
  when the host reports one, and say "Estimate" when it does not.

## Before you publish a copy

- `SECURITY.md` at the top of the repository still sends reports to OpenAI. Replace it.
- Keep `LICENSE` and `NOTICE`. Do not use OpenAI's, Codex's or ChatGPT's names or logos
  as your own.

## Licence

Apache 2.0, like Codex. See `/LICENSE` and `/NOTICE`. Vendored files keep their own
licences beside them.
