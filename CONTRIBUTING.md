# Contributing to OpenWolf

OpenWolf is a public, local-first AI assistant runtime. Contributions should keep the runtime compact, secure by default, and clear about what is supported publicly.

## Development Setup

Requirements:

- Node.js 22 or newer
- pnpm 10

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm release:check
pnpm public:safety
```

## Pull Request Checklist

Before opening a PR:

- Run the relevant tests for the files you changed.
- Run `pnpm typecheck` and `pnpm build` for runtime or packaging changes.
- Run `pnpm public:safety` for docs, config, release, deployment, or onboarding changes.
- Keep examples placeholder-only. Do not commit real tokens, local machine paths, private hostnames, customer data, or private repository names.
- Keep the public contract explicit. If a feature exists in code but is not supported in v0.1, document it as experimental or internal until it is supported.

## Public Scope

The current public v0.1 contract is intentionally compact:

- Single-user local runtime
- CLI/daemon operations
- Messaging adapters for Telegram, WhatsApp, Slack, Discord, Gmail, Lettermint, and Microsoft Teams
- Diagnostics and security posture commands
- Optional authenticated control RPC server

Broader gateway, node/device, plugin marketplace, and dashboard features should be added only when they are intentionally supported and documented.

## Security Expectations

- Never include secrets in code, tests, docs, fixtures, logs, or screenshots.
- Use placeholder values such as `replace-with-token`, `BOT_TOKEN`, or `example.com` in docs.
- Prefer allowlists and least-privilege configuration in examples.
- Keep control-plane endpoints loopback-only by default unless a documented deployment explicitly requires remote access.
- If a change handles inbound data, files, URLs, shell execution, or tokens, include tests for the safety boundary.

## Commit Style

Use concise, imperative commit messages, for example:

- `Add public release safety checks`
- `Document v0.1 support boundaries`
- `Harden webhook signature validation`

Do not amend or rewrite public history unless maintainers explicitly coordinate it.
