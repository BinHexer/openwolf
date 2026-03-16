import fs from "node:fs/promises";
import path from "node:path";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import {
  extractJobId,
  extractJobIdFromText,
  pollJobUntilTerminal,
} from "./async-job.js";
import { resolvePathInsideRoot } from "./path-sandbox.js";

const TranscribeParams = Type.Object({
  filePath: Type.String({ description: "Absolute path to the audio/video file to transcribe" }),
  language: Type.Optional(Type.String({ description: "Language hint (e.g., 'en', 'de', 'fr')" })),
  grammarCorrection: Type.Optional(
    Type.Boolean({ description: "Apply grammar correction. Default: true" }),
  ),
  diarization: Type.Optional(
    Type.Boolean({ description: "Enable speaker diarization. Default: false" }),
  ),
  outputFormat: Type.Optional(
    Type.String({ description: "Output format: txt, md, srt, vtt, json. Default: txt" }),
  ),
  service: Type.Optional(
    Type.String({ description: "Service tag for audit/queue attribution" }),
  ),
});
type TranscribeParams = Static<typeof TranscribeParams>;

const ALLOWED_OUTPUT_FORMATS = new Set(["txt", "md", "srt", "vtt", "json"]);

// --- F2: Auto-transcription for media prompts ---

const AUDIO_EXTENSIONS = new Set([".ogg", ".mp3", ".m4a", ".aac", ".flac", ".wav", ".opus", ".wma", ".oga", ".3gp"]);
const MEDIA_TAG_RE = /User sent \[(voice|audio)\]:\s*(\S+)/g;

function normalizeUploadFileName(filePath: string): string {
  const fileName = path.basename(filePath);
  if (path.extname(fileName).toLowerCase() === ".oga") {
    // SuperSpeech accepts .ogg but may reject .oga extension even for Ogg audio.
    return `${path.basename(fileName, path.extname(fileName))}.ogg`;
  }
  return fileName;
}

function resolveTranscribeBaseUrl(): string {
  return (process.env.TRANSCRIBE_API_URL ?? "http://127.0.0.1:8000").replace(/\/$/, "");
}

async function readSyncTranscriptText(res: Response): Promise<string> {
  const contentType = typeof (res as { headers?: { get?: (name: string) => string | null } }).headers?.get === "function"
    ? res.headers.get("content-type")?.toLowerCase() ?? ""
    : "";

  const fromJson = (payload: unknown): string => {
    if (typeof payload === "string") return payload.trim();
    if (payload && typeof payload === "object") {
      const text = (payload as { text?: unknown }).text;
      if (typeof text === "string") return text.trim();
      const result = (payload as { result?: unknown }).result;
      if (typeof result === "string") return result.trim();
    }
    return "";
  };

  if (contentType.includes("application/json")) {
    const parsed = await res.json().catch(() => undefined);
    return fromJson(parsed);
  }

  const raw = (await res.text()).trim();
  if (!raw) return "";

  try {
    return fromJson(JSON.parse(raw)) || raw;
  } catch {
    return raw;
  }
}

async function readErrorWithJobId(res: Response): Promise<{ detail: string; jobId?: string }> {
  const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType.includes("application/json")) {
    const parsed = (await res.json().catch(() => undefined)) as unknown;
    const jobId = extractJobId(parsed);
    const detail = typeof parsed === "string"
      ? parsed
      : parsed && typeof parsed === "object"
        ? JSON.stringify(parsed)
        : "";
    return { detail, jobId };
  }

  const detail = await res.text().catch(() => "");
  return { detail, jobId: extractJobIdFromText(detail) };
}

