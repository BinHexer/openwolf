import type { OpenWolfCore } from "./agent-runner.js";
import type { OpenWolfConfig } from "./config.js";

export type ChannelTarget = {
  channel: string; // "telegram" | "whatsapp" | "email" | "cli"
  recipientId: string; // chat ID, phone number, email, etc.
  threadId?: string;
  accountId?: string;
};

export type ChannelMessage = {
  channel: string;
  senderId: string;
  text: string;
  timestamp: number;
  mediaUrl?: string;
  mediaType?: string;
  metadata?: Record<string, unknown>;
};

export interface ChannelAdapter {
  readonly id: string;
  readonly name: string;
  start(params: { core: OpenWolfCore; cfg: OpenWolfConfig }): Promise<void>;
  stop(): Promise<void>;
  sendMessage(target: ChannelTarget, text: string): Promise<void>;
  sendFile?(target: ChannelTarget, filePath: string, mimeType: string): Promise<void>;
}
