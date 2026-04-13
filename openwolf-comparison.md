# OpenWolf vs OpenClaw Comparison (2026-02-22)

- Scope analyzed: this OpenWolf public maintainer repo against a broader OpenClaw-style platform reference.
- Focus: command surface, runtime architecture, diagnostics, security posture, and public-release readiness.

## Big Picture

- OpenWolf is compact and local-first, with focused diagnostics, deterministic identity/SOUL enforcement, memory fallback, channel adapters, and a minimal authenticated control RPC endpoint.
- OpenClaw is the broader target shape: gateway/control-plane workflows, more command families, plugin lifecycle surfaces, node/device orchestration, marketplace-like skill flows, and platform-level security workflows.

## Size and Surface Snapshot (historical)

The historical comparison showed a large scope gap: the broader platform reference had thousands more source/docs files, many more command registrations, and a much wider control-plane footprint. Treat those numbers as directional only; current parity tracking belongs in `docs/parity-roadmap.md`.

## Command Surface (OpenWolf Current)

- Operator controls:
  - `deliver` for proactive channel sends with `channels.defaultTo` fallback
  - `subagent list|focus` for parent/child session navigation
- Core runtime:
  - `start|stop|restart|status|logs|attach|serve`
  - `capabilities|health|doctor|security-audit`
  - `agent`, `team`, `heartbeat`, `sessions`, `reset`, `profile`, `model`
  - `update`, `pairing`, `approval`, `cron`, `memory`, `workspace`, `call`

## Runtime and Control Model

OpenWolf:

- Local CLI/REPL plus local daemon and `serve` multi-channel runtime.
- Channel adapters for Telegram, Discord, WhatsApp, Gmail, Lettermint, and Teams.
- Inbound webhook server and optional authenticated control RPC server (`controlServer`).

OpenClaw-style platform target:

- Broader gateway and RPC control model (`gateway`, `acp`).
- Node/device orchestration, sandbox tooling, dashboard/control workflows, and broader plugin/skill lifecycle UX.

## Gateway Note

OpenWolf now has a compact control-plane endpoint for authenticated RPC operations. It still does not implement the broader gateway/ACP command families and platform workflows.

## Diagnostics Model

OpenWolf:

- `health` includes filesystem/dependency checks and optional deep probes.
- `health` includes memory backend status (`configuredBackend`, `activeBackend`, fallback state, QMD command availability).
- `doctor` bundles health, capability, and security checks with optional `--fix`.
- `security-audit` exposes severity and impact summaries in JSON.

OpenClaw-style target:

- Richer gateway-aware status/health surfaces.
- Broader remediation workflow depth.
- Plugin/skill trust scans and installed-code safety checks.
- Trusted proxy and external exposure analysis.

## Can / Cannot Matrix

OpenWolf can do:

- Local multi-agent orchestration and team workflows.
- Deterministic agent/team identity binding with forced profile precedence and SOUL runtime injection.
- Start six messaging adapters from config.
- Run capability/health/security/doctor diagnostics with schema-versioned JSON.
- Expose a minimal authenticated control RPC server for fleet management.
- Run dual memory backends (`builtin` + optional `qmd`) with automatic fallback and DM-first retrieval scope.

OpenWolf cannot do without architecture expansion:

- Full `gateway`/`acp` parity and broad remote orchestration families.
- Plugin/skills marketplace lifecycle command families.
- Node/device orchestration and full dashboard workflow controls.
- Hermes-style autonomous skill learning and evaluation loops.

## Recommended Next Work

1. Keep machine-readable output contracts stable and versioned.
2. Continue control-plane and channel auth hardening.
3. Add public-safe skill metadata checks before expanding command surface.
4. Add config validation and channel status commands from reviewed migration candidates.
5. Prefer high-signal safety checks over broad feature proliferation.
