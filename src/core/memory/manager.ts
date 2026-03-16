import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { MemoryCitationsMode, OpenWolfConfig } from "../config.js";
import { getAgentWorkspacePath } from "../agent-workspace.js";
import { loadSessionStore, resolveSessionsRootDir } from "../session-store.js";
import { resolveTranscriptPath } from "../transcript.js";
import { BuiltinMemoryBackend } from "./builtin.js";
import { QmdMemoryBackend } from "./qmd.js";
import type {
  MemoryBackendAdapter,
  MemoryDocument,
  MemoryGetParams,
  MemoryHit,
  MemoryReindexResult,
  MemorySearchParams,
} from "./types.js";

export type MemoryRuntimeContext = {
  agentId?: string;
  channel?: string;
  chatType?: "direct" | "group" | "thread" | "unknown";
};

export type MemoryManagerStatus = {
  configuredBackend: "builtin" | "qmd";
  activeBackend: "builtin" | "qmd";
  fallbackActive: boolean;
  fallbackReason?: string;
  readAllowed: boolean;
  channel?: string;
  chatType: "direct" | "group" | "thread" | "unknown";
  memoryRootDir: string;
  memoryPath: string;
  qmdCommand?: string;
  qmdCommandAvailable?: boolean;
  remediationHint?: string;
};

const DEFAULT_SCOPE_RULE = { action: "allow" as const, chatType: "direct" as const };
const qmdBootSyncDone = new Set<string>();
const qmdIntervals = new Map<string, ReturnType<typeof setInterval>>();

function resolveMemoryRootDir(cfg: OpenWolfConfig, agentId?: string): string {
  if (agentId?.trim()) {
    try {
      return getAgentWorkspacePath(agentId.trim(), cfg);
    } catch {
      // Fall back to global scope if agent id was removed from config.
    }
  }
  return path.join(os.homedir(), ".openwolf");
}

function resolveQmdStateDir(agentId?: string): string {
  return path.join(os.homedir(), ".openwolf", "agents", agentId?.trim() || "main", "qmd");
}

function normalizeChatType(
  chatType?: "direct" | "group" | "thread" | "unknown",
): "direct" | "group" | "thread" | "unknown" {
  return chatType ?? "unknown";
}

function isReadAllowed(cfg: OpenWolfConfig, context: MemoryRuntimeContext): boolean {
  const chatType = normalizeChatType(context.chatType);
  const channel = context.channel?.trim();
  const scope = cfg.memory?.scope;

  // Default posture: DM-only.
  const rules: Array<{ action: "allow" | "deny"; channel?: string; chatType?: string }> =
    scope?.rules?.length ? scope.rules : [DEFAULT_SCOPE_RULE];
  let decision: "allow" | "deny" = (scope?.default ?? "deny");

  for (const rule of rules) {
    const channelMatch = !rule.channel || rule.channel === channel;
    const chatTypeMatch = !rule.chatType || rule.chatType === chatType;
    if (channelMatch && chatTypeMatch) {
      decision = rule.action;
    }
  }

  return decision === "allow";
}

function makeFallbackReason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function extractTextFromTranscriptMessage(message: Record<string, unknown>): string {
  const content = message.content;
  if (typeof content === "string") {
    return content.trim();
  }
  if (Array.isArray(content)) {
    const chunks: string[] = [];
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      const type = (block as { type?: unknown }).type;
      if (type !== "text") continue;
      const text = (block as { text?: unknown }).text;
      if (typeof text === "string" && text.trim()) {
        chunks.push(text.trim());
      }
    }
    return chunks.join("\n").trim();
  }
  return "";
}

