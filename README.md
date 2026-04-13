# OpenWolf

OpenWolf is an open-source, local-first AI assistant runtime for single-user agent orchestration, messaging channels, diagnostics, and optional fleet control.

This repository is the public maintainer line for the rebooted OpenWolf project. It is not feature-complete with OpenClaw yet; the current scope intentionally prioritizes a safe, auditable core before broader gateway, plugin-marketplace, and node-orchestration features.

## Current State

Implemented today:

- TypeScript CLI and daemon runtime: `run`, `start`, `stop`, `restart`, `status`, `logs`, `attach`, `serve`
- Messaging/channel runtime: Telegram, WhatsApp, Slack, Discord, Gmail, Lettermint, and Microsoft Teams adapters
- Agent/team/session runtime with deterministic identity binding and SOUL injection for bound runs
- Proactive delivery and subagent navigation: `deliver`, `subagent list`, `subagent focus`
- Diagnostics: `capabilities`, `health`, `doctor`, `security-audit`
- Memory runtime with builtin markdown storage and optional QMD backend fallback
- Authenticated local control RPC server for node health/info, team dispatch/status, session list, and metrics
- Update utility with check/install/rollback/channel/version/json/non-interactive paths
- Local security enforcement for profile tools, channel allowlists, webhook signatures, replay checks, and browser skill guardrails

Known gaps versus OpenClaw/Hermes/TinyClaw references:

- No full OpenClaw gateway/ACP surface yet
- No hosted plugin/skills marketplace or lifecycle command family yet
- No broad node/device orchestration family yet
- Hermes-style self-improving skill generation and evaluation loops are not implemented as a first-class workflow yet
- TinyClaw-private migration candidates still need explicit review before any public promotion

See [docs/parity-roadmap.md](./docs/parity-roadmap.md) for the detailed parity matrix and recommended additions.

## Requirements

- Node.js 22+
- pnpm 10+

## Install From Source

```bash
pnpm install
pnpm build
```

Public package releases are intended to publish to npm with `publishConfig.access=public`. Until a release is published, use the source install path above.

## Quick Start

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

# start all configured channels
pnpm dev serve
```

## Command Surface

- Core: `openwolf`, `openwolf run`
- Channels: `openwolf telegram`, `openwolf whatsapp`, `openwolf serve`
- Daemon: `openwolf start|stop|restart|status|logs|attach`
- Operator controls: `openwolf deliver`, `openwolf subagent list|focus`
- Safety/ops: `openwolf health`, `openwolf doctor`, `openwolf security-audit`, `openwolf capabilities`
- Memory/update/control helpers: `openwolf memory`, `openwolf update`, authenticated control RPC when enabled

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

Do not commit real tokens, local user paths, private repo names, production configs, transcripts, session state, or memory exports. Use placeholders in docs and examples.

## Contributor Checks

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm public:safety
pnpm release:check
```

`pnpm public:safety` scans tracked files for common public-repo leaks such as local workstation paths, private registry defaults, private repo references, auth templates, and live token formats.

## Docs

- [docs/README.md](./docs/README.md)
- [docs/v0.1.md](./docs/v0.1.md)
- [docs/parity-roadmap.md](./docs/parity-roadmap.md)
- [docs/public-release.md](./docs/public-release.md)
- [docs/python-sidecars.md](./docs/python-sidecars.md)

## Security

See [SECURITY.md](./SECURITY.md). Report vulnerabilities privately first. Do not file public issues containing tokens, hostnames, private configs, transcripts, or user data.

## License

MIT. See [LICENSE](./LICENSE).
