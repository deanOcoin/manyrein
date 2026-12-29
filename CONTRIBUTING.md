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

## Releasing the Mac app

This needs a Developer ID Application certificate in the keychain and, once, the credentials for
Apple's notary service, saved under the name `manyrein`:

```bash
xcrun notarytool store-credentials manyrein
```

Then set the version in `package.json` and `desktop/package.json`, add it to `CHANGELOG.md`, and run:

```bash
npm run release --prefix desktop
```

It signs the app, has Apple check it, attaches the ticket and leaves the zip in `desktop/out`.
