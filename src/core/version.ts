import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { observeUpdateCheck } from "../observability/otel.js";
import {
  checkForUpdate,
  normalizeUpdateChannel,
  resolvePackageMetadata,
  type UpdateChannel,
} from "./updater.js";

export type OpenWolfVersionInfo = {
  version: string;
  commitHash: string;
};

export type OpenWolfUpdateStatus = {
  currentVersion: string;
  latestVersion?: string;
  checkedAt?: string;
  channel: UpdateChannel;
  updateAvailable?: boolean;
  source: "live" | "cache" | "unavailable";
};

type UpdateStatusCacheEntry = {
  value: OpenWolfUpdateStatus;
  fetchedAt: number;
  inFlight?: Promise<void>;
};

const UPDATE_STATUS_TTL_MS = 5 * 60 * 1000;
const UPDATE_STATUS_WAIT_MS = 1500;
const COMMIT_HASH_RE = /^[0-9a-f]{7,40}$/i;

let cachedInfo: OpenWolfVersionInfo | null = null;
const updateStatusCache = new Map<UpdateChannel, UpdateStatusCacheEntry>();

function normalizeCommitHash(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || !COMMIT_HASH_RE.test(trimmed)) return null;
  return trimmed.slice(0, 7).toLowerCase();
}

function resolveModuleRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.join(here, "..", "..");
}

function resolvePackageJsonCandidates(): string[] {
  const viaCwd = path.join(process.cwd(), "package.json");
  const viaModule = path.join(resolveModuleRoot(), "package.json");
  return [viaCwd, viaModule];
}

function resolveGitDir(repoRoot: string): string | null {
  const dotGit = path.join(repoRoot, ".git");
  try {
    const stat = fs.statSync(dotGit);
    if (stat.isDirectory()) {
      return dotGit;
    }
  } catch {
    // continue
  }

  try {
    const pointer = fs.readFileSync(dotGit, "utf8").trim();
    const match = pointer.match(/^gitdir:\s*(.+)$/i);
    if (!match?.[1]) return null;
    const resolved = path.resolve(repoRoot, match[1].trim());
    const stat = fs.statSync(resolved);
    return stat.isDirectory() ? resolved : null;
  } catch {
    return null;
  }
}

