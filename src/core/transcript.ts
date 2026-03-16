import fs from "node:fs/promises";
import path from "node:path";
import type { Message } from "@mariozechner/pi-ai";

export type TranscriptHeaderLine = {
  type: "header";
  version: 1;
  sessionId: string;
  sessionKey: string;
  createdAt: number;
  workspaceRoot: string;
};

export type TranscriptMessageLine = {
  type: "message";
  message: Message;
};

export type TranscriptSummaryLine = {
  type: "summary";
  text: string;
  createdAt: number;
};

export type TranscriptMetaLine = {
  type: "meta";
  event: string;
  createdAt: number;
  data?: unknown;
};

export type TranscriptTeamStartLine = {
  type: "team_start";
  teamId: string;
  goal: string;
  agents: string[];
  createdAt: number;
};

export type TranscriptAgentMessageLine = {
  type: "agent_message";
  fromAgent: string;
  toAgent: string;
  content: string;
  createdAt: number;
};

export type TranscriptTeamEndLine = {
  type: "team_end";
  teamId: string;
  totalSteps: number;
  createdAt: number;
};

export type TranscriptLine =
  | TranscriptHeaderLine
  | TranscriptMessageLine
  | TranscriptSummaryLine
  | TranscriptMetaLine
  | TranscriptTeamStartLine
  | TranscriptAgentMessageLine
  | TranscriptTeamEndLine;

export function resolveTranscriptsDir(rootDir: string): string {
  return path.join(rootDir, "transcripts");
}

export function resolveTranscriptPath(rootDir: string, sessionId: string): string {
  return path.join(resolveTranscriptsDir(rootDir), `${sessionId}.jsonl`);
}

export async function ensureTranscriptHeader(params: {
  rootDir: string;
  sessionId: string;
  sessionKey: string;
  workspaceRoot: string;
  now?: number;
}): Promise<string> {
  const now = params.now ?? Date.now();
  const transcriptsDir = resolveTranscriptsDir(params.rootDir);
  await fs.mkdir(transcriptsDir, { recursive: true });
  const transcriptPath = resolveTranscriptPath(params.rootDir, params.sessionId);
  const exists = await fs
    .stat(transcriptPath)
    .then(() => true)
    .catch((err: unknown) => {
      if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "ENOENT") {
        return false;
      }
      throw err;
    });
  if (!exists) {
    const header: TranscriptHeaderLine = {
      type: "header",
      version: 1,
      sessionId: params.sessionId,
      sessionKey: params.sessionKey,
      createdAt: now,
      workspaceRoot: params.workspaceRoot,
    };
    await fs.writeFile(transcriptPath, JSON.stringify(header) + "\n", { encoding: "utf8", mode: 0o600 });
  }
  return transcriptPath;
}

export async function appendTranscriptLine(transcriptPath: string, line: TranscriptLine): Promise<void> {
  await fs.appendFile(transcriptPath, JSON.stringify(line) + "\n", { encoding: "utf8", mode: 0o600 });
}

export async function loadTranscriptMessages(transcriptPath: string): Promise<Message[]> {
  const raw = await fs.readFile(transcriptPath, "utf8").catch((err: unknown) => {
    if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "ENOENT") {
      return "";
    }
    throw err;
  });
  if (!raw.trim()) {
    return [];
  }
  const messages: Message[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") {
      continue;
    }
    const type = (parsed as { type?: unknown }).type;
    if (type === "message") {
      const msg = (parsed as { message?: unknown }).message;
      if (msg && typeof msg === "object" && "role" in (msg as object)) {
        messages.push(msg as Message);
      }
    }
  }
  return messages;
}

export async function loadTranscriptState(transcriptPath: string): Promise<{
  messages: Message[];
  lastSummary?: string;
}> {
  const raw = await fs.readFile(transcriptPath, "utf8").catch((err: unknown) => {
    if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "ENOENT") {
      return "";
    }
    throw err;
  });
  if (!raw.trim()) {
    return { messages: [] };
  }

  let lastSummary: string | undefined;
  let messages: Message[] = [];

  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") {
      continue;
    }
    const type = (parsed as { type?: unknown }).type;
    if (type === "summary") {
      const text = (parsed as { text?: unknown }).text;
      if (typeof text === "string") {
        lastSummary = text;
        messages = [];
      }
      continue;
    }
    if (type === "message") {
      const msg = (parsed as { message?: unknown }).message;
      if (msg && typeof msg === "object" && "role" in (msg as object)) {
        messages.push(msg as Message);
      }
    }
  }

  return { messages, lastSummary };
}
