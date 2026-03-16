import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";

export type CronSchedule = {
  id: string;
  agentId: string;
  prompt: string;
  enabled: boolean;
  description?: string;

  // Schedule type: exactly one of these three should be set
  expression?: string;       // 5-field cron: minute hour dom month dow
  intervalMinutes?: number;  // "every N minutes" simple interval
  runAt?: string;            // ISO 8601 datetime for one-shot

  // Timezone support (IANA, e.g. "America/New_York")
  timezone?: string;

  // Runtime state (managed by CronRunner, not user-set)
  consecutiveErrors?: number;
  lastErrorAt?: number;
  lastRunAt?: number;
};

export type CronEvent = {
  type:
    | "cron_trigger"
    | "cron_done"
    | "cron_error"
    | "cron_auto_disable"
    | "cron_catchup"
    | "cron_oneshot_remove";
  scheduleId: string;
  agentId: string;
  timestamp: number;
  response?: string;
  error?: string;
};

export type ParsedCron = {
  minute: number[];
  hour: number[];
  dom: number[];
  month: number[];
  dow: number[];
};

/**
 * Parse a single cron field into an array of matching values.
 * Supports: *, specific numbers, comma-separated (1,5,10), ranges (1-5), steps (star/5, 1-10/2).
 */
function parseField(field: string, min: number, max: number, fieldName: string): number[] {
  const results = new Set<number>();

  for (const part of field.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) {
      throw new Error(`Invalid cron field "${fieldName}": empty segment in "${field}"`);
    }

    // Check for step syntax: base/step
    const slashIdx = trimmed.indexOf("/");
    let base: string;
    let step: number | undefined;

    if (slashIdx !== -1) {
      base = trimmed.slice(0, slashIdx);
      const stepStr = trimmed.slice(slashIdx + 1);
      step = Number(stepStr);
      if (!Number.isInteger(step) || step <= 0) {
        throw new Error(`Invalid cron field "${fieldName}": bad step value "${stepStr}" in "${trimmed}"`);
      }
    } else {
      base = trimmed;
    }

    let rangeStart: number;
    let rangeEnd: number;

    if (base === "*") {
      rangeStart = min;
      rangeEnd = max;
    } else if (base.includes("-")) {
      const dashIdx = base.indexOf("-");
      const lo = Number(base.slice(0, dashIdx));
      const hi = Number(base.slice(dashIdx + 1));
      if (!Number.isInteger(lo) || !Number.isInteger(hi)) {
        throw new Error(`Invalid cron field "${fieldName}": bad range "${base}"`);
      }
      if (lo < min || hi > max || lo > hi) {
        throw new Error(`Invalid cron field "${fieldName}": range ${lo}-${hi} out of bounds ${min}-${max}`);
      }
      rangeStart = lo;
      rangeEnd = hi;
    } else {
      const num = Number(base);
      if (!Number.isInteger(num) || num < min || num > max) {
        throw new Error(`Invalid cron field "${fieldName}": value "${base}" out of bounds ${min}-${max}`);
      }
      if (step !== undefined) {
        rangeStart = num;
        rangeEnd = max;
      } else {
        results.add(num);
        continue;
      }
    }

    const effectiveStep = step ?? 1;
    for (let i = rangeStart; i <= rangeEnd; i += effectiveStep) {
      results.add(i);
    }
  }

  if (results.size === 0) {
    throw new Error(`Invalid cron field "${fieldName}": resolved to empty set`);
  }

  return Array.from(results).sort((a, b) => a - b);
}

/**
 * Parse a 5-field cron expression: minute(0-59) hour(0-23) dom(1-31) month(1-12) dow(0-6).
 * Supports: *, specific numbers, comma-separated, ranges (1-5), steps (star/5, 1-10/2).
 * Throws on invalid expressions.
 */
export function parseCronExpression(expr: string): ParsedCron {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(`Invalid cron expression: expected 5 fields, got ${parts.length} in "${expr}"`);
  }

  return {
    minute: parseField(parts[0]!, 0, 59, "minute"),
    hour: parseField(parts[1]!, 0, 23, "hour"),
    dom: parseField(parts[2]!, 1, 31, "dom"),
    month: parseField(parts[3]!, 1, 12, "month"),
    dow: parseField(parts[4]!, 0, 6, "dow"),
  };
}

