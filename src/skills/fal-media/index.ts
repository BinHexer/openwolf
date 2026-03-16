import fs from "node:fs/promises";
import path from "node:path";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import { fal } from "@fal-ai/client";
import type { OpenWolfConfig } from "../../core/config.js";
import { guessMimeType } from "../../core/file-handler.js";
import type { Skill } from "../../core/skills.js";

const DEFAULT_IMAGE_MODEL = "fal-ai/flux/dev";
const DEFAULT_VIDEO_TEXT_MODEL = "fal-ai/wan/v2.2-a14b/text-to-video";
const DEFAULT_VIDEO_IMAGE_MODEL = "fal-ai/minimax/video-01/image-to-video";
const DEFAULT_TIMEOUT_MS = 300_000;

const GenerateImageParams = Type.Object({
  prompt: Type.String({ description: "Image prompt" }),
  model: Type.Optional(Type.String({ description: "Optional fal model id override" })),
  aspectRatio: Type.Optional(Type.String({ description: "Optional aspect ratio (for supporting models)" })),
});
type GenerateImageParams = Static<typeof GenerateImageParams>;

const GenerateVideoParams = Type.Object({
  prompt: Type.String({ description: "Video prompt" }),
  imagePath: Type.Optional(
    Type.String({ description: "Optional image path or URL (when provided, image-to-video is used)" }),
  ),
  model: Type.Optional(Type.String({ description: "Optional fal model id override" })),
  duration: Type.Optional(Type.Number({ description: "Optional duration in seconds" })),
});
type GenerateVideoParams = Static<typeof GenerateVideoParams>;

type CreateFalMediaSkillParams = {
  cfg?: OpenWolfConfig;
  workspaceRoot?: string;
  outputDir?: string;
};

type FalModels = {
  imageModel: string;
  videoTextModel: string;
  videoImageModel: string;
};

function resolveFalKey(): string | undefined {
  const primary = process.env.FAL_KEY?.trim();
  if (primary) return primary;
  const alias = process.env.FAL_API_KEY?.trim();
  return alias || undefined;
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value.trim());
}

function resolveFalModels(cfg?: OpenWolfConfig): FalModels {
  return {
    imageModel: cfg?.media?.fal?.defaults?.imageModel?.trim() || DEFAULT_IMAGE_MODEL,
    videoTextModel: cfg?.media?.fal?.defaults?.videoTextModel?.trim() || DEFAULT_VIDEO_TEXT_MODEL,
    videoImageModel: cfg?.media?.fal?.defaults?.videoImageModel?.trim() || DEFAULT_VIDEO_IMAGE_MODEL,
  };
}

function resolveOutputDir(params?: CreateFalMediaSkillParams): string {
  if (params?.outputDir?.trim()) {
    return path.resolve(params.outputDir);
  }
  const configured = params?.cfg?.media?.fal?.outputDir?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  const root = params?.workspaceRoot ?? params?.cfg?.workspaceRoot ?? process.cwd();
  return path.join(path.resolve(root), ".openwolf", "media", "fal");
}

function resolveTimeoutMs(params?: CreateFalMediaSkillParams): number {
  return params?.cfg?.media?.fal?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
}

