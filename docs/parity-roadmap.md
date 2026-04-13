# Parity Roadmap

OpenWolf is intentionally smaller than current OpenClaw and Hermes Agent. This roadmap tracks the gap without committing v0.1 to a large platform expansion.

## Current OpenWolf Core

OpenWolf already has:

- TypeScript CLI and daemon runtime
- Telegram and WhatsApp v0.1 channel support
- Additional adapter code for Discord, Slack, Gmail, Lettermint, and Microsoft Teams
- Agent, team, heartbeat, and subagent primitives
- Builtin markdown memory plus optional QMD backend
- Diagnostics: `capabilities`, `health`, `doctor`, `security-audit`
- Compact authenticated HTTP control RPC server
- Local security controls for pairing, approval, path handling, webhook signatures, and safer bash execution

## Gap To OpenClaw

Current OpenClaw is broader in these areas:

- Gateway-first control plane and dashboard/WebChat UI
- Node/device orchestration and companion apps
- Much larger channel matrix
- Browser, canvas, voice, and media surfaces as first-class platform features
- Skills/plugin lifecycle and hosted marketplace flows
- Nix/Docker/onboarding-driven install paths
- Deeper platform security posture checks

OpenWolf should only adopt these features when the public support contract, docs, and security model are ready.

## Gap To Hermes Agent

Current Hermes Agent is broader in these areas:

- Self-improving skill loop and skill creation from experience
- Context files, checkpointing, and richer conversation recall workflows
- Terminal backend abstraction for local, SSH, containers, and serverless environments
- MCP-oriented extension story
- Batch/research/RL tooling
- Provider routing, fallback providers, and credential-pool workflows

OpenWolf already overlaps on memory, tools, cron-like scheduling, messaging, and subagents, but it does not yet implement the Hermes learning loop as a first-class subsystem.

## Gap To Private TinyClaw Runtime

The private TinyClaw runtime is operationally broader than this public OpenWolf repo. High-signal candidates to promote publicly, after review and sanitization:

1. Public-safe lint and release gates.
2. Config validation command.
3. Channel status/capability/resolve commands.
4. First-class skills catalog commands.
5. Secret reference lifecycle commands.
6. Agent route binding commands.
7. Richer subagent show/wait/merge/cancel workflows.
8. Google Chat and broader `serve` channel support.
9. Public dashboard/control-plane docs if the security posture is ready.

Do not copy private TinyClaw docs or code wholesale. Promote features through small PRs with public examples, tests, and a private-data review.
