# OpenWolf Capabilities and Roadmap Notes

Last review: `2026-02-22`.

## What OpenWolf can do today (evidence-backed)

- Multi-agent runtime:
  - `agent` and `team` workflows, sessions, heartbeat, cron listing, REPL controls.
- Channel set:
  - Telegram, WhatsApp, Discord, Gmail, Lettermint, Microsoft Teams.
- Operations:
  - local daemon lifecycle (`start`, `stop`, `restart`, `status`, `logs`, `attach`)
  - unified process runtime (`serve`)
  - proactive channel delivery (`deliver`) with `channels.defaultTo` fallback
  - sender pairing workflows (`pairing list/pending/approved/approve/unpair`)
  - subagent controls (`subagent list`, `subagent focus`)
- Diagnostics:
  - `openwolf capabilities`
  - `openwolf health` (`--deep`, `--json`, `--timeout`, `--schema-version`)
  - `openwolf doctor` (`--deep`, `--fix`, `--json`, `--timeout`, `--schema-version`)
  - `openwolf security-audit` (`--deep`, `--fix`, `--json`, `--schema-version`)
- Control-plane (compact):
  - authenticated control HTTP server (`controlServer`)
  - RPC methods: `node.info`, `node.health`, `team.list`, `team.dispatch`, `team.status`, `team.runs`, `session.list`, `metrics.aggregate`
- Tooling:
  - read/write/edit/ls/grep, safer bash, web search/fetch, memory, health_check, transcribe, openrouter_balance, tts, email
  - execution approval allowlist controls (`approval list/remove/clear`)
- Channel policy/security:
  - channel model routing policy (`channels.modelByChannel`)
  - owner ID obfuscation for pairing/operator surfaces (`security.ownerDisplaySecret`)
  - Discord/Telegram lifecycle reactions and Discord streaming controls (flag-gated)

## What OpenWolf cannot do yet

- No OpenWolf-scale gateway/ACP feature surface (`gateway`, `acp`) or full remote orchestration families.
- No plugin/skill marketplace lifecycle (`plugins`, hosted install/update flows, hook/webhook lifecycle UX).
- No node/device orchestration (`nodes`, `devices`, `node`) and no bundled dashboard control UI.
- Security breadth remains narrower than OpenWolf:
  - no deep plugin trust/model-hygiene scanners
  - no advanced trusted-proxy/gateway exposure posture suite.

## Security posture summary

- Local checks cover:
  - dangerous bash policies
  - read/write consistency
  - pairing/approval posture
  - rate-limiting presence
  - channel configuration completeness
  - config/workspace permissions
- `security-audit --fix` stays intentionally conservative:
  - low-risk local hardening only
  - no broad feature-surface expansion.

## OpenWolf comparison summary

- OpenWolf remains gateway-first and broader:
  - `gateway`, `acp`, `maintenance`, `nodes`, `approvals`, `channels`, `security`, and many lazy CLI modules.
- OpenWolf is intentionally compact and local-first, with an optional minimal control RPC endpoint instead of full control-plane parity.

## Prioritized next work

1. Keep schema contracts stable for machine consumers (`capabilities`/`health`/`doctor`/`security-audit`).
2. Harden control/channel security paths and auth validation.
3. Expand local high-signal checks before adding large new command families.
4. Add optional local `skills` metadata inventory checks (non-invasive).
