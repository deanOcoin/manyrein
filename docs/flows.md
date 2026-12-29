# Ways of working and flows

A single model answering a single prompt is only one way to get work done. The start page groups
the others by what you care about.

| | Mode | What happens |
|---|---|---|
| Just do it | Solo | One model does the work |
| Spend less | Lead and helper | A strong model decides and reviews, a cheaper one does the legwork |
| | Until it passes | Runs your check after every attempt. After two failures a stronger model starts over from a clean copy |
| Be sure | Plan, build, check | A checker that has not seen the work tries to prove it wrong, in its own copy of the folder |
| | Tests first | One model writes failing tests and you approve them. The sandbox locks them while another model makes them pass |
| | Race | Models work in private copies. Each result is checked, a judge compares them blind and in both orders, and you pick |
| Get more ideas | Council | Several models answer alone. One combines them and lists the disagreements |
| | Take turns | Two models share one conversation and alternate every step |
| Security | Security sweep | A scout proposes a plan, you approve it, hunters test it side by side, and every finding must be reproduced |
| | Fix and retest | Patch a finding, replay the attack, try variations |
| | Verify a finding | A fresh model assumes the report is wrong and tries to show it |

These follow published measurements where there are any. Handing a failed attempt to a stronger
model, transcript and all, recovers less than half of the quality gap and costs more
([The Handoff Tax](https://arxiv.org/abs/2608.24358)), so "Until it passes" starts clean. Debates
between models did not beat plain sampling with the same budget
([PACE](https://arxiv.org/abs/2611.17610)), so there is no debate mode.

## Drawing your own

![The flow editor](images/flow-light.png)

Solo, Lead and helper, Until it passes, Plan build check, Tests first, Race and Council can be opened
as graphs, changed and kept. **Flows** also has bigger ones to start from: Careful change, Bug hunt,
Review panel, Research, Code audit, Web app test, Fix and retest, and Puzzle team.

**Steps**

| Step | What it does |
|---|---|
| Model step | One model does one piece of work, in the main conversation or a fresh one |
| For each | The same for every item of a list, side by side |
| Race | Several models try the same thing in copies of the folder |
| Check | Runs a command. Passed and failed can go different ways |
| Decide | A model answers one question, and the answer picks the way |
| Ask me | Waits for your decision and passes on what you write |
| Tool | Uses one of the app's tools directly, without a model |
| Reproduce findings | A fresh model tries to disprove every open finding |

**Connecting them.** Pull a line from the dot at a step's right edge, or pick the next step under
"Goes on with". A line that leads back is a loop, and every loop has a limit.

**Passing text on.** `{{request}}`, `{{changes}}`, `{{check}}` or the name of any step inserts that
text into an instruction. Rename a step and the references follow.

**Mistakes show up while you draw**: a loop without an end, two steps that would change the same
files at the same time, a model you have no key for.

While a flow runs, each step lights up in the graph with its time and cost.

## Sharing a setup

**Save** and **Import** sit in the corner of the start page and in the editor. A `.manyrein` file is
a small JSON file with the way of working or the whole flow, the models and the limits. It holds no
keys, folders or engagements.

An import shows everything the file brings before anything is saved, including every command it would
run and every instruction. It never raises the access level.
