import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import { MemoryManager, appendCitationIfNeeded } from "../memory/manager.js";

const MemorySaveParams = Type.Object({
  content: Type.String({
    description:
      "A concise fact, preference, or key information to remember across sessions. Write as a single line or short paragraph.",
  }),
});
type MemorySaveParams = Static<typeof MemorySaveParams>;

const MemoryReadParams = Type.Object({
  date: Type.Optional(
    Type.String({
      description:
        "Read memories from a specific date (YYYY-MM-DD) or date range (YYYY-MM-DD:YYYY-MM-DD). Omit to read all.",
    }),
  ),
});
type MemoryReadParams = Static<typeof MemoryReadParams>;

const MemorySearchParams = Type.Object({
  query: Type.String({
    description: "Search query for semantic + keyword memory retrieval.",
  }),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 20,
      description: "Maximum number of memory hits to return.",
    }),
  ),
});
type MemorySearchParams = Static<typeof MemorySearchParams>;

const MemoryGetParams = Type.Object({
  source: Type.String({
    description: "Source path returned by memory_search (for example MEMORY.md#L12).",
  }),
});
type MemoryGetParams = Static<typeof MemoryGetParams>;

function resolveMemoryPath(customPath?: string): string {
  return customPath ?? path.join(os.homedir(), ".openwolf", "MEMORY.md");
}

/**
 * Load MEMORY.md content for injection into system prompt.
 * Returns undefined if the file doesn't exist.
 */
export async function loadMemory(memoryPath?: string): Promise<string | undefined> {
  const p = resolveMemoryPath(memoryPath);
  try {
    const content = await fs.readFile(p, "utf8");
    return content.trim() || undefined;
  } catch {
    return undefined;
  }
}

async function readDailyMemory(dailyDir: string, dateSpec: string): Promise<string | undefined> {
  if (dateSpec.includes(":")) {
    const [start, end] = dateSpec.split(":");
    let files: string[];
    try {
      files = await fs.readdir(dailyDir);
    } catch {
      return undefined;
    }
    const matching = files
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.replace(".md", ""))
      .filter((d) => d >= start! && d <= end!)
      .sort();
    if (matching.length === 0) return undefined;
    const parts = await Promise.all(
      matching.map((d) => fs.readFile(path.join(dailyDir, `${d}.md`), "utf8").catch(() => "")),
    );
    return parts.filter(Boolean).join("\n---\n") || undefined;
  }

  // Single date
  try {
    return await fs.readFile(path.join(dailyDir, `${dateSpec}.md`), "utf8");
  } catch {
    return undefined;
  }
}

function resolveReadPolicyError(params?: { canRead?: () => boolean; getReadDeniedReason?: () => string }): string | undefined {
  if (!params?.canRead) return undefined;
  if (params.canRead()) return undefined;
  return params.getReadDeniedReason?.() ?? "Memory retrieval is disabled by scope policy.";
}

export function createMemorySaveTool(params?: { memoryPath?: string; afterWrite?: () => Promise<void> | void }): AgentTool {
  const memPath = resolveMemoryPath(params?.memoryPath);

  return {
    name: "memory_save",
    label: "Save Memory",
    description:
      "Save a fact or preference to long-term memory (MEMORY.md). This persists across sessions. Use for: user preferences, key facts, project context, important decisions.",
    parameters: MemorySaveParams,
    execute: async (_toolCallId, input, _signal) => {
      const { content } = input as MemorySaveParams;
      const timestamp = new Date().toISOString().slice(0, 10);
      const line = `- [${timestamp}] ${content.trim()}\n`;

      await fs.mkdir(path.dirname(memPath), { recursive: true });

      // Check if file exists, create with header if not
      let exists = false;
      try {
        await fs.access(memPath);
        exists = true;
      } catch {
        // Will create
      }

      if (!exists) {
        await fs.writeFile(memPath, `# OpenWolf Memory\n\n${line}`, "utf8");
      } else {
        await fs.appendFile(memPath, line, "utf8");
      }

      // Also write to daily notes file: ~/.openwolf/memory/YYYY-MM-DD.md
      const dailyDir = path.join(path.dirname(memPath), "memory");
      const dailyFile = path.join(dailyDir, `${timestamp}.md`);
      await fs.mkdir(dailyDir, { recursive: true });
      let dailyExists = false;
      try {
        await fs.access(dailyFile);
        dailyExists = true;
      } catch {
        // Will create
      }
      if (!dailyExists) {
        await fs.writeFile(dailyFile, `# Memory Notes: ${timestamp}\n\n${line}`, "utf8");
      } else {
        await fs.appendFile(dailyFile, line, "utf8");
      }

      await params?.afterWrite?.();

      return {
        content: [{ type: "text", text: `Saved to memory: ${content.trim()}` }],
        details: { path: memPath, dailyPath: dailyFile },
      };
    },
  };
}