async function renderTranscriptMarkdown(transcriptPath: string, sessionKey: string): Promise<string | undefined> {
  const raw = await fs.readFile(transcriptPath, "utf8").catch(() => "");
  if (!raw.trim()) return undefined;

  const turns: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") continue;
    if ((parsed as { type?: unknown }).type !== "message") continue;

    const message = (parsed as { message?: unknown }).message;
    if (!message || typeof message !== "object") continue;

    const role = (message as { role?: unknown }).role;
    if (role !== "user" && role !== "assistant") continue;

    const text = extractTextFromTranscriptMessage(message as Record<string, unknown>);
    if (!text) continue;

    turns.push(`## ${role === "user" ? "User" : "Assistant"}\n${text}`);
  }

  if (turns.length === 0) return undefined;
  return `# Session ${sessionKey}\n\n${turns.join("\n\n")}\n`;
}

export function appendCitationIfNeeded(
  text: string,
  source: string,
  mode: MemoryCitationsMode,
): string {
  if (mode === "off") return text;
  if (mode === "auto" || mode === "on") {
    return `${text}\nSource: ${source}`;
  }
  return text;
}

export class MemoryManager {
  private cfg: OpenWolfConfig;
  private context: MemoryRuntimeContext;
  private configuredBackend: "builtin" | "qmd";
  private activeBackend: MemoryBackendAdapter;
  private builtin: BuiltinMemoryBackend;
  private qmd?: QmdMemoryBackend;
  private fallbackReason?: string;
  private bootSyncPromise?: Promise<void>;
  private writeDebounceTimer?: ReturnType<typeof setTimeout>;
  private qmdCommand?: string;
  private qmdCommandAvailable?: boolean;
  private readonly sessionExportDir?: string;
  private readonly sessionRetentionDays?: number;
  readonly memoryRootDir: string;
  readonly memoryPath: string;
  readonly memoryDailyDir: string;

  constructor(cfg: OpenWolfConfig, context: MemoryRuntimeContext = {}) {
    this.cfg = cfg;
    this.context = context;
    this.configuredBackend = cfg.memory?.backend ?? "builtin";
    this.memoryRootDir = resolveMemoryRootDir(cfg, context.agentId);
    this.memoryPath = path.join(this.memoryRootDir, "MEMORY.md");
    this.memoryDailyDir = path.join(this.memoryRootDir, "memory");
    this.builtin = new BuiltinMemoryBackend(this.memoryRootDir);
    this.activeBackend = this.builtin;

    if (this.configuredBackend === "qmd") {
      this.qmdCommand = cfg.memory?.qmd?.command ?? "qmd";
      const qmdSessionCfg = cfg.memory?.qmd?.sessions;
      const sessionExportEnabled = qmdSessionCfg?.enabled === true;
      this.sessionExportDir = sessionExportEnabled
        ? path.resolve(qmdSessionCfg.exportDir ?? path.join(resolveQmdStateDir(context.agentId), "sessions"))
        : undefined;
      this.sessionRetentionDays = sessionExportEnabled ? qmdSessionCfg?.retentionDays : undefined;

      const paths = [...(cfg.memory?.qmd?.paths ?? [])];
      if (this.sessionExportDir) {
        paths.push({
          path: this.sessionExportDir,
          name: "sessions",
          pattern: "**/*.md",
        });
      }

      this.qmd = new QmdMemoryBackend({
        command: this.qmdCommand,
        rootDir: this.memoryRootDir,
        agentId: context.agentId,
        includeDefaultMemory: cfg.memory?.qmd?.includeDefaultMemory ?? true,
        paths,
        commandTimeoutMs: cfg.memory?.qmd?.update?.commandTimeoutMs ?? cfg.memory?.qmd?.limits?.timeoutMs ?? 4_000,
        maxSnippetChars: cfg.memory?.qmd?.limits?.maxSnippetChars ?? 600,
      });
      this.activeBackend = this.qmd;
      this.scheduleQmdMaintenance();
    }
  }

