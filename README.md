# Manyrein

**Many models, one set of reins.** An independent fork of
[OpenAI's Codex](https://github.com/openai/codex) with a GUI, built to run any model
you can pay for: GPT, Kimi, GLM, DeepSeek, Qwen, the security models from Audn.ai and
OrcaCyber, or one on your own computer.

```bash
node gui/start.mjs
```

That opens it in a browser window. [gui/README.md](gui/README.md) shows how to build the Mac app.

- **1,500+ models** from NanoGPT, OpenRouter, Audn.ai, OrcaRouter and 17 other hosts,
  with live prices. Switch models in the middle of a conversation.
- **Eleven ways of working**, sorted by what matters to you: spend less, be sure, or get
  more ideas. Race models against each other, or lock the tests before anyone builds.
- **Flows**: draw your own way of working as a graph, watch it run, and share it as a
  small file.
- **116 tools in 16 packs**: code, web, a browser, your Mac's programs, Kali and other Linux
  machines, and everything for authorized security tests. One button checks them all.
- **Hover over anything** to see what it does.
- **A budget that pauses, undo for files and conversation, and a proof check** that
  catches a model claiming tests passed when they did not.
- **Security work with an enforced scope**: the sandbox blocks every address your
  authorization does not cover, every command is checked before it runs, and the app
  replays the proof of each finding itself.

Everything new is in `gui/`; the Codex
source is unchanged. The original README is [here](../README.md).

Not made or endorsed by OpenAI. Apache 2.0.
