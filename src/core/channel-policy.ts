import type { ChannelModelOverrideConfig, OpenWolfConfig } from "./config.js";

export type ChannelPolicyLookup = {
  channel?: string;
  accountId?: string;
};

export type ResolvedChannelModelOverride = {
  provider?: string;
  model: string;
  key: string;
};

export type ChannelRoutingSnapshot = {
  channel?: string;
  accountId?: string;
  modelOverride?: ResolvedChannelModelOverride;
  modelFallbackReason?: string;
  defaultTarget?: {
    value: string;
    key: string;
  };
};

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function buildLookupKeys(channel: string, accountId?: string): string[] {
  const out: string[] = [];
  const add = (value: string | undefined): void => {
    if (!value || out.includes(value)) return;
    out.push(value);
  };

  const channelLower = channel.toLowerCase();
  if (accountId) {
    add(`${channel}:${accountId}`);
    add(`${channel}/${accountId}`);
    if (channelLower !== channel) {
      add(`${channelLower}:${accountId}`);
      add(`${channelLower}/${accountId}`);
    }
  }

  add(channel);
  if (channelLower !== channel) {
    add(channelLower);
  }

  return out;
}

function normalizePolicyMap<T>(raw: Record<string, T> | undefined): Map<string, { key: string; value: T }> {
  const out = new Map<string, { key: string; value: T }>();
  if (!raw) return out;
  for (const [rawKey, value] of Object.entries(raw)) {
    const key = normalizeText(rawKey);
    if (!key) continue;
    out.set(key, { key, value });
  }
  return out;
}

function parseModelOverride(
  raw: unknown,
  label: string,
): { value?: Omit<ResolvedChannelModelOverride, "key">; reason?: string } {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { reason: `${label} is empty` };
    }
    const slash = trimmed.indexOf("/");
    if (slash === -1) {
      return { value: { model: trimmed } };
    }
    const provider = trimmed.slice(0, slash).trim();
    const model = trimmed.slice(slash + 1).trim();
    if (!provider || !model) {
      return { reason: `${label} must be "provider/model" or "model"` };
    }
    return { value: { provider, model } };
  }

  if (!isObject(raw)) {
    return { reason: `${label} must be a string or object` };
  }

  const model = normalizeText(raw.model);
  if (!model) {
    return { reason: `${label}.model must be a non-empty string` };
  }

  if (raw.provider !== undefined && normalizeText(raw.provider) === undefined) {
    return { reason: `${label}.provider must be a non-empty string when set` };
  }

  return {
    value: {
      provider: normalizeText(raw.provider),
      model,
    },
  };
}

function resolvePolicyEntry<T>(
  policyMap: Map<string, { key: string; value: T }>,
  lookupKeys: string[],
): { key: string; value: T } | undefined {
  for (const key of lookupKeys) {
    const hit = policyMap.get(key);
    if (hit) return hit;
  }
  return undefined;
}

export function resolveChannelRoutingSnapshot(
  cfg: OpenWolfConfig,
  lookup: ChannelPolicyLookup = {},
): ChannelRoutingSnapshot {
  const channel = normalizeText(lookup.channel);
  const accountId = normalizeText(lookup.accountId);
  const snapshot: ChannelRoutingSnapshot = { channel, accountId };

  if (!channel) {
    return snapshot;
  }

  const lookupKeys = buildLookupKeys(channel, accountId);

  const modelMap = normalizePolicyMap(cfg.channels?.modelByChannel);
  const modelEntry = resolvePolicyEntry<ChannelModelOverrideConfig>(modelMap, lookupKeys);
  if (modelEntry) {
    const parsed = parseModelOverride(
      modelEntry.value,
      `channels.modelByChannel.${modelEntry.key}`,
    );
    if (parsed.value) {
      snapshot.modelOverride = {
        ...parsed.value,
        key: modelEntry.key,
      };
    } else if (parsed.reason) {
      snapshot.modelFallbackReason = parsed.reason;
    }
  }

  const defaultToMap = normalizePolicyMap(cfg.channels?.defaultTo);
  const defaultToEntry = resolvePolicyEntry(defaultToMap, lookupKeys);
  const defaultTarget = normalizeText(defaultToEntry?.value);
  if (defaultToEntry && defaultTarget) {
    snapshot.defaultTarget = {
      value: defaultTarget,
      key: defaultToEntry.key,
    };
  }

  return snapshot;
}

export function resolveChannelModelOverride(
  cfg: OpenWolfConfig,
  lookup: ChannelPolicyLookup = {},
): ResolvedChannelModelOverride | undefined {
  return resolveChannelRoutingSnapshot(cfg, lookup).modelOverride;
}

export function resolveChannelDefaultTarget(
  cfg: OpenWolfConfig,
  lookup: ChannelPolicyLookup = {},
): string | undefined {
  return resolveChannelRoutingSnapshot(cfg, lookup).defaultTarget?.value;
}
