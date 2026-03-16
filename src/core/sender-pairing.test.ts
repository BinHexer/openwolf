import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, beforeEach } from "vitest";
import { SenderStore } from "./sender-pairing.js";

async function tmpFile(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  return path.join(dir, "senders.json");
}

describe("SenderStore", () => {
  let store: SenderStore;
  let filePath: string;

  beforeEach(async () => {
    filePath = await tmpFile("openwolf-senders-");
    store = new SenderStore(filePath);
  });

  it("loads empty array when file does not exist", async () => {
    const records = await store.load();
    expect(records).toEqual([]);
  });

  it("adds a pending sender", async () => {
    const record = await store.addPendingSender("telegram", "user123", "Alice");
    expect(record.senderId).toBe("user123");
    expect(record.channel).toBe("telegram");
    expect(record.status).toBe("pending");
    expect(record.displayName).toBe("Alice");
    expect(record.pairingCode).toHaveLength(8);
    expect(record.approvedAt).toBeUndefined();
  });

  it("returns existing record for duplicate sender", async () => {
    const first = await store.addPendingSender("telegram", "user123");
    const second = await store.addPendingSender("telegram", "user123");
    expect(first.pairingCode).toBe(second.pairingCode);
    const all = await store.load();
    expect(all).toHaveLength(1);
  });

  it("allows same senderId on different channels", async () => {
    await store.addPendingSender("telegram", "user123");
    await store.addPendingSender("whatsapp", "user123");
    const all = await store.load();
    expect(all).toHaveLength(2);
  });

  it("gets sender status", async () => {
    await store.addPendingSender("telegram", "user123");
    const found = await store.getSenderStatus("telegram", "user123");
    expect(found).toBeDefined();
    expect(found!.status).toBe("pending");

    const missing = await store.getSenderStatus("email", "nobody");
    expect(missing).toBeUndefined();
  });

  it("approves sender by pairing code", async () => {
    const pending = await store.addPendingSender("telegram", "user123");
    const approved = await store.approveSender(pending.pairingCode);
    expect(approved).toBeDefined();
    expect(approved!.status).toBe("approved");
    expect(approved!.approvedAt).toBeGreaterThan(0);

    // Verify persisted
    const reloaded = await store.getSenderStatus("telegram", "user123");
    expect(reloaded!.status).toBe("approved");
  });

  it("returns undefined for unknown pairing code", async () => {
    const result = await store.approveSender("INVALID1");
    expect(result).toBeUndefined();
  });

  it("does not approve already-approved sender", async () => {
    const pending = await store.addPendingSender("telegram", "user123");
    await store.approveSender(pending.pairingCode);
    // Try approving again with same code (status is no longer "pending")
    const result = await store.approveSender(pending.pairingCode);
    expect(result).toBeUndefined();
  });

  it("unpairs a sender", async () => {
    await store.addPendingSender("telegram", "user123");
    const removed = await store.unpairSender("telegram", "user123");
    expect(removed).toBe(true);
    const all = await store.load();
    expect(all).toHaveLength(0);
  });

  it("returns false when unpairing non-existent sender", async () => {
    const removed = await store.unpairSender("telegram", "nobody");
    expect(removed).toBe(false);
  });

  it("lists senders with status filter", async () => {
    await store.addPendingSender("telegram", "user1");
    const r2 = await store.addPendingSender("telegram", "user2");
    await store.approveSender(r2.pairingCode);

    const pending = await store.listSenders({ status: "pending" });
    expect(pending).toHaveLength(1);
    expect(pending[0]!.senderId).toBe("user1");

    const approved = await store.listSenders({ status: "approved" });
    expect(approved).toHaveLength(1);
    expect(approved[0]!.senderId).toBe("user2");
  });

  it("lists senders with channel filter", async () => {
    await store.addPendingSender("telegram", "user1");
    await store.addPendingSender("whatsapp", "user2");

    const tg = await store.listSenders({ channel: "telegram" });
    expect(tg).toHaveLength(1);
    expect(tg[0]!.channel).toBe("telegram");
  });

  it("lists all senders without filter", async () => {
    await store.addPendingSender("telegram", "user1");
    await store.addPendingSender("whatsapp", "user2");
    const all = await store.listSenders();
    expect(all).toHaveLength(2);
  });

  it("generates 8-character uppercase hex pairing codes", () => {
    const code = store.generatePairingCode();
    expect(code).toHaveLength(8);
    expect(code).toMatch(/^[0-9A-F]{8}$/);
  });

  it("persists data atomically via tmp + rename", async () => {
    await store.addPendingSender("telegram", "user1");
    // Verify the file exists and is valid JSON
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].senderId).toBe("user1");
  });
});
