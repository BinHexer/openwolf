import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

// ── Types ──────────────────────────────────────────────────────────────────

export type AuthProfileCredential = {
  provider: string;
  key?: string;
  envVar?: string;
  label?: string;
};

export type AuthProfileFailureReason = "auth" | "rate_limit" | "billing" | "timeout" | "unknown";

export type ProfileUsageStats = {
  lastUsed?: number;
  cooldownUntil?: number;
  disabledUntil?: number;
  disabledReason?: AuthProfileFailureReason;
  errorCount: number;
  lastFailureAt?: number;
};

export type AuthProfileStoreData = {
  version: number;
  profiles: Record<string, AuthProfileCredential>;
  order?: Record<string, string[]>;
  lastGood?: Record<string, string>;
  usageStats: Record<string, ProfileUsageStats>;
};

export type AuthConfig = {
  profiles?: Record<string, { provider: string; key?: string; envVar?: string }>;
  order?: Record<string, string[]>;
  cooldowns?: {
    billingBackoffHours?: number;
    billingMaxHours?: number;
    failureWindowHours?: number;
  };
};

// ── File persistence ───────────────────────────────────────────────────────

export function resolveAuthStorePath(): string {
  return path.join(os.homedir(), ".openwolf", "auth-profiles.json");
}

function emptyStore(): AuthProfileStoreData {
  return { version: 1, profiles: {}, usageStats: {} };
}

export async function loadAuthProfileStore(filePath?: string): Promise<AuthProfileStoreData> {
  const p = filePath ?? resolveAuthStorePath();
  let raw: string;
  try {
    raw = await fs.readFile(p, "utf8");
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "ENOENT") {
      return emptyStore();
    }
    throw err;
  }
  if (!raw.trim()) return emptyStore();
  try {
    const parsed = JSON.parse(raw) as AuthProfileStoreData;
    if (!parsed || typeof parsed !== "object" || !parsed.profiles) return emptyStore();
    if (!parsed.usageStats) parsed.usageStats = {};
    if (!parsed.version) parsed.version = 1;
    return parsed;
  } catch {
    return emptyStore();
  }
}

export async function saveAuthProfileStore(store: AuthProfileStoreData, filePath?: string): Promise<void> {
  const p = filePath ?? resolveAuthStorePath();
  await fs.mkdir(path.dirname(p), { recursive: true });
  const tmpPath = `${p}.tmp-${process.pid}-${Date.now()}`;
  const json = JSON.stringify(store, null, 2) + "\n";
  await fs.writeFile(tmpPath, json, "utf8");
  await fs.rename(tmpPath, p);
}

// ── Cooldown math ──────────────────────────────────────────────────────────

const COOLDOWN_BASE_MS = 60_000;
const COOLDOWN_MULTIPLIER = 5;
const COOLDOWN_CAP_MS = 3_600_000;

export function calculateCooldownMs(errorCount: number): number {
  if (errorCount <= 0) return 0;
  const ms = COOLDOWN_BASE_MS * Math.pow(COOLDOWN_MULTIPLIER, errorCount - 1);
  return Math.min(ms, COOLDOWN_CAP_MS);
}

export function calculateBillingDisableMs(errorCount: number, baseMs: number, maxMs: number): number {
  if (errorCount <= 0) return 0;
  const ms = baseMs * Math.pow(2, errorCount - 1);
  return Math.min(ms, maxMs);
}

// ── Usage tracking ─────────────────────────────────────────────────────────

export function isProfileAvailable(stats: ProfileUsageStats | undefined, now: number): boolean {
  if (!stats) return true;
  if (stats.cooldownUntil && now < stats.cooldownUntil) return false;
  if (stats.disabledUntil && now < stats.disabledUntil) return false;
  return true;
}

export function markProfileUsed(store: AuthProfileStoreData, profileId: string): void {
  const stats = store.usageStats[profileId] ?? { errorCount: 0 };
  stats.lastUsed = Date.now();
  stats.errorCount = 0;
  stats.cooldownUntil = undefined;
  stats.disabledUntil = undefined;
  stats.disabledReason = undefined;
  store.usageStats[profileId] = stats;
}

const DEFAULT_FAILURE_WINDOW_HOURS = 24;
const DEFAULT_BILLING_BACKOFF_HOURS = 5;
const DEFAULT_BILLING_MAX_HOURS = 24;

export function markProfileFailure(
  store: AuthProfileStoreData,
  profileId: string,
  reason: AuthProfileFailureReason,
  cfg?: AuthConfig,
): void {
  const now = Date.now();
  const stats = store.usageStats[profileId] ?? { errorCount: 0 };

  const failureWindowMs =
    (cfg?.cooldowns?.failureWindowHours ?? DEFAULT_FAILURE_WINDOW_HOURS) * 3_600_000;

  if (stats.lastFailureAt && now - stats.lastFailureAt > failureWindowMs) {
    stats.errorCount = 0;
  }

  stats.errorCount += 1;
  stats.lastFailureAt = now;

  if (reason === "billing") {
    const baseMs = (cfg?.cooldowns?.billingBackoffHours ?? DEFAULT_BILLING_BACKOFF_HOURS) * 3_600_000;
    const maxMs = (cfg?.cooldowns?.billingMaxHours ?? DEFAULT_BILLING_MAX_HOURS) * 3_600_000;
    stats.disabledUntil = now + calculateBillingDisableMs(stats.errorCount, baseMs, maxMs);
    stats.disabledReason = "billing";
  } else {
    stats.cooldownUntil = now + calculateCooldownMs(stats.errorCount);
  }

  store.usageStats[profileId] = stats;
}

