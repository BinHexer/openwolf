# OpenWolf Production Deployment

This runbook uses `systemd` and a public npm package install as the default production path.

- Primary deployment mode: public npm package (`@hxr/openwolf`) installed into a service-user prefix.
- Fallback deployment mode: git checkout + local build (documented near the end).

## 1) Prerequisites

- Linux host with `systemd`
- Node.js `>=22`
- `npm`
- Optional: `cloudflared` (Telegram webhook ingress)
- Optional: `tailscale` (private operator access)

## 2) Create service user and directories

```bash
sudo useradd --system --create-home --home /var/lib/openwolf --shell /usr/sbin/nologin openwolf || true
sudo mkdir -p /var/lib/openwolf/.local /var/lib/openwolf/workspace /var/log/openwolf /etc/openwolf
sudo chown -R openwolf:openwolf /var/lib/openwolf /var/log/openwolf
sudo chmod 750 /etc/openwolf
```

## 3) Optional npm auth for private mirrors

Public npm installs do not need auth. If you deploy through an authenticated mirror, use a dedicated read token per host and do not share one token across all hosts.

For public npm, this file can be omitted. For authenticated mirrors, create `/var/lib/openwolf/.npmrc` (owned by `openwolf`, mode `600`):

```ini
registry=https://registry.npmjs.org/
# Optional private mirror only: configure npm auth syntax for your mirror.
```

```bash
sudo chown openwolf:openwolf /var/lib/openwolf/.npmrc
sudo chmod 600 /var/lib/openwolf/.npmrc
```

## 4) Install OpenWolf package (user-global prefix)

```bash
sudo -u openwolf npm install -g \
  --prefix /var/lib/openwolf/.local \
  @hxr/openwolf@latest
```

Binary path after install:

- `/var/lib/openwolf/.local/bin/openwolf`

## 5) Configure OpenWolf

Create `/etc/openwolf/config.json` (permissions `600`, owner `openwolf`).

Recommended production fields:

```json
{
  "workspaceRoot": "/var/lib/openwolf/workspace",
  "profiles": {
    "default": "coder",
    "items": {
      "coder": {
        "systemPrompt": "You are a helpful coding assistant.",
        "tools": {
          "read": true,
          "write": true,
          "edit": true,
          "bash": true,
          "grep": true,
          "ls": true,
          "memory": true,
          "telephony": false
        },
        "bashPolicy": { "allowDangerous": false }
      }
    }
  },
  "updates": {
    "channel": "stable",
    "allowPrerelease": false,
    "npmPrefix": "/var/lib/openwolf/.local",
    "registry": "https://registry.npmjs.org",
    "auto": {
      "enabled": false,
      "schedule": "hourly"
    }
  },
  "senderPairing": {
    "enabled": true,
    "requireApproval": true
  },
  "outboundPolicy": {
    "enabled": true,
    "channels": {
      "telegram": ["123456789"]
    }
  },
  "channels": {
    "defaultTo": {
      "telegram": "123456789"
    },
    "modelByChannel": {
      "telegram": "openai/gpt-4.1-mini"
    }
  },
  "security": {
    "ownerDisplaySecret": "set-a-long-random-secret"
  },
  "controlServer": {
    "enabled": true,
    "port": 9100,
    "readToken": "replace-with-long-random-read-token",
    "writeToken": "replace-with-long-random-write-token",
    "allowCidrs": ["127.0.0.1/32"],
    "runStatePath": "/var/lib/openwolf/control-runs.json",
    "environment": "production",
    "cors": false
  },
  "daemon": {
    "logDir": "/var/log/openwolf"
  }
}
```

Create `/etc/openwolf/openwolf.env` from `deploy/systemd/openwolf.env.example`, then set host-specific values.

```bash
sudo install -o openwolf -g openwolf -m 600 deploy/systemd/openwolf.env.example /etc/openwolf/openwolf.env
sudoedit /etc/openwolf/openwolf.env
# Optional only when using an authenticated package mirror:
# NODE_AUTH_TOKEN=<READ_ONLY_PACKAGE_TOKEN_FOR_THIS_HOST>
# Autonomous updater defaults:
# OPENWOLF_AUTO_UPDATE_CHANNEL=stable
# OPENWOLF_AUTO_UPDATE_GATE_TIMEOUT_SEC=90
# OPENWOLF_AUTO_UPDATE_COOLDOWN_SEC=7200
sudo chown openwolf:openwolf /etc/openwolf/config.json /etc/openwolf/openwolf.env
sudo chmod 600 /etc/openwolf/config.json /etc/openwolf/openwolf.env
```

## 6) Install and start systemd service