/**
 * Extract date components in a specific timezone using Intl.DateTimeFormat.
 * Returns { minute, hour, dom, month, dow } in the target timezone.
 */
function getDatePartsInTimezone(
  date: Date,
  timezone: string,
): { minute: number; hour: number; dom: number; month: number; dow: number } {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    minute: "numeric",
    day: "numeric",
    month: "numeric",
    weekday: "short",
    hour12: false,
  });
  const parts = formatter.formatToParts(date);

  let minute = 0;
  let hour = 0;
  let dom = 1;
  let month = 1;
  const dayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  let dow = 0;

  for (const p of parts) {
    if (p.type === "minute") minute = Number(p.value);
    else if (p.type === "hour") hour = Number(p.value);
    else if (p.type === "day") dom = Number(p.value);
    else if (p.type === "month") month = Number(p.value);
    else if (p.type === "weekday") dow = dayMap[p.value] ?? 0;
  }

  return { minute, hour, dom, month, dow };
}

/**
 * Check if the given date matches the parsed cron schedule.
 * Optionally accepts a timezone for the comparison.
 */
export function matchesCron(parsed: ParsedCron, date: Date, timezone?: string): boolean {
  let minute: number;
  let hour: number;
  let dom: number;
  let month: number;
  let dow: number;

  if (timezone) {
    const tp = getDatePartsInTimezone(date, timezone);
    minute = tp.minute;
    hour = tp.hour;
    dom = tp.dom;
    month = tp.month;
    dow = tp.dow;
  } else {
    minute = date.getMinutes();
    hour = date.getHours();
    dom = date.getDate();
    month = date.getMonth() + 1; // JS months are 0-based
    dow = date.getDay(); // 0 = Sunday
  }

  return (
    parsed.minute.includes(minute) &&
    parsed.hour.includes(hour) &&
    parsed.dom.includes(dom) &&
    parsed.month.includes(month) &&
    parsed.dow.includes(dow)
  );
}

/** Validate that exactly one schedule type is set. */
export function validateSchedule(schedule: CronSchedule): void {
  const hasExpr = Boolean(schedule.expression);
  const hasInterval = schedule.intervalMinutes != null;
  const hasRunAt = Boolean(schedule.runAt);
  const count = Number(hasExpr) + Number(hasInterval) + Number(hasRunAt);
  if (count === 0) {
    throw new Error(`Schedule "${schedule.id}": must set one of expression, intervalMinutes, or runAt`);
  }
  if (count > 1) {
    throw new Error(`Schedule "${schedule.id}": set only one of expression, intervalMinutes, or runAt`);
  }
  if (hasExpr) parseCronExpression(schedule.expression!);
  if (hasInterval && schedule.intervalMinutes! <= 0) {
    throw new Error(`Schedule "${schedule.id}": intervalMinutes must be positive`);
  }
  if (hasRunAt && Number.isNaN(new Date(schedule.runAt!).getTime())) {
    throw new Error(`Schedule "${schedule.id}": runAt is not a valid ISO 8601 date`);
  }
}

const DEFAULT_MAX_CONSECUTIVE_ERRORS = 5;
const MAX_CATCHUP_MS = 24 * 60 * 60_000; // 24hr

export class CronRunner {
  private schedules: CronSchedule[] = [];
  private parsedCache = new Map<string, ParsedCron>();
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private onTrigger: (schedule: CronSchedule) => Promise<void>;
  private onEvent?: (event: CronEvent) => void;
  private maxConsecutiveErrors: number;

  constructor(params: {
    schedules: CronSchedule[];
    onTrigger: (schedule: CronSchedule) => Promise<void>;
    onEvent?: (event: CronEvent) => void;
    maxConsecutiveErrors?: number;
  }) {
    this.schedules = [...params.schedules];
    this.onTrigger = params.onTrigger;
    this.onEvent = params.onEvent;
    this.maxConsecutiveErrors = params.maxConsecutiveErrors ?? DEFAULT_MAX_CONSECUTIVE_ERRORS;

    // Pre-parse cron expression schedules
    for (const s of this.schedules) {
      if (s.expression) {
        this.parsedCache.set(s.id, parseCronExpression(s.expression));
      }
    }
  }

