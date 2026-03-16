import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createTtsTool } from "./tts.js";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tts-test-"));
  vi.spyOn(os, "homedir").mockReturnValue(tmpDir);
  vi.stubGlobal("fetch", vi.fn());
  vi.useFakeTimers();
  process.env.TTS_API_KEY = "tts-key";
  process.env.TTS_API_URL = "http://127.0.0.1:8100";
  delete process.env.TRANSCRIBE_API_KEY;
  delete process.env.TRANSCRIBE_API_URL;
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.TTS_API_KEY;
  delete process.env.TTS_API_URL;
  delete process.env.TRANSCRIBE_API_KEY;
  delete process.env.TRANSCRIBE_API_URL;
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});

describe("tts tool (SuperSpeech async)", () => {
  it("returns an error when no API key is present", async () => {
    delete process.env.TTS_API_KEY;
    const tool = createTtsTool();
    const result = await tool.execute("t1", { text: "Hello world" });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("TTS_API_KEY");
    expect(text).toContain("TRANSCRIBE_API_KEY");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("submits async job, polls status, downloads audio, and saves file", async () => {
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
        json: async () => ({ status: "generating" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ status: "completed" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        arrayBuffer: async () => new Uint8Array([0x49, 0x44, 0x33]).buffer,
      });

    const tool = createTtsTool();
    const run = tool.execute("t1", {
      text: "Hello from async queue",
      voice: "serena",
      outputFormat: "wav",
      language: "German",
      speed: 1.1,
      service: "agent_orchestrator",
    });

    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await run;

    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/^TTS audio saved to /);
    expect(result.details.jobId).toBe("job-123");
    expect(result.details.format).toBe("wav");
    expect(result.details.provider).toBe("superspeech");

    const filePath = (result.details as { filePath: string }).filePath;
    expect(text).toContain(`[send_file: ${filePath}]`);
    const stat = await fs.stat(filePath);
    expect(stat.isFile()).toBe(true);

    const [submitUrl, submitOpts] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(submitUrl).toBe("http://127.0.0.1:8100/api/v1/synthesize");
    expect((submitOpts.headers as Record<string, string>)["X-API-Key"]).toBe("tts-key");
    const payload = JSON.parse(String(submitOpts.body));
    expect(payload.voice).toBe("serena");
    expect(payload.output_format).toBe("wav");
    expect(payload.language).toBe("German");
    expect(payload.speed).toBe(1.1);
    expect(payload.service).toBe("agent_orchestrator");
  });

  it("returns error when job status fails", async () => {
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
        json: async () => ({ status: "failed", error: "queue crash" }),
      });

    const tool = createTtsTool();
    const result = await tool.execute("t1", { text: "This should fail" });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("job-fail");
    expect(text).toContain("queue crash");
  });

  it("rejects invalid speed", async () => {
    const tool = createTtsTool();
    const result = await tool.execute("t1", { text: "Hello", speed: 2.5 });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("speed must be between 0.5 and 2");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("rejects unsupported output format", async () => {
    const tool = createTtsTool();
    const result = await tool.execute("t1", { text: "Hello", outputFormat: "flac" });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("outputFormat must be one of wav, mp3, ogg");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("rejects text over 10000 chars", async () => {
    const tool = createTtsTool();
    const result = await tool.execute("t1", { text: "a".repeat(10_001) });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("10000");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("uses TRANSCRIBE_API_KEY/URL as legacy aliases when TTS vars are unset", async () => {
    delete process.env.TTS_API_KEY;
    delete process.env.TTS_API_URL;
    process.env.TRANSCRIBE_API_KEY = "legacy-key";
    process.env.TRANSCRIBE_API_URL = "http://127.0.0.1:9999";

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ job_id: "job-legacy", status: "pending" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ status: "completed" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        arrayBuffer: async () => new ArrayBuffer(16),
      });

    const tool = createTtsTool();
    const result = await tool.execute("t1", { text: "Legacy aliases" });
    expect((result.details as { jobId: string }).jobId).toBe("job-legacy");
    const [submitUrl, submitOpts] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(submitUrl).toBe("http://127.0.0.1:9999/api/v1/synthesize");
    expect((submitOpts.headers as Record<string, string>)["X-API-Key"]).toBe("legacy-key");
  });
});
