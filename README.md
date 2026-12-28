# Manyrein

**Many models, one set of reins.** An independent fork of
[OpenAI's Codex](https://github.com/openai/codex) with a GUI, built to run any model
you can pay for: GPT, Kimi, GLM, DeepSeek, Qwen, the security models from Audn.ai and
OrcaCyber, or one on your own computer.

```bash
npm start --prefix gui
```

- **1,500+ models** from NanoGPT, OpenRouter, Audn.ai, OrcaRouter and 17 other hosts,
  with live prices. Switch models in the middle of a conversation.
- **Seven ways of working**, from one model to racing several and picking the winner.
- **Hover over anything** to see what it does.
- **Security work with an enforced scope**: the sandbox blocks every address your
  authorization does not cover, and a finding counts only after a second model
  reproduces it.

Read more in [gui/README.md](gui/README.md). Everything new is in `gui/`; the Codex
source is unchanged. The original README is [here](../README.md).

Not made or endorsed by OpenAI. Apache 2.0.
