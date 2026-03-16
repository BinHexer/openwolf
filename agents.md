# OpenWolf Agent Notes (for Codex)

Scope: compare local OpenWolf behavior against `/Users/devgoat/Dev/hxr/openwolf/openwolf` and keep changes compact.

## Current capabilities (implemented)

- CLI/daemon runtime: `start`, `stop`, `restart`, `status`, `logs`, `attach`, `serve`.
- Operator delivery/runtime controls:
  - `deliver` (proactive send with channel fallback)
  - `subagent list|focus` (child-session navigation)
- Messaging stack: Telegram / WhatsApp / Discord / Gmail / Lettermint / Microsoft Teams.
- Conversation runtime: `agent`, `team`, `session`, `heartbeat`, and centralized slash-command registry.
- Deterministic identity runtime:
  - explicit `agentId`/`teamId` binding in `runPrompt`
  - strict profile lock for agent-bound sessions
  - transcript meta events (`agent_bound`, `team_bound`, `profile_forced`)
  - SOUL injection on bound runs (initial + retry paths)
- Diagnostics: `capabilities`, `health`, `security-audit`, `doctor` (with schema-versioned JSON output support).
- Memory runtime:
  - dual backend (`builtin`, optional `qmd`) with automatic fallback
  - DM-first retrieval scope policy
  - memory tools: `memory_save`, `memory_read`, `memory_search`, `memory_get`
  - operational CLI: `openwolf memory status|reindex|query`
- Control API: authenticated HTTP control server (`controlServer`) with RPC methods for node health/info, team dispatch/status, session list, and metrics.
- Update utility: `update` command with channel/version targeting and automation output:
  - `--check`, `--install`, `--auto`, `--force`, `--dry-run`, `--backup`
  - `--version`, `--rollback`, `--channel`
  - `--json`, `--non-interactive` (deterministic exit codes)
- Local security enforcement in profiles/tools/channels:
  - safer bash tokenization
  - channel allowlist/pairing checks
  - dangerous command policy and permission checks
  - inbound webhook signature and replay controls.
  - owner-display obfuscation secret support (`security.ownerDisplaySecret`)
  - browser skill protocol and symlink-escape guardrails

## What OpenWolf can do now vs cannot

- Can do
  - Local orchestration and channel automation across six adapters.
  - Deterministic agent/profile/SOUL behavior across CLI + channel + team runs.
  - Multi-surface diagnostics (`capabilities`, `health`, `security-audit`, `doctor`) with machine fields:
    - `health`: `status`, `riskScore`, `lastChecked`
    - `security-audit`: per-finding `impact` and aggregate `impactSummary`
  - Memory retrieval via builtin markdown backend and optional QMD backend with fallback and scope gating.
  - Conservative local remediation in `security-audit --fix`.
  - Optional lightweight remote control through the authenticated control RPC server.
- Cannot do
  - Full OpenWolf gateway/ACP feature surface (`gateway`, `acp`) or node/device orchestration families.
  - Plugin/skills lifecycle command families (`plugins`, hosted marketplace, hooks/webhooks management UX).
  - Full OpenWolf security posture depth (trusted proxy posture, plugin trust scans, advanced gateway exposure analysis).

### Gateway note (operationally important)

- A gateway is the external API/control plane.
- OpenWolf now has a compact control RPC endpoint for fleet management, but not the full OpenWolf gateway stack.
- Add broader gateway features only when remote control, multi-node management, or external dashboards are required.

## OpenWolf-focused comparison notes

- OpenWolf exposes larger command families such as:
  - `gateway`, `acp`, `approvals`, `nodes`, `devices`, `node`, `sandbox`
  - `channels`, `plugins`, `skills`, `security`, `hooks`, `webhooks`, `directory`, `tui`, etc.
- OpenWolf `doctor` and `security` workflows span a broader platform/control-plane scope than OpenWolf’s local-first checks.

## Operational deployment runbooks

- For concrete step-by-step operations guidance (single-instance multi-agent vs multi-container multi-instance), see:
  - `docs/deployment-variants.md`

## Planned next work for this repo

1. Keep surface small:
   - prefer narrow, high-signal checks before adding new command families.
2. Improve diagnostics quality:
   - stable output contract for `health` and `doctor`.
   - clearer memory backend remediation hints and degraded-state signaling.
3. Harden control-plane and channel security:
   - strict auth validation and safer default HTTP behaviors.
4. Add lightweight local plugin metadata checks (optional, non-invasive) for existing `skills` folders.