Copy `deploy/systemd/openwolf.service` to `/etc/systemd/system/openwolf.service`, then:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now openwolf
sudo systemctl status openwolf
```

Operational commands:

```bash
sudo systemctl restart openwolf
sudo systemctl stop openwolf
sudo journalctl -u openwolf -f
# proactive delivery with default target fallback
sudo -u openwolf /var/lib/openwolf/.local/bin/openwolf --config /etc/openwolf/config.json deliver telegram "health check ping"
```

## 7) Verify health and security

```bash
sudo -u openwolf /var/lib/openwolf/.local/bin/openwolf --config /etc/openwolf/config.json doctor --deep
sudo -u openwolf /var/lib/openwolf/.local/bin/openwolf --config /etc/openwolf/config.json security-audit --deep
```

Control-plane checks:

```bash
curl -s http://127.0.0.1:9100/health
curl -s -H "Authorization: Bearer <READ_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"id":"1","method":"node.health","params":{}}' \
  http://127.0.0.1:9100/rpc
```

## 8) Update and rollback (pinned, staged-friendly)

### Check

```bash
sudo -u openwolf /var/lib/openwolf/.local/bin/openwolf \
  --config /etc/openwolf/config.json \
  update --check --json --non-interactive
```

Exit code `20` means an update is available.

### Install specific version

```bash
sudo -u openwolf /var/lib/openwolf/.local/bin/openwolf \
  --config /etc/openwolf/config.json \
  update --install --version 0.1.1 --auto --non-interactive --backup --json
sudo systemctl restart openwolf
```

### Rollback

```bash
sudo -u openwolf /var/lib/openwolf/.local/bin/openwolf \
  --config /etc/openwolf/config.json \
  update --rollback 0.1.0 --auto --non-interactive --backup --json
sudo systemctl restart openwolf
```

## 9) Optional local update-check timer (disabled by default)

This timer only checks availability; it does not auto-install. Keep this enabled on non-canary hosts.

```bash
sudo cp deploy/systemd/openwolf-update.service /etc/systemd/system/
sudo cp deploy/systemd/openwolf-update.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now openwolf-update.timer
sudo systemctl list-timers openwolf-update.timer
```

## 10) Optional autonomous auto-install timer (safe staged rollout, disabled by default)

Install script + unit/timer:

```bash
sudo install -D -m 755 scripts/openwolf-auto-update.sh /var/lib/openwolf/scripts/openwolf-auto-update.sh
sudo chown openwolf:openwolf /var/lib/openwolf/scripts/openwolf-auto-update.sh
sudo cp deploy/systemd/openwolf-auto-update.service /etc/systemd/system/
sudo cp deploy/systemd/openwolf-auto-update.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now openwolf-auto-update.timer
sudo systemctl list-timers openwolf-auto-update.timer
```

Rollback behavior:

- Auto-install should run with backup + restart gating.
- If post-install gate checks fail before `OPENWOLF_AUTO_UPDATE_GATE_TIMEOUT_SEC`, the updater rolls back to the previous pinned version and restarts `openwolf`.
- If rollback also fails, the unit exits non-zero and waits `OPENWOLF_AUTO_UPDATE_COOLDOWN_SEC` before retrying.

Canary rollout guidance:

1. Keep `openwolf-update.timer` enabled fleet-wide.
2. Enable `openwolf-auto-update.timer` on one low-risk canary VPS only.
3. Watch `journalctl -u openwolf-auto-update.service -n 200 --no-pager` for at least one full timer window.
4. Expand gradually (one VPS group at a time) after clean canary runs.

## 11) Fallback: git-based deployment

If npm package install is unavailable:

```bash
sudo mkdir -p /opt/openwolf
sudo chown openwolf:openwolf /opt/openwolf
sudo -u openwolf git clone <YOUR_REPO_URL> /opt/openwolf
cd /opt/openwolf
sudo -u openwolf npm ci
sudo -u openwolf npm run build
```

Then use a service unit with:

- `WorkingDirectory=/opt/openwolf`
- `ExecStart=/usr/bin/node /opt/openwolf/dist/bin/openwolf.js --config /etc/openwolf/config.json serve`

Keep this as emergency fallback only.

## Telegram webhooks (Cloudflare Tunnel)

1. Configure cloudflared ingress on OpenWolf host:

```yaml
# /etc/cloudflared/config.yml
tunnel: <tunnel-uuid>
credentials-file: /etc/cloudflared/<tunnel-uuid>.json
ingress:
  - hostname: tg.example.com
    service: http://127.0.0.1:3001
  - service: http_status:404
```

2. Route and run tunnel:

```bash
cloudflared tunnel create openwolf
cloudflared tunnel route dns openwolf tg.example.com
sudo systemctl enable --now cloudflared
```

3. Configure Telegram webhook in `/etc/openwolf/config.json` and restart service.

## Operator laptop access (recommended)

Use Tailscale SSH forwarding and keep `controlServer.allowCidrs` loopback-only.

```bash
tailscale ssh <linux-user>@<openwolf-host> \
  -L 13000:127.0.0.1:3000 \
  -L 19100:127.0.0.1:9100
```

Open:

- Dashboard: `http://127.0.0.1:13000`
- Control API: `http://127.0.0.1:19100`
