import type { AgentTool } from "@mariozechner/pi-agent-core";
import type { OpenWolfConfig } from "./config.js";
import fs from "node:fs/promises";
import path from "node:path";

export type SkillManifest = {
  name: string;
  description: string;
  version: string;
  author?: string;
  tools: string[];
};

export interface Skill {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly tools: AgentTool[];
  init?(cfg: OpenWolfConfig): Promise<void>;
  cleanup?(): Promise<void>;
}

/**
 * Parse YAML frontmatter from a SKILL.md file content.
 * Expects content between --- markers at the top of the file.
 * Uses a minimal hand-rolled parser (no YAML dependency).
 */
function parseFrontmatter(content: string): Record<string, unknown> | undefined {
  const trimmed = content.trimStart();
  if (!trimmed.startsWith("---")) return undefined;

  const endIdx = trimmed.indexOf("---", 3);
  if (endIdx === -1) return undefined;

  const yamlBlock = trimmed.slice(3, endIdx).trim();
  if (!yamlBlock) return undefined;

  const result: Record<string, unknown> = {};
  for (const line of yamlBlock.split("\n")) {
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    let value: unknown = line.slice(colonIdx + 1).trim();

    // Handle YAML arrays: "tools: [read_file, write_file]" or multi-value
    if (typeof value === "string" && value.startsWith("[") && value.endsWith("]")) {
      value = value
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }

    if (key) result[key] = value;
  }
  return result;
}

function toSkillManifest(raw: Record<string, unknown>): SkillManifest | undefined {
  const name = typeof raw.name === "string" ? raw.name : undefined;
  const description = typeof raw.description === "string" ? raw.description : undefined;
  const version = typeof raw.version === "string" ? raw.version : undefined;
  const tools = Array.isArray(raw.tools) ? (raw.tools as string[]) : undefined;

  if (!name || !description || !version || !tools) return undefined;
  return {
    name,
    description,
    version,
    author: typeof raw.author === "string" ? raw.author : undefined,
    tools,
  };
}

export async function loadSkillManifest(skillDir: string): Promise<SkillManifest | undefined> {
  const skillMdPath = path.join(skillDir, "SKILL.md");
  const content = await fs.readFile(skillMdPath, "utf8").catch(() => undefined);
  if (!content) return undefined;

  const frontmatter = parseFrontmatter(content);
  if (!frontmatter) return undefined;

  return toSkillManifest(frontmatter);
}

export async function listSkills(
  skillsRoot: string,
): Promise<Array<{ id: string; dir: string; manifest?: SkillManifest }>> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(skillsRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const results: Array<{ id: string; dir: string; manifest?: SkillManifest }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(skillsRoot, entry.name);
    const manifest = await loadSkillManifest(dir);
    results.push({ id: entry.name, dir, manifest });
  }
  return results;
}
