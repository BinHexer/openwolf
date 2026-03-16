import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";

const HealthCheckParams = Type.Object({
  endpoints: Type.Array(
    Type.Object({
      url: Type.String({ description: "URL to probe" }),
      method: Type.Optional(Type.String({ description: "HTTP method: GET (default) or HEAD" })),
      timeoutMs: Type.Optional(
        Type.Number({ description: "Timeout in ms. Default: 10000", minimum: 500, maximum: 60000 }),
      ),
      expectedStatus: Type.Optional(
        Type.Number({ description: "Expected HTTP status code. Default: 200" }),
      ),
    }),
    { description: "List of endpoints to check", minItems: 1, maxItems: 20 },
  ),
});
type HealthCheckParams = Static<typeof HealthCheckParams>;

type ProbeResult = {
  url: string;
  ok: boolean;
  status?: number;
  responseTimeMs: number;
  error?: string;
  snippet?: string;
};

async function probe(endpoint: HealthCheckParams["endpoints"][number]): Promise<ProbeResult> {
  const { url, method: rawMethod, timeoutMs: rawTimeout, expectedStatus: rawExpected } = endpoint;
  const method = (rawMethod ?? "GET").toUpperCase();
  const timeoutMs = rawTimeout ?? 10_000;
  const expectedStatus = rawExpected ?? 200;
  const start = performance.now();

  try {
    const res = await fetch(url, {
      method,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const responseTimeMs = Math.round(performance.now() - start);

    let snippet: string | undefined;
    if (method === "GET") {
      const body = await res.text();
      snippet = body.slice(0, 200);
    }

    const ok = res.status === expectedStatus;
    return { url, ok, status: res.status, responseTimeMs, snippet };
  } catch (err) {
    const responseTimeMs = Math.round(performance.now() - start);
    const message = err instanceof Error ? err.message : String(err);
    return { url, ok: false, responseTimeMs, error: message };
  }
}

export function createHealthCheckTool(): AgentTool {
  return {
    name: "health_check",
    label: "Health Check",
    description:
      "Probe one or more HTTP endpoints concurrently and report their status, response time, and a short body snippet.",
    parameters: HealthCheckParams,
    execute: async (_toolCallId, input, _signal) => {
      const { endpoints } = input as HealthCheckParams;

      const results = await Promise.allSettled(endpoints.map(probe));

      const probeResults: ProbeResult[] = results.map((r) =>
        r.status === "fulfilled"
          ? r.value
          : { url: "unknown", ok: false, responseTimeMs: 0, error: String(r.reason) },
      );

      const allOk = probeResults.every((r) => r.ok);

      const lines = probeResults.map((r) => {
        const tag = r.ok ? "PASS" : "FAIL";
        const statusPart = r.status != null ? `${r.status}` : "no response";
        const errorPart = r.error ? ` — ${r.error}` : "";
        return `${tag} ${r.url} — ${statusPart} (${r.responseTimeMs}ms)${errorPart}`;
      });

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: { allOk, results: probeResults },
      };
    },
  };
}