async function fetchJobStatus(baseUrl: string, apiKey: string, jobId: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const res = await fetch(`${baseUrl}/api/v1/jobs/${jobId}`, {
    headers: { "X-API-Key": apiKey },
    signal,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Job status check failed (${res.status}): ${detail}`);
  }
  return (await res.json()) as Record<string, unknown>;
}

async function fetchJobResultText(
  baseUrl: string,
  apiKey: string,
  jobId: string,
  format: string,
  signal?: AbortSignal,
): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/jobs/${jobId}/result?format=${encodeURIComponent(format)}`, {
    headers: { "X-API-Key": apiKey },
    signal,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Failed to fetch result (${res.status}): ${detail}`);
  }

  if (format === "json") {
    const raw = await res.text();
    try {
      const parsed = JSON.parse(raw) as unknown;
      return JSON.stringify(parsed);
    } catch {
      return raw;
    }
  }

  return res.text();
}

async function submitAsyncTranscription(params: {
  baseUrl: string;
  apiKey: string;
  formData: FormData;
  signal?: AbortSignal;
}): Promise<string> {
  const submitRes = await fetch(`${params.baseUrl}/api/v1/transcribe`, {
    method: "POST",
    headers: { "X-API-Key": params.apiKey },
    body: params.formData,
    signal: params.signal,
  });

  if (!submitRes.ok) {
    const { detail, jobId } = await readErrorWithJobId(submitRes);
    const suffix = jobId ? ` (job_id=${jobId})` : "";
    throw new Error(`Async transcription submit failed (${submitRes.status}): ${detail}${suffix}`);
  }

  const payload = (await submitRes.json().catch(() => ({}))) as Record<string, unknown>;
  const jobId = extractJobId(payload);
  if (!jobId) {
    throw new Error("Async transcription submit succeeded but response had no job_id");
  }
  return jobId;
}

async function waitForTranscriptionJob(
  baseUrl: string,
  apiKey: string,
  jobId: string,
  signal?: AbortSignal,
): Promise<void> {
  await pollJobUntilTerminal({
    jobId,
    label: "Transcription",
    completedStatuses: ["completed"],
    failedStatuses: ["failed"],
    signal,
    getStatus: async (currentSignal) => fetchJobStatus(baseUrl, apiKey, jobId, currentSignal),
  });
}

async function transcribeWithSyncFirst(params: {
  baseUrl: string;
  apiKey: string;
  fileBuffer: Buffer;
  fileName: string;
  signal?: AbortSignal;
}): Promise<string | undefined> {
  const formData = new FormData();
  formData.append("file", new Blob([params.fileBuffer]), params.fileName);
  formData.append("output_format", "txt");
  formData.append("grammar_correction", "true");

  const syncRes = await fetch(`${params.baseUrl}/api/v1/transcribe/sync`, {
    method: "POST",
    headers: { "X-API-Key": params.apiKey },
    body: formData,
    signal: params.signal,
  });

  if (syncRes.ok) {
    return readSyncTranscriptText(syncRes);
  }

  const { jobId } = await readErrorWithJobId(syncRes);
  if (!jobId) {
    return undefined;
  }

  await waitForTranscriptionJob(params.baseUrl, params.apiKey, jobId, params.signal);
  return fetchJobResultText(params.baseUrl, params.apiKey, jobId, "txt", params.signal);
}

/**
 * Detect audio file references in a prompt and replace them with transcriptions.
 * Pattern: `User sent [voice]: /path/to/file.ogg` → `[voice transcription]: "transcribed text"`
 * No-op if TRANSCRIBE_API_KEY is not set or no audio tags are found.
 */
export async function autoTranscribeMediaPrompt(
  prompt: string,
  options?: { workspaceRoot?: string },
): Promise<string> {
  const apiKey = process.env.TRANSCRIBE_API_KEY?.trim();
  if (!apiKey) return prompt;

  const baseUrl = resolveTranscribeBaseUrl();
  const matches = [...prompt.matchAll(MEDIA_TAG_RE)];
  if (matches.length === 0) return prompt;

  let result = prompt;
  for (const match of matches) {
    const fullMatch = match[0]!;
    const mediaType = match[1]!;
    const filePath = match[2]!;
    const ext = path.extname(filePath).toLowerCase();
    if (!AUDIO_EXTENSIONS.has(ext)) continue;

    try {
      const resolved = await resolvePathInsideRoot({
        workspaceRoot: options?.workspaceRoot ?? process.cwd(),
        inputPath: filePath,
        forWrite: false,
      });
      const fileBuffer = await fs.readFile(resolved.absPath);
      const text = await transcribeWithSyncFirst({
        baseUrl,
        apiKey,
        fileBuffer,
        fileName: normalizeUploadFileName(resolved.absPath),
        signal: AbortSignal.timeout(60_000),
      });
      if (text) {
        result = result.replace(fullMatch, `[${mediaType} transcription]: "${text}"\nOriginal file: ${resolved.absPath}`);
      }
    } catch {
      // Transcription failed — keep original tag so the LLM sees the file reference.
    }
  }

  return result;
}

export function createTranscribeTool(options?: { workspaceRoot?: string }): AgentTool {
  return {
    name: "transcribe",
    label: "Transcribe Audio/Video",
    description:
      "Transcribe an audio or video file to text using SuperSpeech Transcribe API (async-first).",
    parameters: TranscribeParams,
    execute: async (_toolCallId, input, signal) => {
      const params = input as TranscribeParams;

      const baseUrl = resolveTranscribeBaseUrl();
      const apiKey = process.env.TRANSCRIBE_API_KEY?.trim();
      if (!apiKey) {
        throw new Error("TRANSCRIBE_API_KEY environment variable is required.");
      }

      const outputFormatRaw = (params.outputFormat ?? "txt").toLowerCase();
      if (!ALLOWED_OUTPUT_FORMATS.has(outputFormatRaw)) {
        throw new Error(
          `outputFormat must be one of ${[...ALLOWED_OUTPUT_FORMATS].join(", ")} (got ${params.outputFormat ?? "undefined"})`,
        );
      }
      const outputFormat = outputFormatRaw as "txt" | "md" | "srt" | "vtt" | "json";

      const resolved = await resolvePathInsideRoot({
        workspaceRoot: options?.workspaceRoot ?? process.cwd(),
        inputPath: params.filePath,
        forWrite: false,
      });
      const fileBuffer = await fs.readFile(resolved.absPath);
      const fileName = normalizeUploadFileName(resolved.absPath);
      const blob = new Blob([fileBuffer]);

      const formData = new FormData();
      formData.append("file", blob, fileName);
      formData.append("output_format", outputFormat);
      formData.append("grammar_correction", String(params.grammarCorrection ?? true));
      if (params.language) formData.append("grammar_language", params.language);
      formData.append("diarization", String(params.diarization ?? false));
      if (params.service?.trim()) {
        formData.append("service", params.service.trim());
      }

      const jobId = await submitAsyncTranscription({
        baseUrl,
        apiKey,
        formData,
        signal: signal ?? undefined,
      });
      await waitForTranscriptionJob(baseUrl, apiKey, jobId, signal ?? undefined);
      const text = await fetchJobResultText(baseUrl, apiKey, jobId, outputFormat, signal ?? undefined);

      return {
        content: [{ type: "text", text }],
        details: {
          method: "async",
          jobId,
          file: fileName,
          format: outputFormat,
          service: params.service?.trim() || undefined,
        },
      };
    },
  };
}