  /**
   * Start checking every 60 seconds. Handles three schedule types:
   * - expression: 5-field cron matching
   * - intervalMinutes: elapsed-time based
   * - runAt: one-shot at a specific datetime
   */
  start(): void {
    if (this.running) return;
    this.running = true;

    const tick = () => {
      const now = new Date();
      const nowMs = now.getTime();

      for (const schedule of [...this.schedules]) {
        if (!schedule.enabled) continue;

        let shouldFire = false;

        if (schedule.runAt) {
          // One-shot: fire if runAt is within the current 60s tick window
          const runAtMs = new Date(schedule.runAt).getTime();
          shouldFire = runAtMs <= nowMs && runAtMs >= nowMs - 60_000;
        } else if (schedule.intervalMinutes) {
          // Interval: fire if enough time has elapsed since lastRunAt
          const intervalMs = schedule.intervalMinutes * 60_000;
          const lastRun = schedule.lastRunAt ?? 0;
          shouldFire = nowMs - lastRun >= intervalMs;
        } else if (schedule.expression) {
          // Cron expression: match against current time
          const parsed = this.parsedCache.get(schedule.id);
          if (!parsed) continue;
          shouldFire = matchesCron(parsed, now, schedule.timezone);
        }

        if (!shouldFire) continue;

        schedule.lastRunAt = nowMs;

        this.onEvent?.({
          type: "cron_trigger",
          scheduleId: schedule.id,
          agentId: schedule.agentId,
          timestamp: nowMs,
        });

        // Fire and forget — don't block the interval
        this.onTrigger(schedule).then(
          () => {
            // Reset error counter on success
            schedule.consecutiveErrors = 0;

            this.onEvent?.({
              type: "cron_done",
              scheduleId: schedule.id,
              agentId: schedule.agentId,
              timestamp: Date.now(),
            });

            // Auto-remove one-shot schedules after success
            if (schedule.runAt) {
              this.removeSchedule(schedule.id);
              this.onEvent?.({
                type: "cron_oneshot_remove",
                scheduleId: schedule.id,
                agentId: schedule.agentId,
                timestamp: Date.now(),
              });
            }
          },
          (err: unknown) => {
            schedule.consecutiveErrors = (schedule.consecutiveErrors ?? 0) + 1;
            schedule.lastErrorAt = Date.now();

            this.onEvent?.({
              type: "cron_error",
              scheduleId: schedule.id,
              agentId: schedule.agentId,
              timestamp: Date.now(),
              error: err instanceof Error ? err.message : String(err),
            });

            // Auto-disable after too many consecutive errors
            if (schedule.consecutiveErrors >= this.maxConsecutiveErrors) {
              schedule.enabled = false;
              this.onEvent?.({
                type: "cron_auto_disable",
                scheduleId: schedule.id,
                agentId: schedule.agentId,
                timestamp: Date.now(),
                error: `Auto-disabled after ${schedule.consecutiveErrors} consecutive errors`,
              });
            }
          },
        );
      }
    };

    this.intervalId = setInterval(tick, 60_000);
    // Also run an immediate check
    tick();
  }

