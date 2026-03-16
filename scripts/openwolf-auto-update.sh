#!/usr/bin/env bash
set -uo pipefail

PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"

OPENWOLF_USER="${OPENWOLF_USER:-openwolf}"
OPENWOLF_BIN="${OPENWOLF_BIN:-/var/lib/openwolf/.local/bin/openwolf}"
OPENWOLF_CONFIG="${OPENWOLF_CONFIG:-/etc/openwolf/config.json}"
OPENWOLF_SERVICE_NAME="${OPENWOLF_SERVICE_NAME:-openwolf}"
OPENWOLF_AUTO_UPDATE_CHANNEL="${OPENWOLF_AUTO_UPDATE_CHANNEL:-${OPENWOLF_UPDATE_CHANNEL:-stable}}"
OPENWOLF_AUTO_UPDATE_GATE_TIMEOUT_SEC="${OPENWOLF_AUTO_UPDATE_GATE_TIMEOUT_SEC:-${OPENWOLF_HEALTH_TIMEOUT_SECONDS:-90}}"
OPENWOLF_ROLLBACK_HEALTH_TIMEOUT_SECONDS="${OPENWOLF_ROLLBACK_HEALTH_TIMEOUT_SECONDS:-30}"
OPENWOLF_AUTO_UPDATE_COOLDOWN_SEC="${OPENWOLF_AUTO_UPDATE_COOLDOWN_SEC:-${OPENWOLF_FAIL_TARGET_COOLDOWN_SECONDS:-7200}}"
OPENWOLF_UPDATE_STATE_FILE="${OPENWOLF_UPDATE_STATE_FILE:-/var/lib/openwolf/update-state.json}"
OPENWOLF_UPDATE_LOCK_FILE="${OPENWOLF_UPDATE_LOCK_FILE:-/var/lib/openwolf/update.lock}"

RESULT=""
ROLLBACK_PERFORMED="false"
FROM_VERSION=""
TO_VERSION=""
LAST_ERROR=""
HEALTH_URL="http://127.0.0.1:9100/health"
RPC_URL="http://127.0.0.1:9100/rpc"
CONTROL_TOKEN=""
COOLDOWN_REASON=""

now_utc() {
  date -u +"%Y-%m-%dT%H:%M:%SZ"
}

log() {
  printf '[%s] %s\n' "$(now_utc)" "$*"
}

log_error() {
  printf '[%s] ERROR: %s\n' "$(now_utc)" "$*" >&2
}

sanitize_error() {
  local value="${1:-}"
  value="${value//$'\n'/ }"
  value="${value//$'\r'/ }"
  printf '%s' "$value"
}

