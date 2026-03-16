# OpenWolf Roadmap and Capability Gaps

## Done

- [x] Added hardened daemon launch path and tmux handling (`src/daemon/daemon.ts`).
- [x] Added safer shell execution controls in `src/core/tools/bash.ts`.
- [x] Hardened URL redirect validation in `src/core/tools/web-fetch.ts`.
- [x] Added runtime config validation in `src/core/config.ts`.
- [x] Added runtime capability/reporting command (`openwolf capabilities`).
- [x] Added local health check command (`openwolf health`).
- [x] Added security posture command (`openwolf security-audit`).
- [x] Added deep health probing and doctor command:
  - `openwolf health --deep`
  - `openwolf doctor`
- [x] Added machine-readable health status fields:
  - `status`, `riskScore`, `lastChecked` on health output
- [x] Added security finding impact labels (`safe` / `manual-review`) and impact summary.
- [x] Reworked docs and comparison artifacts:
  - `agents.md`
  - `codex.md`
  - `openwolf-comparison.md`
  - `TODO.md`
  - `progress.md`
- [x] Added conservative local remediation for unsafe profile + filesystem misconfig (`security-audit --fix`).
- [x] Added compact auto-update command flow:
  - `openwolf update --check` for visibility
  - `openwolf update --install` for user-confirmed upgrade
  - `openwolf update --auto --backup` for non-interactive controlled upgrades
- [x] Added gateway clarification section in capability notes and comparison docs.
- [x] Added authenticated control RPC server (`controlServer`) for fleet management.
- [x] Added schema-versioned diagnostics output controls (including `capabilities --schema-version`).
- [x] Hardened Teams inbound auth with JWKS-backed JWT signature verification.
- [x] Refreshed docs to match current command/runtime surface.
- [x] Enforced deterministic identity binding in runtime:
  - `runPrompt` supports explicit `agentId`/`teamId`/`chatType`
  - agent-bound sessions force configured profile and lock `/profile` overrides
  - identity meta events persisted in transcripts (`agent_bound`, `team_bound`, `profile_forced`)
- [x] Enforced SOUL runtime injection for agent-bound prompts (initial + overflow retry paths).
- [x] Added dual memory backend runtime:
  - builtin markdown retrieval backend
  - optional QMD backend adapter with automatic fallback to builtin
  - DM-first retrieval scope policy and citation modes
- [x] Added memory tool surface:
  - `memory_search`, `memory_get` (alongside `memory_save`, `memory_read`)
- [x] Added memory operator CLI:
  - `openwolf memory status`
  - `openwolf memory reindex`
  - `openwolf memory query <text>`
- [x] Extended diagnostics with memory backend/fallback scope posture and QMD command checks.
- [x] Added OpenClaw `v2026.2.21` focused parity primitives:
  - `channels.modelByChannel` + `channels.defaultTo`
  - Discord streaming + shared lifecycle reactions
  - Discord trusted topic metadata gate + slash ephemeral default
  - subagent list/focus controls (CLI + REPL + Discord thread)
  - owner obfuscation secret + browser protocol/symlink hardening
  - proactive CLI delivery command with fallback (`openwolf deliver`)

## High-value near-term priorities

- [x] Add `capabilities --json --schema-version` and predictable field typing for CI consumers.
- [ ] Expand `security-audit --fix` only for low-risk local hardening (no remote surface broadening).
- [ ] Add local `skills` metadata inventory (`skills` directories + last verified path).
- [ ] Keep adding value through existing local surface first; evaluate remote control surface only after metrics and docs justify complexity.
- [ ] Add execution approval tiers in a minimal, opt-in model (not for broad command surfaces yet).
- [ ] Add a small "can/can't" report export (`capabilities` machine schema) that includes update status and gateway capability flags.

## Product/feature expansion

- [ ] Implement Slack / Signal / Matrix / Google Chat adapters.
- [ ] Add multi-user/team workspaces and richer channel-routing rules (`projects`-style routing).
- [ ] Build cross-channel session linking + per-profile channel allowlists at runtime.
- [ ] Add voice/canvas-like extension hooks (e.g., media capture + notification actions).
- [ ] Add lightweight dashboard (web) for paired senders, sessions, tool events, and metrics.
