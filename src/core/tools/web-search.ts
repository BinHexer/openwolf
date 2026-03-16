import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";

const WebSearchParams = Type.Object({
  query: Type.String({ description: "Search query string." }),
  count: Type.Optional(
    Type.Number({ description: "Number of results (1-10). Default: 5.", minimum: 1, maximum: 10 }),
  ),
  freshness: Type.Optional(
    Type.String({
      description:
        "Filter by recency: 'pd' (past day), 'pw' (past week), 'pm' (past month), 'py' (past year).",
    }),
  ),
  provider: Type.Optional(
    Type.Union([
      Type.Literal("auto"),
      Type.Literal("brave"),
      Type.Literal("duckduckgo"),
      Type.Literal("kimi"),
    ], {
      description:
        "Search provider override. Default keeps legacy behavior (Brave when BRAVE_API_KEY exists, else DuckDuckGo). Use auto to include Kimi fallback.",
    }),
  ),
});
type WebSearchParams = Static<typeof WebSearchParams>;

type SearchProvider = "brave" | "duckduckgo" | "kimi";

type SearchResult = {
  title: string;
  url: string;
  description: string;
  published?: string;
};

type KimiToolCall = {
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
};

type KimiChatMessage = {
  role?: string;
  content?: string;
  tool_calls?: KimiToolCall[];
  citations?: string[];
  annotations?: Array<{ url?: string }>;
};

type KimiChatResponse = {
  choices?: Array<{
    message?: KimiChatMessage;
  }>;
  citations?: string[];
};

function clampCount(value: number | undefined): number {
  return Math.min(10, Math.max(1, value ?? 5));
}

function normalizeCitationUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    parsed.hash = "";
    if ((parsed.protocol === "https:" && parsed.port === "443") || (parsed.protocol === "http:" && parsed.port === "80")) {
      parsed.port = "";
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function normalizeCitationUrls(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const normalized = normalizeCitationUrl(value);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function extractUrlsFromText(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s)\]}>"']+/g) ?? [];
  return matches;
}