function inferExtension(url: string, contentType: string | null, fallbackExt: string): string {
  try {
    const parsed = new URL(url);
    const ext = path.extname(parsed.pathname);
    if (ext) return ext;
  } catch {
    // noop
  }
  const mime = (contentType ?? "").split(";")[0]?.trim().toLowerCase();
  if (mime === "image/png") return ".png";
  if (mime === "image/jpeg") return ".jpg";
  if (mime === "image/webp") return ".webp";
  if (mime === "video/mp4") return ".mp4";
  if (mime === "video/quicktime") return ".mov";
  if (mime === "video/webm") return ".webm";
  return fallbackExt;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(label)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function firstUrlFromPayload(payload: unknown): string | undefined {
  const scan = (value: unknown): string | undefined => {
    if (typeof value === "string") {
      return isHttpUrl(value) ? value.trim() : undefined;
    }
    if (!value || typeof value !== "object") return undefined;
    if (Array.isArray(value)) {
      for (const item of value) {
        const hit = scan(item);
        if (hit) return hit;
      }
      return undefined;
    }

    const obj = value as Record<string, unknown>;
    const preferredKeys = ["url", "video_url", "image_url"];
    for (const key of preferredKeys) {
      const hit = scan(obj[key]);
      if (hit) return hit;
    }
    for (const key of Object.keys(obj)) {
      const hit = scan(obj[key]);
      if (hit) return hit;
    }
    return undefined;
  };

  return scan(payload);
}

function pickImageUrl(payload: unknown): string | undefined {
  const obj = (payload && typeof payload === "object") ? (payload as Record<string, unknown>) : {};
  const images = obj.images;
  if (Array.isArray(images)) {
    for (const item of images) {
      const url = firstUrlFromPayload(item);
      if (url) return url;
    }
  }
  return firstUrlFromPayload(payload);
}

function pickVideoUrl(payload: unknown): string | undefined {
  const obj = (payload && typeof payload === "object") ? (payload as Record<string, unknown>) : {};
  const videos = obj.videos;
  if (Array.isArray(videos)) {
    for (const item of videos) {
      const url = firstUrlFromPayload(item);
      if (url) return url;
    }
  }
  if (obj.video) {
    const nested = firstUrlFromPayload(obj.video);
    if (nested) return nested;
  }
  return firstUrlFromPayload(payload);
}

async function downloadToFile(params: {
  url: string;
  outputDir: string;
  prefix: string;
  timeoutMs: number;
  fallbackExt: string;
}): Promise<string> {
  await fs.mkdir(params.outputDir, { recursive: true });
  const response = await fetch(params.url, { signal: AbortSignal.timeout(params.timeoutMs) });
  if (!response.ok) {
    throw new Error(`Failed to download generated asset (${response.status})`);
  }
  const ext = inferExtension(params.url, response.headers.get("content-type"), params.fallbackExt);
  const filePath = path.join(params.outputDir, `${params.prefix}-${Date.now()}${ext}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  await fs.writeFile(filePath, buffer);
  return filePath;
}

async function resolveImageInputUrl(
  rawImagePath: string,
  timeoutMs: number,
  workspaceRoot?: string,
): Promise<string> {
  const trimmed = rawImagePath.trim();
  if (isHttpUrl(trimmed)) {
    return trimmed;
  }

  const resolvedPath = path.isAbsolute(trimmed)
    ? trimmed
    : path.resolve(workspaceRoot ?? process.cwd(), trimmed);
  const buffer = await fs.readFile(resolvedPath);
  const mimeType = guessMimeType(resolvedPath);
  const blob = new Blob([buffer], { type: mimeType });

  const uploaded = await withTimeout(
    (fal.storage as any).upload(blob),
    timeoutMs,
    "FAL upload timed out",
  );
  if (typeof uploaded !== "string" || !uploaded.trim()) {
    throw new Error("FAL upload returned no URL");
  }
  return uploaded.trim();
}

export function createFalMediaSkill(params?: CreateFalMediaSkillParams): Skill {
  const tools: AgentTool[] = [
    {
      name: "fal_generate_image",
      label: "FAL Generate Image",
      description: "Generate an image with fal.ai and return a local file tag.",
      parameters: GenerateImageParams,
      execute: async (_toolCallId, input) => {
        const parsed = input as GenerateImageParams;
        const key = resolveFalKey();
        if (!key) {
          throw new Error("Missing FAL_KEY (or FAL_API_KEY) environment variable");
        }
        fal.config({ credentials: key });

        const models = resolveFalModels(params?.cfg);
        const timeoutMs = resolveTimeoutMs(params);
        const outputDir = resolveOutputDir(params);
        const model = parsed.model?.trim() || models.imageModel;
        const requestInput: Record<string, unknown> = { prompt: parsed.prompt };
        if (parsed.aspectRatio?.trim()) {
          requestInput.aspect_ratio = parsed.aspectRatio.trim();
        }

        const rawResult = await withTimeout(
          (fal as any).subscribe(model, { input: requestInput }),
          timeoutMs,
          "FAL image generation timed out",
        );
        const payload = (rawResult as any)?.data ?? rawResult;
        const imageUrl = pickImageUrl(payload);
        if (!imageUrl) {
          throw new Error("No image URL returned by fal.ai");
        }

        const filePath = await downloadToFile({
          url: imageUrl,
          outputDir,
          prefix: "fal-image",
          timeoutMs,
          fallbackExt: ".png",
        });

        return {
          content: [
            {
              type: "text",
              text: `Generated image with ${model}\n[send_file: ${filePath}]`,
            },
          ],
          details: { model, imageUrl, filePath },
        };
      },
    },
    {
      name: "fal_generate_video",
      label: "FAL Generate Video",
      description: "Generate text-to-video or image-to-video with fal.ai and return a local file tag.",
      parameters: GenerateVideoParams,
      execute: async (_toolCallId, input) => {
        const parsed = input as GenerateVideoParams;
        const key = resolveFalKey();
        if (!key) {
          throw new Error("Missing FAL_KEY (or FAL_API_KEY) environment variable");
        }
        fal.config({ credentials: key });

        const models = resolveFalModels(params?.cfg);
        const timeoutMs = resolveTimeoutMs(params);
        const outputDir = resolveOutputDir(params);
        const useImage = Boolean(parsed.imagePath?.trim());
        const model = parsed.model?.trim()
          || (useImage ? models.videoImageModel : models.videoTextModel);

        const requestInput: Record<string, unknown> = { prompt: parsed.prompt };
        if (typeof parsed.duration === "number" && Number.isFinite(parsed.duration) && parsed.duration > 0) {
          requestInput.duration = parsed.duration;
        }
        if (useImage) {
          requestInput.image_url = await resolveImageInputUrl(
            parsed.imagePath!,
            timeoutMs,
            params?.workspaceRoot ?? params?.cfg?.workspaceRoot,
          );
        }

        const rawResult = await withTimeout(
          (fal as any).subscribe(model, { input: requestInput }),
          timeoutMs,
          "FAL video generation timed out",
        );
        const payload = (rawResult as any)?.data ?? rawResult;
        const videoUrl = pickVideoUrl(payload);
        if (!videoUrl) {
          throw new Error("No video URL returned by fal.ai");
        }

        const filePath = await downloadToFile({
          url: videoUrl,
          outputDir,
          prefix: "fal-video",
          timeoutMs,
          fallbackExt: ".mp4",
        });

        return {
          content: [
            {
              type: "text",
              text: `Generated video with ${model}\n[send_file: ${filePath}]`,
            },
          ],
          details: {
            model,
            mode: useImage ? "i2v" : "t2v",
            videoUrl,
            filePath,
          },
        };
      },
    },
  ];

  return {
    id: "fal-media",
    name: "fal.ai Media",
    description: "Generate images and videos via fal.ai",
    tools,
    async init() {
      if (!resolveFalKey()) {
        throw new Error("FAL_KEY environment variable is required for fal-media skill");
      }
    },
    async cleanup() {
      // noop
    },
  };
}

