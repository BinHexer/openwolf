import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

export type TeamActivityEventType = "agent_start" | "agent_done" | "message_sent" | "message_received" | "chain_complete" | "error";

export type TeamActivityEvent = {
  type: TeamActivityEventType;
  teamId: string;
  agentId?: string;
  fromAgent?: string;
  toAgent?: string;
  message?: string;
  response?: string;
  error?: string;
  step?: number;
  timestamp: number;
  durationMs?: number;
  tokensUsed?: number;
  channel?: string;
};

const DEFAULT_EVENTS_DIR = path.join(os.homedir(), ".openwolf", "events");

export class TeamActivityEventEmitter {
  private eventsDir: string;
  private counter = 0;

  constructor(eventsDir?: string) {
    this.eventsDir = eventsDir ?? DEFAULT_EVENTS_DIR;
  }

  async emit(event: TeamActivityEvent): Promise<void> {
    await fs.mkdir(this.eventsDir, { recursive: true });
    const filename = `${Date.now()}-${this.counter++}.json`;
    const filePath = path.join(this.eventsDir, filename);
    // Atomic write: tmp + rename
    const tmp = filePath + ".tmp";
    await fs.writeFile(tmp, JSON.stringify(event), "utf8");
    await fs.rename(tmp, filePath);
  }

  async clear(): Promise<void> {
    // Remove all .json files in events dir
    try {
      const entries = await fs.readdir(this.eventsDir);
      for (const e of entries) {
        if (e.endsWith(".json")) await fs.rm(path.join(this.eventsDir, e));
      }
    } catch { /* dir may not exist */ }
  }
}

export class TeamActivityEventReader {
  private eventsDir: string;
  private lastRead = new Set<string>();

  constructor(eventsDir?: string) {
    this.eventsDir = eventsDir ?? DEFAULT_EVENTS_DIR;
  }

  async readAll(): Promise<TeamActivityEvent[]> {
    try {
      const entries = await fs.readdir(this.eventsDir);
      const jsonFiles = entries.filter(e => e.endsWith(".json")).sort();
      const events: TeamActivityEvent[] = [];
      for (const file of jsonFiles) {
        const content = await fs.readFile(path.join(this.eventsDir, file), "utf8");
        events.push(JSON.parse(content));
      }
      return events;
    } catch {
      return [];
    }
  }

  async readNew(): Promise<TeamActivityEvent[]> {
    try {
      const entries = await fs.readdir(this.eventsDir);
      const jsonFiles = entries.filter(e => e.endsWith(".json")).sort();
      const newFiles = jsonFiles.filter(f => !this.lastRead.has(f));
      const events: TeamActivityEvent[] = [];
      for (const file of newFiles) {
        const content = await fs.readFile(path.join(this.eventsDir, file), "utf8");
        events.push(JSON.parse(content));
        this.lastRead.add(file);
      }
      return events;
    } catch {
      return [];
    }
  }

  async watch(callback: (event: TeamActivityEvent) => void, intervalMs = 1000): Promise<{ stop: () => void }> {
    // Poll for new events at intervalMs
    const timer = setInterval(async () => {
      const newEvents = await this.readNew();
      for (const event of newEvents) callback(event);
    }, intervalMs);
    return { stop: () => clearInterval(timer) };
  }
}
