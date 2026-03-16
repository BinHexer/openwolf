import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { createDraftStream, splitMessageSmart, type DraftStreamApi } from "./draft-stream.js";

function mockApi(): DraftStreamApi {
  return {
    editMessageText: vi.fn(async () => undefined),
  };
}

describe("createDraftStream", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("basic append + flush sends accumulated text", async () => {
    const api = mockApi();
    const ds = createDraftStream({ api, chatId: 1, messageId: 10 });

    ds.append("Hello ");
    ds.append("world");
    await ds.flush();

    expect(api.editMessageText).toHaveBeenCalledWith(1, 10, "Hello world", undefined);
  });

  it("throttles multiple rapid appends into single edit", async () => {
    const api = mockApi();
    const ds = createDraftStream({ api, chatId: 1, messageId: 10, throttleMs: 300 });

    ds.append("a");
    ds.append("b");
    ds.append("c");

    // Timer scheduled but not yet fired
    expect(api.editMessageText).not.toHaveBeenCalled();

    vi.advanceTimersByTime(300);
    // Let the async doEdit resolve
    await vi.runAllTimersAsync();

    expect(api.editMessageText).toHaveBeenCalledTimes(1);
    expect(api.editMessageText).toHaveBeenCalledWith(1, 10, "abc", undefined);
  });

  it("does not edit when text has not changed", async () => {
    const api = mockApi();
    const ds = createDraftStream({ api, chatId: 1, messageId: 10 });

    ds.append("hello");
    await ds.flush();
    expect(api.editMessageText).toHaveBeenCalledTimes(1);

    // Flush again without appending
    await ds.flush();
    expect(api.editMessageText).toHaveBeenCalledTimes(1);
  });

  it("stops on overflow beyond maxChars", async () => {
    const api = mockApi();
    const ds = createDraftStream({ api, chatId: 1, messageId: 10, maxChars: 10 });

    ds.append("short");
    await ds.flush();
    expect(api.editMessageText).toHaveBeenCalledTimes(1);

    ds.append("this exceeds the limit");
    await ds.flush();
    // No additional edit after overflow
    expect(api.editMessageText).toHaveBeenCalledTimes(1);
  });

  it("replaces accumulated stream text with authoritative full snapshots", async () => {
    const api = mockApi();
    const ds = createDraftStream({ api, chatId: 1, messageId: 10, throttleMs: 0 });

    ds.append("hello ");
    ds.append("world");
    await ds.flush();
    expect(api.editMessageText).toHaveBeenLastCalledWith(1, 10, "hello world", undefined);

    ds.replace("hey");
    await ds.flush();
    expect(api.editMessageText).toHaveBeenLastCalledWith(1, 10, "hey", undefined);
  });

  it("queues text appended while edit is in-flight", async () => {
    vi.useRealTimers();
    let callCount = 0;
    let resolveFirst!: () => void;
    const firstCallPromise = new Promise<void>((r) => { resolveFirst = r; });

    const api: DraftStreamApi = {
      editMessageText: vi.fn(async () => {
        callCount++;
        if (callCount === 1) {
          // Block the first call until we manually resolve
          await firstCallPromise;
        }
      }),
    };
    const ds = createDraftStream({ api, chatId: 1, messageId: 10, throttleMs: 0 });

    ds.append("first");
    // Wait a tick for the setTimeout(fn, 0) to fire
    await new Promise((r) => setTimeout(r, 5));
    expect(api.editMessageText).toHaveBeenCalledTimes(1);

    // Append while the first edit is in-flight
    ds.append(" second");

    // Resolve first call; doEdit will re-schedule for the new text
    resolveFirst();
    // Wait for retry to complete (needs enough time for microtask + setTimeout(0) chain)
    await new Promise((r) => setTimeout(r, 100));

    const calls = (api.editMessageText as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.length).toBeGreaterThanOrEqual(2);
    const lastCall = calls[calls.length - 1] as [number, number, string, unknown];
    expect(lastCall[2]).toBe("first second");
  });

  it("streams block updates in bounded chunks", async () => {
    const api = mockApi();
    const ds = createDraftStream({
      api,
      chatId: 1,
      messageId: 10,
      mode: "block",
      throttleMs: 0,
      blockMinChars: 2,
      blockMaxChars: 5,
      maxChars: 20,
    });

    ds.append("abcdefghij");
    vi.advanceTimersByTime(300);
    await Promise.resolve();

    // First partial draft update is capped by blockMaxChars.
    expect(api.editMessageText).toHaveBeenCalledTimes(1);
    expect(api.editMessageText).toHaveBeenNthCalledWith(1, 1, 10, "abcde", undefined);

    // Continue to next block.
    vi.advanceTimersByTime(300);
    await Promise.resolve();

    expect(api.editMessageText).toHaveBeenCalledTimes(2);
    expect(api.editMessageText).toHaveBeenNthCalledWith(2, 1, 10, "abcdefghij", undefined);
  });

  it("flushes final block-mode draft text in full", async () => {
    const api = mockApi();
    const ds = createDraftStream({
      api,
      chatId: 1,
      messageId: 10,
      mode: "block",
      throttleMs: 0,
      blockMinChars: 2,
      blockMaxChars: 5,
      maxChars: 20,
    });

    ds.append("abcdefghij");
    vi.advanceTimersByTime(300);
    await Promise.resolve();

    await ds.flush();
    expect(api.editMessageText).toHaveBeenLastCalledWith(1, 10, "abcdefghij", undefined);
  });

  it("silently ignores 'message is not modified' errors", async () => {
    const api: DraftStreamApi = {
      editMessageText: vi.fn(async () => { throw new Error("Bad Request: message is not modified"); }),
    };
    const ds = createDraftStream({ api, chatId: 1, messageId: 10 });

    ds.append("hello");
    // Should not throw and should not stop
    await ds.flush();

    ds.append(" more");
    await ds.flush();
    // Still making calls (not stopped)
    expect(api.editMessageText).toHaveBeenCalledTimes(2);
  });

  it("passes threadId as message_thread_id option", async () => {
    const api = mockApi();
    const ds = createDraftStream({ api, chatId: 1, messageId: 10, threadId: 42 });

    ds.append("threaded");
    await ds.flush();

    expect(api.editMessageText).toHaveBeenCalledWith(1, 10, "threaded", { message_thread_id: 42 });
  });

  it("continues appending from initialText without rewriting the prefix", async () => {
    const api = mockApi();
    const ds = createDraftStream({ api, chatId: 1, messageId: 10, initialText: "Hello", throttleMs: 0 });

    ds.append(" world");
    await ds.flush();

    expect(api.editMessageText).toHaveBeenCalledWith(1, 10, "Hello world", undefined);
  });
});

describe("splitMessageSmart", () => {
  it("returns single chunk for short text", () => {
    expect(splitMessageSmart("hello")).toEqual(["hello"]);
  });

  it("splits at paragraph boundary", () => {
    const text = "A".repeat(2500) + "\n\n" + "B".repeat(2500);
    const chunks = splitMessageSmart(text, 4000);
    expect(chunks.length).toBe(2);
    expect(chunks[0]).toBe("A".repeat(2500));
    expect(chunks[1]).toBe("B".repeat(2500));
  });

  it("does not break mid-code-fence", () => {
    const code = "x".repeat(1500);
    const text = "Before\n\n```\n" + code + "\n```\n\nAfter";
    const chunks = splitMessageSmart(text, 2000);
    // The code fence should stay intact in one chunk
    const fenceChunk = chunks.find((c) => c.includes("```\n" + code));
    expect(fenceChunk).toBeDefined();
  });

  it("hard cuts at maxLength when no break found", () => {
    const text = "A".repeat(5000);
    const chunks = splitMessageSmart(text, 4000);
    expect(chunks.length).toBe(2);
    expect(chunks[0].length).toBe(4000);
  });
});
