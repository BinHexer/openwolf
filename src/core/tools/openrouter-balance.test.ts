import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpenRouterBalanceTool } from "./openrouter-balance.js";

describe("openrouter-balance tool", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    process.env.OPENROUTER_API_KEY = "or-test-key";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.OPENROUTER_API_KEY;
  });

  it("throws when API key is missing", async () => {
    delete process.env.OPENROUTER_API_KEY;
    const tool = createOpenRouterBalanceTool();
    await expect(tool.execute("t1", {})).rejects.toThrow(/OPENROUTER_API_KEY/);
  });

  it("parses and formats a successful response", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          label: "my-key",
          usage: 12.5,
          limit: 100,
          is_free_tier: false,
          rate_limit: { requests: 200, interval: "10s" },
        },
      }),
    });

    const tool = createOpenRouterBalanceTool();
    const result = await tool.execute("t1", {});

    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("Label: my-key");
    expect(text).toContain("Usage: $12.5000");
    expect(text).toContain("Limit: $100.0000");
    expect(text).toContain("Remaining: $87.5000");
    expect(text).toContain("Free tier: no");
    expect(text).toContain("Rate limit: 200 requests / 10s");
    expect(result.details).toEqual({ usage: 12.5, limit: 100 });
  });

  it("throws on HTTP error", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      text: async () => "Invalid key",
    });

    const tool = createOpenRouterBalanceTool();
    await expect(tool.execute("t1", {})).rejects.toThrow(/401/);
  });
});
