# Manyrein

A desktop-style GUI for the open-source Codex engine that works with almost any
model: GPT, Kimi, GLM, DeepSeek, Qwen, security-tuned models, or one running on
your own computer. You bring the keys; the app adds no fees.

It is an independent fork. It is not made or endorsed by OpenAI.

## Start

```bash
npm start --prefix gui
```

You need Node 22 or newer. There is nothing to install. The first start downloads
the Codex engine (140 MB) from OpenAI's GitHub release and checks it against the
checksum in `engine.json`.

The app opens in its own window. If you close it, open the address the command
printed. Keys that are already in your shell, such as `OPENROUTER_API_KEY` or
`AUDN_API_KEY`, are picked up by themselves. Add others under **Models and hosts**.

Not sure what something does? Hover over it, or press the **?** at the top left
and click anything.

## Ways of working

| Mode | What happens | Good for |
|---|---|---|
| Solo | One model does the work | Everyday requests |
| Plan, build, check | A planner, a builder, and a checker that has not seen the work | Changes across several files |
| Until it passes | The app runs your check command after every attempt; a stronger model takes over after two failures | Anything with a test |
| Race | Models work in private copies; the app checks each, a judge compares them blind, you pick | Hard or open-ended work |
| Council | Several models answer alone; one combines them and lists the disagreements | Decisions and reviews |
| Security sweep | Map, hunt in parallel, then a different model must reproduce every finding | Authorized testing |
| Fix and retest | Patch a finding, then repeat the attack | Closing findings |

## What protects you

- **Files.** Commands run in the operating system's sandbox. By default they can
  change only the project folder and have no internet. Folders with keys and
  passwords are blocked at every access level except "Everything", which has no
  sandbox and asks you before every command.
- **Secrets.** Passwords and keys are replaced with placeholders before text goes
  to a model host. Commands still get the real values.
- **Money.** A budget cap limits how long each answer may be, so one long answer
  cannot run past it.
- **Claims.** When a model says the tests pass, the app checks whether a test
  really ran after the last change.
- **Undo.** Every request gets a checkpoint in a separate store. Your git history
  is never touched.
- **Security work.** An engagement names who authorized the test, the targets and
  the dates. The sandbox blocks every other address, also for tools that ignore
  proxy settings. **Test the lock** proves it before you start.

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
| `server/hosts.mjs` | Hosts, live catalogs, prices, fallbacks |
| `server/policy.mjs` | What a task may read, write and reach |
| `server/tasks.mjs`, `modes.mjs` | Tasks, their conversations, and the ways of working |
| `server/security.mjs`, `cvss.mjs` | Engagements, findings, evidence, reports |
| `web/words.mjs` | Every hover explanation, in one place |

There are no npm dependencies. `web/vendor` holds Preact and htm (17 KB), and
`server/vendor/cvss4` holds FIRST's official CVSS 4.0 calculator.

Your data is in `~/.manyrein` (set `MANYREIN_HOME` to move it). An existing Codex
install and its `~/.codex` folder are never touched.

## Test

```bash
npm test --prefix gui
```

The tests drive the real engine against scripted model hosts. They cost nothing.

## Keep up with Codex

Nothing outside `gui/` and `.github/README.md` differs from upstream, so merges are
clean. To move to a new version, merge its tag, then update the version, addresses
and checksums in `engine.json`. GitHub shows the checksum beside each release file.

To run your own changes to the Rust code instead, build the engine and the app uses
it from then on:

```bash
cd codex-rs && cargo build --release -p codex-app-server
```

## Limits

- Built and tested on macOS. Linux should work; Windows is untested.
- On a ChatGPT plan, traffic goes straight from the engine to OpenAI. Secret
  masking, the budget cap and the context view do not apply there.
- Ports cannot be part of an engagement's scope: a host is in or out.
- `nmap` gives false results inside the sandbox. Models get a scoped port check
  instead.
- Prices marked "from" are a host's cheapest route. Receipts show the real charge
  when the host reports one, and say "Estimate" when it does not.

## Licence

Apache 2.0, like Codex. See `/LICENSE` and `/NOTICE`. Vendored files keep their own
licences beside them.
