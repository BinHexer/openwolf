# OpenWolf Deployment-Varianten: A (eine Instanz) vs B (mehrere Container)

Dieses Dokument beschreibt zwei belastbare Betriebsmodelle für OpenWolf und ist als Operator- und Agent-Runbook gedacht.

- Variante A: Eine OpenWolf-Instanz mit mehreren Agents/Teams.
- Variante B: Mehrere OpenWolf-Instanzen als separate Docker-Container.

Wenn intern von "TinyCloud-Instanz" gesprochen wird, ist im OpenWolf-Kontext in der Regel eine laufende OpenWolf-Runtime (`openwolf serve`) gemeint.

## Begriffe

- Instanz: Ein laufender OpenWolf-Prozess.
- Agent: Konfigurierte Rolle mit Profil und SOUL.
- Team: Orchestrierung mehrerer Agents.
- Profil: Definiert Prompt, Tools und Sicherheitsregeln.
- Harte Isolation: Trennung auf Prozess-/Container-Ebene.

## Entscheidungs-Matrix

| Kriterium | Variante A | Variante B |
|---|---|---|
| Setup-Aufwand | niedrig | mittel bis hoch |
| Ressourcenverbrauch | niedrig | höher |
| Blast Radius | höher (ein Prozess) | kleiner (pro Container) |
| Update-Strategie | ein Update für alle | pro Instanz separat |
| Security-Isolation | logisch | hart |
| Geeignet für | kleine/mittlere Bot-Fleet | Mandanten-/Sicherheits-Trennung |

## Variante A: Eine Instanz, mehrere Agents

### Architektur

- Ein Prozess startet alle aktivierten Channels (`openwolf serve`).
- Mehrere Agents laufen in derselben Runtime.
- Teams orchestrieren Agent-Ketten/Fanout.

Wichtige Laufzeitfakten:

- Agent-Binding erzwingt das Agent-Profil und sperrt `/profile` für diese Session.
- SOUL wird pro Agent in den Systemprompt injiziert.
- Sessions speichern `agentId`/`teamId` als Metadaten.

### Isolation in Variante A

Was getrennt ist:

- SOUL-Dateien pro Agent.
- Agent-Memory-Pfad (bei agentgebundenen Runs).
- Session-Identität (`agentId`, `teamId`) und Profil-Lock.

Was nicht hart getrennt ist:

- Datei-Tools und Bash laufen auf globalem `workspaceRoot`.
- Ein Prozessabsturz betrifft alle Agents.

Konsequenz:

- Variante A ist schnell und effizient, aber keine harte Sicherheitsisolation zwischen Agents.

### Referenzkonfiguration für Variante A

Die folgende Konfiguration zeigt:

- mehrere Profiles mit unterschiedlichen Modellen/Tools,
- mehrere Agents mit eigener SOUL,
- Team-Orchestrierung,
- Channel-Defaults,
- Control-Server für Operations.