  private scheduleQmdMaintenance(): void {
    if (!this.qmd) return;
    if (process.env.VITEST) return;
    const updateCfg = this.cfg.memory?.qmd?.update;
    const key = `${this.context.agentId ?? "main"}::${this.memoryRootDir}`;

    if (updateCfg?.onBoot !== false && !qmdBootSyncDone.has(key)) {
      qmdBootSyncDone.add(key);
      const bootRun = this.reindex().then(() => undefined).catch(() => undefined);
      if (updateCfg?.waitForBootSync === true) {
        this.bootSyncPromise = bootRun;
      }
    }

    const intervalMs = updateCfg?.intervalMs ?? 0;
    if (intervalMs > 0 && !qmdIntervals.has(key)) {
      const timer = setInterval(() => {
        void this.reindex().catch(() => undefined);
      }, intervalMs);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
      qmdIntervals.set(key, timer);
    }
  }

  private async waitForBootSyncIfNeeded(): Promise<void> {
    if (!this.bootSyncPromise) return;
    const pending = this.bootSyncPromise;
    await pending.catch(() => undefined);
    if (this.bootSyncPromise === pending) {
      this.bootSyncPromise = undefined;
    }
  }

  private async exportSessionTranscripts(): Promise<void> {
    if (!this.sessionExportDir) return;

    const sessionsRoot = resolveSessionsRootDir(this.cfg);
    const store = await loadSessionStore(sessionsRoot).catch(() => ({}));
    await fs.mkdir(this.sessionExportDir, { recursive: true });

    const cutoffMs =
      typeof this.sessionRetentionDays === "number" && this.sessionRetentionDays > 0
        ? Date.now() - this.sessionRetentionDays * 24 * 60 * 60 * 1000
        : undefined;
    const targetAgentId = this.context.agentId?.trim();
    const keep = new Set<string>();

    for (const [sessionKey, entry] of Object.entries(store)) {
      if (!entry?.sessionId) continue;
      if (targetAgentId && entry.agentId !== targetAgentId) continue;
      if (cutoffMs && entry.updatedAt < cutoffMs) continue;

      const transcriptPath = resolveTranscriptPath(sessionsRoot, entry.sessionId);
      const markdown = await renderTranscriptMarkdown(transcriptPath, sessionKey);
      if (!markdown) continue;

      const outPath = path.resolve(path.join(this.sessionExportDir, `${entry.sessionId}.md`));
      await fs.writeFile(outPath, markdown, "utf8");
      keep.add(outPath);
    }

    const existing = await fs.readdir(this.sessionExportDir).catch(() => []);
    for (const name of existing) {
      if (!name.endsWith(".md")) continue;
      const fullPath = path.resolve(path.join(this.sessionExportDir, name));
      if (keep.has(fullPath)) continue;
      await fs.rm(fullPath, { force: true });
    }
  }

  getCitationMode(): MemoryCitationsMode {
    return this.cfg.memory?.citations ?? "auto";
  }

  isReadAllowed(): boolean {
    return isReadAllowed(this.cfg, this.context);
  }

  getReadDeniedReason(): string {
    return `Memory retrieval is disabled by scope policy for channel=${this.context.channel ?? "unknown"} chatType=${normalizeChatType(this.context.chatType)}.`;
  }

  onMemoryWritten(): void {
    if (!this.qmd) return;
    if (process.env.VITEST) return;

    const debounceMs = this.cfg.memory?.qmd?.update?.debounceMs ?? 0;
    if (debounceMs <= 0) {
      void this.reindex().catch(() => undefined);
      return;
    }

    if (this.writeDebounceTimer) {
      clearTimeout(this.writeDebounceTimer);
    }
    this.writeDebounceTimer = setTimeout(() => {
      this.writeDebounceTimer = undefined;
      void this.reindex().catch(() => undefined);
    }, debounceMs);
    if (typeof this.writeDebounceTimer.unref === "function") {
      this.writeDebounceTimer.unref();
    }
  }

