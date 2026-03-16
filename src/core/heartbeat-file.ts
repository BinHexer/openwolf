import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

export type HeartbeatFileEntry = {
  agentId: string;
  prompt: string;
  intervalDescription: string;
  intervalMs: number;
};

const MULTIPLIERS: Record<string, number> = {
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
};

export function parseIntervalDescription(desc: string): number {
  const match = desc.match(/every\s+(?:(\d+)\s+)?(minute|hour|day)s?/i);
  if (!match) {
    throw new Error(`Cannot parse interval: "${desc}"`);
  }

  const count = match[1] ? parseInt(match[1], 10) : 1;
  const unit = match[2].toLowerCase();
  const multiplier = MULTIPLIERS[unit];
  if (!multiplier) {
    throw new Error(`Unknown time unit: "${unit}"`);
  }

  return count * multiplier;
}

export function parseHeartbeatMd(content: string): HeartbeatFileEntry[] {
  const lines = content.split("\n");
  const entries: HeartbeatFileEntry[] = [];

  let currentDescription: string | undefined;
  let currentMs: number | undefined;

  for (const line of lines) {
    const trimmed = line.trim();

    // Check for interval heading
    if (trimmed.startsWith("## ")) {
      const heading = trimmed.slice(3).trim();
      try {
        currentMs = parseIntervalDescription(heading);
        currentDescription = heading;
      } catch {
        currentDescription = undefined;
        currentMs = undefined;
      }
      continue;
    }

    // Check for agent entry: - agentId: prompt
    if (trimmed.startsWith("- ") && currentDescription !== undefined && currentMs !== undefined) {
      const entryText = trimmed.slice(2).trim();
      const colonIdx = entryText.indexOf(":");
      if (colonIdx === -1) continue;

      const agentId = entryText.slice(0, colonIdx).trim();
      const prompt = entryText.slice(colonIdx + 1).trim();
      if (!agentId || !prompt) continue;

      entries.push({
        agentId,
        prompt,
        intervalDescription: currentDescription,
        intervalMs: currentMs,
      });
    }
  }

  return entries;
}

export async function loadHeartbeatFile(filePath?: string): Promise<HeartbeatFileEntry[] | undefined> {
  const resolved = filePath ?? path.join(os.homedir(), ".openwolf", "HEARTBEAT.md");
  try {
    const content = await fs.readFile(resolved, "utf-8");
    return parseHeartbeatMd(content);
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw err;
  }
}
