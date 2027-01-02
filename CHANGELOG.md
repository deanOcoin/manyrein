# Changelog

## 1.4.1 for Windows (2027-01-01)

- Bring the [100 workflow examples](docs/workflow-library.md) over from the Mac. That makes 112
  presets on Windows. Search by goal, example or step and edit the request before you run it.
- Build a workflow one step at a time, choose a different model for each step and follow it as
  it runs. Switch between Simple and Graph without losing the request, selection or search.
- Click a planet to pick a reasoning level. Drag it on Simple to look around. In Graph, press
  **R** on a model step to change the level for just that step.
- Add Anthropic and Google Gemini. That brings the number of built-in hosts to 23. Custom
  providers can use Chat Completions, Responses or Messages.
- Keep the end of an answer when it arrives in the last update. Continue long replies across
  requests and keep queued messages when you stop a summary. Save Undo and Redo in order.
- Archive, restore or delete a task. Check costs by period and model and look through activity
  even when several things happened in the same millisecond.
- Find references and rename symbols across project files on Windows. Show why a tool is
  unavailable and recognize the shifted keys on a keyboard.

## 1.4.0 for Windows (2026-12-30)

- **Plan against threats** asks the same questions as on the Mac. Describe what you want to build
  under **Tools > Security know-how**. It works offline, even before you have a project folder.

## 1.3.0 for Windows (2026-12-30)

- Keep your own findings together by project. Give the app a CWE number or a CVSS 4.0 vector
  and it looks up the name or works out the score.
- Save a Markdown report with everything in it, or a SARIF file with just the open findings.
- The app now recognizes a test run inside PowerShell when it checks what a model said.

## 1.2.0 for Windows (2026-12-29)

- Models can use other programs on Windows. The floating Stop button and Ctrl+Shift+F12 stop them.
- You can save a list of actions as a shortcut on the Tools page.
- Alpine Linux runs inside the app, even without WSL or Docker. Each task gets its own machine.
- Eight more tools, among them a bill of materials, a certificate reader and a severity calculator.

## 1.1.2 for Windows (2026-12-29)

- A private file stays private when Windows gives its folder a second name.

- Unpack the folder and open Manyrein.exe. The first start gets the Windows version of the Codex engine.
- The app checks that the Windows sandbox is ready before the first task. If it needs setting up,
  there is a button for it on the start page.
- Checkpoints and Undo keep Windows line endings. A junction in a project never takes Undo into
  another folder.
- Ctrl+G switches between Simple and Graph. Closing the window while a task runs asks you first.
- The Windows app has twelve presets and six packs of tools. Security engagements, the specialist
  packs, control of other programs and the built-in Linux machines are left out.

## 1.1.0 (2026-12-29)

- One switch, **Simple | Graph**, for a new task: the card you picked and its graph are two views of the
  same thing, with the same request and a Run button in both. The separate Flows page is gone.
- Every preset has a graph now, and it shows what really runs, with the models you chose.
- A graph you have changed shows up in the simple view as the closest preset, with your changes listed.
  Undoing everything turns it back into the preset.
- Tasks switch between Chat and Graph, and earlier requests keep the graph they ran with.
- Graphs run from top to bottom, and lines go around steps instead of behind them. New steps make room by
  themselves.
- Explanations go away as soon as the mouse leaves, let clicks through, and open beside menus instead of
  on top of them.
- While a step runs, the page no longer redraws 60 times a second. That took more than 10% of a processor
  core for as long as a run lasted.
- "Decide" steps can work in a copy of the folder and pass on everything they found.
- "Fix and retest" repairs all findings first and then attacks all of them, because a later fix can break
  an earlier one.
- Fixed: long lists of steps were cut off in the side panel. A fresh start in a graph removed locked
  tests. Options of a new task were lost after a visit to another page.

## 1.0.0 (2026-12-29)

First public release.

- Works with about 1,500 models from 21 hosts, with live prices, fallbacks and a budget that pauses.
- Eleven modes, and a node editor with fifteen flows to start from. Flows can be shared as files.
- 116 tools in 16 packs: software engineering, web, browser, computer use, Linux machines and
  authorized security testing.
- Security engagements with an enforced scope, replayed proofs, coverage, and reports in Markdown and
  SARIF.
- Undo for files and conversation, checks of what models claim, an activity log, secret masking.
- Mac app for Apple chips, and a browser version.