```json
{
  "workspaceRoot": "/var/lib/openwolf/workspace",
  "llm": { "provider": "openai", "model": "gpt-4o-mini", "thinkingLevel": "off" },
  "sessions": {
    "rootDir": "/var/lib/openwolf/sessions",
    "pruning": { "reserveTokens": 8192, "keepLastTurns": 10, "maxSummaryChars": 12000, "summaryChunkChars": 20000 }
  },
  "profiles": {
    "default": "ops",
    "items": {
      "ops": {
        "systemPrompt": "Du bist der Operations-Agent. Arbeite nur in /var/lib/openwolf/workspace/agents/ops.",
        "llm": { "provider": "openai", "model": "gpt-4.1-mini", "thinkingLevel": "low" },
        "tools": { "read": true, "write": true, "edit": true, "bash": true, "grep": true, "ls": true, "email": false, "web_search": true, "web_fetch": true, "memory": true, "tts": false, "telephony": false, "sessions_spawn": false },
        "bashPolicy": { "allowDangerous": false }
      },
      "writer": {
        "systemPrompt": "Du bist der Writing-Agent. Arbeite nur in /var/lib/openwolf/workspace/agents/writer.",
        "llm": { "provider": "openai", "model": "gpt-4.1", "thinkingLevel": "off" },
        "tools": { "read": true, "write": true, "edit": true, "bash": false, "grep": true, "ls": true, "email": false, "web_search": true, "web_fetch": true, "memory": true, "tts": false, "telephony": false, "sessions_spawn": false },
        "bashPolicy": { "allowDangerous": false }
      },
      "reviewer": {
        "systemPrompt": "Du bist der Reviewer-Agent.",
        "llm": { "provider": "openai", "model": "gpt-4o-mini", "thinkingLevel": "off" },
        "tools": { "read": true, "write": false, "edit": false, "bash": false, "grep": true, "ls": true, "email": false, "web_search": true, "web_fetch": true, "memory": true, "tts": false, "telephony": false, "sessions_spawn": false },
        "bashPolicy": { "allowDangerous": false }
      }
    }
  },
  "agents": {
    "items": {
      "ops": { "name": "Ops Agent", "profile": "ops", "soulPath": "/var/lib/openwolf/souls/ops.md" },
      "writer": { "name": "Writer Agent", "profile": "writer", "soulPath": "/var/lib/openwolf/souls/writer.md" },
      "reviewer": { "name": "Reviewer Agent", "profile": "reviewer", "soulPath": "/var/lib/openwolf/souls/reviewer.md" }
    },
    "defaults": {
      "subagents": { "maxSpawnDepth": 2, "maxChildrenPerAgent": 5 }
    }
  },
  "teams": {
    "items": {
      "content-team": {
        "name": "Content Team",
        "agents": ["writer", "reviewer"],
        "leader": "writer",
        "mode": "hierarchical",
        "maxChainDepth": 5,
        "maxFanoutWidth": 3
      }
    }
  },
  "telegram": {
    "accounts": {
      "default": {
        "token": "TELEGRAM_BOT_TOKEN",
        "allowUserIds": [123456789]
      }
    },
    "defaultAccountId": "default"
  },
  "discord": {
    "accounts": {
      "ops": {
        "enabled": true,
        "token": "DISCORD_BOT_TOKEN",
        "applicationId": "DISCORD_APP_ID",
        "defaultAgentId": "ops"
      }
    },
    "defaultAccountId": "ops"
  },
  "channels": {
    "defaultTo": {
      "telegram": "123456789"
    },
    "modelByChannel": {
      "telegram": "openai/gpt-4.1-mini"
    },
    "teams": {
      "enabled": true,
      "botToken": "TEAMS_BOT_TOKEN",
      "appId": "TEAMS_APP_ID",
      "tenantId": "TEAMS_TENANT_ID",
      "secret": "TEAMS_APP_SECRET",
      "requireMentionInChannels": true,
      "sessionKeyMode": "legacy_conversation",
      "privateChannelPolicy": "unsupported"
    }
  },
  "senderPairing": { "enabled": true, "requireApproval": true },
  "outboundPolicy": {
    "enabled": true,
    "channels": { "telegram": ["123456789"] }
  },
  "controlServer": {
    "enabled": true,
    "host": "127.0.0.1",
    "port": 9100,
    "readToken": "replace-read-token",
    "writeToken": "replace-write-token",
    "allowCidrs": ["127.0.0.1/32"]
  },
  "updates": {
    "channel": "stable",
    "allowPrerelease": false,
    "npmPrefix": "/var/lib/openwolf/.local",
    "registry": "https://npm.pkg.github.com",
    "auto": { "enabled": false }
  }
}
```

### Start/Stop/Health (Variante A)

Empfohlen auf Servern:

```bash
sudo systemctl enable --now openwolf
sudo systemctl status openwolf
sudo journalctl -u openwolf -f
```

Teams-Hinweise (betrieblich):
- OpenWolf nutzt in Teams Bot-App-Credentials (kein User-OAuth für Channel-Auth).
- `privateChannelPolicy: "unsupported"` blockiert Private/Shared-Channel-Dialoge explizit.
- Proaktive Teams-Sends funktionieren nur für bereits in dieser Runtime gesehene Konversationen.

Verifikation:

```bash
openwolf --config /etc/openwolf/config.json capabilities --json
openwolf --config /etc/openwolf/config.json health --deep --json
openwolf --config /etc/openwolf/config.json doctor --deep --json
```

### Operator-Playbook (Variante A)