function readRefFromPackedRefs(gitDir: string, refName: string): string | null {
  const packedRefsPath = path.join(gitDir, "packed-refs");
  try {
    const content = fs.readFileSync(packedRefsPath, "utf8");
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("^")) continue;
      const [hash, ref] = trimmed.split(" ", 2);
      if (ref === refName) {
        return normalizeCommitHash(hash);
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function readCommitFromGitDir(gitDir: string): string | null {
  try {
    const headRaw = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    if (!headRaw) return null;

    if (headRaw.startsWith("ref:")) {
      const refName = headRaw.slice("ref:".length).trim();
      if (!refName) return null;

      const refPath = path.join(gitDir, refName);
      try {
        const refHash = fs.readFileSync(refPath, "utf8").trim();
        const normalized = normalizeCommitHash(refHash);
        if (normalized) return normalized;
      } catch {
        // fallback to packed refs
      }
      return readRefFromPackedRefs(gitDir, refName);
    }

    return normalizeCommitHash(headRaw);
  } catch {
    return null;
  }
}

export function getCommitHash(): string {
  const envCandidates = [
    process.env.OPENWOLF_COMMIT_SHA,
    process.env.GIT_COMMIT,
    process.env.CI_COMMIT_SHA,
    process.env.SOURCE_VERSION,
  ];
  for (const candidate of envCandidates) {
    const normalized = normalizeCommitHash(candidate);
    if (normalized) return normalized;
  }

  const roots = [process.cwd(), resolveModuleRoot()];
  for (const root of roots) {
    const gitDir = resolveGitDir(root);
    if (!gitDir) continue;
    const hash = readCommitFromGitDir(gitDir);
    if (hash) return hash;
  }

  return "unknown";
}

async function readVersionFromPackageJson(packageJsonPath: string): Promise<string | undefined> {
  try {
    const raw = await fsp.readFile(packageJsonPath, "utf8");
    const pkg = JSON.parse(raw) as { version?: unknown };
    return typeof pkg.version === "string" && pkg.version.trim() ? pkg.version.trim() : undefined;
  } catch {
    return undefined;
  }
}

export async function getOpenWolfVersionInfo(): Promise<OpenWolfVersionInfo> {
  if (cachedInfo) return cachedInfo;

  let version = "0.0.0";
  for (const candidate of resolvePackageJsonCandidates()) {
    const found = await readVersionFromPackageJson(candidate);
    if (found) {
      version = found;
      break;
    }
  }

  cachedInfo = { version, commitHash: getCommitHash() };
  return cachedInfo;
}

function normalizeChannel(value: string | undefined): UpdateChannel {
  try {
    return normalizeUpdateChannel(value);
  } catch {
    return "stable";
  }
}

function defaultUpdateStatus(currentVersion: string, channel: UpdateChannel): OpenWolfUpdateStatus {
  return {
    currentVersion,
    channel,
    source: "unavailable",
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function fetchUpdateStatus(
  currentVersion: string,
  channel: UpdateChannel,
): Promise<OpenWolfUpdateStatus> {
  const pkg = await resolvePackageMetadata();
  const info = await observeUpdateCheck(
    {
      channel,
      packageName: pkg.packageName,
      currentVersion,
    },
    () => checkForUpdate({
      packageName: pkg.packageName,
      packageJsonPath: pkg.packageJsonPath,
      channel,
      forceCheck: false,
    }),
  );

  if (!info) {
    return defaultUpdateStatus(currentVersion, channel);
  }

  const source = Date.now() - info.checkedAt <= 5_000 ? "live" : "cache";
  return {
    currentVersion,
    latestVersion: info.latest,
    checkedAt: new Date(info.checkedAt).toISOString(),
    channel,
    updateAvailable: info.available,
    source,
  };
}

export async function getOpenWolfUpdateStatus(options?: {
  channel?: string;
  forceRefresh?: boolean;
}): Promise<OpenWolfUpdateStatus> {
  const versionInfo = await getOpenWolfVersionInfo();
  const channel = normalizeChannel(options?.channel);
  if (process.env.VITEST === "true" || process.env.NODE_ENV === "test") {
    return defaultUpdateStatus(versionInfo.version, channel);
  }
  const now = Date.now();
  const existing = updateStatusCache.get(channel);

  if (!options?.forceRefresh && existing && !existing.inFlight && now - existing.fetchedAt < UPDATE_STATUS_TTL_MS) {
    return {
      ...existing.value,
      currentVersion: versionInfo.version,
      channel,
      source: existing.value.source === "unavailable" ? "unavailable" : "cache",
    };
  }

  if (!existing?.inFlight) {
    const inFlight = (async () => {
      try {
        const fresh = await fetchUpdateStatus(versionInfo.version, channel);
        updateStatusCache.set(channel, {
          value: fresh,
          fetchedAt: Date.now(),
        });
      } catch {
        const fallback = updateStatusCache.get(channel);
        if (fallback) {
          updateStatusCache.set(channel, {
            value: {
              ...fallback.value,
              currentVersion: versionInfo.version,
              channel,
              source: fallback.value.source === "unavailable" ? "unavailable" : "cache",
            },
            fetchedAt: fallback.fetchedAt,
          });
          return;
        }
        updateStatusCache.set(channel, {
          value: defaultUpdateStatus(versionInfo.version, channel),
          fetchedAt: Date.now(),
        });
      }
    })();
    updateStatusCache.set(channel, {
      value: existing?.value ?? defaultUpdateStatus(versionInfo.version, channel),
      fetchedAt: existing?.fetchedAt ?? 0,
      inFlight,
    });
  }

  const inFlight = updateStatusCache.get(channel)?.inFlight;
  if (inFlight) {
    await Promise.race([inFlight.catch(() => undefined), delay(UPDATE_STATUS_WAIT_MS)]);
  }

  const resolved = updateStatusCache.get(channel);
  if (!resolved) {
    return defaultUpdateStatus(versionInfo.version, channel);
  }

  if (resolved.inFlight) {
    return {
      ...resolved.value,
      currentVersion: versionInfo.version,
      channel,
      source: resolved.value.source === "unavailable" ? "unavailable" : "cache",
    };
  }

  return {
    ...resolved.value,
    currentVersion: versionInfo.version,
    channel,
  };
}