// ── API key resolution ─────────────────────────────────────────────────────

export function resolveProfileApiKey(profile: AuthProfileCredential): string | undefined {
  if (profile.key) return profile.key;
  if (profile.envVar) return process.env[profile.envVar];
  return undefined;
}

// ── Selection ──────────────────────────────────────────────────────────────

export function selectAuthProfile(params: {
  store: AuthProfileStoreData;
  provider: string;
  cfg?: AuthConfig;
}): { profileId: string; apiKey: string } | undefined {
  const { store, provider, cfg } = params;
  const now = Date.now();

  // Get all profiles for this provider
  const profileIds = Object.entries(store.profiles)
    .filter(([, cred]) => cred.provider === provider)
    .map(([id]) => id);

  if (profileIds.length === 0) return undefined;

  // Apply ordering if configured
  const orderList = cfg?.order?.[provider] ?? store.order?.[provider];
  let ordered: string[];
  if (orderList) {
    const inOrder = orderList.filter((id) => profileIds.includes(id));
    const rest = profileIds.filter((id) => !orderList.includes(id));
    ordered = [...inOrder, ...rest];
  } else {
    ordered = profileIds;
  }

  // Partition into available and cooldown
  const available: string[] = [];
  const cooldown: string[] = [];

  for (const id of ordered) {
    const stats = store.usageStats[id];
    if (isProfileAvailable(stats, now)) {
      available.push(id);
    } else {
      cooldown.push(id);
    }
  }

  // Sort available by lastUsed ascending (round-robin)
  available.sort((a, b) => {
    const aUsed = store.usageStats[a]?.lastUsed ?? 0;
    const bUsed = store.usageStats[b]?.lastUsed ?? 0;
    return aUsed - bUsed;
  });

  // Sort cooldown by soonest expiry
  cooldown.sort((a, b) => {
    const aStats = store.usageStats[a];
    const bStats = store.usageStats[b];
    const aUntil = Math.max(aStats?.cooldownUntil ?? 0, aStats?.disabledUntil ?? 0);
    const bUntil = Math.max(bStats?.cooldownUntil ?? 0, bStats?.disabledUntil ?? 0);
    return aUntil - bUntil;
  });

  const candidates = [...available, ...cooldown];

  for (const id of candidates) {
    const profile = store.profiles[id];
    const apiKey = resolveProfileApiKey(profile);
    if (apiKey) return { profileId: id, apiKey };
  }

  return undefined;
}

// ── F5: Proactive recovery probing ─────────────────────────────────────────

/**
 * Probe profiles whose cooldown is about to expire (within `marginMs`) and
 * proactively clear their cooldown if the provider responds. This avoids
 * waiting for the next user request to discover the key is usable again.
 */
export function findRecoverableProfiles(
  store: AuthProfileStoreData,
  marginMs = 60_000,
): string[] {
  const now = Date.now();
  const result: string[] = [];
  for (const [id, stats] of Object.entries(store.usageStats)) {
    if (!stats.cooldownUntil) continue;
    if (stats.disabledUntil && now < stats.disabledUntil) continue;
    const remaining = stats.cooldownUntil - now;
    if (remaining > 0 && remaining <= marginMs) {
      result.push(id);
    }
  }
  return result;
}

/**
 * Clear cooldown for a profile, marking it available for selection again.
 */
export function clearProfileCooldown(store: AuthProfileStoreData, profileId: string): void {
  const stats = store.usageStats[profileId];
  if (!stats) return;
  stats.cooldownUntil = undefined;
  stats.errorCount = Math.max(0, stats.errorCount - 1);
}

// ── Error classification ───────────────────────────────────────────────────

export function classifyError(err: unknown): AuthProfileFailureReason {
  const msg = extractErrorMessage(err).toLowerCase();

  if (/\b429\b/.test(msg) || /rate.?limit/i.test(msg)) return "rate_limit";
  if (/\b402\b/.test(msg) || /billing|payment|quota.?exceeded|insufficient.?funds/i.test(msg)) return "billing";
  if (/\b(401|403)\b/.test(msg) || /unauthorized|forbidden|invalid.?api.?key/i.test(msg)) return "auth";
  if (/timeout|timed?\s*out|ETIMEDOUT|ECONNABORTED/i.test(msg)) return "timeout";
  // F5: Classify empty-stream provider failures as timeout-class for auth rotation.
  if (/ended without sending|empty.?stream|no.?chunks/i.test(msg)) return "timeout";

  return "unknown";
}

function extractErrorMessage(err: unknown): string {
  if (!err) return "";
  if (typeof err === "string") return err;
  if (err instanceof Error) {
    const parts = [err.message];
    if (err.cause) parts.push(extractErrorMessage(err.cause));
    return parts.join(" ");
  }
  if (typeof err === "object" && "message" in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}
