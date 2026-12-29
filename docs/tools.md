# Tools

Models get 116 small, exact tools instead of having to script everything. That makes steps cheaper
and helps smaller models most. You can run every one of them yourself on the **Tools** page.

![The Tools page](images/tools.png)

*Check all* uses the tools on a practice project and a practice website that come with the app, and
shows which ones really work on your computer.

| Pack | Tools | For example |
|---|---|---|
| Software engineering | 11 | read and search with line numbers, exact edits, tests and linters with short results, definitions, references and renames through language servers |
| Understand code | 5 | what a project is made of, outlines, who calls whom, the addresses it answers |
| Check code for weaknesses | 6 | weakness scan, secrets, known holes in packages, unsafe settings, tracing user input |
| Web and pictures | 5 | web search, reading pages and repositories, describing and making pictures |
| Browser | 11 | a real browser inside the app, read as a numbered outline instead of screenshots |
| Your computer | 15 | windows, menus, mouse and keyboard of your Mac |
| Linux machines | 4 | Kali, Ubuntu, Debian, Alpine, Fedora, Parrot and REMnux |
| Known scanners | 2 | Semgrep, Trivy, nmap, nuclei, sqlmap, ffuf, nikto and more, with sensible options and short results |
| Test web apps and APIs | 13 | requests with a history, crawling, probing, access checks between accounts, races, WebSockets |
| Map a target | 8 | ports, DNS, mail protection, subdomains, encryption, old pages |
| Known vulnerabilities | 5 | CVE and package lookups, what attackers use now |
| Encoding and crypto | 7 | encodings, hashes, tokens, certificates, simple ciphers, weak RSA keys |
| Look inside files | 10 | programs, archives, PDF and Office files, network captures, databases, logs |
| Security know-how | 4 | guides, checklists, threat planning |
| Findings | 3 | record with proof, CVSS 4.0 |
| Help and memory | 7 | ask you, ask a stronger model, notes for later tasks, find more tools |

Only a few tools are in front of a model at first, because every definition costs tokens on every
step. It finds the others when it needs them. Each pack can be set to always, when needed or off.
Extra tool servers over MCP work too.

Every call is checked against the tool's own description first. Near misses are corrected; for the
rest, the model is told exactly what to change.

## Linux inside the app

On a Mac with an Apple chip and macOS 26, **Set up Linux** downloads Apple's open-source
[container](https://github.com/apple/container) engine into the app's own folder and checks its
signature. It needs no administrator password and installs nothing on the system. Docker and Podman
work as well.

Each task gets its own copy of a system with only the project folder in it. Its network is set from
the outside, and commands run as a user who cannot change that: nothing by default, the public
internet, or only the scope of an engagement. If this computer is in scope, a port that a command
names, such as `127.0.0.1:3000`, leads to your own running app, so you can point Kali's tools at what
you are building.

## Your computer

A model can read windows as text, press buttons, use menus and type. It asks for every program first.
Password managers and Manyrein itself are off limits; terminals and System Settings ask every time.
While you move the mouse, the model waits. A floating panel says that a model is at work, and its
button or **Cmd+Shift+Esc** stops it.

macOS asks once for **Accessibility** and, for pictures, **Screen Recording**.

With the access level **Bypass permissions**, nothing is asked. You choose that per task, it is never
remembered, and everything still lands in the activity log.

## Writing a tool

Each pack is one file in [`server/tools`](../server/tools), and the comment at the top of
[`index.mjs`](../server/tools/index.mjs) explains the format. A tool is an object with a name, a
description, its input, how far it may reach and a `run` function. Give it a `sample` and an `expect`
pattern, and *Check all* covers it.