  /**
   * Start with missed job catchup. For each enabled cron-expression schedule,
   * if lastRunAt is set and a match was missed, fire a catchup trigger.
   */
  startWithCatchup(): void {
    const now = Date.now();

    for (const schedule of this.schedules) {
      if (!schedule.enabled || !schedule.expression || !schedule.lastRunAt) continue;
      const parsed = this.parsedCache.get(schedule.id);
      if (!parsed) continue;

      const startMs = Math.max(schedule.lastRunAt, now - MAX_CATCHUP_MS);
      let shouldCatchup = false;

      // Sample every minute between lastRun and now
      for (let t = startMs; t < now; t += 60_000) {
        if (matchesCron(parsed, new Date(t), schedule.timezone)) {
          shouldCatchup = true;
          break;
        }
      }

      if (shouldCatchup) {
        this.onEvent?.({
          type: "cron_catchup",
          scheduleId: schedule.id,
          agentId: schedule.agentId,
          timestamp: now,
        });
        schedule.lastRunAt = now;
        this.onTrigger(schedule).catch(() => {});
      }
    }

    this.start();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  addSchedule(schedule: CronSchedule): void {
    validateSchedule(schedule);
    this.schedules.push(schedule);
    if (schedule.expression) {
      this.parsedCache.set(schedule.id, parseCronExpression(schedule.expression));
    }
  }

  removeSchedule(id: string): boolean {
    const idx = this.schedules.findIndex((s) => s.id === id);
    if (idx === -1) return false;
    this.schedules.splice(idx, 1);
    this.parsedCache.delete(id);
    return true;
  }

  listSchedules(): CronSchedule[] {
    return [...this.schedules];
  }

  isRunning(): boolean {
    return this.running;
  }
}

// ── Webhook delivery ────────────────────────────────────────────────────────

const DEFAULT_NOTIFY: CronEvent["type"][] = ["cron_done", "cron_error"];

const BLOCKED_IPV4_SUBNETS: Array<{ base: number; prefix: number }> = [
  { base: 0x00000000, prefix: 8 },   // 0.0.0.0/8
  { base: 0x0a000000, prefix: 8 },   // 10.0.0.0/8
  { base: 0x64400000, prefix: 10 },  // 100.64.0.0/10
  { base: 0x7f000000, prefix: 8 },   // 127.0.0.0/8
  { base: 0xa9fe0000, prefix: 16 },  // 169.254.0.0/16
  { base: 0xac100000, prefix: 12 },  // 172.16.0.0/12
  { base: 0xc0000000, prefix: 24 },  // 192.0.0.0/24
  { base: 0xc0000200, prefix: 24 },  // 192.0.2.0/24
  { base: 0xc0a80000, prefix: 16 },  // 192.168.0.0/16
  { base: 0xc6120000, prefix: 15 },  // 198.18.0.0/15
  { base: 0xc6336400, prefix: 24 },  // 198.51.100.0/24
  { base: 0xcb007100, prefix: 24 },  // 203.0.113.0/24
  { base: 0xe0000000, prefix: 4 },   // 224.0.0.0/4
  { base: 0xf0000000, prefix: 4 },   // 240.0.0.0/4
];

function parseIpv4ToInt(ip: string): number | undefined {
  const parts = ip.split(".");
  if (parts.length !== 4) return undefined;

  let value = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return undefined;
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return undefined;
    value = (value << 8) | octet;
  }
  return value >>> 0;
}

function isInIpv4Subnet(ipInt: number, baseInt: number, prefix: number): boolean {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return ((ipInt & mask) >>> 0) === ((baseInt & mask) >>> 0);
}

function isDisallowedIpv4Address(ip: string): boolean {
  const ipInt = parseIpv4ToInt(ip);
  if (ipInt === undefined) return true;
  return BLOCKED_IPV4_SUBNETS.some((subnet) => isInIpv4Subnet(ipInt, subnet.base, subnet.prefix));
}

