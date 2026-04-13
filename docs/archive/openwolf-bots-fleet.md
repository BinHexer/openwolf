# OpenWolf Fleet Contract for External Controllers

This document defines the operational contract for running OpenWolf across multiple VPS nodes managed by an external fleet controller.

## Scope

- OpenWolf nodes are independent runtimes.
- The external controller owns inventory, provisioning, staged rollout, and rollback.
- OpenWolf control RPC is used for observability and dispatch.
- Package/service lifecycle remains SSH-driven by default.

## 1) Node inventory model

Use one record per node:

```json
{
  "id": "fra1-canary-01",
  "host": "203.0.113.10",
  "sshUser": "ops",
  "sshPort": 22,
  "env": "production",
  "isCanary": true,
  "controlUrl": "http://127.0.0.1:9100/rpc",
  "controlReadToken": "...",
  "controlWriteToken": "...",
  "targetVersion": "0.1.1",
  "currentVersion": "0.1.0"
}
```

## 2) Provisioning flow

1. SSH bootstrap host (`openwolf` user, directories, `.npmrc`, config, env).
2. Install package with pinned version:
   - `npm install -g --prefix /var/lib/openwolf/.local @hxr/openwolf@<version>`
3. Install/start `systemd` service (`openwolf.service`).
4. Verify health gate:
   - `openwolf doctor --deep`
   - `openwolf security-audit --deep`
   - control RPC `node.health`

## 3) Rolling update flow (pinned + staged)

1. Select release target `<version>`.
2. Update canary subset first.
3. Run post-update gates:
   - local: `doctor --deep`, `security-audit --deep`
   - remote: `control.status`, `node.health`, `channels.status`
4. If canary passes, roll out remaining nodes in batches.
5. Abort rollout on threshold breach (error channels, failed checks, unreachable RPC).

## 4) Rollback flow

1. Determine previous known-good version.
2. On affected nodes:
   - `openwolf update --rollback <version> --auto --non-interactive --backup --json`
   - `systemctl restart openwolf`
3. Re-run health gates.

## 5) Controller checks and exit codes

Use `openwolf update --check --json --non-interactive`:

- `0`: up to date / success
- `20`: update available (no install performed)
- `21`: check failed
- `22`: install failed
- `23`: invalid arguments

## 6) Security posture

- Keep `controlServer.allowCidrs` minimal (`127.0.0.1/32` + tunnel access).
- Use separate `readToken` and `writeToken`.
- Store registry and control tokens outside source control.
- Prefer Tailscale or SSH tunnels for operator/control-plane access.

## 7) Future expansion

If needed, add a dedicated `update.*` authenticated control RPC method later. Until then, SSH-driven package lifecycle is the safer default.
