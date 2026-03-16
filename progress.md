# Progress Log

- `2026-02-22` - OpenClaw `v2026.2.21` focused parity + security pass:
  - Added channel routing policy primitives in `src/core/channel-policy.ts` and surfaced them in status/runtime (`channels.modelByChannel`, `channels.defaultTo`).
  - Added Discord streaming controls (`partial`/`block`), shared Discord+Telegram lifecycle reactions, Discord trusted topic metadata gate, and slash ephemeral default compatibility.
  - Added subagent operator controls (`openwolf subagent list|focus`, REPL `/subagent list|focus`, Discord `/subagent` thread controls).
  - Added owner ID obfuscation helper (`src/core/security/owner-display.ts`) and wired pairing outputs in CLI/REPL behind `security.ownerDisplaySecret`.
  - Hardened browser skill navigation/upload guardrails (`about:blank/http/https` only + symlink/workspace-safe upload resolution).
  - Added proactive fallback resolution and CLI delivery command (`openwolf deliver`) using `channels.defaultTo`.
  - Updated docs (`README.md`, `docs/production.md`, `openwolf-comparison.md`, `codex.md`, `agents.md`) and added fast CI workflow (`.github/workflows/ci-fast.yml`).

- `2026-02-16` - Security + docs + control-plane consistency pass:
  - Added JWKS-backed JWT signature verification for inbound Teams activities in `src/teams/teams-channel.ts`.
  - Updated Teams tests to use signed RS256 tokens and mocked Bot Framework metadata/JWKS endpoints in `src/teams/teams-channel.test.ts`.
  - Normalized control RPC HTTP status mapping (`METHOD_NOT_FOUND` now resolves to 404) in `src/control/control-server.ts` and updated tests.
  - Added prompt-literal sanitization in `src/core/sanitize-for-prompt.ts` and applied it in `src/core/agent-runner.ts` runtime system prompt block.
  - Refreshed top-level docs (`README.md`, `agents.md`, `codex.md`, `openwolf-comparison.md`, `TODO.md`) to match current command surface and control-server capabilities.

- `2026-02-15` - Added compact update automation path:
  - Extended `openwolf update` with install/autoupdate knobs: `--install`, `--auto`, `--force`, `--backup`, `--dry-run`.
  - Added guarded npm install flow in `src/core/updater.ts` and wired backup+confirmation path in `src/bin/openwolf.ts`.
  - Updated `agents.md`, `codex.md`, and `TODO.md` with new auto-update + gateway explanation sections.

- `2026-02-15` - Added compact health/security contract fields and impact metadata:
  - `HealthCheckReport` now includes `status`, `riskScore`, and `lastChecked`.
  - Security findings now include `impact` (`safe`/`manual-review`) and aggregated `impactSummary`.
  - `health`, `doctor`, and `security-audit` now print machine-actionable impact summaries.
  - Updated `src/core/insights.ts` and `src/bin/openwolf.ts`.
  - Tracked in `codex.md`, `TODO.md`, and `openwolf-comparison.md`.

- `2026-02-15` - Reworked docs for capability parity tracking:
  - Replaced `openwolf-comparison.md` with command-surface and security-audit delta detail by source module.
  - Rebuilt `codex.md` and `agents.md` to keep explicit can-do/can't-do matrices aligned with current OpenWolf/OpenWolf diff.
  - Refined `TODO.md` priorities around low-entropy safety-first roadmap items (`health/doctor` schema, security impact labels, skills metadata).
  - Kept all changes within docs; no new command surface added in this pass.

- `2026-02-15` - Hardened daemon launch (`src/daemon/daemon.ts`) to remove shell interpolation by passing tmux args as execute vectors.
- `2026-02-15` - Updated bash tool (`src/core/tools/bash.ts`) to tokenize POSIX commands and use non-shell execution by default.
- `2026-02-15` - Updated web-fetch URL handling (`src/core/tools/web-fetch.ts`) to validate each redirect hop and strengthen SSRF checks.
- `2026-02-15` - Added config runtime validation in `src/core/config.ts` during load and merge.
- `2026-02-15` - Added capability report command:
  - `src/core/insights.ts`
  - `src/bin/openwolf.ts` (`openwolf capabilities`)
- `2026-02-15` - Added local diagnostic command:
  - `src/core/insights.ts`
  - `src/bin/openwolf.ts` (`openwolf health`)
- `2026-02-15` - Added security posture command:
  - `src/core/insights.ts`
  - `src/bin/openwolf.ts` (`openwolf security-audit`)
- `2026-02-15` - Added safe remediation mode:
  - `openwolf security-audit --fix`
  - `src/core/insights.ts`
  - `src/bin/openwolf.ts`
- `2026-02-15` - Added deep health checks and doctor workflow:
  - `src/core/insights.ts` (`collectHealthReport` deep checks + timeout support)
  - `src/bin/openwolf.ts` (`openwolf health --deep`, `--timeout`, `openwolf doctor`)
- `2026-02-15` - Updated public docs with current command surface and capability/security guidance:
  - `README.md`
  - `agents.md`
  - `codex.md`
  - `TODO.md`
  - `openwolf-comparison.md`
- `2026-02-15` - Refreshed feature parity analysis after openwolf comparison pass:
  - Expanded `openwolf-comparison.md` with precise command-surface and security-audit delta.
  - Updated `codex.md` and `agents.md` with can/can't matrix and OpenWolf-gap alignment.
  - Updated `TODO.md` with narrowed roadmap tied to security and diagnostics parity.

## Next follow-ups

- Expand `openwolf doctor` remediation breadth (currently aligned to `security-audit --fix` + health summary).
- Implement channel capability/status discovery and richer health output (including Telegram/Discord/WhatsApp/Gmail/Lettermint).
- Add plugin inventory and remote-control diagnostics for multi-runtime orchestration.
