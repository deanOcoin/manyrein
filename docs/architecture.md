# How it is built

```mermaid
flowchart LR
    UI["Desktop app or browser<br/>desktop/, web/"] <--> Server["Local server<br/>server/"]
    Server <--> Engine["codex-app-server<br/>(Rust, unmodified)"]
    Engine -- Responses API --> Gateway["Gateway<br/>server/gateway.mjs"]
    Gateway --> Hosts["Model hosts"]
    Server --- Gateway
    Server --> Tools["Tools, browser,<br/>Linux machines"]
```

The engine is OpenAI's open-source `codex-app-server`. It runs the agent loop, applies patches and
sandboxes commands. Manyrein downloads the released binary, checks it against the checksum in
[`engine.json`](../engine.json) and talks to it over JSON-RPC.

The gateway speaks the Responses protocol to the engine. It translates API requests for each host
and manages keys, spending limits, secret masking, loop detection and cost accounting. Native
ChatGPT plan requests go directly from the engine to OpenAI.

Each API answer can span multiple provider requests. The gateway forwards text, withholds proposed
calls until a successful finish, and retains one message across length cutoffs. Each part releases its
concurrency slot and budget reservation before starting the next part. Compaction requests reuse
one summary collector. Provider handling follows the [Messages streaming format](https://platform.claude.com/docs/en/build-with-claude/streaming),
[Messages request format](https://platform.claude.com/docs/en/api/messages/create) and
[Gemini compatibility endpoint](https://ai.google.dev/gemini-api/docs/openai).

The reasoning selector and gateway share the level mapping in `web/levels.mjs`. The client saves
the requested level so a model change can use the new model’s capabilities. For Messages,
Manyrein reads the [model catalog](https://platform.claude.com/docs/en/api/models/list) and uses
[output_config.effort](https://platform.claude.com/docs/en/build-with-claude/effort) when available.
The interface displays local WebP posters while the 3D renderer starts. `web/space.mjs` shares
one WebGL 2 context across the inline previews. Each scene uses the model ID and
level to generate the same terrain, orbits and star fields on each visit. A Canvas 2D renderer
projects the scene when WebGL is unavailable. Camera state stays in the view. Previewing levels
never sends a model request.

| File | Job |
|---|---|
| `desktop/main.mjs`, `browse.mjs`, `build.mjs` | The desktop app: window, menus, the models' browser, packaging. The server runs in its own process |
| `server/windows.mjs`, `windows-curl.mjs`, `git.mjs` | Set up the Windows sandbox and its network rules, give it a curl that can open https, find Git for Windows and its shell |
| `server/drivers/windows.cs`, `windows.mjs` | Read controls through UI Automation and act on an approved window. Start the app's own tests and checks, so that they can be ended |
| `server/linux-qemu.mjs`, `linux-machine.mjs`, `linux-image.mjs`, `linux-files.mjs` | The built-in Linux engine for Windows: QEMU, one machine, the official images, and the copy of the project |
| `server/app.mjs` | Wires everything together, and defines every action the page may call |
| `server/web.mjs` | Local web server and its defences |
| `server/engine.mjs`, `engine-home.mjs`, `engine-binary.mjs` | Run, configure and find the engine |
| `server/gateway.mjs`, `translate.mjs`, `messages.mjs`, `continuation.mjs`, `recall.mjs` | Route, translate and meter model requests, shorten old results |
| `server/tuning.mjs` | What each model family needs to work well, with sources |
| `server/guards.mjs` | Secrets, planted instructions, loops, the context view |
| `server/hosts.mjs`, `toolcheck.mjs` | Hosts, keys, live catalogs, prices, fallbacks, and which basic tools really work with a model |
| `server/policy.mjs`, `reach.mjs` | What commands and the app's own tools may read, write and reach |
| `server/tasks.mjs`, `modes.mjs`, `snapshots.mjs` | Tasks and their conversations, the ways of working, checkpoints |
| `server/flows.mjs`, `flow-library.mjs`, `recipes/` | Run a graph, and the bigger presets |
| `web/flow-presets.mjs`, `flow-rules.mjs`, `flow-layout.mjs`, `flow-run.mjs` | The graphs of the modes, what makes a valid graph, where steps and lines go, what a run has done. Shared by the server and the page |
| `web/work.mjs`, `flow-builder.mjs`, `flow-compose.mjs`, `flow-editor.mjs`, `flow-inspector.mjs`, `flow-stage.mjs` | The state behind both views, the graph view, its side panel, the drawing |
| `server/tools/` | The tools, roughly one file per pack |
| `server/browser.mjs`, `gate.mjs`, `computer.mjs`, `linux.mjs`, `lsp.mjs` | The models' browser and its network gate, computer use, Linux machines, language servers |
| `server/security.mjs`, `checks.mjs`, `cvss.mjs`, `cwe.mjs`, `practice.mjs` | Engagements, findings, evidence and reports, the command check, the practice target |
| `server/local-reports.mjs`, `web/local-reports.mjs` | Findings you write down yourself, without an engagement |
| `server/activity.mjs`, `chain.mjs`, `training.mjs`, `claims.mjs` | Activity log, tamper-evident logs, training examples, proof check |
| `web/words.mjs` | Every hover explanation, in one place |

The server and the page have no npm dependencies and no build step. `web/vendor` holds Preact and
htm. Only the desktop app needs Electron.

Your data is in `%USERPROFILE%\.manyrein`, with checkpoints, race copies and a curl for the sandbox in
folders of the same name next to it. Set `MANYREIN_HOME` to move them to a folder outside the Windows temporary folder.
An existing Codex install and its `.codex` folder are never touched.

## What protects you

- **Files.** Commands run in the Windows sandbox. By default they can change only the project and
  temporary folders and have no internet. The folder's `.git` is read-only, so a commit asks first.
  Folders with keys and passwords, such as `~/.ssh`, are blocked. Two access levels switch the
  sandbox off: "Everything, ask me" asks before every step, "Bypass permissions" does not.
- **The app itself.** The local server accepts only its own page: a fixed address, no cookies, and a
  new key at every start. Its own git and copy commands run in the sandbox too.
- **The network.** The firewall lets commands reach one thing: the engine's proxy on this computer. The
  proxy knows which command is calling and lets it through to the internet, to the scope of an
  engagement, or nowhere. Before the first task of an engagement, the app tests that this holds.
- **The web.** Tools that open pages never reach this computer or your network, wherever a name or a
  redirect leads. Text in pages that reads like instructions is marked as such for the model.
- **Privacy.** No telemetry. Keys are in one file that only you can read, and each goes only to its
  own host. "Private routing" uses only hosts that promise to keep nothing.

## Updating the engine

Change the version, addresses and checksums in `engine.json`, and replace
`server/vendor/codex/models.json` with the one from the same Codex release. GitHub shows the checksum
next to each release file.

To run your own build of the engine, give its full path in PowerShell.

```powershell
$env:CODEX_ENGINE = "C:\path\to\codex-app-server.exe"
node start.mjs
```