write_state() {
  local from_version="${1:-}"
  local to_version="${2:-}"
  local result="${3:-unknown}"
  local rollback_performed="${4:-false}"
  local error_message="${5:-}"
  local attempted_at

  attempted_at="$(now_utc)"

  if ! node - "$OPENWOLF_UPDATE_STATE_FILE" "$attempted_at" "$from_version" "$to_version" "$result" "$rollback_performed" "$error_message" <<'NODE'
const fs = require("fs");
const path = require("path");

const [
  stateFile,
  lastAttemptAt,
  fromVersion,
  toVersion,
  result,
  rollbackPerformed,
  error,
] = process.argv.slice(2);

const payload = {
  lastAttemptAt,
  fromVersion: fromVersion || null,
  toVersion: toVersion || null,
  result: result || "unknown",
  rollbackPerformed: rollbackPerformed === "true",
  error: error || null,
};

const dir = path.dirname(stateFile);
fs.mkdirSync(dir, { recursive: true });

const tmpFile = `${stateFile}.tmp`;
fs.writeFileSync(tmpFile, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
fs.renameSync(tmpFile, stateFile);
NODE
  then
    log_error "Failed to write state JSON at ${OPENWOLF_UPDATE_STATE_FILE}."
    return 1
  fi

  return 0
}

run_openwolf_as_user() {
  local user_home

  user_home="$(getent passwd "$OPENWOLF_USER" 2>/dev/null | cut -d: -f6)"
  if [[ -z "$user_home" ]]; then
    user_home="/var/lib/${OPENWOLF_USER}"
  fi

  runuser -u "$OPENWOLF_USER" -- env -i \
    HOME="$user_home" \
    USER="$OPENWOLF_USER" \
    LOGNAME="$OPENWOLF_USER" \
    PATH="/var/lib/openwolf/.local/bin:/usr/local/bin:/usr/bin:/bin" \
    NODE_AUTH_TOKEN="${NODE_AUTH_TOKEN:-}" \
    OPENWOLF_NPM_PREFIX="${OPENWOLF_NPM_PREFIX:-}" \
    OPENWOLF_NPM_REGISTRY="${OPENWOLF_NPM_REGISTRY:-}" \
    OPENWOLF_CONFIG_PATH="$OPENWOLF_CONFIG" \
    "$OPENWOLF_BIN" --config "$OPENWOLF_CONFIG" "$@"
}

parse_update_report() {
  node <<'NODE'
const fs = require("fs");

const raw = fs.readFileSync(0, "utf8");
const text = raw.trim();

if (!text) {
  process.stderr.write("empty update output\n");
  process.exit(1);
}

function parseJson(input) {
  try {
    return JSON.parse(input);
  } catch {
    const start = input.indexOf("{");
    const end = input.lastIndexOf("}");
    if (start < 0 || end <= start) {
      throw new Error("no JSON object found in update output");
    }
    return JSON.parse(input.slice(start, end + 1));
  }
}

let report;
try {
  report = parseJson(text);
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}

const currentVersion = typeof report.currentVersion === "string" ? report.currentVersion.trim() : "";
let targetVersion = "";
if (typeof report.targetVersion === "string" && report.targetVersion.trim()) {
  targetVersion = report.targetVersion.trim();
} else if (typeof report.latestVersion === "string" && report.latestVersion.trim()) {
  targetVersion = report.latestVersion.trim();
}
const updateAvailable = report.updateAvailable === true ? "true" : "false";
const status = typeof report.status === "string" ? report.status : "";
const error = typeof report.error === "string" ? report.error.replace(/\r?\n/g, " ") : "";

process.stdout.write(`${currentVersion}\n${targetVersion}\n${updateAvailable}\n${status}\n${error}\n`);
NODE
}

load_control_probe_settings() {
  local parsed
  local settings

  if ! parsed="$(node - "$OPENWOLF_CONFIG" <<'NODE'
const fs = require("fs");

const configPath = process.argv[2];
let cfg;
try {
  cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
} catch (err) {
  process.stderr.write(`failed to read config JSON: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}

const controlServer = cfg && typeof cfg === "object" && cfg.controlServer && typeof cfg.controlServer === "object"
  ? cfg.controlServer
  : {};

const rawHost = typeof controlServer.host === "string" && controlServer.host.trim()
  ? controlServer.host.trim()
  : "127.0.0.1";

const probeHost = ["0.0.0.0", "::", "[::]", "*"].includes(rawHost) ? "127.0.0.1" : rawHost;

let port = 9100;
if (typeof controlServer.port === "number" && Number.isInteger(controlServer.port) && controlServer.port > 0 && controlServer.port <= 65535) {
  port = controlServer.port;
} else if (typeof controlServer.port === "string" && /^\d+$/.test(controlServer.port)) {
  const parsedPort = Number(controlServer.port);
  if (parsedPort > 0 && parsedPort <= 65535) {
    port = parsedPort;
  }
}

let token = "";
for (const candidate of [controlServer.readToken, controlServer.writeToken, controlServer.token]) {
  if (typeof candidate === "string" && candidate.trim()) {
    token = candidate.trim();
    break;
  }
}

const urlHost = probeHost.includes(":") && !probeHost.startsWith("[") ? `[${probeHost}]` : probeHost;

process.stdout.write(`http://${urlHost}:${port}/health\n`);
process.stdout.write(`http://${urlHost}:${port}/rpc\n`);
process.stdout.write(`${token}\n`);
NODE
)"; then
    return 1
  fi

  mapfile -t settings <<<"$parsed"
  HEALTH_URL="${settings[0]:-http://127.0.0.1:9100/health}"
  RPC_URL="${settings[1]:-http://127.0.0.1:9100/rpc}"
  CONTROL_TOKEN="${settings[2]:-}"
  return 0
}

check_http_health() {
  local body

  if ! body="$(curl --silent --show-error --fail --max-time 4 "$HEALTH_URL" 2>/dev/null)"; then
    return 1
  fi

  if ! printf '%s' "$body" | node -e 'const fs = require("fs"); try { const obj = JSON.parse(fs.readFileSync(0, "utf8")); process.exit(obj && obj.ok === true ? 0 : 1); } catch { process.exit(1); }'; then
    return 1
  fi

  return 0
}

check_control_status() {
  local payload
  local response

  if [[ -z "$CONTROL_TOKEN" ]]; then
    return 1
  fi

  payload='{"id":"openwolf-auto-update","method":"control.status","params":{}}'

  if ! response="$(curl --silent --show-error --fail --max-time 6 \
      -H "Authorization: Bearer ${CONTROL_TOKEN}" \
      -H "Content-Type: application/json" \
      --data "$payload" \
      "$RPC_URL" 2>/dev/null)"; then
    return 1
  fi

  if ! printf '%s' "$response" | node -e 'const fs = require("fs"); try { const obj = JSON.parse(fs.readFileSync(0, "utf8")); if (!obj || obj.ok !== true || !obj.result || typeof obj.result.status !== "string") process.exit(1); process.exit(obj.result.status === "error" ? 1 : 0); } catch { process.exit(1); }'; then
    return 1
  fi

  return 0
}

wait_for_balanced_health() {
  local timeout_seconds="$1"
  local start_epoch
  local now_epoch
  local elapsed
  local active_ok
  local health_ok
  local control_ok

  start_epoch="$(date +%s)"

  while true; do
    active_ok=0
    health_ok=0
    control_ok=0

    if systemctl is-active --quiet "$OPENWOLF_SERVICE_NAME"; then
      active_ok=1
    fi
    if check_http_health; then
      health_ok=1
    fi
    if check_control_status; then
      control_ok=1
    fi

    if [[ "$active_ok" -eq 1 && "$health_ok" -eq 1 && "$control_ok" -eq 1 ]]; then
      log "Balanced health gate passed."
      return 0
    fi

    now_epoch="$(date +%s)"
    elapsed=$((now_epoch - start_epoch))
    if [[ "$elapsed" -ge "$timeout_seconds" ]]; then
      log_error "Balanced health gate timeout (${timeout_seconds}s). active=${active_ok} health=${health_ok} control=${control_ok}"
      return 1
    fi

    log "Waiting for balanced health gate: active=${active_ok} health=${health_ok} control=${control_ok} elapsed=${elapsed}s/${timeout_seconds}s"
    sleep 3
  done
}

wait_for_minimal_health() {
  local timeout_seconds="$1"
  local start_epoch
  local now_epoch
  local elapsed
  local active_ok
  local health_ok

  start_epoch="$(date +%s)"

  while true; do
    active_ok=0
    health_ok=0

    if systemctl is-active --quiet "$OPENWOLF_SERVICE_NAME"; then
      active_ok=1
    fi
    if check_http_health; then
      health_ok=1
    fi

    if [[ "$active_ok" -eq 1 && "$health_ok" -eq 1 ]]; then
      log "Minimal rollback health check passed."
      return 0
    fi

    now_epoch="$(date +%s)"
    elapsed=$((now_epoch - start_epoch))
    if [[ "$elapsed" -ge "$timeout_seconds" ]]; then
      log_error "Minimal rollback health check timeout (${timeout_seconds}s). active=${active_ok} health=${health_ok}"
      return 1
    fi

    log "Waiting for minimal rollback health: active=${active_ok} health=${health_ok} elapsed=${elapsed}s/${timeout_seconds}s"
    sleep 3
  done
}

should_skip_cooldown() {
  local target_version="$1"
  local parsed
  local fields

  COOLDOWN_REASON=""

  if [[ -z "$target_version" || ! -f "$OPENWOLF_UPDATE_STATE_FILE" ]]; then
    return 1
  fi

  if ! parsed="$(node - "$OPENWOLF_UPDATE_STATE_FILE" "$target_version" "$OPENWOLF_AUTO_UPDATE_COOLDOWN_SEC" <<'NODE'
const fs = require("fs");

const [statePath, targetVersion, cooldownSecondsRaw] = process.argv.slice(2);
const cooldownSeconds = Number(cooldownSecondsRaw) || 0;

let skip = false;
let reason = "";

try {
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  const result = typeof state.result === "string" ? state.result : "";
  const failed = result.startsWith("failed");
  const sameTarget = typeof state.toVersion === "string" && state.toVersion === targetVersion;
  const lastAttemptAt = typeof state.lastAttemptAt === "string" ? Date.parse(state.lastAttemptAt) : NaN;

  if (failed && sameTarget && Number.isFinite(lastAttemptAt) && cooldownSeconds > 0) {
    const ageSeconds = Math.floor((Date.now() - lastAttemptAt) / 1000);
    if (ageSeconds >= 0 && ageSeconds < cooldownSeconds) {
      skip = true;
      reason = `cooldown active for failed target ${targetVersion} (${ageSeconds}s/${cooldownSeconds}s)`;
    }
  }
} catch {
  // ignore parse issues and do not skip
}

process.stdout.write(`${skip ? "true" : "false"}\n${reason}\n`);
NODE
)"; then
    return 1
  fi

  mapfile -t fields <<<"$parsed"
  if [[ "${fields[0]:-false}" == "true" ]]; then
    COOLDOWN_REASON="${fields[1]:-cooldown active}"
    return 0
  fi

  return 1
}

finalize_and_exit() {
  local exit_code="$1"

  LAST_ERROR="$(sanitize_error "$LAST_ERROR")"
  write_state "$FROM_VERSION" "$TO_VERSION" "$RESULT" "$ROLLBACK_PERFORMED" "$LAST_ERROR" || true
  exit "$exit_code"
}

main() {
  local required_cmd
  local check_output
  local check_exit=0
  local check_fields_raw
  local check_fields
  local update_available
  local install_output
  local install_exit=0
  local install_fields_raw
  local install_fields
  local gate_error
  local rollback_output
  local rollback_exit=0

  if [[ "$(id -u)" -ne 0 ]]; then
    RESULT="failed_prereq"
    LAST_ERROR="script must run as root"
    log_error "$LAST_ERROR"
    finalize_and_exit 1
  fi

  for required_cmd in flock runuser systemctl curl node getent; do
    if ! command -v "$required_cmd" >/dev/null 2>&1; then
      RESULT="failed_prereq"
      LAST_ERROR="missing required command: ${required_cmd}"
      log_error "$LAST_ERROR"
      finalize_and_exit 1
    fi
  done

  if [[ ! -x "$OPENWOLF_BIN" ]]; then
    RESULT="failed_prereq"
    LAST_ERROR="openwolf binary is not executable: ${OPENWOLF_BIN}"
    log_error "$LAST_ERROR"
    finalize_and_exit 1
  fi

  if [[ ! -f "$OPENWOLF_CONFIG" ]]; then
    RESULT="failed_prereq"
    LAST_ERROR="missing config file: ${OPENWOLF_CONFIG}"
    log_error "$LAST_ERROR"
    finalize_and_exit 1
  fi

  mkdir -p "$(dirname "$OPENWOLF_UPDATE_LOCK_FILE")" "$(dirname "$OPENWOLF_UPDATE_STATE_FILE")"

  exec 9>"$OPENWOLF_UPDATE_LOCK_FILE"
  if ! flock -n 9; then
    log "Another updater run holds lock ${OPENWOLF_UPDATE_LOCK_FILE}; exiting."
    exit 0
  fi

  log "Auto-update start (channel=${OPENWOLF_AUTO_UPDATE_CHANNEL})."

  if [[ -z "${NODE_AUTH_TOKEN:-}" ]]; then
    RESULT="failed_prereq"
    LAST_ERROR="NODE_AUTH_TOKEN is required for private npm update checks/installs"
    log_error "$LAST_ERROR"
    finalize_and_exit 1
  fi

  check_output="$(run_openwolf_as_user update --check --json --non-interactive --channel "$OPENWOLF_AUTO_UPDATE_CHANNEL" 2>&1)"
  check_exit=$?
  log "Update check exit=${check_exit}."
  printf '%s\n' "$check_output"

  if ! check_fields_raw="$(printf '%s' "$check_output" | parse_update_report)"; then
    RESULT="failed_check"
    LAST_ERROR="could not parse update check JSON output"
    log_error "$LAST_ERROR"
    finalize_and_exit 1
  fi

  mapfile -t check_fields <<<"$check_fields_raw"
  FROM_VERSION="${check_fields[0]:-}"
  TO_VERSION="${check_fields[1]:-}"
  update_available="${check_fields[2]:-false}"

  if [[ "$check_exit" -eq 0 ]]; then
    RESULT="skipped_no_update"
    LAST_ERROR=""
    log "No update available."
    finalize_and_exit 0
  fi

  if [[ "$check_exit" -ne 20 ]]; then
    RESULT="failed_check"
    LAST_ERROR="update check failed with exit code ${check_exit}"
    log_error "$LAST_ERROR"
    finalize_and_exit 1
  fi

  if [[ "$update_available" != "true" ]]; then
    RESULT="failed_check"
    LAST_ERROR="check returned exit 20 but updateAvailable is not true"
    log_error "$LAST_ERROR"
    finalize_and_exit 1
  fi

  if [[ -z "$TO_VERSION" ]]; then
    RESULT="failed_check"
    LAST_ERROR="target version missing from update check output"
    log_error "$LAST_ERROR"
    finalize_and_exit 1
  fi

  if should_skip_cooldown "$TO_VERSION"; then
    RESULT="skipped_cooldown"
    LAST_ERROR="$COOLDOWN_REASON"
    log "$LAST_ERROR"
    finalize_and_exit 0
  fi

  log "Installing update target=${TO_VERSION} channel=${OPENWOLF_AUTO_UPDATE_CHANNEL}."
  install_output="$(run_openwolf_as_user update --install --auto --non-interactive --backup --json --channel "$OPENWOLF_AUTO_UPDATE_CHANNEL" 2>&1)"
  install_exit=$?
  log "Update install exit=${install_exit}."
  printf '%s\n' "$install_output"

  if [[ "$install_exit" -ne 0 ]]; then
    RESULT="failed_install"
    LAST_ERROR="update install failed with exit code ${install_exit}"
    log_error "$LAST_ERROR"
    finalize_and_exit 1
  fi

  if install_fields_raw="$(printf '%s' "$install_output" | parse_update_report)"; then
    mapfile -t install_fields <<<"$install_fields_raw"
    if [[ -n "${install_fields[1]:-}" ]]; then
      TO_VERSION="${install_fields[1]}"
    fi
  fi

  log "Restarting service ${OPENWOLF_SERVICE_NAME}."
  if ! systemctl restart "$OPENWOLF_SERVICE_NAME"; then
    gate_error="service restart failed after install"
  else
    gate_error=""
  fi

  if [[ -z "$gate_error" ]]; then
    if ! load_control_probe_settings; then
      gate_error="failed to read controlServer settings from ${OPENWOLF_CONFIG}"
    elif [[ -z "$CONTROL_TOKEN" ]]; then
      gate_error="missing control server token in config JSON"
    else
      log "Balanced health gate probe endpoints: ${HEALTH_URL}, ${RPC_URL}."
      if ! wait_for_balanced_health "$OPENWOLF_AUTO_UPDATE_GATE_TIMEOUT_SEC"; then
        gate_error="balanced health gate failed"
      fi
    fi
  fi

  if [[ -z "$gate_error" ]]; then
    RESULT="updated"
    LAST_ERROR=""
    log "Update applied successfully: ${FROM_VERSION} -> ${TO_VERSION}."
    finalize_and_exit 0
  fi

  log_error "Gate failure detected: ${gate_error}. Starting rollback to ${FROM_VERSION}."
  ROLLBACK_PERFORMED="true"

  if [[ -z "$FROM_VERSION" ]]; then
    RESULT="failed_rollback"
    LAST_ERROR="${gate_error}; current version unavailable for rollback"
    log_error "$LAST_ERROR"
    finalize_and_exit 1
  fi

  rollback_output="$(run_openwolf_as_user update --rollback "$FROM_VERSION" --auto --non-interactive --backup --json 2>&1)"
  rollback_exit=$?
  log "Rollback exit=${rollback_exit}."
  printf '%s\n' "$rollback_output"

  if [[ "$rollback_exit" -ne 0 ]]; then
    RESULT="failed_rollback"
    LAST_ERROR="${gate_error}; rollback command failed with exit code ${rollback_exit}"
    log_error "$LAST_ERROR"
    finalize_and_exit 1
  fi

  log "Restarting service ${OPENWOLF_SERVICE_NAME} after rollback."
  if ! systemctl restart "$OPENWOLF_SERVICE_NAME"; then
    RESULT="failed_rollback"
    LAST_ERROR="${gate_error}; rollback succeeded but service restart failed"
    log_error "$LAST_ERROR"
    finalize_and_exit 1
  fi

  if ! load_control_probe_settings; then
    log_error "Could not refresh controlServer settings for rollback health probe; using default health URL ${HEALTH_URL}."
  fi

  if ! wait_for_minimal_health "$OPENWOLF_ROLLBACK_HEALTH_TIMEOUT_SECONDS"; then
    RESULT="failed_rollback_health"
    LAST_ERROR="${gate_error}; rollback done but minimal health verify failed"
    log_error "$LAST_ERROR"
    finalize_and_exit 1
  fi

  RESULT="failed_health_gate_rolled_back"
  LAST_ERROR="$gate_error"
  log_error "Update failed health gate and was rolled back successfully."
  finalize_and_exit 1
}

main "$@"