async function searchBrave(params: {
  query: string;
  count: number;
  apiKey: string;
  freshness?: string;
}): Promise<SearchResult[]> {
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", params.query);
  url.searchParams.set("count", String(params.count));
  if (params.freshness) url.searchParams.set("freshness", params.freshness);

  const res = await fetch(url.toString(), {
    method: "GET",
    headers: {
      Accept: "application/json",
      "X-Subscription-Token": params.apiKey,
    },
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Brave Search error (${res.status}): ${detail || res.statusText}`);
  }

  const data = (await res.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string; age?: string }> };
  };

  return (data.web?.results ?? []).map((r) => ({
    title: r.title ?? "",
    url: r.url ?? "",
    description: r.description ?? "",
    published: r.age || undefined,
  }));
}

async function searchDuckDuckGo(query: string, count: number): Promise<SearchResult[]> {
  const url = new URL("https://api.duckduckgo.com/");
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  url.searchParams.set("no_redirect", "1");
  url.searchParams.set("no_html", "1");

  const res = await fetch(url.toString(), {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) return [];

  const data = (await res.json()) as {
    AbstractText?: string;
    AbstractURL?: string;
    AbstractSource?: string;
    RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>;
  };

  const results: SearchResult[] = [];

  if (data.AbstractText && data.AbstractURL) {
    results.push({
      title: data.AbstractSource ?? "DuckDuckGo",
      url: data.AbstractURL,
      description: data.AbstractText,
    });
  }

  for (const topic of data.RelatedTopics ?? []) {
    if (results.length >= count) break;
    if (topic.Text && topic.FirstURL) {
      results.push({ title: "", url: topic.FirstURL, description: topic.Text });
    }
  }

  return results.slice(0, count);
}

function resolveKimiAuth(): { apiKey?: string; baseUrl: string; model: string } {
  const apiKey = process.env.KIMI_API_KEY?.trim() || process.env.MOONSHOT_API_KEY?.trim() || undefined;
  const baseUrl =
    (process.env.KIMI_API_BASE_URL ?? process.env.MOONSHOT_API_BASE_URL ?? "https://api.moonshot.ai/v1").replace(/\/$/, "");
  const model = (process.env.KIMI_MODEL ?? process.env.MOONSHOT_MODEL ?? "kimi-k2-0905-preview").trim();
  return { apiKey, baseUrl, model };
}

async function callKimiChat(params: {
  baseUrl: string;
  apiKey: string;
  body: Record<string, unknown>;
}): Promise<KimiChatResponse> {
  const response = await fetch(`${params.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify(params.body),
    signal: AbortSignal.timeout(20_000),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Kimi Search error (${response.status}): ${detail || response.statusText}`);
  }

  return (await response.json()) as KimiChatResponse;
}

function collectKimiCitations(response: KimiChatResponse, message: KimiChatMessage | undefined): string[] {
  const urls: string[] = [];
  if (Array.isArray(response.citations)) {
    urls.push(...response.citations.filter((entry): entry is string => typeof entry === "string"));
  }
  if (Array.isArray(message?.citations)) {
    urls.push(...message.citations.filter((entry): entry is string => typeof entry === "string"));
  }
  if (Array.isArray(message?.annotations)) {
    for (const annotation of message.annotations) {
      if (annotation?.url) urls.push(annotation.url);
    }
  }
  if (typeof message?.content === "string") {
    urls.push(...extractUrlsFromText(message.content));
  }
  return normalizeCitationUrls(urls);
}

function parseToolCallArgs(toolCall: KimiToolCall): { query?: string; count?: number } {
  const raw = toolCall.function?.arguments;
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object") return {};
  const input = parsed as Record<string, unknown>;
  const query = typeof input.query === "string" ? input.query.trim() : undefined;
  const count = typeof input.count === "number" && Number.isFinite(input.count) ? clampCount(input.count) : undefined;
  return { query, count };
}

async function runKimiSearch(params: {
  query: string;
  count: number;
  freshness?: string;
  apiKey: string;
  baseUrl: string;
  model: string;
}): Promise<{ answer: string; citations: string[] }> {
  const baseMessages: Array<Record<string, unknown>> = [
    {
      role: "system",
      content:
        "You are a web research assistant. Use citations whenever possible and keep answers concise.",
    },
    {
      role: "user",
      content: params.query,
    },
  ];

  const toolDefinition = {
    type: "function",
    function: {
      name: "web_search",
      description: "Search the web for fresh sources and return snippets with URLs.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          count: { type: "number" },
          freshness: { type: "string" },
        },
        required: ["query"],
      },
    },
  };

  const first = await callKimiChat({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    body: {
      model: params.model,
      temperature: 0,
      messages: baseMessages,
      tools: [toolDefinition],
      tool_choice: "auto",
    },
  });

  const firstMessage = first.choices?.[0]?.message;
  const firstToolCalls = Array.isArray(firstMessage?.tool_calls) ? firstMessage.tool_calls : [];

  if (firstToolCalls.length === 0) {
    return {
      answer: firstMessage?.content?.trim() || "",
      citations: collectKimiCitations(first, firstMessage),
    };
  }

  const toolMessages: Array<Record<string, unknown>> = [];
  const toolCitations: string[] = [];

  for (let index = 0; index < firstToolCalls.length; index += 1) {
    const toolCall = firstToolCalls[index]!;
    const functionName = toolCall.function?.name?.trim();
    if (functionName !== "web_search") continue;

    const parsed = parseToolCallArgs(toolCall);
    const query = parsed.query || params.query;
    const count = parsed.count ?? params.count;

    const braveKey = process.env.BRAVE_API_KEY?.trim();
    const results = braveKey
      ? await searchBrave({ query, count, apiKey: braveKey, freshness: params.freshness })
      : await searchDuckDuckGo(query, count);

    toolCitations.push(...results.map((result) => result.url));

    toolMessages.push({
      role: "tool",
      tool_call_id: toolCall.id || `tool-${index + 1}`,
      name: "web_search",
      content: JSON.stringify({ query, count, results }),
    });
  }

  if (toolMessages.length === 0) {
    return {
      answer: firstMessage?.content?.trim() || "",
      citations: collectKimiCitations(first, firstMessage),
    };
  }

  const second = await callKimiChat({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    body: {
      model: params.model,
      temperature: 0,
      messages: [
        ...baseMessages,
        {
          role: "assistant",
          content: firstMessage?.content || "",
          tool_calls: firstToolCalls.map((call, index) => ({
            id: call.id || `tool-${index + 1}`,
            type: call.type || "function",
            function: call.function,
          })),
        },
        ...toolMessages,
      ],
    },
  });

  const secondMessage = second.choices?.[0]?.message;
  const citations = normalizeCitationUrls([
    ...collectKimiCitations(second, secondMessage),
    ...toolCitations,
  ]);

  return {
    answer: secondMessage?.content?.trim() || firstMessage?.content?.trim() || "",
    citations,
  };
}

function resolveProvider(inputProvider: string | undefined): SearchProvider {
  const braveKey = process.env.BRAVE_API_KEY?.trim();
  const kimiKey = process.env.KIMI_API_KEY?.trim() || process.env.MOONSHOT_API_KEY?.trim();

  if (!inputProvider) {
    // Backward-compatible default: Brave first, then DuckDuckGo.
    return braveKey ? "brave" : "duckduckgo";
  }

  switch (inputProvider) {
    case "auto":
      if (braveKey) return "brave";
      if (kimiKey) return "kimi";
      return "duckduckgo";
    case "brave":
      return "brave";
    case "duckduckgo":
      return "duckduckgo";
    case "kimi":
      return "kimi";
    default:
      throw new Error(`Unsupported web_search provider: ${inputProvider}`);
  }
}

export function createWebSearchTool(): AgentTool {
  return {
    name: "web_search",
    label: "Web Search",
    description:
      "Search the web using Brave Search, DuckDuckGo fallback, or Kimi. Returns titles/URLs/descriptions and citation URLs.",
    parameters: WebSearchParams,
    execute: async (_toolCallId, input, _signal) => {
      const { query, count: rawCount, freshness } = input as WebSearchParams;
      const count = clampCount(rawCount);
      const providerInput = typeof (input as { provider?: unknown }).provider === "string"
        ? (input as { provider: string }).provider.trim().toLowerCase()
        : undefined;
      const provider = resolveProvider(providerInput);

      if (provider === "brave") {
        const braveKey = process.env.BRAVE_API_KEY?.trim();
        if (!braveKey) {
          throw new Error("BRAVE_API_KEY is required when provider=brave.");
        }
        const results = await searchBrave({ query, count, apiKey: braveKey, freshness });
        const citations = normalizeCitationUrls(results.map((result) => result.url));

        if (results.length === 0) {
          return {
            content: [{ type: "text", text: `No results found for: ${query}` }],
            details: { provider, query, count: 0, citations },
          };
        }

        const lines = results.map(
          (r, i) =>
            `${i + 1}. ${r.title || "(no title)"}\n   ${r.url}\n   ${r.description}${r.published ? `\n   Published: ${r.published}` : ""}`,
        );

        return {
          content: [{ type: "text", text: lines.join("\n\n") }],
          details: { provider, query, count: results.length, citations },
        };
      }

      if (provider === "duckduckgo") {
        const results = await searchDuckDuckGo(query, count);
        const citations = normalizeCitationUrls(results.map((result) => result.url));

        if (results.length === 0) {
          return {
            content: [{ type: "text", text: `No results found for: ${query}` }],
            details: { provider, query, count: 0, citations },
          };
        }

        const lines = results.map(
          (r, i) => `${i + 1}. ${r.title || "(no title)"}\n   ${r.url}\n   ${r.description}`,
        );

        return {
          content: [{ type: "text", text: lines.join("\n\n") }],
          details: { provider, query, count: results.length, citations },
        };
      }

      const kimiAuth = resolveKimiAuth();
      if (!kimiAuth.apiKey) {
        throw new Error("KIMI_API_KEY or MOONSHOT_API_KEY is required when provider=kimi.");
      }

      const kimi = await runKimiSearch({
        query,
        count,
        freshness,
        apiKey: kimiAuth.apiKey,
        baseUrl: kimiAuth.baseUrl,
        model: kimiAuth.model,
      });
      const citations = normalizeCitationUrls(kimi.citations);

      const content = kimi.answer
        ? `${kimi.answer}${citations.length ? `\n\nSources:\n${citations.map((url, index) => `${index + 1}. ${url}`).join("\n")}` : ""}`
        : citations.length
          ? `Sources:\n${citations.map((url, index) => `${index + 1}. ${url}`).join("\n")}`
          : `No results found for: ${query}`;

      return {
        content: [{ type: "text", text: content }],
        details: {
          provider,
          query,
          count: citations.length,
          citations,
          model: kimiAuth.model,
        },
      };
    },
  };
}
