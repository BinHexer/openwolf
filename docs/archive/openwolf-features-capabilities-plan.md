# OpenWolf Full Features & Capabilities Plan

Date: 2026-02-24
Scope: Current OpenWolf codebase capabilities, including the latest OpenClaw-inspired adaptations now implemented.

## 1. Executive Summary (What OpenWolf Can Do Now)

OpenWolf is a local-first, multi-channel AI agent runtime that can:

- Run as CLI or daemon (`start/stop/restart/status/logs/attach/serve`).
- Handle conversations across Telegram, WhatsApp, Discord, Slack, Gmail, Lettermint, and Microsoft Teams.
- Orchestrate agent + team + subagent runs with deterministic agent identity/session behavior.
- Use a broad in-agent toolset for code/file ops, web research, memory retrieval, telephony, and transcription.
- Expose authenticated control-plane RPC and live event streams for operations and dashboards.
- Run diagnostics (`capabilities`, `health`, `doctor`, `security-audit`) with machine-readable outputs.
- Enforce safety controls (pairing, approval allowlist, path sandboxing, command hardening, webhook protections).

## 2. Capability Inventory (Current State)

### 2.1 Runtime and CLI Operations

OpenWolf currently supports these operational command families:

- Core lifecycle: `version`, `run`, `start`, `stop`, `restart`, `status`, `logs`, `attach`, `serve`, `setup`.
- Sessions: `sessions`, `sessions cleanup`.
- Conversation ops: `reset`, `profile`, `model`, `deliver`.
- Agent/team orchestration: `agent *`, `team *`, `subagent *`, `heartbeat *`.
- Pairing and approval policy: `pairing *`, `approval *`.
- Diagnostics: `capabilities`, `health`, `doctor`, `security-audit`.
- Memory ops: `memory status|reindex|query`.
- Workspace ops: `workspace list|create|clone|bootstrap|doctor`.
- Telephony ops: `call providers|outbound|live|active|request-end|request-end-all|transcript-token|hangup|status`.
- Channel-specific launch helpers: `telegram`, `whatsapp`, `slack`, `discord`, `email`, `lettermint-test`.

### 2.2 Channel and Messaging Surfaces

Enabled channel architecture supports:

- Telegram: inbound/outbound, streaming, media and voice inbound.
- Discord: inbound/outbound, optional media/voice inbound.
- Slack: inbound/outbound, optional streaming.
- WhatsApp: inbound/outbound, media and voice inbound.
- Microsoft Teams: inbound/outbound, configurable media/voice inbound.
- Gmail: inbound/outbound email channel.
- Lettermint: outbound transactional email channel.
- Inbound Webhook surface: inbound-only integration surface.

### 2.3 Conversation Orchestration

- Session runtime with persisted session IDs, profile/model overrides, and reset controls.
- Agent runtime with list/status/init and deterministic session-agent binding.
- Team runtime with dispatch, status, list, visualization, and cancel/runs via control RPC.
- Detached subagent workflows via `subagent list|focus` and `sessions_spawn` tool.
- Heartbeat runner for periodic automated runs.

### 2.4 Tooling Available to Agents

Current built-in tools (profile-gated):

- Workspace/file/code: `read_file`, `write_file`, `edit_file`, `ls`, `grep`, `bash`.
- Web/intel: `web_search`, `web_fetch`.
- Memory: `memory_save`, `memory_read`, `memory_search`, `memory_get`.
- Diagnostics/runtime: `health_check`, `openrouter_balance`.
- Communications/media: `email`, `tts`, `transcribe`.
- Telephony runtime tools: outbound/live/active/end/transcript-token toolset.
- Orchestration: `sessions_spawn`.

Skill tools are dynamically loadable (built-in and external skills root).

### 2.5 Memory Runtime

- Dual backend support:
  - `builtin` markdown memory backend.
  - Optional `qmd` backend.
- Automatic fallback from configured backend when unavailable.
- DM-first retrieval scope policy with allow/deny rule support.
- Memory injection controls (`maxResults`, `maxInjectedChars`, enable/disable).
- Session-aware memory query/reindex flows via CLI.

### 2.6 Diagnostics and Observability

- `capabilities` summarizes effective runtime features and enabled tools.
- `health` reports channel/runtime/memory posture with `status`, `riskScore`, and `lastChecked`.
- `security-audit` emits structured findings with severity + impact + recommendations.
- `doctor` combines capability/health/security into an actionable remediation report.
- Metrics collection + aggregate stats exposure.
- Control-plane event stream (`/events`) and dashboard event feed support.

### 2.7 Control Plane and Fleet Surfaces

Authenticated HTTP control server with RPC methods for:

- Control: `control.instance`, `control.capabilities`, `control.status`.
- Channels/agents/node: `channels.status`, `agents.status`, `node.info`, `node.health`.
- Fleet: `nodes.list`, `nodes.status`.
- Team orchestration: `team.list`, `team.dispatch`, `team.status`, `team.cancel`, `team.runs`.
- Session and metrics: `session.list`, `metrics.aggregate`.

Also supports:

- Optional dashboard + dashboard session cookie auth.
- Optional CORS.
- Security headers and configurable Strict-Transport-Security (HSTS).

### 2.8 Security and Guardrail Posture

Current enforcement includes:

- Sender pairing and approval controls for inbound trust.
- Approval workflow for sensitive tool execution.
- Persistent execution allowlist with per-agent/global entries.
- Safe-bin + trusted executable roots validation.
- Wrapper-carried command hardening and shell-control smuggling detection.
- Workspace path sandboxing with symlink escape prevention.
- `@/` workspace-relative path normalization support.
- Inbound webhook signature/replay protections.
- Owner display obfuscation secret support.

