import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  MemoryBackendAdapter,
  MemoryBackendStatus,
  MemoryDocument,
  MemoryGetParams,
  MemoryHit,
  MemorySearchParams,
} from "./types.js";

const execFileAsync = promisify(execFile);

type QmdPathConfig = {
  path: string;
  name?: string;
  pattern?: string;
};

type QmdCollectionRoot = {
  path: string;
  pattern: string;
};

export type QmdMemoryBackendParams = {
  command: string;
  rootDir: string;
  agentId?: string;
  includeDefaultMemory: boolean;
  paths: QmdPathConfig[];
  commandTimeoutMs: number;
  maxSnippetChars?: number;
};

function clip(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export class QmdMemoryBackend implements MemoryBackendAdapter {
  readonly name = "qmd" as const;
  private readonly command: string;
  private readonly rootDir: string;
  private readonly commandTimeoutMs: number;
  private readonly maxSnippetChars: number;
  private readonly collectionRoots = new Map<string, QmdCollectionRoot>();
  private initialized = false;
  private readonly qmdHomeDir: string;

  constructor(params: QmdMemoryBackendParams) {
    this.command = params.command;
    this.rootDir = path.resolve(params.rootDir);
    this.commandTimeoutMs = params.commandTimeoutMs;
    this.maxSnippetChars = params.maxSnippetChars ?? 600;
    const stateRoot = path.join(os.homedir(), ".openwolf", "agents", params.agentId ?? "main", "qmd");
    this.qmdHomeDir = stateRoot;

    if (params.includeDefaultMemory) {
      this.collectionRoots.set("memory-root", {
        path: this.rootDir,
        pattern: "**/*.md",
      });
    }
    for (const item of params.paths) {
      const name = (item.name?.trim() || path.basename(item.path) || "extra").replace(/\s+/g, "-");
      this.collectionRoots.set(name, {
        path: path.resolve(item.path),
        pattern: item.pattern?.trim() || "**/*.md",
      });
    }
  }

  private async run(args: string[], timeoutMs = this.commandTimeoutMs): Promise<{ stdout: string; stderr: string }> {
    const xdgConfig = path.join(this.qmdHomeDir, "xdg-config");
    const xdgCache = path.join(this.qmdHomeDir, "xdg-cache");
    await fs.mkdir(xdgConfig, { recursive: true });
    await fs.mkdir(xdgCache, { recursive: true });

    const env = {
      ...process.env,
      XDG_CONFIG_HOME: xdgConfig,
      XDG_CACHE_HOME: xdgCache,
    };

    const result = await execFileAsync(this.command, args, {
      cwd: this.rootDir,
      env,
      timeout: timeoutMs,
      maxBuffer: 5_000_000,
      windowsHide: true,
    });
    return {
      stdout: result.stdout?.toString() ?? "",
      stderr: result.stderr?.toString() ?? "",
    };
  }

  private async ensureCollections(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    for (const [name, collection] of this.collectionRoots.entries()) {
      try {
        await this.run([
          "collection",
          "add",
          collection.path,
          "--name",
          name,
          "--mask",
          collection.pattern,
        ]);
      } catch {
        // Best-effort: query/reindex will still run and manager can fall back.
      }
    }
  }

  async status(): Promise<MemoryBackendStatus> {
    try {
      await this.run(["--version"], 2_000);
      return {
        backend: this.name,
        available: true,
        command: this.command,
      };
    } catch (err) {
      return {
        backend: this.name,
        available: false,
        reason: err instanceof Error ? err.message : String(err),
        command: this.command,
      };
    }
  }

  private normalizeSource(rawSource: string, collection?: string, line?: number): string {
    const source = rawSource.trim();
    const collectionName = collection?.trim();
    const sourcePath = path.isAbsolute(source)
      ? source
      : collectionName && this.collectionRoots.has(collectionName)
        ? path.join(this.collectionRoots.get(collectionName)!.path, source)
        : path.join(this.rootDir, source);

    const normalized = path.resolve(sourcePath);
    for (const [name, root] of this.collectionRoots.entries()) {
      const resolvedRoot = path.resolve(root.path);
      if (normalized.startsWith(resolvedRoot)) {
        const rel = path.relative(resolvedRoot, normalized).replace(/\\/g, "/");
        if (name === "memory-root") {
          return line ? `${rel}#L${line}` : rel;
        }
        const prefixed = `qmd/${name}/${rel}`;
        return line ? `${prefixed}#L${line}` : prefixed;
      }
    }
    return line ? `${normalized}#L${line}` : normalized;
  }

  async search(params: MemorySearchParams): Promise<MemoryHit[]> {
    const query = params.query.trim();
    if (!query) return [];

    await this.ensureCollections();
    const { stdout } = await this.run(["query", query, "--json"]);

    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`qmd query returned invalid JSON: ${message}`);
    }

    const rows = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { results?: unknown[] }).results)
        ? (parsed as { results: unknown[] }).results
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { hits?: unknown[] }).hits)
          ? (parsed as { hits: unknown[] }).hits
          : [];

    const maxSnippetChars = params.maxSnippetChars ?? this.maxSnippetChars;
    const hits: MemoryHit[] = [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const rec = row as Record<string, unknown>;
      const sourceRaw = String(rec.path ?? rec.file ?? rec.source ?? rec.id ?? "").trim();
      if (!sourceRaw) continue;
      const snippetRaw = String(rec.snippet ?? rec.text ?? rec.content ?? "").trim();
      const line = typeof rec.line === "number" && Number.isInteger(rec.line) ? rec.line : undefined;
      const score = typeof rec.score === "number" ? rec.score : undefined;
      const collection = typeof rec.collection === "string" ? rec.collection : undefined;
      const source = this.normalizeSource(sourceRaw, collection, line);
      hits.push({
        id: source,
        source,
        snippet: clip(snippetRaw || sourceRaw, maxSnippetChars),
        score,
        line,
        backend: this.name,
      });
    }

    return hits.slice(0, Math.max(1, params.limit ?? 5));
  }

  async get(params: MemoryGetParams): Promise<MemoryDocument | undefined> {
    const input = params.source.trim();
    if (!input) return undefined;

    let sourceNoLine = input;
    let line: number | undefined;
    const lineMatch = input.match(/#L(\d+)$/);
    if (lineMatch) {
      sourceNoLine = input.slice(0, -lineMatch[0].length);
      const parsedLine = Number.parseInt(lineMatch[1]!, 10);
      line = Number.isInteger(parsedLine) && parsedLine > 0 ? parsedLine : undefined;
    }

    let candidatePath: string;
    if (sourceNoLine.startsWith("qmd/")) {
      const parts = sourceNoLine.split("/");
      const collection = parts[1] ?? "";
      const rel = parts.slice(2).join("/");
      const root = this.collectionRoots.get(collection)?.path;
      if (!root || !rel) return undefined;
      candidatePath = path.resolve(root, rel);
    } else if (path.isAbsolute(sourceNoLine)) {
      candidatePath = sourceNoLine;
    } else {
      candidatePath = path.resolve(this.rootDir, sourceNoLine);
    }

    const content = await fs.readFile(candidatePath, "utf8").catch(() => undefined);
    if (content === undefined) return undefined;
    if (!line) {
      return { source: input, content: content.trim(), backend: this.name };
    }
    const lines = content.split(/\r?\n/);
    const start = Math.max(0, line - 2);
    const end = Math.min(lines.length, line + 1);
    const snippet = lines.slice(start, end).join("\n").trim();
    return { source: input, content: snippet || content.trim(), backend: this.name };
  }

  async reindex(): Promise<{ ok: boolean; message?: string }> {
    await this.ensureCollections();
    try {
      await this.run(["update"]);
      await this.run(["embed"]);
      return { ok: true, message: "QMD reindex complete." };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
