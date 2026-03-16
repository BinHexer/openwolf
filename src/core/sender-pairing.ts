import fs from "node:fs/promises";
import crypto from "node:crypto";

export type SenderRecord = {
  senderId: string;
  channel: string;
  status: "pending" | "approved";
  pairingCode: string;
  createdAt: number;
  approvedAt?: number;
  displayName?: string;
};

export class SenderStore {
  private filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  async load(): Promise<SenderRecord[]> {
    const raw = await fs.readFile(this.filePath, "utf8").catch((err: unknown) => {
      if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "ENOENT") {
        return "";
      }
      throw err;
    });
    if (!raw.trim()) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    return parsed as SenderRecord[];
  }

  private async save(records: SenderRecord[]): Promise<void> {
    const tmpPath = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    const json = JSON.stringify(records, null, 2) + "\n";
    await fs.writeFile(tmpPath, json, "utf8");
    await fs.rename(tmpPath, this.filePath);
  }

  async addPendingSender(channel: string, senderId: string, displayName?: string): Promise<SenderRecord> {
    const records = await this.load();
    const existing = records.find((r) => r.channel === channel && r.senderId === senderId);
    if (existing) return existing;

    const record: SenderRecord = {
      senderId,
      channel,
      status: "pending",
      pairingCode: this.generatePairingCode(),
      createdAt: Date.now(),
      displayName,
    };
    records.push(record);
    await this.save(records);
    return record;
  }

  async getSenderStatus(channel: string, senderId: string): Promise<SenderRecord | undefined> {
    const records = await this.load();
    return records.find((r) => r.channel === channel && r.senderId === senderId);
  }

  async approveSender(pairingCode: string): Promise<SenderRecord | undefined> {
    const records = await this.load();
    const record = records.find((r) => r.pairingCode === pairingCode && r.status === "pending");
    if (!record) return undefined;
    record.status = "approved";
    record.approvedAt = Date.now();
    await this.save(records);
    return record;
  }

  async unpairSender(channel: string, senderId: string): Promise<boolean> {
    const records = await this.load();
    const idx = records.findIndex((r) => r.channel === channel && r.senderId === senderId);
    if (idx === -1) return false;
    records.splice(idx, 1);
    await this.save(records);
    return true;
  }

  async listSenders(filter?: { status?: "pending" | "approved"; channel?: string }): Promise<SenderRecord[]> {
    const records = await this.load();
    if (!filter) return records;
    return records.filter((r) => {
      if (filter.status && r.status !== filter.status) return false;
      if (filter.channel && r.channel !== filter.channel) return false;
      return true;
    });
  }

  generatePairingCode(): string {
    return crypto.randomBytes(4).toString("hex").toUpperCase().slice(0, 8);
  }
}