1. Agent-Liste prüfen: `openwolf agent list`.
2. Team-Definition prüfen: `openwolf team list`.
3. SOUL-Dateien initialisieren: `openwolf agent init <agentId>`.
4. Team-Ende-zu-Ende testen: `openwolf team run <teamId> "<ziel>"`.
5. Channel-Routing testen:
   - Telegram/Discord Chat öffnen.
   - aktiven Agent setzen (`/use <agentId>` oder UI-Äquivalent).
   - `/whoami` prüfen.
6. Sicherheitsbaseline prüfen:
   - `senderPairing.requireApproval=true`
   - `outboundPolicy.enabled=true`
   - `controlServer.host=127.0.0.1`
   - getrennte `readToken`/`writeToken`

### Update-Strategie (Variante A)

Check:

```bash
openwolf --config /etc/openwolf/config.json update --check --json --non-interactive
```

Install:

```bash
openwolf --config /etc/openwolf/config.json update --install --version <version> --auto --non-interactive --backup --json
sudo systemctl restart openwolf
```

Rollback:

```bash
openwolf --config /etc/openwolf/config.json update --rollback <version> --auto --non-interactive --backup --json
sudo systemctl restart openwolf
```

Hinweis:

- Update/Restart laufen operativ über CLI + Service-Manager.
- Das aktuelle Control-RPC ist für Status/Dispatch gedacht, nicht für Package-Lifecycle (`update`/`restart`).

## Variante B: Mehrere Docker-Container (mehrere Instanzen)

### Architektur

- Pro Container genau eine OpenWolf-Instanz.
- Jede Instanz hat eigene Config, eigene Volumes, eigene Secrets, eigene Ports.
- Jede Instanz kann intern weiterhin mehrere Agents/Teams enthalten.

### Wann Variante B die richtige Wahl ist

- Trennung nach Kunde/Projekt/Team.
- Unterschiedliche Release-Zyklen.
- Unterschiedliche Security-Policy pro Bot.
- Minimierung des Blast Radius.

### Wichtig: aktueller Stand im Repo

- Es gibt derzeit kein offizielles Dockerfile/Compose im Repository.
- Dieses Kapitel liefert eine Referenz-Implementierung, die ihr als Startpunkt übernehmen könnt.

### Referenz-Dockerfile (aus Source bauen)

Datei `Dockerfile` (Beispiel):

```dockerfile
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:22-bookworm-slim
RUN useradd --system --create-home --home /var/lib/openwolf --shell /usr/sbin/nologin openwolf
WORKDIR /srv/openwolf
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
USER openwolf
ENTRYPOINT ["node", "dist/bin/openwolf.js"]
CMD ["--config", "/etc/openwolf/config.json", "serve"]
```

### Referenz docker-compose für zwei Bots

Datei `docker-compose.yml` (Beispiel):

```yaml
services:
  openwolf_ops:
    build: .
    container_name: openwolf_ops
    restart: unless-stopped
    env_file:
      - /srv/openwolf/instances/ops/openwolf.env
    command: ["--config", "/etc/openwolf/config.json", "serve"]
    volumes:
      - /srv/openwolf/instances/ops/config.json:/etc/openwolf/config.json:ro
      - /srv/openwolf/instances/ops/workspace:/var/lib/openwolf/workspace
      - /srv/openwolf/instances/ops/sessions:/var/lib/openwolf/sessions
      - /srv/openwolf/instances/ops/logs:/var/log/openwolf
    ports:
      - "19101:9100"
      - "13001:3001"

  openwolf_writer:
    build: .
    container_name: openwolf_writer
    restart: unless-stopped
    env_file:
      - /srv/openwolf/instances/writer/openwolf.env
    command: ["--config", "/etc/openwolf/config.json", "serve"]
    volumes:
      - /srv/openwolf/instances/writer/config.json:/etc/openwolf/config.json:ro
      - /srv/openwolf/instances/writer/workspace:/var/lib/openwolf/workspace
      - /srv/openwolf/instances/writer/sessions:/var/lib/openwolf/sessions
      - /srv/openwolf/instances/writer/logs:/var/log/openwolf
    ports:
      - "19102:9100"
      - "13002:3001"
```

Hinweise:

