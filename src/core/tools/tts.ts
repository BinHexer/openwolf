import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import {
  extractJobId,
  pollJobUntilTerminal,
  normalizeStatus,
} from "./async-job.js";

const TtsParams = Type.Object({
  text: Type.String({ description: "Text to convert to speech" }),
  voice: Type.Optional(
    Type.String({
      description: "Voice ID or preset voice name. Default: serena",
    }),
  ),
  model: Type.Optional(
    Type.String({ description: "Compatibility field; ignored by the async SuperSpeech endpoint" }),
  ),
  outputFormat: Type.Optional(
    Type.String({ description: "Audio format: wav, mp3, ogg. Default: mp3" }),
  ),
  language: Type.Optional(Type.String({ description: "Language hint (e.g., English, German)" })),
  speed: Type.Optional(Type.Number({ description: "Speech speed between 0.5 and 2.0. Default: 1.0" })),
  service: Type.Optional(Type.String({ description: "Service tag for audit/queue attribution" })),
});
type TtsParams = Static<typeof TtsParams>;

const MAX_TEXT_LENGTH = 10_000;
const MIN_SPEED = 0.5;
const MAX_SPEED = 2.0;
const ALLOWED_OUTPUT_FORMATS = new Set(["wav", "mp3", "ogg"]);

function resolveTtsApiKey(): string | undefined {
  return process.env.TTS_API_KEY?.trim() || process.env.TRANSCRIBE_API_KEY?.trim();
}

function resolveTtsBaseUrl(): string {
  const raw = process.env.TTS_API_URL?.trim()
    || process.env.TRANSCRIBE_API_URL?.trim()
    || "http://127.0.0.1:8100";
  return raw.replace(/\/$/, "");
}

export function createTtsTool(): AgentTool {
  return {
    name: "tts",
    label: "Text to Speech",
    description:
      "Convert text to speech audio using SuperSpeech async jobs (MacMini contract).",
    parameters: TtsParams,
    execute: async (_toolCallId, input, signal) => {
      const params = input as TtsParams;

      if (params.text.length > MAX_TEXT_LENGTH) {
        return {
          content: [
            {
              type: "text",
              text: `TTS failed: Text exceeds maximum length of ${MAX_TEXT_LENGTH} characters (got ${params.text.length})`,
            },
          ],
          details: { error: "text_too_long" },
        };
      }

      const speed = params.speed ?? 1.0;
      if (speed < MIN_SPEED || speed > MAX_SPEED) {
        return {
          content: [
            {
              type: "text",
              text: `TTS failed: speed must be between ${MIN_SPEED} and ${MAX_SPEED} (got ${speed})`,
            },
          ],
          details: { error: "invalid_speed", min: MIN_SPEED, max: MAX_SPEED },
        };
      }

      const responseFormatRaw = (params.outputFormat ?? "mp3").toLowerCase();
      if (!ALLOWED_OUTPUT_FORMATS.has(responseFormatRaw)) {
        return {
          content: [
            {
              type: "text",
              text: `TTS failed: outputFormat must be one of wav, mp3, ogg (got ${params.outputFormat ?? "undefined"})`,
            },
          ],
          details: { error: "invalid_format", allowed: [...ALLOWED_OUTPUT_FORMATS] },
        };
      }
      const responseFormat = responseFormatRaw as "wav" | "mp3" | "ogg";

      const apiKey = resolveTtsApiKey();
      if (!apiKey) {
        return {
          content: [
            {
              type: "text",
              text: "TTS failed: set TTS_API_KEY (preferred) or TRANSCRIBE_API_KEY (legacy alias)",
            },
          ],
          details: { error: "missing_api_key" },
        };
      }

      const baseUrl = resolveTtsBaseUrl();
      const voice = params.voice ?? "serena";
      const model = params.model ?? "tts-1";
      const service = params.service?.trim() || "openwolf";

      let submitRes: Response;
      try {
        submitRes = await fetch(`${baseUrl}/api/v1/synthesize`, {
          method: "POST",
          headers: {
            "X-API-Key": apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            text: params.text,
            voice,
            language: params.language,
            speed,
            output_format: responseFormat,
            service,
          }),
          signal: signal ?? undefined,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: `TTS failed (submit): ${message}` }],
          details: { error: "network_error", phase: "submit" },
        };
      }

      if (!submitRes.ok) {
        const detail = await submitRes.text().catch(() => "");
        return {
          content: [
            {
              type: "text",
              text: `TTS failed: submit returned ${submitRes.status}${detail ? ` — ${detail}` : ""}`,
            },
          ],
          details: { error: "api_error", phase: "submit", status: submitRes.status },
        };
      }

      const submitPayload = (await submitRes.json().catch(() => ({}))) as Record<string, unknown>;
      const jobId = extractJobId(submitPayload);
      if (!jobId) {
        return {
          content: [{ type: "text", text: "TTS failed: async submit did not return job_id" }],
          details: { error: "missing_job_id", phase: "submit" },
        };
      }

      try {
        await pollJobUntilTerminal({
          jobId,
          label: "TTS",
          signal: signal ?? undefined,
          completedStatuses: ["completed"],
          failedStatuses: ["failed"],
          getStatus: async (currentSignal) => {
            const statusRes = await fetch(`${baseUrl}/api/v1/jobs/${jobId}`, {
              headers: { "X-API-Key": apiKey },
              signal: currentSignal,
            });
            if (!statusRes.ok) {
              const detail = await statusRes.text().catch(() => "");
              throw new Error(`TTS status check failed (${statusRes.status}): ${detail}`);
            }
            return (await statusRes.json()) as Record<string, unknown>;
          },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: `TTS failed: ${message}` }],
          details: { error: "job_error", jobId },
        };
      }

      let resultRes: Response;
      try {
        resultRes = await fetch(`${baseUrl}/api/v1/jobs/${jobId}/result?format=${encodeURIComponent(responseFormat)}`, {
          headers: { "X-API-Key": apiKey },
          signal: signal ?? undefined,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: `TTS failed (result fetch): ${message} (job_id=${jobId})` }],
          details: { error: "network_error", phase: "result", jobId },
        };
      }

      if (!resultRes.ok) {
        const detail = await resultRes.text().catch(() => "");
        return {
          content: [
            {
              type: "text",
              text: `TTS failed: result fetch returned ${resultRes.status}${detail ? ` — ${detail}` : ""} (job_id=${jobId})`,
            },
          ],
          details: { error: "api_error", phase: "result", status: resultRes.status, jobId },
        };
      }

      const buffer = Buffer.from(await resultRes.arrayBuffer());

      const ttsDir = path.join(os.homedir(), ".openwolf", "tts");
      await fs.mkdir(ttsDir, { recursive: true });

      const timestamp = Date.now();
      const safeJobId = jobId.replace(/[^a-zA-Z0-9._-]/g, "_");
      const fileName = `${timestamp}-${voice}-${safeJobId}.${responseFormat}`;
      const filePath = path.join(ttsDir, fileName);

      await fs.writeFile(filePath, buffer);

      return {
        content: [
          {
            type: "text",
            text: `TTS audio saved to ${filePath} (${buffer.length} bytes)\n[send_file: ${filePath}]`,
          },
        ],
        details: {
          filePath,
          jobId,
          voice,
          model,
          language: params.language,
          speed,
          format: responseFormat,
          bytes: buffer.length,
          status: normalizeStatus(submitPayload.status) || "completed",
          provider: "superspeech",
          service,
        },
      };
    },
  };
}
