import fs from "node:fs/promises";
import path from "node:path";
import type {
  MemoryBackendAdapter,
  MemoryBackendStatus,
  MemoryDocument,
  MemoryGetParams,
  MemoryHit,
  MemorySearchParams,
} from "./types.js";

async function listMarkdownFiles(rootDir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string) => {
    let entries: Array<{ name: string; isDirectory: () => boolean; isFile: () => boolean }>;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        out.push(full);
      }
    }
  };

  await walk(rootDir);
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

function clip(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function parseSourceRef(source: string): { cleanSource: string; line?: number } {
  const [cleanSource, linePart] = source.split("#L", 2);
  const line = linePart ? Number.parseInt(linePart, 10) : undefined;
  return {
    cleanSource,
    line: Number.isInteger(line) && line! > 0 ? line : undefined,
  };
}

function makeSource(rootDir: string, absolutePath: string, line?: number): string {
  const rel = path.relative(rootDir, absolutePath).replace(/\\/g, "/");
  return line ? `${rel}#L${line}` : rel;
}

export class BuiltinMemoryBackend implements MemoryBackendAdapter {
  readonly name = "builtin" as const;
  private rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = rootDir;
  }

  async status(): Promise<MemoryBackendStatus> {
    try {
      await fs.mkdir(this.rootDir, { recursive: true });
      return { backend: this.name, available: true };
    } catch (err) {
      return {
        backend: this.name,
        available: false,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async search(params: MemorySearchParams): Promise<MemoryHit[]> {
    const query = params.query.trim().toLowerCase();
    if (!query) return [];

    const terms = query.split(/\s+/).filter(Boolean);
    const files = await listMarkdownFiles(this.rootDir);
    const hits: MemoryHit[] = [];
    const maxSnippetChars = params.maxSnippetChars ?? 600;
    const perFileLineCap = 3;

    for (const filePath of files) {
      const raw = await fs.readFile(filePath, "utf8").catch(() => "");
      if (!raw.trim()) continue;
      const lines = raw.split(/\r?\n/);
      const fileHits: Array<{ line: number; score: number; snippet: string }> = [];

      for (let i = 0; i < lines.length; i += 1) {
        const lineText = lines[i] ?? "";
        const lineLower = lineText.toLowerCase();
        let score = 0;
        for (const term of terms) {
          if (!term) continue;
          if (lineLower.includes(term)) score += 4;
        }
        if (lineLower.includes(query)) {
          score += 6;
        }
        if (score <= 0) continue;

        const context = [lines[i - 1], lines[i], lines[i + 1]].filter(Boolean).join(" ").trim();
        fileHits.push({
          line: i + 1,
          score,
          snippet: clip(context || lineText.trim(), maxSnippetChars),
        });
      }

      fileHits.sort((a, b) => (b.score - a.score) || (a.line - b.line));
      for (const item of fileHits.slice(0, perFileLineCap)) {
        const source = makeSource(this.rootDir, filePath, item.line);
        hits.push({
          id: source,
          source,
          snippet: item.snippet,
          score: item.score,
          line: item.line,
          backend: this.name,
        });
      }
    }

    hits.sort((a, b) => (b.score ?? 0) - (a.score ?? 0)
      || a.source.localeCompare(b.source));
    return hits.slice(0, Math.max(1, params.limit ?? 5));
  }

  async get(params: MemoryGetParams): Promise<MemoryDocument | undefined> {
    const parsed = parseSourceRef(params.source.trim());
    const candidate = path.resolve(this.rootDir, parsed.cleanSource);
    const rootResolved = path.resolve(this.rootDir);
    if (!candidate.startsWith(rootResolved)) {
      return undefined;
    }
    const content = await fs.readFile(candidate, "utf8").catch(() => undefined);
    if (content === undefined) return undefined;
    if (parsed.line) {
      const lines = content.split(/\r?\n/);
      const start = Math.max(0, parsed.line - 2);
      const end = Math.min(lines.length, parsed.line + 1);
      const snippet = lines.slice(start, end).join("\n").trim();
      return {
        source: params.source,
        content: snippet || content.trim(),
        backend: this.name,
      };
    }
    return {
      source: params.source,
      content: content.trim(),
      backend: this.name,
    };
  }

  async reindex(): Promise<{ ok: boolean; message?: string }> {
    return { ok: true, message: "Builtin backend reads markdown directly; no index rebuild required." };
  }
}
