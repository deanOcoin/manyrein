# Contributing

Bug reports, fixes, tools and hosts are welcome. For anything bigger, open an issue first so we can
agree on the direction.

## Setup

```bash
git clone https://github.com/deanOcoin/manyrein.git
cd manyrein
MANYREIN_HOME=/tmp/manyrein-dev PORT=4190 node start.mjs
```

`MANYREIN_HOME` keeps your own data out of it. There is nothing to install or build. Reload the page
after changing something in `web/`, restart after changing something in `server/`.

For the desktop shell: `npm ci --prefix desktop`, then `npm start --prefix desktop`.

## Before a pull request

- `npm test` passes. New behaviour has a test, and tools have a `sample` and an `expect`.
- `npm run format` for the server, desktop and tests. The `html` templates in `web/` are laid out by
  hand, because Prettier squeezes them.
- No new runtime dependencies, unless there is a very good reason.
- Texts in the app are short and in plain English. Everything that can be clicked has an explanation
  in `web/words.mjs`; a test checks that.

## Adding a tool

Tools live in `server/tools`, one file per pack. The comment at the top of `index.mjs` describes the
fields. Return short, exact text, and say what to do next when something fails: a model reads it.

## Adding a host

Add an entry to `HOSTS` in `server/hosts.mjs`. A name, the base address and the name of the
environment variable are enough for most hosts that speak the OpenAI format.

## On Windows

Use Git for Windows. Commands in a model's conversation use Windows PowerShell, the app's own
checks use Git Bash. Keep `MANYREIN_HOME` outside the temporary folder, because every command may
write there and the checkpoints would not be safe.

```powershell
$env:MANYREIN_HOME = "$HOME\.manyrein-dev"
node start.mjs
```

Set up the sandbox in that copy and close it. For the tests that run real commands, point
`MANYREIN_TEST_HOME` at the same folder. Use a separate copy for this, because the tests change
the engine's settings while they run.

```powershell
$env:MANYREIN_TEST_HOME = $env:MANYREIN_HOME
npm test
```

For the app tests, set `MANYREIN_TEST_APP` to `1` as well. Each test gets a fresh profile and a
local model stand-in. Only the sandbox setup is shared. The runner goes through them one file
at a time. The page tests open an invisible copy of Chrome with a temporary profile.

Start only one such run at once. Some tests use the network, and a second engine would take other ports for
it and have the rules of the firewall changed.

Without that folder the tests leave out everything that needs the sandbox. GitHub prepares one on
each test computer and splits the files between ten of them.

For the Linux test, set up Alpine under Tools first and point `MANYREIN_TEST_LINUX` at the data folder.
The desktop test opens a window of its own, clicks and types there and closes it. Run it on an unlocked
desktop and leave the mouse still.

```powershell
$env:MANYREIN_TEST_LINUX = "$HOME\.manyrein-dev"
$env:MANYREIN_TEST_DESKTOP = "1"
npm test
```

The desktop build compiles the Windows driver with the C# compiler in .NET Framework. In a
checkout the app builds it next to its source, and again whenever the source has changed.

## Releasing the desktop app

Set the version in `package.json` and `desktop/package.json`, add it to `CHANGELOG.md`, and run:

```bash
npm run release --prefix desktop
```

That leaves a zip in `desktop/out`. Upload it to the GitHub release and put its SHA-256 in the notes
(`shasum -a 256 desktop/out/*.zip` on a Mac, `Get-FileHash desktop/out/*.zip` on Windows).
