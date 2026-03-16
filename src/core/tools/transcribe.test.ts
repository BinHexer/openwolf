import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { autoTranscribeMediaPrompt, createTranscribeTool } from "./transcribe.js";

vi.mock("node:fs/promises", () => ({
  default: {
    readFile: vi.fn(async () => Buffer.from("fake-audio-data")),
  },
}));

vi.mock("./path-sandbox.js", () => ({
  resolvePathInsideRoot: vi.fn(async ({ workspaceRoot, inputPath }: { workspaceRoot: string; inputPath: string }) => {
    if (workspaceRoot === "/workspace" && inputPath.startsWith("/tmp/")) {
      throw new Error(`Path escapes workspaceRoot: ${inputPath}`);
    }
    return {
      rootReal: workspaceRoot,
      absPath: inputPath,
      parentReal: workspaceRoot,
    };
  }),
}));

describe("transcribe tool (SuperSpeech async)", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.useFakeTimers();
    process.env.TRANSCRIBE_API_KEY = "test-api-key";
    process.env.TRANSCRIBE_API_URL = "http://127.0.0.1:8000";
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete process.env.TRANSCRIBE_API_KEY;
    delete process.env.TRANSCRIBE_API_URL;
  });

  it("throws when API key is missing", async () => {
    delete process.env.TRANSCRIBE_API_KEY;
    const tool = createTranscribeTool({ workspaceRoot: "/tmp" });
    await expect(
      tool.execute("t1", { filePath: "/tmp/audio.mp3" }),
    ).rejects.toThrow(/TRANSCRIBE_API_KEY/);
  });

  it("submits async transcription, polls, and returns text result", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ job_id: "job-123", status: "pending" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ status: "transcribing" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ status: "completed" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "Async transcript result.",
      });

    const tool = createTranscribeTool({ workspaceRoot: "/tmp" });
    const run = tool.execute("t1", { filePath: "/tmp/large.wav" });
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await run;

    const text = (result.content[0] as { text: string }).text;
    expect(text).toBe("Async transcript result.");
    expect(result.details.method).toBe("async");
    expect(result.details.jobId).toBe("job-123");
  });

  it("normalizes .oga uploads to .ogg file name for API compatibility", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ job_id: "job-oga", status: "pending" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ status: "completed" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "ok",
      });

    const tool = createTranscribeTool({ workspaceRoot: "/tmp" });
    await tool.execute("t1", { filePath: "/tmp/audio.oga" });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const body = init.body as FormData;
    const uploaded = body.get("file");
    expect(uploaded).toBeInstanceOf(File);
    expect((uploaded as File).name).toBe("audio.ogg");
  });

  it("returns JSON string for outputFormat=json", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ job_id: "job-json", status: "pending" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ status: "completed" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => '{"text":"Hello JSON"}',
      });

    const tool = createTranscribeTool({ workspaceRoot: "/tmp" });
    const result = await tool.execute("t1", { filePath: "/tmp/a.mp3", outputFormat: "json" });
    expect((result.content[0] as { text: string }).text).toBe('{"text":"Hello JSON"}');
    expect(result.details.format).toBe("json");
  });

  it("throws on job failure with job_id context", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ job_id: "job-fail", status: "pending" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ status: "failed", error: "Audio corrupted" }),
      });

    const tool = createTranscribeTool({ workspaceRoot: "/tmp" });
    await expect(tool.execute("t1", { filePath: "/tmp/bad.mp3" })).rejects.toThrow(/job-fail/);
  });

  it("throws on invalid output format", async () => {
    const tool = createTranscribeTool({ workspaceRoot: "/tmp" });
    await expect(
      tool.execute("t1", { filePath: "/tmp/audio.mp3", outputFormat: "pdf" }),
    ).rejects.toThrow(/outputFormat must be one of/);
  });

  it("respects abort signal while polling", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ job_id: "job-abort", status: "pending" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ status: "pending" }),
      });

    const tool = createTranscribeTool({ workspaceRoot: "/tmp" });
    const controller = new AbortController();
    const run = tool.execute("t1", { filePath: "/tmp/audio.mp3" }, controller.signal);
    await Promise.resolve();
    controller.abort();
    await expect(run).rejects.toThrow(/aborted/i);
  });

  it("autoTranscribeMediaPrompt rewrites tag on sync success", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => "hello from sync",
      headers: { get: () => "text/plain" },
    });

    const prompt = "User sent [voice]: /tmp/audio.ogg";
    const rewritten = await autoTranscribeMediaPrompt(prompt, { workspaceRoot: "/tmp" });
    expect(rewritten).toContain('[voice transcription]: "hello from sync"');
    expect(rewritten).toContain("Original file: /tmp/audio.ogg");
  });

  it("autoTranscribeMediaPrompt normalizes .oga media tag uploads to .ogg", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => "voice text",
      headers: { get: () => "text/plain" },
    });

    const rewritten = await autoTranscribeMediaPrompt("User sent [voice]: /tmp/voice.oga", { workspaceRoot: "/tmp" });
    expect(rewritten).toContain('[voice transcription]: "voice text"');
    expect(rewritten).toContain("Original file: /tmp/voice.oga");

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const body = init.body as FormData;
    const uploaded = body.get("file");
    expect(uploaded).toBeInstanceOf(File);
    expect((uploaded as File).name).toBe("voice.ogg");
  });

  it("autoTranscribeMediaPrompt handles async handoff when sync returns job_id", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 413,
        headers: { get: () => "application/json" },
        json: async () => ({ detail: "queued", job_id: "job-auto" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ status: "pending" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ status: "completed" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "hello from async",
      });

    const run = autoTranscribeMediaPrompt("User sent [audio]: /tmp/audio.mp3", { workspaceRoot: "/tmp" });
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1_000);
    const rewritten = await run;

    expect(rewritten).toContain('[audio transcription]: "hello from async"');
    expect(rewritten).toContain("Original file: /tmp/audio.mp3");
  });

  it("rejects transcribe tool paths outside workspaceRoot", async () => {
    const tool = createTranscribeTool({ workspaceRoot: "/workspace" });
    await expect(tool.execute("t1", { filePath: "/tmp/audio.mp3" })).rejects.toThrow(/escapes workspaceRoot/i);
  });

  it("keeps original media tag when auto-transcribe path is outside workspaceRoot", async () => {
    const prompt = "User sent [voice]: /tmp/audio.ogg";
    const rewritten = await autoTranscribeMediaPrompt(prompt, { workspaceRoot: "/workspace" });
    expect(rewritten).toBe(prompt);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("autoTranscribeMediaPrompt no-ops when key is missing", async () => {
    delete process.env.TRANSCRIBE_API_KEY;
    const prompt = "User sent [voice]: /tmp/audio.ogg";
    const rewritten = await autoTranscribeMediaPrompt(prompt, { workspaceRoot: "/tmp" });
    expect(rewritten).toBe(prompt);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
