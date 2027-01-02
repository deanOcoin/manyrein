# Security work

Only test systems you own or have written permission to test. Manyrein's limits prevent mistakes and
leave a record. They do not make a test legal; your authorization does.

![The practice target on Windows](images/windows/security-142.jpg)

## Start with the practice target

**Security work > Practice target** starts a small website with deliberate mistakes. It runs inside
the app and only this computer can reach it. Pick the "Web app test" preset, let it run, and you have
seen most of what follows.

## Engagements

An engagement records who authorized the test, what is in scope, what must never be touched, and the
dates. Tasks that belong to it can reach only those targets.

| Feature | How it works |
|---|---|
| Scope lock | The sandbox blocks every other address, also for tools that ignore proxy settings. **Test the lock** proves it before you start |
| Command check | "Check for me" lets a second model that sees only the command read it first. "Ask me" asks for everything beyond reading. "Hands-off" is only for your own systems and labs |
| Request history | Every request with its answer, to change and send again |
| Proof by replay | The app itself runs the attack three times and the normal request once, and compares the output |
| Evidence receipts | A finding is refused unless its quote was really printed by a command |
| Reproduction | A second model must reproduce each finding, starting from the assumption that it is wrong |
| Plan approval | You see and change the test plan before anything is attacked |
| Coverage | Worked out from the commands that ran, next to a site map from the traffic and checklists for web, API, AI, mobile, cloud, code and network |
| Retest | After a fix, the attack is replayed. A server that is down never counts as fixed |
| Evidence log | Every entry is hashed together with the one before it, so later changes show |
| Severity | CVSS 4.0, CWE and OWASP are calculated or looked up, never taken from the model |
| Reports | Markdown and SARIF, including what was not confirmed and what was not tested |

The ideas come from tools that do this for a living, such as Burp Suite, Caido, XBOW, Strix,
PentestGPT and RAPTOR. No code or prompts were copied from them.

## Your own findings

You can also keep findings you made yourself, without an engagement or a model. Open **Your own
findings** on the security page and click **New finding**. A project name and a title are enough. Give the
next one the same project name to add it to the same report.

- A file name relative to the project and a line number end up in the report. Manyrein never opens the file.
- With a CWE number or a CVSS 4.0 vector, it looks up the name of the weakness and works out the score
  on your computer.
- **Download report** saves a Markdown file with everything. **Download SARIF** saves the open ones in
  SARIF 2.1.0, so an editor can show where each one belongs.
- **Mark fixed** once you have checked a fix. **Reopen** puts it back.

They are in `local-reports.json` in the data folder, apart from the conversations, and never part of a
request to a model. Leave out passwords, keys and personal data, and read a report again before you share it.

## Limits

- On Windows, commands in an engagement can read files outside the project, except for the folders with
  keys and passwords. They cannot change them, and the network still reaches only the scope.

- The app's own tools keep to a pace you set, 10 requests per second by default.
- "Look only" engagements allow nothing but reading.
- Load tests, password guessing and hiding traffic are refused in every setting.
- The command check is done by a model, so it can be wrong. The scope lock does not depend on it.
- A host is in or out of scope as a whole. Put limits by path or port under "Extra rules": models are
  told about them, but the network does not enforce them.
- Someone who edits the source can remove all of this.
