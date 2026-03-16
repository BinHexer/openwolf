import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHealthCheckTool } from "./health-check.js";

describe("health-check tool", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports PASS for a successful probe", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      status: 200,
      text: async () => "OK",
    });

    const tool = createHealthCheckTool();
    const result = await tool.execute("t1", {
      endpoints: [{ url: "https://example.com/health" }],
    });

    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("PASS");
    expect(text).toContain("https://example.com/health");
    expect(text).toContain("200");
    expect(result.details.allOk).toBe(true);
  });

  it("reports FAIL for non-200 status", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      status: 503,
      text: async () => "Service Unavailable",
    });

    const tool = createHealthCheckTool();
    const result = await tool.execute("t1", {
      endpoints: [{ url: "https://example.com/api" }],
    });

    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("FAIL");
    expect(text).toContain("503");
    expect(result.details.allOk).toBe(false);
  });

  it("reports FAIL on network error", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));

    const tool = createHealthCheckTool();
    const result = await tool.execute("t1", {
      endpoints: [{ url: "https://down.example.com" }],
    });

    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("FAIL");
    expect(text).toContain("ECONNREFUSED");
    expect(result.details.allOk).toBe(false);
  });

  it("reports FAIL on timeout", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockRejectedValue(new DOMException("The operation was aborted", "AbortError"));

    const tool = createHealthCheckTool();
    const result = await tool.execute("t1", {
      endpoints: [{ url: "https://slow.example.com", timeoutMs: 500 }],
    });

    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("FAIL");
    expect(text).toContain("aborted");
  });

  it("handles concurrent probes", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce({ status: 200, text: async () => "ok" })
      .mockResolvedValueOnce({ status: 500, text: async () => "error" })
      .mockResolvedValueOnce({ status: 200, text: async () => "ok" });

    const tool = createHealthCheckTool();
    const result = await tool.execute("t1", {
      endpoints: [
        { url: "https://a.example.com" },
        { url: "https://b.example.com" },
        { url: "https://c.example.com" },
      ],
    });

    const text = (result.content[0] as { text: string }).text;
    const lines = text.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("PASS");
    expect(lines[1]).toContain("FAIL");
    expect(lines[2]).toContain("PASS");
    expect(result.details.allOk).toBe(false);
  });

  it("supports HEAD method", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({ status: 200 });

    const tool = createHealthCheckTool();
    await tool.execute("t1", {
      endpoints: [{ url: "https://example.com", method: "HEAD" }],
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.com",
      expect.objectContaining({ method: "HEAD" }),
    );
  });

  it("supports custom expectedStatus", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({ status: 301, text: async () => "" });

    const tool = createHealthCheckTool();
    const result = await tool.execute("t1", {
      endpoints: [{ url: "https://redirect.example.com", expectedStatus: 301 }],
    });

    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("PASS");
    expect(result.details.allOk).toBe(true);
  });
});
