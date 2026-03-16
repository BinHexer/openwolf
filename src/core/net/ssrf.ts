import net from "node:net";
import dns from "node:dns/promises";

export class SsrFBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrFBlockedError";
  }
}

export type SsrFPolicy = {
  allowPrivateNetwork?: boolean;
  allowedHostnames?: string[];
  hostnameAllowlist?: string[];
};

function normalizeHostname(hostname: string): string {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (normalized.startsWith("[") && normalized.endsWith("]")) {
    return normalized.slice(1, -1);
  }
  return normalized;
}

function normalizeAllowlist(values?: string[]): string[] {
  if (!values || values.length === 0) return [];
  return Array.from(
    new Set(values.map((value) => normalizeHostname(value)).filter((value) => value.length > 0)),
  );
}

function isHostAllowedByPattern(hostname: string, pattern: string): boolean {
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(2);
    return Boolean(suffix) && hostname !== suffix && hostname.endsWith(`.${suffix}`);
  }
  return hostname === pattern;
}

function isBlockedHostname(hostname: string): boolean {
  if (!hostname) return true;
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
  if (hostname.endsWith(".local") || hostname.endsWith(".internal")) return true;
  if (hostname === "metadata.google.internal") return true;
  return false;
}

export function isPrivateIpAddress(address: string): boolean {
  const normalized = address.trim().toLowerCase();
  if (!normalized) return true;
  const ipKind = net.isIP(normalized);

  if (ipKind === 4) {
    const parts = normalized.split(".").map((part) => Number(part));
    if (parts.length !== 4 || parts.some((part) => Number.isNaN(part))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  if (ipKind === 6) {
    if (normalized === "::" || normalized === "::1") return true;
    if (
      normalized.startsWith("fc") ||
      normalized.startsWith("fd") ||
      normalized.startsWith("fe8") ||
      normalized.startsWith("fe9") ||
      normalized.startsWith("fea") ||
      normalized.startsWith("feb")
    ) {
      return true;
    }
    const mapped = normalized.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped) {
      return isPrivateIpAddress(mapped[1]!);
    }
    return false;
  }

  return true;
}

export async function assertSafeHostname(hostname: string, policy: SsrFPolicy = {}): Promise<void> {
  const normalized = normalizeHostname(hostname);
  if (!normalized) {
    throw new SsrFBlockedError("Invalid hostname");
  }

  const allowlist = normalizeAllowlist(policy.allowedHostnames ?? policy.hostnameAllowlist);
  if (allowlist.length > 0 && !allowlist.some((pattern) => isHostAllowedByPattern(normalized, pattern))) {
    throw new SsrFBlockedError(`Hostname not in allowlist: ${normalized}`);
  }

  if (isBlockedHostname(normalized)) {
    throw new SsrFBlockedError(`Blocked hostname: ${normalized}`);
  }

  if (policy.allowPrivateNetwork === true) {
    return;
  }

  if (net.isIP(normalized)) {
    if (isPrivateIpAddress(normalized)) {
      throw new SsrFBlockedError(`Blocked private IP: ${normalized}`);
    }
    return;
  }

  const records = await dns.lookup(normalized, { all: true });
  if (!records || records.length === 0) {
    throw new SsrFBlockedError(`Failed to resolve hostname: ${normalized}`);
  }
  for (const record of records) {
    if (isPrivateIpAddress(record.address)) {
      throw new SsrFBlockedError(`Blocked private address for ${normalized}: ${record.address}`);
    }
  }
}

export async function assertSafeUrl(url: string, policy: SsrFPolicy = {}): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SsrFBlockedError("Invalid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SsrFBlockedError("Only http/https URLs are allowed");
  }
  await assertSafeHostname(parsed.hostname, policy);
  return parsed;
}
