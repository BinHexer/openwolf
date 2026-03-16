import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import type { OpenWolfConfig, ThinkingLevel } from "./config.js";
import { expandHome } from "./config.js";

export type SessionEntry = {
  sessionId: string;
  profile: string;
  updatedAt: number;
  summary?: string;
  spawnDepth?: number;
  spawnedBy?: string;
  llmOverride?: {
    provider?: string;
    model?: string;
    thinkingLevel?: ThinkingLevel;
  };
  agentId?: string;
  teamId?: string;
  linkedSessions?: string[];
  senderId?: string;
  languageOverride?: {
    mode: "auto" | "fixed";
    fixed?: string;
    updatedAt: number;
  };
};

export type SessionStoreData = Record<string, SessionEntry>;

export function resolveSessionsRootDir(cfg: OpenWolfConfig): string {
  const configured = cfg.sessions.rootDir?.trim();
  const root = configured
    ? expandHome(configured)
    : path.join(os.homedir(), ".openwolf", "sessions");
  return root;
}

export function resolveSessionStorePath(rootDir: string): string {
  return path.join(rootDir, "sessions.json");
}

export async function ensureSessionsRoot(rootDir: string): Promise<void> {
  await fs.mkdir(rootDir, { recursive: true });
  await fs.mkdir(path.join(rootDir, "transcripts"), { recursive: true });
}

export function generateSessionId(now = Date.now()): string {
  const rand = crypto.randomBytes(6).toString("hex");
  return `${now}-${rand}`;
}

export async function loadSessionStore(rootDir: string): Promise<SessionStoreData> {
  await ensureSessionsRoot(rootDir);
  const filePath = resolveSessionStorePath(rootDir);
  const raw = await fs.readFile(filePath, "utf8").catch((err: unknown) => {
    if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "ENOENT") {
      return "";
    }
    throw err;
  });
  if (!raw.trim()) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in sessions store at ${filePath}: ${message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid sessions store schema at ${filePath}: expected object`);
  }
  return parsed as SessionStoreData;
}

export async function saveSessionStore(rootDir: string, data: SessionStoreData): Promise<void> {
  await ensureSessionsRoot(rootDir);
  const filePath = resolveSessionStorePath(rootDir);
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  const json = JSON.stringify(data, null, 2) + "\n";
  await fs.writeFile(tmpPath, json, "utf8");
  await fs.rename(tmpPath, filePath);
}

export async function getOrCreateSessionEntry(params: {
  rootDir: string;
  sessionKey: string;
  profileId: string;
  now?: number;
  idleResetMinutes?: number;
}): Promise<{ store: SessionStoreData; entry: SessionEntry; created: boolean; reset: boolean }> {
  const now = params.now ?? Date.now();
  const store = await loadSessionStore(params.rootDir);
  const existing = store[params.sessionKey];

  const shouldIdleReset =
    existing &&
    typeof params.idleResetMinutes === "number" &&
    params.idleResetMinutes > 0 &&
    now - existing.updatedAt > params.idleResetMinutes * 60_000;

  if (!existing) {
    const entry: SessionEntry = {
      sessionId: generateSessionId(now),
      profile: params.profileId,
      updatedAt: now,
    };
    store[params.sessionKey] = entry;
    return { store, entry, created: true, reset: false };
  }

  if (shouldIdleReset) {
    const entry: SessionEntry = {
      sessionId: generateSessionId(now),
      profile: existing.profile,
      updatedAt: now,
      summary: undefined,
      spawnDepth: existing.spawnDepth,
      spawnedBy: existing.spawnedBy,
      llmOverride: existing.llmOverride,
      languageOverride: existing.languageOverride,
    };
    store[params.sessionKey] = entry;
    return { store, entry, created: false, reset: true };
  }

  const entry: SessionEntry = { ...existing, updatedAt: now };
  store[params.sessionKey] = entry;
  return { store, entry, created: false, reset: false };
}

export async function resetSession(params: {
  rootDir: string;
  sessionKey: string;
  now?: number;
  keepSummary?: boolean;
}): Promise<{ store: SessionStoreData; entry: SessionEntry }> {
  const now = params.now ?? Date.now();
  const store = await loadSessionStore(params.rootDir);
  const prior = store[params.sessionKey];
  if (!prior) {
    const entry: SessionEntry = {
      sessionId: generateSessionId(now),
      profile: "coder",
      updatedAt: now,
    };
    store[params.sessionKey] = entry;
    return { store, entry };
  }
  const entry: SessionEntry = {
    ...prior,
    sessionId: generateSessionId(now),
    updatedAt: now,
    summary: params.keepSummary ? prior.summary : undefined,
  };
  store[params.sessionKey] = entry;
  return { store, entry };
}

export async function linkSessions(params: {
  rootDir: string;
  key1: string;
  key2: string;
}): Promise<void> {
  const store = await loadSessionStore(params.rootDir);
  const entry1 = store[params.key1];
  const entry2 = store[params.key2];
  if (!entry1 || !entry2) {
    throw new Error(`Cannot link: session "${!entry1 ? params.key1 : params.key2}" not found`);
  }
  if (params.key1 === params.key2) return;

  const links1 = new Set(entry1.linkedSessions ?? []);
  const links2 = new Set(entry2.linkedSessions ?? []);
  links1.add(params.key2);
  links2.add(params.key1);
  entry1.linkedSessions = [...links1];
  entry2.linkedSessions = [...links2];
  store[params.key1] = entry1;
  store[params.key2] = entry2;
  await saveSessionStore(params.rootDir, store);
}

export async function unlinkSessions(params: {
  rootDir: string;
  key1: string;
  key2: string;
}): Promise<void> {
  const store = await loadSessionStore(params.rootDir);
  const entry1 = store[params.key1];
  const entry2 = store[params.key2];
  if (entry1?.linkedSessions) {
    entry1.linkedSessions = entry1.linkedSessions.filter((k) => k !== params.key2);
    if (entry1.linkedSessions.length === 0) entry1.linkedSessions = undefined;
    store[params.key1] = entry1;
  }
  if (entry2?.linkedSessions) {
    entry2.linkedSessions = entry2.linkedSessions.filter((k) => k !== params.key1);
    if (entry2.linkedSessions.length === 0) entry2.linkedSessions = undefined;
    store[params.key2] = entry2;
  }
  await saveSessionStore(params.rootDir, store);
}

export async function getLinkedSummaries(params: {
  rootDir: string;
  sessionKey: string;
}): Promise<string[]> {
  const store = await loadSessionStore(params.rootDir);
  const entry = store[params.sessionKey];
  if (!entry?.linkedSessions?.length) return [];

  const summaries: string[] = [];
  for (const linkedKey of entry.linkedSessions) {
    const linked = store[linkedKey];
    if (linked?.summary?.trim()) {
      summaries.push(`[${linkedKey}]: ${linked.summary.trim()}`);
    }
  }
  return summaries;
}
