# OpenWolf Security Best Practices Report (2026-02-16)

## Executive summary

OpenWolf remains local-first with conservative remediation behavior in `security-audit --fix`.
Recent hardening added strict Teams inbound JWT signature verification (JWKS-backed) and control-RPC status normalization.

## Current high-signal findings categories

### High-priority configuration risks

- `pairing.disabled` — inbound channels without sender pairing can admit unverified senders.
- `pairing.requireApproval.false` — optional approval weakens trust boundaries for multi-user deployments.

### Medium-priority posture risks

- `rateLimit.missing` — no rate limits increases burst/spam risk.
- `channel.telegram.partial` — incomplete Telegram allowlist/pairing controls.
- `channel.gmail.partial` — incomplete Gmail auth/host config.
- `channel.whatsapp.partial` — incomplete WhatsApp credentials/webhook setup.
- `channel.teams.partial` (when enabled) — incomplete Teams auth config.

### Low-priority / informational

- `fs.workspace.missing` — workspace not present yet (typically auto-created on first run).

## Operational guidance

- Keep `senderPairing.enabled=true` and `senderPairing.requireApproval=true` for non-private deployments.
- Set at least `rateLimit.perUser` before enabling broad inbound access.
- Use `security-audit --deep --json` for machine-readable checks and `security-audit --fix` for conservative local hardening.
- Treat `impact: manual-review` findings as explicit operator actions.

## What this report enables now

- Machine-ready posture summaries via `security-audit` JSON (`summary` + `impactSummary`).
- Clear split between safe automated remediations and manual-review actions.
