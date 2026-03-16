import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";

const OpenRouterBalanceParams = Type.Object({});
type OpenRouterBalanceParams = Static<typeof OpenRouterBalanceParams>;

export function createOpenRouterBalanceTool(): AgentTool {
  return {
    name: "openrouter_balance",
    label: "OpenRouter Balance",
    description: "Check your OpenRouter API key usage, credit limit, and rate limit.",
    parameters: OpenRouterBalanceParams,
    execute: async (_toolCallId, _input, _signal) => {
      const apiKey = process.env.OPENROUTER_API_KEY?.trim();
      if (!apiKey) {
        throw new Error("OPENROUTER_API_KEY environment variable is required.");
      }

      const res = await fetch("https://openrouter.ai/api/v1/auth/key", {
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(15_000),
      });

      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new Error(`OpenRouter API error (${res.status}): ${detail || res.statusText}`);
      }

      const body = (await res.json()) as {
        data: {
          label?: string;
          usage: number;
          limit: number | null;
          is_free_tier: boolean;
          rate_limit: { requests: number; interval: string };
        };
      };

      const { label, usage, limit, is_free_tier, rate_limit } = body.data;
      const remaining = limit != null ? limit - usage : null;

      const lines = [
        `Label: ${label ?? "(none)"}`,
        `Usage: $${usage.toFixed(4)}`,
        `Limit: ${limit != null ? `$${limit.toFixed(4)}` : "unlimited"}`,
        `Remaining: ${remaining != null ? `$${remaining.toFixed(4)}` : "unlimited"}`,
        `Free tier: ${is_free_tier ? "yes" : "no"}`,
        `Rate limit: ${rate_limit.requests} requests / ${rate_limit.interval}`,
      ];

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: { usage, limit },
      };
    },
  };
}