export function createMemoryReadTool(params?: {
  memoryPath?: string;
  canRead?: () => boolean;
  getReadDeniedReason?: () => string;
}): AgentTool {
  const memPath = resolveMemoryPath(params?.memoryPath);

  return {
    name: "memory_read",
    label: "Read Memory",
    description:
      "Read all saved long-term memories. Use this to recall user preferences, past decisions, or important facts.",
    parameters: MemoryReadParams,
    execute: async (_toolCallId, input, _signal) => {
      const denied = resolveReadPolicyError(params);
      if (denied) {
        return {
          content: [{ type: "text", text: denied }],
          details: { blocked: true },
        };
      }

      const { date } = input as MemoryReadParams;

      // If a date/range is specified, read from daily notes
      if (date) {
        const dailyDir = path.join(path.dirname(memPath), "memory");
        const daily = await readDailyMemory(dailyDir, date);
        if (!daily) {
          return {
            content: [{ type: "text", text: `No memories found for date: ${date}` }],
            details: {},
          };
        }
        return {
          content: [{ type: "text", text: daily }],
          details: { date, chars: daily.length },
        };
      }

      // Default: read global MEMORY.md
      const content = await loadMemory(memPath);
      if (!content) {
        return {
          content: [{ type: "text", text: "No memories saved yet." }],
          details: {},
        };
      }
      return {
        content: [{ type: "text", text: content }],
        details: { path: memPath, chars: content.length },
      };
    },
  };
}

export function createMemorySearchTool(params: { manager: MemoryManager }): AgentTool {
  return {
    name: "memory_search",
    label: "Search Memory",
    description:
      "Search memory using hybrid retrieval. Returns snippets with source references for follow-up lookup.",
    parameters: MemorySearchParams,
    execute: async (_toolCallId, input, _signal) => {
      const denied = resolveReadPolicyError({
        canRead: () => params.manager.isReadAllowed(),
        getReadDeniedReason: () => params.manager.getReadDeniedReason(),
      });
      if (denied) {
        return {
          content: [{ type: "text", text: denied }],
          details: { blocked: true },
        };
      }

      const { query, limit } = input as MemorySearchParams;
      const hits = await params.manager.search({
        query: query.trim(),
        limit: limit ?? 5,
      });
      if (hits.length === 0) {
        return {
          content: [{ type: "text", text: `No memory matches found for: ${query}` }],
          details: { hits: 0 },
        };
      }

      const citationMode = params.manager.getCitationMode();
      const lines = hits.map((hit, idx) => {
        const rendered = appendCitationIfNeeded(hit.snippet, hit.source, citationMode);
        return `${idx + 1}. ${rendered}`;
      });
      return {
        content: [{ type: "text", text: lines.join("\n\n") }],
        details: {
          hits: hits.length,
          sources: hits.map((hit) => ({ source: hit.source, score: hit.score, backend: hit.backend })),
        },
      };
    },
  };
}

export function createMemoryGetTool(params: { manager: MemoryManager }): AgentTool {
  return {
    name: "memory_get",
    label: "Get Memory Source",
    description: "Load full content for a specific memory source returned by memory_search.",
    parameters: MemoryGetParams,
    execute: async (_toolCallId, input, _signal) => {
      const denied = resolveReadPolicyError({
        canRead: () => params.manager.isReadAllowed(),
        getReadDeniedReason: () => params.manager.getReadDeniedReason(),
      });
      if (denied) {
        return {
          content: [{ type: "text", text: denied }],
          details: { blocked: true },
        };
      }

      const { source } = input as MemoryGetParams;
      const doc = await params.manager.get({ source: source.trim() });
      if (!doc) {
        return {
          content: [{ type: "text", text: `Memory source not found: ${source}` }],
          details: { found: false },
        };
      }
      const citationMode = params.manager.getCitationMode();
      const rendered = appendCitationIfNeeded(doc.content, doc.source, citationMode);
      return {
        content: [{ type: "text", text: rendered }],
        details: { found: true, source: doc.source, backend: doc.backend, chars: doc.content.length },
      };
    },
  };
}
