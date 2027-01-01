# Changelog

## 1.4.1 (2027-01-01)

- Keep the last part of streamed answers when it arrives in a provider's final update.
  Show a failed request even if part of the answer arrived. Estimate missing usage and
  check the costs a provider sends.
- Keep queued messages when a manual summary is stopped or the task is archived.
  Wait for archived tasks to stop before restoring the folder. Recover from failed saves
  without phantom tasks, lost transcript entries or a task that stays busy.
- Keep the workflow search, request and text selection between Simple and Graph.
  Find anything handles the same words, punctuation and accents as the workflow library.
- Save edits, Undo, Redo and deletions in order. Count encoded bytes when saving large
  multilingual graphs. Keep separate connections distinct and check missing branches on import.
  Closing one import can no longer dismiss the next preview.
- Run the Mac tests on GitHub with the verified Codex engine, Chrome and clangd.
  The [README](README.md) compares the separate Mac and Windows releases.

## 1.4.0 (2027-01-01)

- Choose from 117 Mac presets. The [100 new examples](docs/workflow-library.md) cover
  34 coding tasks, 33 research questions and 33 defensive security reviews and exercises.
- Filter by category and search by goal, step or example in Simple and Graph. New cards show
  step counts, read-only work, approval stops and required checks. Use an example to fill an
  empty request, then edit it before starting.
- Review branches that rejoin before a decision without false warnings about concurrent edits.
  Saving a personal graph sends only the updated personal library back to the window.
- Keep the interactive 3D scene inside Simple. Drag or use the arrow keys to orbit and press
  **0** to reset. The separate viewer has been removed.

## 1.3.2

- Explore 12 new 3D scenes across Quick, Balanced, Deep and Maximum. Terrain, rings, moons and
  galaxy structure vary by model. Hover to move the camera and move away to reset the view.
- Drag the artwork on Simple or open **Explore 3D** for orbit, zoom and keyboard controls.
  Try every level in the viewer while keeping your task’s reasoning setting.
- Respect Reduce Motion, pause hidden previews and keep manual camera controls available when
  WebGL is unavailable.

## 1.3.1

- Clear the upper-right corner of the graph. Click a step’s planet or press R on a focused
  model card to choose its reasoning level or inspect its live output.
- Open reasoning from the start artwork and edit saved levels directly from By step.
- Check model details and copy the provider’s model ID from the inspector, chat or run monitor.
- Use provider icons to open a filtered catalog or connection setup. Preview model art and
  themes with the pointer or keyboard. Motion respects the system accessibility preference.

## 1.3.0 (2027-01-01)

- Scroll anywhere in the Mac workflow menu, including its headings and the empty space around
  the options. Type to jump to an option, use arrow keys to move, and press Escape to go back.
- Preview reasoning levels as planets and galaxies. Each model family has its own artwork.
  See which level the model supports and which steps have their own settings.
- Build and inspect workflows in the new light and dark themes. Follow a running step, pan to
  inspect another one and resume following. Fit large graphs and reset zoom during a transition.
- Keep unsent text and images when a send fails, including after switching views. Import a
  workflow by dropping it over the composer without losing the request.
- Find models more easily, preview themes in Settings, explore costs by period and use the
  keyboard to inspect spending. Activity now keeps events that share a timestamp across pages.
- Respect reasoning capabilities on signed-in models and compatible Messages providers. Retry
  without the optional effort field when a provider explicitly rejects it.

## 1.2.0 (2026-12-31)

- Create a workflow from ordered steps and use the graph to branch, connect or insert steps.
  Assign providers and models individually or in bulk. Search the workflow library and larger graphs.
- Follow active steps, inspect earlier attempts, see time and cost, and switch to chat for the full output.
- Manage custom endpoints and model IDs in Models and keys. The gateway supports Chat Completions,
  Responses and Anthropic Messages. Google Gemini and Anthropic are available as built-in providers.
- Continue answers across output limits, including summaries. Discard interrupted tool calls and
  account for each request. Explicit stops, refusals and spending caps still apply.
- Archive and restore tasks or permanently delete their conversations and task-specific data.
- Update light and dark themes, improve keyboard focus and scrolling, and filter spending by date or model.
- Recover from an engine initialization timeout with one fresh startup attempt.

## 1.1.1 (2026-12-30)

Found by letting a model use the tools one by one.

- **Computer use, important:** for clicks at a place on the screen, the app took everything for the Dock,
  which has an invisible window over the whole screen on macOS 26. The question before the click named the
  wrong program, and the block on password managers did not work there.
- Computer use finds programs that were opened a moment ago. Models can press keys such as `*` and `+`, and
  scroll at something that is out of view.
- Renaming in C reaches headers and files that are not open. After a rename in any language, the app lists
  files where the old name is still used.
- A picture gets the file ending of what it really is. Some were JPEGs with the name `.png`.
- `find_tools` says when a tool is not available and why, so models do not look for it again and again.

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