  private async runWithFallback<T>(op: (backend: MemoryBackendAdapter) => Promise<T>): Promise<T> {
    await this.waitForBootSyncIfNeeded();

    if (this.activeBackend.name === "qmd" && this.qmd) {
      try {
        return await op(this.qmd);
      } catch (err) {
        this.fallbackReason = makeFallbackReason(err);
        this.activeBackend = this.builtin;
      }
    }
    return await op(this.builtin);
  }

  async status(): Promise<MemoryManagerStatus> {
    let remediationHint: string | undefined;

    if (this.qmd) {
      const qmdStatus = await this.qmd.status();
      this.qmdCommand = qmdStatus.command ?? this.qmdCommand;
      this.qmdCommandAvailable = qmdStatus.available;

      if (!qmdStatus.available && this.activeBackend.name === "qmd") {
        this.fallbackReason = qmdStatus.reason || "QMD unavailable";
        this.activeBackend = this.builtin;
      }
      if (!qmdStatus.available) {
        remediationHint = `Install QMD and ensure \`${this.qmdCommand ?? "qmd"}\` is on PATH.`;
      }
    }

    return {
      configuredBackend: this.configuredBackend,
      activeBackend: this.activeBackend.name,
      fallbackActive: this.configuredBackend !== this.activeBackend.name,
      fallbackReason: this.fallbackReason,
      readAllowed: this.isReadAllowed(),
      channel: this.context.channel,
      chatType: normalizeChatType(this.context.chatType),
      memoryRootDir: this.memoryRootDir,
      memoryPath: this.memoryPath,
      qmdCommand: this.qmdCommand,
      qmdCommandAvailable: this.qmdCommandAvailable,
      remediationHint,
    };
  }

  async search(params: MemorySearchParams): Promise<MemoryHit[]> {
    if (!this.isReadAllowed()) {
      throw new Error(this.getReadDeniedReason());
    }
    return await this.runWithFallback((backend) => backend.search(params));
  }

  async get(params: MemoryGetParams): Promise<MemoryDocument | undefined> {
    if (!this.isReadAllowed()) {
      throw new Error(this.getReadDeniedReason());
    }
    return await this.runWithFallback((backend) => backend.get(params));
  }

  async reindex(): Promise<MemoryReindexResult> {
    if (this.configuredBackend !== "qmd" || !this.qmd) {
      return { ok: true, message: "Builtin backend reads markdown directly; no index rebuild required." };
    }

    try {
      await this.exportSessionTranscripts();
    } catch (err) {
      this.fallbackReason = `QMD session export failed: ${makeFallbackReason(err)}`;
    }

    const result = await this.qmd.reindex?.();
    if (result?.ok) {
      this.activeBackend = this.qmd;
      this.fallbackReason = undefined;
      return result;
    }

    this.fallbackReason = result?.message || "QMD reindex failed";
    this.activeBackend = this.builtin;
    return result ?? { ok: false, message: this.fallbackReason };
  }

  async buildPromptInjection(query: string): Promise<string | undefined> {
    const trimmedQuery = query.trim();
    if (!trimmedQuery) return undefined;

    const injection = this.cfg.memory?.injection;
    if (injection?.enabled === false) return undefined;
    if (!this.isReadAllowed()) return undefined;

    const maxResults = injection?.maxResults ?? 3;
    const maxInjectedChars = injection?.maxInjectedChars ?? this.cfg.memory?.qmd?.limits?.maxInjectedChars ?? 1200;
    const citationMode = this.getCitationMode();
    const hits = await this.search({
      query: trimmedQuery,
      limit: maxResults,
      maxSnippetChars: Math.min(400, maxInjectedChars),
    }).catch(() => []);
    if (hits.length === 0) return undefined;

    const blocks: string[] = [];
    for (const hit of hits) {
      const rendered = appendCitationIfNeeded(hit.snippet, hit.source, citationMode);
      blocks.push(rendered);
    }
    const text = blocks.join("\n---\n").trim();
    if (!text) return undefined;
    if (text.length <= maxInjectedChars) return text;
    return `${text.slice(0, maxInjectedChars).trimEnd()}…`;
  }
}
