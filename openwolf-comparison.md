# OpenWolf ↔ OpenWolf Comparison (2026-02-22)

- Path analyzed:
  - OpenWolf: `/Users/devgoat/Dev/hxr/openwolf`
  - OpenWolf fork: `/Users/devgoat/Dev/hxr/openwolf/openwolf`
- Focus: command surface, runtime architecture, diagnostics, and security posture.

## Big picture

- OpenWolf remains compact and local-first, with focused diagnostics, deterministic identity/SOUL enforcement, and a minimal authenticated control RPC endpoint.
- OpenWolf remains a broader gateway/control-plane system with many more command families, plugin lifecycle surfaces, and platform-level security workflows.

## Size and surface snapshot (2026-02-16)

- `openwolf` (excluding `node_modules` and `dist`, counting `.ts`, `.tsx`, `.json`, `.md` files):
  - 171 files
  - 33,850 lines
  - 32,456 lines in `src/**/*.ts` and `src/**/*.tsx`
  - 19 direct dependencies (`11 prod + 8 dev`)
- `openwolf` (same scan scope):
  - 4,313 files
  - 1,090,808 lines
  - 490,016 lines in `src/**/*.ts` and `src/**/*.tsx`
  - 75 direct dependencies (`52 prod + 21 dev + 2 peer`)
- Command registrations:
  - OpenWolf: 77 `.command(...)` registrations in `src/bin/openwolf.ts`.
  - OpenWolf: 25 lazy `register.subclis.ts` entries plus eager base CLI wiring.

## Command surface (OpenWolf current)

- New in this parity wave:
  - `deliver` command for proactive channel sends with `channels.defaultTo` fallback.
  - `subagent` command group (`list`, `focus`) for parent/child session navigation.
- Existing high-use command groups remain:
  - lifecycle/runtime: `start|stop|restart|status|logs|attach|serve`
  - diagnostics: `capabilities|health|doctor|security-audit`
  - agent/team: `agent`, `team`, `heartbeat`, `sessions`, `reset`, `profile`, `model`
  - operations: `update`, `pairing`, `approval`, `cron`, `memory`, `workspace`, `call`

## Runtime and control model

- OpenWolf:
  - Local CLI/REPL + local daemon + `serve` multi-channel runtime.
  - Channel adapters for Telegram/Discord/WhatsApp/Gmail/Lettermint/Teams.
  - Inbound webhook server and optional authenticated control RPC server (`controlServer`).
- OpenWolf:
  - Broader gateway + RPC control model (`gateway`, `acp`) and larger remote orchestration surface.
  - Nodes/devices orchestration, sandbox tooling, and wider dashboard/control workflows.

### Gateway note

- OpenWolf now has a compact control-plane endpoint for authenticated RPC operations.
- It still does not implement OpenWolf’s broader gateway/ACP command families and platform workflows.

## Diagnostics model

- OpenWolf:
  - `health` includes filesystem/dependency checks and optional deep probes.
  - `health` now includes memory backend status (`configuredBackend`, `activeBackend`, fallback state, QMD command availability).
  - `doctor` bundles health + capability + security with optional `--fix`.
  - `security-audit` exposes severity and impact summaries in JSON.
- OpenWolf:
  - richer gateway-aware status/health surfaces and broader remediation workflow depth.

## Security scope comparison

### OpenWolf (`security-audit`)

- Local profile checks:
  - dangerous bash policy
  - write/edit without read
  - pairing approval posture
  - missing rate-limits
- Channel/config checks:
  - Telegram/Discord/Gmail/WhatsApp/Lettermint/Teams completeness checks
- Filesystem checks with `--deep`.
- Conservative local remediation (`--fix`) for low-risk items.

### OpenWolf (`security audit`)

- Includes broader platform-level checks such as:
  - gateway exposure/auth posture
  - trusted proxy and control-plane bind behavior
  - hooks/webhooks hardening and token hygiene
  - plugin/skill trust and installed-code safety scans
  - synced-folder and env-secrets exposure checks

## Can / Cannot matrix

### OpenWolf can do

- Local multi-agent orchestration and team workflows.
- Deterministic agent/team identity binding with forced profile precedence and SOUL runtime injection.
- Start six messaging adapters from config.
- Run capability/health/security/doctor diagnostics with schema-versioned JSON.
- Expose a minimal authenticated control RPC server for fleet management.
- Run dual memory backends (`builtin` + optional `qmd`) with automatic fallback and DM-first retrieval scope.

### OpenWolf cannot do (without architecture expansion)

- Full OpenWolf `gateway`/`acp` parity and broad remote orchestration families.
- Plugin/skills marketplace lifecycle command families.
- Node/device orchestration and full dashboard workflow controls.

## Recommended next work

1. Keep machine-readable output contracts stable and versioned.
2. Continue control-plane and channel auth hardening.
3. Add lightweight local skill metadata checks before expanding command surface.
4. Prefer high-signal safety checks over broad feature proliferation.