- `controlServer.port` in den Configs kann intern 9100 bleiben, solange die Container getrennt sind.
- Externe Host-Ports müssen pro Instanz unterschiedlich sein.
- Webhook-Ports (z. B. Telegram) müssen pro Instanz eindeutig geroutet werden.

### Minimales Instanz-Verzeichnislayout auf Host

```text
/srv/openwolf/instances/
  ops/
    config.json
    openwolf.env
    workspace/
    sessions/
    logs/
  writer/
    config.json
    openwolf.env
    workspace/
    sessions/
    logs/
```

### Operator-Playbook (Variante B)

1. Für jede Instanz eigenes Verzeichnis, eigenes `config.json`, eigenes `openwolf.env` anlegen.
2. Pro Instanz eindeutige Tokens/Credentials vergeben.
3. Pro Instanz Webhook-/Control-Port-Routing definieren.
4. Container starten: `docker compose up -d`.
5. Health prüfen:
   - `docker ps`
   - `docker logs <container> --tail 200`
   - `curl http://127.0.0.1:<mapped-control-port>/health`
6. Chat-Flows testen (`/whoami`, Agent-Wechsel, Team-Run).

### Update-Strategie (Variante B)

Empfohlen:

- Container-Image neu bauen/taggen.
- Canary-Container zuerst aktualisieren.
- Erst bei sauberem `health/doctor/security-audit` weitere Container ausrollen.

Beispiel:

```bash
docker compose build
docker compose up -d
docker compose ps
```

Nicht empfohlen:

- `openwolf update` innerhalb laufender Container als Primärstrategie.
- Grund: image-basierte Rollouts sind reproduzierbarer.

### Was mit Containern typischerweise nicht 1:1 gilt

- Die systemd-Timer aus `deploy/systemd/*` gelten nur auf systemd-Hosts.
- Das Auto-Update-Skript nutzt `systemctl`; das passt nicht zu klassischen Container-Setups.

Hinweis:

- Auch in Variante B sollte Package-Lifecycle außerhalb der Instanz orchestriert werden (Build/Deploy), nicht über Control-RPC.

## SOP für Operator-Agents

### SOP A (eine Instanz)

1. Config laden und validieren.
2. `openwolf capabilities --json` ausführen und Channels/Tools prüfen.
3. `openwolf agent list` und `openwolf team list` prüfen.
4. `openwolf team run <teamId> "<smoke goal>"` ausführen.
5. `openwolf health --deep --json` ausführen.
6. Nur bei `status=ok|degraded` und ohne kritische Findings weiter.
7. Bei Update:
   - `openwolf update --check --json --non-interactive`
   - Install/rollback nach Freigabe
   - `systemctl restart openwolf`
8. Nach Restart erneut `doctor --deep` und `security-audit --deep`.

### SOP B (mehrere Container)

1. Für jede Instanz eindeutige Config/Secrets/Ports prüfen.
2. Image bauen und nur Canary-Instanz aktualisieren.
3. Canary prüfen:
   - Container läuft stabil
   - `/health` erreichbar
   - `doctor --deep` und `security-audit --deep` sauber
4. Nur bei erfolgreicher Canary restliche Instanzen batchweise ausrollen.
5. Bei Fehlern:
   - Canary auf vorheriges Image zurückrollen
   - Rollout stoppen
6. Keine In-Place-Package-Upgrades im Container als Standardverfahren.

## Gemeinsame Security-Baseline (A und B)

1. `bashPolicy.allowDangerous=false` in allen produktiven Profilen.
2. `senderPairing.enabled=true` und `senderPairing.requireApproval=true`.
3. `outboundPolicy.enabled=true` mit expliziten Empfänger-Listen.
4. `controlServer.host=127.0.0.1`, separate `readToken`/`writeToken`, enge `allowCidrs`.
5. Regelmäßige Checks:
   - `openwolf health --deep`
   - `openwolf doctor --deep`
   - `openwolf security-audit --deep`

## Empfehlung

- Startet mit Variante A, wenn ihr schnell produktiv werden wollt.
- Wechselt auf Variante B, sobald Mandanten-/Security-Trennung oder unabhängige Releases notwendig werden.
- Mischform ist üblich: mehrere Container, und innerhalb jedes Containers mehrere Agents/Teams.
