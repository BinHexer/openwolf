import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWebSearchTool } from "./web-search.js";

describe("web_search tool", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    delete process.env.BRAVE_API_KEY;
    delete process.env.KIMI_API_KEY;
    delete process.env.MOONSHOT_API_KEY;
    delete process.env.KIMI_API_BASE_URL;
    delete process.env.MOONSHOT_API_BASE_URL;
    delete process.env.KIMI_MODEL;
    delete process.env.MOONSHOT_MODEL;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps legacy default provider behavior (Brave when BRAVE_API_KEY is set)", async () => {
    process.env.BRAVE_API_KEY = "brave-key";
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        web: {
          results: [
            {
              title: "A",
              url: "https://example.com/a#frag",
              description: "Alpha",
            },
            {
              title: "B",
              url: "https://example.com/a",
              description: "Duplicate URL should collapse in citations",
            },
          ],
        },
      }),
    });

    const tool = createWebSearchTool();
    const result = await tool.execute("t1", { query: "openwolf" });

    expect(result.details.provider).toBe("brave");
    expect(result.details.count).toBe(2);
    expect(result.details.citations).toEqual(["https://example.com/a"]);
  });

  it("falls back to DuckDuckGo when no provider/key is available", async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        AbstractText: "Summary",
        AbstractURL: "https://duck.example.com/summary",
        AbstractSource: "Duck",
      }),
    });

    const tool = createWebSearchTool();
    const result = await tool.execute("t1", { query: "openwolf" });

    expect(result.details.provider).toBe("duckduckgo");
    expect(result.details.count).toBe(1);
    expect(result.details.citations).toEqual(["https://duck.example.com/summary"]);
  });

  it("supports Kimi direct success path with citation extraction", async () => {
    process.env.KIMI_API_KEY = "kimi-key";
    process.env.KIMI_API_BASE_URL = "https://api.kimi.test/v1";
    process.env.KIMI_MODEL = "kimi-test-model";

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        citations: ["https://a.example.com/page#section", "https://a.example.com/page"],
        choices: [
          {
            message: {
              content: "Here is the answer with link https://b.example.com/ref",
            },
          },
        ],
      }),
    });

    const tool = createWebSearchTool();
    const result = await tool.execute("t1", { query: "openwolf", provider: "kimi" });

    expect(result.details.provider).toBe("kimi");
    expect(result.details.model).toBe("kimi-test-model");
    expect(result.details.citations).toEqual([
      "https://a.example.com/page",
      "https://b.example.com/ref",
    ]);
  });

  it("supports Kimi tool-call loop and merges tool citations", async () => {
    process.env.KIMI_API_KEY = "kimi-key";
    process.env.KIMI_API_BASE_URL = "https://api.kimi.test/v1";

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    id: "call-1",
                    type: "function",
                    function: {
                      name: "web_search",
                      arguments: JSON.stringify({ query: "openwolf latest", count: 2 }),
                    },
                  },
                ],
              },
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          RelatedTopics: [
            { Text: "Result one", FirstURL: "https://duck.example.com/one#frag" },
            { Text: "Result two", FirstURL: "https://duck.example.com/two" },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          citations: ["https://duck.example.com/two", "https://third.example.com/source"],
          choices: [
            {
              message: {
                content: "Final synthesized answer.",
              },
            },
          ],
        }),
      });

    const tool = createWebSearchTool();
    const result = await tool.execute("t1", { query: "openwolf", provider: "kimi" });

    expect(result.details.provider).toBe("kimi");
    expect(result.details.citations).toHaveLength(3);
    expect(result.details.citations).toEqual(
      expect.arrayContaining([
        "https://duck.example.com/one",
        "https://duck.example.com/two",
        "https://third.example.com/source",
      ]),
    );
    expect((result.content[0] as { text: string }).text).toContain("Final synthesized answer.");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("throws a clear error when provider=kimi and no auth key is available", async () => {
    const tool = createWebSearchTool();
    await expect(
      tool.execute("t1", { query: "openwolf", provider: "kimi" }),
    ).rejects.toThrow(/KIMI_API_KEY or MOONSHOT_API_KEY/);
  });
});