## 3. Newly Adapted Features (Now Added)

The following OpenClaw-inspired enhancements are now implemented in OpenWolf:

1. Session maintenance and cleanup
- New CLI: `openwolf sessions cleanup [--dry-run] [--enforce] [--json] [--agent <id>] [--all-agents]`.
- Config block: `sessions.maintenance.{mode,pruneAfter,maxEntries,maxDiskBytes,highWaterBytes}`.
- Engine supports stale pruning, capped retention, disk-budget evictions, and orphan transcript cleanup.

2. Web search provider expansion (`kimi`)
- `web_search` now accepts optional provider: `auto | brave | duckduckgo | kimi`.
- Backward-compatible default preserved (Brave if key exists, else DuckDuckGo).
- Kimi auth resolution: `KIMI_API_KEY`, fallback `MOONSHOT_API_KEY`.
- Two-step Kimi tool-call loop support.
- Normalized citation URLs emitted consistently.

3. Security audit heuristic expansion
- New finding IDs:
  - `security.trust_model.multi_user_heuristic`
  - `security.exposure.open_groups_with_runtime_or_fs`
- Detects risky open-group + runtime/filesystem profile + weak sandbox posture combinations.

4. Workspace/media guardrail hardening
- Transcribe media auto-tag handling is workspace-scoped by default.
- Out-of-workspace media/file references are rejected for transcribe tool execution.
- Added adversarial path tests for `@` prefix and missing-leaf symlink escapes.
- Exec approval allowlist matching hardened for wrapper-carried commands and wildcard patterns.

5. Control-server HSTS support
- New config: `controlServer.strictTransportSecurity?: string | false`.
- `Strict-Transport-Security` header emitted only when configured (default remains off).

## 4. Operational Plan: How to Use OpenWolf in Production

### 4.1 Baseline deployment pattern

- Keep OpenWolf local-first for low-latency ops and minimal attack surface.
- Use `serve` for multi-channel process startup.
- Keep control server loopback-only unless remote fleet orchestration is explicitly required.

### 4.2 Security baseline policy

- Enable `senderPairing.enabled=true` and `requireApproval=true` for multi-user channels.
- Keep `profiles.<id>.bashPolicy.allowDangerous=false` unless strictly needed.
- Configure approval allowlist with trusted executable roots.
- Enable control security headers and set strong read/write control tokens.
- Set HSTS only when behind HTTPS termination.

### 4.3 Session hygiene policy

- Start with `sessions.maintenance.mode=warn`.
- Review `sessions cleanup --dry-run --json` output in automation.
- Move to `--enforce` after validating retention and disk thresholds.

### 4.4 Search and citation policy

- Use provider `auto` for resilient behavior.
- Use `provider=kimi` when Kimi credentials are present and citation-rich synthesis is desired.
- Preserve normalized citation URLs in downstream logs/audits.

### 4.5 Diagnostics cadence

- Run daily: `health --deep --json`.
- Run weekly: `security-audit --deep --json`.
- Run release gate: `doctor --json` and block deploy on critical findings.

## 5. Known Gaps vs Full OpenClaw Surface

Intentionally out of scope (current OpenWolf posture):

- Full gateway/ACP platform families.
- Node/device orchestration UX depth.
- Plugin marketplace and lifecycle families.
- OpenClaw-level platform security depth (trusted proxy + plugin trust scanning).
- Native video-provider understanding pipelines.

## 6. Prioritized Next Capability Roadmap

### Phase 1 (Immediate)

- Stabilize `health`/`doctor` output contracts for automation consumers.
- Expand security-audit rule precision to reduce false positives.
- Add optional plugin metadata integrity checks for local skills folders.

### Phase 2 (Near term)

- Optional per-agent LLM stream parameter overrides.
- Improve control-plane auth posture defaults for remote-mode installs.
- Add richer session cleanup metrics exports for fleet dashboards.

### Phase 3 (Conditional)

- Kilo-style provider onboarding UX if model catalog breadth becomes a bottleneck.
- Media/video pipeline expansion only if roadmap prioritizes multimodal operations.

## 7. Acceptance Checklist (Current Release)

- [x] Sessions cleanup command + maintenance config contract implemented.
- [x] `web_search` Kimi provider + citation normalization implemented.
- [x] Shared-user exposure heuristics added to security-audit.
- [x] Workspace/media/path/exec guardrails hardened.
- [x] Control-server HSTS option implemented.
- [x] Focused tests for all above areas passing.

## 8. Quick Command Reference

```bash
# Runtime
 openwolf start
 openwolf status
 openwolf serve --channels telegram,discord

# Diagnostics
 openwolf capabilities --json
 openwolf health --deep --json
 openwolf security-audit --deep --json
 openwolf doctor --json

# Session maintenance
 openwolf sessions
 openwolf sessions cleanup --dry-run --json
 openwolf sessions cleanup --enforce --all-agents --json

# Memory
 openwolf memory status --json
 openwolf memory query "release readiness" --limit 5 --json

# Team and subagents
 openwolf team list --json
 openwolf team run <teamId> --input "..." --json
 openwolf subagent list --json

# Telephony
 openwolf call providers --json
 openwolf call active --json
```

---

This plan reflects the current OpenWolf implementation and validated adaptation work as of 2026-02-24.
