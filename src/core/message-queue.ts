import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const MAX_CONTENT_SIZE = 100 * 1024; // 100KB
const AGENT_ID_RE = /^[a-zA-Z0-9_-]+$/;

export type AgentMessage = {
  id: string;
  fromAgent: string;
  toAgent: string;
  teamId?: string;
  sessionKey: string;
  content: string;
  timestamp: number;
  replyTo?: string;
  priority: "normal" | "high";
};

function validateAgentId(agentId: string): void {
  if (!AGENT_ID_RE.test(agentId)) {
    throw new Error(
      `Invalid agent ID "${agentId}": must contain only alphanumeric characters, hyphens, and underscores`,
    );
  }
}

function validateContentSize(content: string): void {
  const byteLength = Buffer.byteLength(content, "utf8");
  if (byteLength > MAX_CONTENT_SIZE) {
    throw new Error(
      `Message content exceeds maximum size of ${MAX_CONTENT_SIZE} bytes (got ${byteLength})`,
    );
  }
}

function generateMessageId(now: number): string {
  const rand = crypto.randomBytes(6).toString("hex");
  return `${now}-${rand}`;
}

export class MessageQueue {
  private incomingDir: string;
  private processingDir: string;
  private outgoingDir: string;

  constructor(private queueRoot: string) {
    this.incomingDir = path.join(queueRoot, "incoming");
    this.processingDir = path.join(queueRoot, "processing");
    this.outgoingDir = path.join(queueRoot, "outgoing");
  }

  async init(): Promise<void> {
    await fs.mkdir(this.incomingDir, { recursive: true });
    await fs.mkdir(this.processingDir, { recursive: true });
    await fs.mkdir(this.outgoingDir, { recursive: true });
  }

  async enqueue(
    msg: Omit<AgentMessage, "id" | "timestamp">,
  ): Promise<AgentMessage> {
    validateAgentId(msg.fromAgent);
    validateAgentId(msg.toAgent);
    validateContentSize(msg.content);

    const now = Date.now();
    const id = generateMessageId(now);

    const message: AgentMessage = {
      ...msg,
      id,
      timestamp: now,
    };

    const filePath = path.join(this.incomingDir, `${id}.json`);
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    const json = JSON.stringify(message, null, 2) + "\n";

    await fs.writeFile(tmpPath, json, "utf8");
    await fs.rename(tmpPath, filePath);

    return message;
  }

  async dequeue(agentId: string): Promise<AgentMessage | null> {
    const pending = await this.listIncoming(agentId);
    if (pending.length === 0) {
      return null;
    }

    // Sort: high priority first, then by timestamp (oldest first)
    pending.sort((a, b) => {
      if (a.priority !== b.priority) {
        return a.priority === "high" ? -1 : 1;
      }
      return a.timestamp - b.timestamp;
    });

    const message = pending[0];
    const srcPath = path.join(this.incomingDir, `${message.id}.json`);
    const destPath = path.join(this.processingDir, `${message.id}.json`);

    await fs.rename(srcPath, destPath);

    return message;
  }

  async complete(messageId: string, response?: string): Promise<void> {
    if (response !== undefined) {
      // Read the original message to get context for the response
      const processingPath = path.join(
        this.processingDir,
        `${messageId}.json`,
      );
      const raw = await fs.readFile(processingPath, "utf8");
      const original: AgentMessage = JSON.parse(raw);

      const now = Date.now();
      const responseId = generateMessageId(now);
      const responseMsg: AgentMessage = {
        id: responseId,
        fromAgent: original.toAgent,
        toAgent: original.fromAgent,
        teamId: original.teamId,
        sessionKey: original.sessionKey,
        content: response,
        timestamp: now,
        replyTo: messageId,
        priority: "normal",
      };

      const outPath = path.join(this.outgoingDir, `${responseId}.json`);
      const tmpPath = `${outPath}.tmp-${process.pid}-${Date.now()}`;
      const json = JSON.stringify(responseMsg, null, 2) + "\n";

      await fs.writeFile(tmpPath, json, "utf8");
      await fs.rename(tmpPath, outPath);
    }

    const processingPath = path.join(
      this.processingDir,
      `${messageId}.json`,
    );
    await fs.unlink(processingPath);
  }

  async peek(agentId: string): Promise<AgentMessage[]> {
    const pending = await this.listIncoming(agentId);

    pending.sort((a, b) => {
      if (a.priority !== b.priority) {
        return a.priority === "high" ? -1 : 1;
      }
      return a.timestamp - b.timestamp;
    });

    return pending;
  }

  async recover(): Promise<number> {
    const files = await this.readDir(this.processingDir);
    let count = 0;

    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const srcPath = path.join(this.processingDir, file);
      const destPath = path.join(this.incomingDir, file);
      await fs.rename(srcPath, destPath);
      count++;
    }

    return count;
  }

  async purge(): Promise<void> {
    await this.removeAllFiles(this.incomingDir);
    await this.removeAllFiles(this.processingDir);
    await this.removeAllFiles(this.outgoingDir);
  }

  private async listIncoming(agentId: string): Promise<AgentMessage[]> {
    const files = await this.readDir(this.incomingDir);
    const messages: AgentMessage[] = [];

    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const filePath = path.join(this.incomingDir, file);
      const raw = await fs.readFile(filePath, "utf8");
      const msg: AgentMessage = JSON.parse(raw);
      if (msg.toAgent === agentId || msg.toAgent === "broadcast") {
        messages.push(msg);
      }
    }

    return messages;
  }

  private async readDir(dir: string): Promise<string[]> {
    try {
      return await fs.readdir(dir);
    } catch (err: unknown) {
      if (
        err &&
        typeof err === "object" &&
        "code" in err &&
        (err as { code?: string }).code === "ENOENT"
      ) {
        return [];
      }
      throw err;
    }
  }

  private async removeAllFiles(dir: string): Promise<void> {
    const files = await this.readDir(dir);
    for (const file of files) {
      await fs.unlink(path.join(dir, file));
    }
  }
}
