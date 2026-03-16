# OpenWolf

Independent open-source single-user AI assistant runtime.

OpenWolf v0.1 is intentionally minimal:

- TypeScript-first runtime
- Telegram + WhatsApp channels
- Strong local ops and safety commands
- Optional Python sidecars for isolated capabilities

## Status

This repository is the rebooted, independent OpenWolf origin. It does not track upstream OpenClaw history for runtime parity.

## Requirements

- Node.js 22+
- pnpm 10+

## Install

```bash
pnpm install
pnpm build
```

## Quick start

```bash
# create config at ~/.openwolf/config.json
pnpm dev setup

# interactive REPL
pnpm dev

# one-shot
pnpm dev run "Hello"

# start Telegram
pnpm dev telegram

# start WhatsApp
pnpm dev whatsapp

# start all configured v0.1 channels
pnpm dev serve
```

## v0.1 command surface

- Core: `openwolf`, `openwolf run`
- Channels: `openwolf telegram`, `openwolf whatsapp`, `openwolf serve`
- Daemon: `openwolf start|stop|restart|status|logs|attach`
- Safety/ops: `openwolf health`, `openwolf doctor`, `openwolf security-audit`, `openwolf capabilities`

## Configuration

Default config path: `~/.openwolf/config.json`  
Override with: `OPENWOLF_CONFIG_PATH` or `--config`

Minimal example:

```json
{
  "workspaceRoot": "~/openwolf-workspace",
  "llm": { "provider": "openai", "model": "gpt-4o-mini" },
  "profiles": {
    "default": "coder",
    "items": {
      "coder": {
        "systemPrompt": "You are a helpful assistant.",
        "tools": {
          "read": true,
          "write": true,
          "edit": true,
          "bash": true,
          "grep": true,
          "ls": true,
          "web_search": true,
          "web_fetch": true,
          "memory": true
        },
        "bashPolicy": { "allowDangerous": false }
      }
    }
  },
  "telegram": {
    "token": "BOT_TOKEN",
    "allowUserIds": [123456]
  },
  "channels": {
    "whatsapp": {
      "phoneNumberId": "...",
      "verifyToken": "...",
      "appSecret": "...",
      "accessToken": "...",
      "webhookPort": 3000
    }
  }
}
```

## Python sidecars (optional)

OpenWolf supports Python sidecars when Python-native libraries are a clear technical win.

Contract:

- stdin: JSON input
- stdout: JSON envelope
  - success: `{ "ok": true, "data": ... }`
  - failure: `{ "ok": false, "error": { "code": "...", "message": "..." } }`

TypeScript API: `src/core/sidecar/python-sidecar.ts`

## Docs

- [docs/README.md](./docs/README.md)
- [docs/v0.1.md](./docs/v0.1.md)
- [docs/python-sidecars.md](./docs/python-sidecars.md)
