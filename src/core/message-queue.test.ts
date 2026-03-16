import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { MessageQueue } from "./message-queue.js";
import type { AgentMessage } from "./message-queue.js";

async function tmpDir(prefix: string): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe("MessageQueue", () => {
  let root: string;
  let queue: MessageQueue;

  beforeEach(async () => {
    root = await tmpDir("openwolf-mq-");
    queue = new MessageQueue(root);
    await queue.init();
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it("enqueue + dequeue cycle", async () => {
    const msg = await queue.enqueue({
      fromAgent: "agent-a",
      toAgent: "agent-b",
      sessionKey: "sess-1",
      content: "Hello from A",
      priority: "normal",
    });

    expect(msg.id).toBeTruthy();
    expect(msg.timestamp).toBeGreaterThan(0);
    expect(msg.fromAgent).toBe("agent-a");
    expect(msg.toAgent).toBe("agent-b");
    expect(msg.content).toBe("Hello from A");

    const dequeued = await queue.dequeue("agent-b");
    expect(dequeued).not.toBeNull();
    expect(dequeued!.id).toBe(msg.id);
    expect(dequeued!.content).toBe("Hello from A");

    // Message should no longer be in incoming
    const again = await queue.dequeue("agent-b");
    expect(again).toBeNull();
  });

  it("priority ordering (high before normal)", async () => {
    await queue.enqueue({
      fromAgent: "agent-a",
      toAgent: "agent-b",
      sessionKey: "sess-1",
      content: "normal message",
      priority: "normal",
    });

    await queue.enqueue({
      fromAgent: "agent-a",
      toAgent: "agent-b",
      sessionKey: "sess-1",
      content: "high priority message",
      priority: "high",
    });

    const first = await queue.dequeue("agent-b");
    expect(first).not.toBeNull();
    expect(first!.content).toBe("high priority message");
    expect(first!.priority).toBe("high");

    const second = await queue.dequeue("agent-b");
    expect(second).not.toBeNull();
    expect(second!.content).toBe("normal message");
    expect(second!.priority).toBe("normal");
  });

  it("dequeue returns null when empty", async () => {
    const result = await queue.dequeue("agent-x");
    expect(result).toBeNull();
  });

  it("dequeue filters by agentId", async () => {
    await queue.enqueue({
      fromAgent: "agent-a",
      toAgent: "agent-b",
      sessionKey: "sess-1",
      content: "for B only",
      priority: "normal",
    });

    // agent-c should not receive agent-b's messages
    const forC = await queue.dequeue("agent-c");
    expect(forC).toBeNull();

    // agent-b should receive the message
    const forB = await queue.dequeue("agent-b");
    expect(forB).not.toBeNull();
    expect(forB!.content).toBe("for B only");
  });

  it("broadcast messages delivered to any agent", async () => {
    await queue.enqueue({
      fromAgent: "agent-a",
      toAgent: "broadcast",
      sessionKey: "sess-1",
      content: "hello everyone",
      priority: "normal",
    });

    const peeked = await queue.peek("agent-z");
    expect(peeked).toHaveLength(1);
    expect(peeked[0].content).toBe("hello everyone");

    const dequeued = await queue.dequeue("agent-z");
    expect(dequeued).not.toBeNull();
    expect(dequeued!.content).toBe("hello everyone");
    expect(dequeued!.toAgent).toBe("broadcast");
  });

  it("complete removes from processing", async () => {
    const msg = await queue.enqueue({
      fromAgent: "agent-a",
      toAgent: "agent-b",
      sessionKey: "sess-1",
      content: "task",
      priority: "normal",
    });

    await queue.dequeue("agent-b");

    // Message should be in processing
    const processingFiles = await fs.readdir(path.join(root, "processing"));
    expect(processingFiles).toHaveLength(1);

    await queue.complete(msg.id);

    // Processing should be empty
    const afterComplete = await fs.readdir(path.join(root, "processing"));
    expect(afterComplete).toHaveLength(0);
  });

  it("complete with response writes to outgoing", async () => {
    const msg = await queue.enqueue({
      fromAgent: "agent-a",
      toAgent: "agent-b",
      sessionKey: "sess-1",
      content: "question",
      priority: "normal",
    });

    await queue.dequeue("agent-b");
    await queue.complete(msg.id, "answer");

    const outgoingFiles = await fs.readdir(path.join(root, "outgoing"));
    expect(outgoingFiles).toHaveLength(1);

    const raw = await fs.readFile(
      path.join(root, "outgoing", outgoingFiles[0]),
      "utf8",
    );
    const response: AgentMessage = JSON.parse(raw);
    expect(response.fromAgent).toBe("agent-b");
    expect(response.toAgent).toBe("agent-a");
    expect(response.content).toBe("answer");
    expect(response.replyTo).toBe(msg.id);
  });

  it("recover moves processing back to incoming", async () => {
    const msg = await queue.enqueue({
      fromAgent: "agent-a",
      toAgent: "agent-b",
      sessionKey: "sess-1",
      content: "stuck message",
      priority: "normal",
    });

    await queue.dequeue("agent-b");

    // Simulate crash: message is stuck in processing
    const processingFiles = await fs.readdir(path.join(root, "processing"));
    expect(processingFiles).toHaveLength(1);

    const recovered = await queue.recover();
    expect(recovered).toBe(1);

    // Processing should be empty
    const afterRecover = await fs.readdir(path.join(root, "processing"));
    expect(afterRecover).toHaveLength(0);

    // Message should be back in incoming
    const dequeued = await queue.dequeue("agent-b");
    expect(dequeued).not.toBeNull();
    expect(dequeued!.id).toBe(msg.id);
    expect(dequeued!.content).toBe("stuck message");
  });

  it("message size limit enforcement", async () => {
    const bigContent = "x".repeat(100 * 1024 + 1);

    await expect(
      queue.enqueue({
        fromAgent: "agent-a",
        toAgent: "agent-b",
        sessionKey: "sess-1",
        content: bigContent,
        priority: "normal",
      }),
    ).rejects.toThrow(/exceeds maximum size/);
  });

  it("agent ID validation", async () => {
    await expect(
      queue.enqueue({
        fromAgent: "agent a",
        toAgent: "agent-b",
        sessionKey: "sess-1",
        content: "test",
        priority: "normal",
      }),
    ).rejects.toThrow(/Invalid agent ID/);

    await expect(
      queue.enqueue({
        fromAgent: "agent-a",
        toAgent: "agent@b",
        sessionKey: "sess-1",
        content: "test",
        priority: "normal",
      }),
    ).rejects.toThrow(/Invalid agent ID/);

    // Valid IDs should work
    const msg = await queue.enqueue({
      fromAgent: "agent_A-1",
      toAgent: "agent_B-2",
      sessionKey: "sess-1",
      content: "test",
      priority: "normal",
    });
    expect(msg.id).toBeTruthy();
  });

  it("peek lists pending messages without moving them", async () => {
    await queue.enqueue({
      fromAgent: "agent-a",
      toAgent: "agent-b",
      sessionKey: "sess-1",
      content: "msg-1",
      priority: "normal",
    });

    await queue.enqueue({
      fromAgent: "agent-a",
      toAgent: "agent-b",
      sessionKey: "sess-1",
      content: "msg-2",
      priority: "high",
    });

    const peeked = await queue.peek("agent-b");
    expect(peeked).toHaveLength(2);
    // High priority should be first
    expect(peeked[0].content).toBe("msg-2");
    expect(peeked[1].content).toBe("msg-1");

    // Messages should still be in incoming (peek doesn't move)
    const incomingFiles = await fs.readdir(path.join(root, "incoming"));
    expect(incomingFiles).toHaveLength(2);
  });

  it("purge removes all messages from all directories", async () => {
    await queue.enqueue({
      fromAgent: "agent-a",
      toAgent: "agent-b",
      sessionKey: "sess-1",
      content: "msg-1",
      priority: "normal",
    });

    await queue.enqueue({
      fromAgent: "agent-a",
      toAgent: "agent-b",
      sessionKey: "sess-1",
      content: "msg-2",
      priority: "normal",
    });

    await queue.enqueue({
      fromAgent: "agent-a",
      toAgent: "agent-b",
      sessionKey: "sess-1",
      content: "msg-3",
      priority: "normal",
    });

    // Move msg-1 to processing, then complete with response to populate outgoing
    const dequeued1 = await queue.dequeue("agent-b");
    await queue.complete(dequeued1!.id, "response");

    // Move msg-2 to processing (leave it there)
    await queue.dequeue("agent-b");

    // msg-3 remains in incoming
    // Now all three directories have files
    const incomingBefore = await fs.readdir(path.join(root, "incoming"));
    const processingBefore = await fs.readdir(path.join(root, "processing"));
    const outgoingBefore = await fs.readdir(path.join(root, "outgoing"));
    expect(incomingBefore.length).toBeGreaterThan(0);
    expect(processingBefore.length).toBeGreaterThan(0);
    expect(outgoingBefore.length).toBeGreaterThan(0);

    await queue.purge();

    const incoming = await fs.readdir(path.join(root, "incoming"));
    const processing = await fs.readdir(path.join(root, "processing"));
    const outgoing = await fs.readdir(path.join(root, "outgoing"));

    expect(incoming).toHaveLength(0);
    expect(processing).toHaveLength(0);
    expect(outgoing).toHaveLength(0);
  });
});
