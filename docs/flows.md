# Ways of working and graphs

The Windows app comes with 12 presets. The start page groups them by what you care about. Rest the
mouse on one to read what it does, what it costs and which steps it has.

![The start page on Windows](images/windows/start.jpg)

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
| | Take turns | Two models share one conversation and alternate every step |
| Build | Careful change | Three readers explore side by side, one plans, you approve, then it is built and reviewed twice |
| | Bug hunt | First a test that shows the bug, then the fix, then someone who tries to break it |
| | Review panel | Three reviewers with different eyes read your uncommitted changes |

These follow published measurements where there are any. Handing a failed attempt to a stronger
model, transcript and all, recovers less than half of the quality gap and costs more
([The Handoff Tax](https://arxiv.org/abs/2608.24358)), so "Until it passes" starts clean. Debates
between models did not beat plain sampling with the same budget
([PACE](https://arxiv.org/abs/2611.17610)), so there is no debate mode.

## The two views

**Simple | Graph** at the top switches between two views of the same thing. In the desktop app
**Ctrl+G** does the same. Your request, the models and the **Run** button stay where they are.

- Switch to **Graph** to see the preset you picked, step by step, with the models you chose for it.
  Click a step to read exactly what it is told.
- Switch back to **Simple** after changing the graph and you see the preset it comes closest to,
  with your changes listed below it. From there you can change the model of any step, or go back
  to the plain preset.

Moving steps around or choosing models for a preset keeps it a preset. Any other change makes it a
version of your own. It is saved by itself under **Yours**, and the preset stays as it was. Undo
everything, and it is the preset again.

![A preset as a graph](images/windows/flow-light.jpg)

## While it runs

Tasks have the same switch, between **Chat** and **Graph**. Each step lights up with its time and cost,
a dot runs along the line that led to it, and a step that waits for you turns yellow. Click a step to
read its conversation. Earlier requests in a task keep the graph they ran with.

![The finished graph of a Markdown export check on Windows](images/windows/run-dark.jpg)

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
| Finish | Ends a branch with a line for you |
| Note | A note to yourself, left alone when the graph runs |

**Connecting them.** Click the dot below a step to add the next one, or pull a line from it to another
step. A line that leads back is a loop, and every loop has a limit. As long as you have not moved a
step by hand, the others make room by themselves.

**Passing text on.** `{{request}}`, `{{changes}}`, `{{check}}` or the name of any step inserts that
text into an instruction. Rename a step and the references follow.

**Mistakes show up while you draw.** The app spots a loop without an end, two steps that would
change the same files at the same time or a model you have no key for.

## Sharing a setup

**Save** and **Import** sit at the top of the start page. A `.manyrein` file is a small JSON file with
the preset or your whole graph, the models and the limits. It leaves out your API keys and project folder.

An import shows everything the file brings before anything is saved, including every command it would
run and every instruction. It never raises the access level.