function parseIpv6Hextets(ip: string): number[] | undefined {
  let value = ip.toLowerCase();
  const zoneIdx = value.indexOf("%");
  if (zoneIdx !== -1) {
    value = value.slice(0, zoneIdx);
  }

  if (!value) return undefined;

  if (value.includes(".")) {
    const lastColon = value.lastIndexOf(":");
    if (lastColon === -1) return undefined;
    const ipv4Part = value.slice(lastColon + 1);
    const ipv4Int = parseIpv4ToInt(ipv4Part);
    if (ipv4Int === undefined) return undefined;
    const hi = ((ipv4Int >>> 16) & 0xffff).toString(16);
    const lo = (ipv4Int & 0xffff).toString(16);
    value = `${value.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const hasCompression = value.includes("::");
  const sides = hasCompression ? value.split("::") : [value];
  if (sides.length > 2) return undefined;

  const parseSide = (side: string): number[] | undefined => {
    if (!side) return [];
    const tokens = side.split(":");
    const parsed: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return undefined;
      parsed.push(Number.parseInt(token, 16));
    }
    return parsed;
  };

  const left = parseSide(sides[0] ?? "");
  if (!left) return undefined;
  const right = hasCompression ? parseSide(sides[1] ?? "") : [];
  if (!right) return undefined;

  if (hasCompression) {
    const zeros = 8 - (left.length + right.length);
    if (zeros < 1) return undefined;
    return [...left, ...Array.from({ length: zeros }, () => 0), ...right];
  }

  if (left.length !== 8) return undefined;
  return left;
}

function embeddedIpv4FromHextets(hi: number, lo: number): string {
  return `${(hi >>> 8) & 0xff}.${hi & 0xff}.${(lo >>> 8) & 0xff}.${lo & 0xff}`;
}

function extractTransitionIpv4(ipv6: string): string | undefined {
  const h = parseIpv6Hextets(ipv6);
  if (!h) return undefined;

  const firstFourZero = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0;
  const mappedOrCompat =
    firstFourZero &&
    (
      (h[4] === 0 && (h[5] === 0 || h[5] === 0xffff))
      || (h[4] === 0xffff && h[5] === 0)
    );
  if (mappedOrCompat) {
    return embeddedIpv4FromHextets(h[6]!, h[7]!);
  }

  // Well-known NAT64 prefix 64:ff9b::/96
  const nat64 = h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;
  if (nat64) {
    return embeddedIpv4FromHextets(h[6]!, h[7]!);
  }

  // 6to4 prefix 2002::/16
  if (h[0] === 0x2002) {
    return embeddedIpv4FromHextets(h[1]!, h[2]!);
  }

  return undefined;
}

function isDisallowedIpv6Address(ip: string): boolean {
  const h = parseIpv6Hextets(ip);
  if (!h) return true;

  const isUnspecified = h.every((part) => part === 0);
  if (isUnspecified) return true;

  const isLoopback =
    h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0 && h[6] === 0 && h[7] === 1;
  if (isLoopback) return true;

  // Unique local addresses fc00::/7
  if ((h[0]! & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10
  if ((h[0]! & 0xffc0) === 0xfe80) return true;
  // Multicast ff00::/8
  if ((h[0]! & 0xff00) === 0xff00) return true;

  const transitionIpv4 = extractTransitionIpv4(ip);
  if (transitionIpv4 && isDisallowedIpv4Address(transitionIpv4)) {
    return true;
  }

  return false;
}

function isDisallowedIpAddress(address: string): boolean {
  const version = net.isIP(address);
  if (version === 4) return isDisallowedIpv4Address(address);
  if (version === 6) return isDisallowedIpv6Address(address);
  return true;
}

function normalizeHostname(host: string): string {
  const trimmed = host.trim().toLowerCase();
  const noBrackets =
    trimmed.startsWith("[") && trimmed.endsWith("]")
      ? trimmed.slice(1, -1)
      : trimmed;
  return noBrackets.replace(/\.+$/, "");
}

function toAllowedHostnameSet(allowedHostnames?: string[]): Set<string> {
  if (!allowedHostnames?.length) return new Set();
  return new Set(allowedHostnames.map((host) => normalizeHostname(host)).filter(Boolean));
}

async function isSafeWebhookTarget(webhookUrl: string, allowedHostnames?: string[]): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(webhookUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }

  const hostname = normalizeHostname(parsed.hostname);
  if (!hostname) return false;

  const allowedHosts = toAllowedHostnameSet(allowedHostnames);
  if (allowedHosts.has(hostname)) return true;

  if (hostname === "localhost") return false;

  if (net.isIP(hostname)) {
    return !isDisallowedIpAddress(hostname);
  }

  try {
    const lookups = await dns.lookup(hostname, { all: true, verbatim: true });
    if (!lookups.length) return false;
    return lookups.every((record) => !isDisallowedIpAddress(record.address));
  } catch {
    return false;
  }
}

/**
 * Deliver a cron event to a configured webhook URL with HMAC signature.
 * Fire-and-forget — logs errors but never throws.
 */
export async function deliverCronWebhook(params: {
  event: CronEvent;
  webhookUrl: string;
  webhookToken?: string;
  notify?: CronEvent["type"][];
  allowedHostnames?: string[];
}): Promise<boolean> {
  const { event, webhookUrl, webhookToken, notify, allowedHostnames } = params;
  const allowed = notify ?? DEFAULT_NOTIFY;
  if (!allowed.includes(event.type)) return false;

  const safeTarget = await isSafeWebhookTarget(webhookUrl, allowedHostnames);
  if (!safeTarget) return false;

  const body = JSON.stringify(event);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Cron-Event": event.type,
  };

  if (webhookToken) {
    const sig = crypto.createHmac("sha256", webhookToken).update(body).digest("hex");
    headers["X-Cron-Signature"] = `sha256=${sig}`;
  }

  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
