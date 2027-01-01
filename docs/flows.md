# Ways of working and graphs

The Mac library has 117 presets. Browse the [100 new workflow examples](workflow-library.md)
for coding, research and defensive security. The 17 original presets are listed below.

On Simple, search for a goal or step and select a card. **Go to request** takes you to the
composer. **Use example** fills an empty request and leaves it ready for editing. In Graph,
press **/** in the workflow menu to search. Press Enter to select a match. The inspector shows
the example and the steps in that workflow. Every model call can add to the cost of a run.

![The start page](images/start.png)

| | Preset | What happens |
|---|---|---|
| Just do it | Solo | One model does the work |
| Spend less | Lead and helper | A strong model decides and reviews, a cheaper one does the legwork |
| | Until it passes | Runs your check after every attempt. After two failures a stronger model starts over from a clean copy |
| Find out | Research | Looks up each part of a question on its own, writes an answer with sources, and checks its claims |
| Be sure | Plan, build, check | A checker that has not seen the work tries to prove it wrong, in its own copy of the folder |
| | Tests first | One model writes failing tests and you approve them. The sandbox locks them while another model makes them pass |
| | Race | Models work in private copies. Each result is checked, a judge compares them blind and in both orders, and you pick |
| Get more ideas | Council | Several models answer alone. One combines them and lists the disagreements |
| | Take turns | Two API models alternate after tool steps. A pair using a ChatGPT plan works in complete turns. |
| Build | Careful change | Three readers explore side by side, one plans, you approve, then it is built and reviewed twice |
| | Bug hunt | First a test that shows the bug, then the fix, then someone who tries to break it |
| | Review panel | Three reviewers with different eyes read your uncommitted changes |
| Security | Security sweep | A scout proposes a plan, you approve it, hunters test it side by side, and every finding must be reproduced |
| | Fix and retest | Repairs every confirmed finding, then attacks each one again |
| | Code audit | The app's scanners run first, then models prove or drop each lead |
| | Web app test | Maps a site, shows you a plan, tests each area and reproduces every finding |
| | Puzzle team | Three solvers with different ideas work on a CTF task or a crash |

These follow published measurements where there are any. Handing a failed attempt to a stronger
model, transcript and all, recovers less than half of the quality gap and costs more
([The Handoff Tax](https://arxiv.org/abs/2608.24358)), so "Until it passes" starts clean. Debates
between models did not beat plain sampling with the same budget
([PACE](https://arxiv.org/abs/2611.17610)), so there is no debate mode.

## Build a workflow

1. Open **Models and keys**. Search for a provider and add its key, or choose **Add provider** for
   a compatible base URL. Choose Chat Completions, OpenAI Responses or Anthropic Messages. The app
   adds the operation path. Use a local server or an HTTPS address you trust.
2. If the provider has no catalog, enter the exact model IDs, one per line. Keep any vendor prefix.
   Use **Edit** to change the list later. An empty list enables discovery again.
3. Select **New workflow** from the task page or the graph. Start with Plan, Build and Review,
   or rename, reorder, remove and add steps. The names of both the model and the provider appear
   in the picker. The examples below use simulated providers.
4. Choose **Read only** or **Can edit** for each step. These choices respect task permissions.
   Text-only steps can reason about supplied context. Choose a tool-capable step for project changes.
5. Choose **Create workflow**. Your new graph is saved under **Yours**. You can use **Set all models**
   to update the primary model on every model step, or Shift-drag a selection to change only those steps.
   Check the separate assignments for helpers, partners and races. The graph flags missing models,
   incompatible privacy settings and prices missing for a spending cap.

![Building a documentation review with two model providers](images/workflow-builder.png)

A model ID belongs to a provider. Two providers with identically named models can have different
prices, context windows or tools. Check each provider before sending it a shared conversation.
Native ChatGPT plan requests go directly through the engine, outside gateway metering and masking.

## Choose a reasoning level

On Simple, click the level in the lower right of the banner or the reasoning control next to the
model. Point to a level or use the arrow keys to preview
**Quick**, **Balanced**, **Deep** or **Maximum**. Press Enter to choose it or Escape to leave the
selection alone. A label such as **Uses extra high** shows the closest supported setting for the
displayed model. The same preference can map to a different level on another provider. If a model
offers no levels, the provider controls reasoning.

![Previewing Maximum with an OpenAI model](images/reasoning.png)

Hover over any level to move the camera. Move away to return to the original view.
On Simple, drag the planet or galaxy to look around in the banner. With the keyboard, focus the
artwork, press the arrow keys to orbit, and press **0** to reset. Reduce Motion in macOS pauses
automatic hover movement. Manual controls still work.

In Graph, click a model step’s planet or focus the step and press **R** to choose its reasoning level.
Drag from the same spot to move the step.
Select **As the task is set** to inherit the default again. If every model step has its own
setting, **By step** lets you change one directly. Press Escape once to return to the step list,
and again to close it. Race participants inherit the task preference.

![Opening a step’s reasoning controls in Graph](images/step-reasoning.png)

![A Claude model with Deep selected in the light theme](images/reasoning-light.png)

## The two views

**Simple | Graph** at the top switches between two views of the same thing. Your request, the models
and the **Run** button stay where they are.

- **Simple to graph:** you see the preset you picked, step by step, with the models you chose for it.
  Click a step to read exactly what it is told. The graph is what runs; a test in this repository
  compares the steps of every preset with its graph.
- **Graph to simple:** a graph you have changed shows up as the preset it comes closest to, with your
  changes listed below it. From there you can change the model of any step, or go back to the plain
  preset.

Moving steps or updating a single preset role preserves the preset. Changing a shared role for just
one step or changing the graph structure creates a version of your own. It is saved by itself under **Yours**, and the preset stays as it was. Undo
everything, and it is the preset again.

![A preset as a graph](images/flow-light.png)

You can scroll over the entire workflow menu, including its headings and margins. Type part of a
name from the beginning to jump to an option. When the graph is large, use **Show all** for an
overview, then select a step to bring it back to a readable size.

## While it runs

Tasks have the same switch, between **Chat** and **Graph**. Each step lights up with its time and cost,
a dot runs along the line that led to it, and a step that waits for you turns yellow. Click a step to
read its conversation. Earlier requests in a task keep the graph they ran with.

Click a planet on the live graph to inspect the step, or focus its card and press **R**. Click
the planet in the inspector or beside a chat answer to see the model’s provider, advertised
limits and supported reasoning levels. **Copy** copies the provider’s model ID.

**Following** keeps the active step visible. Pan to pause, or select a step to examine its output.
Choose **Follow live** to resume. The details panel lists attempts and shows elapsed time, recorded
cost and recent output. You can still steer, queue a message, approve requests or stop the task.
Afterward, **Read the answer** opens chat and **Edit workflow** returns to the editor. When multiple
requests have graphs, use the request history menu to review one.

![A workflow running with two providers](images/workflow-run.png)

![Finished steps and the final review from a simulated run](images/workflow-result.png)

## When a model reaches its output limit

Manyrein keeps the answer open and asks for the next part. It sends a smaller copy of the context with
the beginning and end of long answers, shortens old results and preserves user and developer instructions.
The saved transcript keeps the original work. A tool call from a cut-off reply is discarded so the model
can issue a complete call. Each new API request can cost money. A ChatGPT plan uses the engine's own
compaction and can resume when the engine reports a length error.

This recovers explicit length limits. A provider may end normally without indicating truncation or
refuse a request. Stop, approvals, budget checks and error handling still apply. Three consecutive
cutoffs with no new text end the attempt to prevent an unbounded charge. A provider can also fail
if its context cannot hold the required instructions.

## Archive or delete a task

Use the trash icon in the task header or sidebar. **Archive instead** keeps the task under **Archived**.
Select an archived task to restore it. To delete a running task, stop it and wait for it to finish.

**Delete task** permanently removes the conversation, drafts, queue, saved task training examples
and unchosen race copies. The app also requests deletion of known engine threads. Project files,
workflow definitions, shared checkpoints, activity, spending records and findings are retained.
Deletion is local and does not change a provider's retention policy.

## Drawing

**Draw your own** starts with your request and one step.

| Step | What it does |
|---|---|
| Model step | One model does one piece of work, in the main conversation or a fresh one |
| For each | The same for every item of a list, side by side |
| Race | Several models try the same thing in copies of the folder |
| Check | Runs a command. Passed and failed can go different ways |
| Decide | A model looks into one question, and its answer picks the way |
| Ask me | Waits for your decision and passes on what you write |
| Tool | Uses one of the app's tools directly, without a model |
| Reproduce findings | A fresh model tries to disprove every open finding |

**Connecting them.** Click the dot below a step to add the next one, or pull a line from it to another
step. A line that leads back is a loop, and every loop has a limit. As long as you have not moved a
step by hand, the others make room by themselves.

**Passing text on.** `{{request}}`, `{{changes}}`, `{{check}}` or the name of any step inserts that
text into an instruction. Rename a step and the references follow.

**Mistakes show up while you draw**: a loop without an end, two steps that would change the same
files at the same time, a model you have no key for.

## Sharing a setup

**Save** and **Import** sit at the top of the start page. A `.manyrein` file is a small JSON file with
the preset or your whole graph, the models and the limits. It holds no keys, folders or engagements.

An import shows everything the file brings before anything is saved, including every command it would
run and every instruction. It never raises the access level.
