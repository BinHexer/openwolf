import type { Model } from "@mariozechner/pi-ai";
import type { OpenWolfConfig } from "./config.js";

export type CustomModelDef = {
  api: "openai-completions" | "anthropic-messages";
  baseUrl: string;
  contextWindow: number;
  maxTokens: number;
  reasoning?: boolean;
  input?: ("text" | "image")[];
  compat?: Record<string, unknown>;
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
};

/**
 * Built-in model definitions for models not yet in pi-ai's registry.
 * Users can override these via `customModels` in config.
 */
const BUILTIN_CUSTOM_MODELS: Record<string, CustomModelDef> = {
  "zai/glm-5": {
    api: "openai-completions",
    baseUrl: "https://api.z.ai/api/coding/paas/v4",
    contextWindow: 200000,
    maxTokens: 128000,
    reasoning: true,
    input: ["text", "image"],
    compat: { supportsDeveloperRole: false, thinkingFormat: "zai" },
    cost: { input: 0.8, output: 2.56, cacheRead: 0, cacheWrite: 0 },
  },
  "minimax/MiniMax-M2.5": {
    api: "anthropic-messages",
    baseUrl: "https://api.minimax.io/anthropic",
    contextWindow: 204800,
    maxTokens: 131072,
    reasoning: true,
    input: ["text"],
    cost: { input: 0.3, output: 1.2, cacheRead: 0, cacheWrite: 0 },
  },
  "minimax-cn/MiniMax-M2.5": {
    api: "anthropic-messages",
    baseUrl: "https://api.minimaxi.com/anthropic",
    contextWindow: 204800,
    maxTokens: 131072,
    reasoning: true,
    input: ["text"],
    cost: { input: 0.3, output: 1.2, cacheRead: 0, cacheWrite: 0 },
  },
  "minimax/MiniMax-M2.5-Preview": {
    api: "anthropic-messages",
    baseUrl: "https://api.minimax.io/anthropic",
    contextWindow: 204800,
    maxTokens: 131072,
    reasoning: true,
    input: ["text"],
    cost: { input: 0.3, output: 1.2, cacheRead: 0, cacheWrite: 0 },
  },
  "minimax-cn/MiniMax-M2.5-Preview": {
    api: "anthropic-messages",
    baseUrl: "https://api.minimaxi.com/anthropic",
    contextWindow: 204800,
    maxTokens: 131072,
    reasoning: true,
    input: ["text"],
    cost: { input: 0.3, output: 1.2, cacheRead: 0, cacheWrite: 0 },
  },
  "minimax/MiniMax-M2.5-Coding-Preview": {
    api: "anthropic-messages",
    baseUrl: "https://api.minimax.io/anthropic",
    contextWindow: 204800,
    maxTokens: 131072,
    reasoning: true,
    input: ["text"],
    cost: { input: 0.3, output: 1.2, cacheRead: 0, cacheWrite: 0 },
  },
  "minimax-cn/MiniMax-M2.5-Coding-Preview": {
    api: "anthropic-messages",
    baseUrl: "https://api.minimaxi.com/anthropic",
    contextWindow: 204800,
    maxTokens: 131072,
    reasoning: true,
    input: ["text"],
    cost: { input: 0.3, output: 1.2, cacheRead: 0, cacheWrite: 0 },
  },
  "minimax/MiniMax-M2.5-High-Speed": {
    api: "anthropic-messages",
    baseUrl: "https://api.minimax.io/anthropic",
    contextWindow: 204800,
    maxTokens: 131072,
    reasoning: true,
    input: ["text"],
    cost: { input: 0.3, output: 1.2, cacheRead: 0, cacheWrite: 0 },
  },
  "minimax-cn/MiniMax-M2.5-High-Speed": {
    api: "anthropic-messages",
    baseUrl: "https://api.minimaxi.com/anthropic",
    contextWindow: 204800,
    maxTokens: 131072,
    reasoning: true,
    input: ["text"],
    cost: { input: 0.3, output: 1.2, cacheRead: 0, cacheWrite: 0 },
  },
  "minimax/MiniMax-M2.5-Lightning": {
    api: "anthropic-messages",
    baseUrl: "https://api.minimax.io/anthropic",
    contextWindow: 204800,
    maxTokens: 131072,
    reasoning: true,
    input: ["text"],
    cost: { input: 0.3, output: 1.2, cacheRead: 0, cacheWrite: 0 },
  },
  "minimax-cn/MiniMax-M2.5-Lightning": {
    api: "anthropic-messages",
    baseUrl: "https://api.minimaxi.com/anthropic",
    contextWindow: 204800,
    maxTokens: 131072,
    reasoning: true,
    input: ["text"],
    cost: { input: 0.3, output: 1.2, cacheRead: 0, cacheWrite: 0 },
  },
};

const DEFAULT_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

function defToModel(key: string, def: CustomModelDef, provider: string, modelId: string): Model<any> {
  return {
    id: modelId,
    name: modelId,
    api: def.api,
    provider,
    baseUrl: def.baseUrl,
    reasoning: def.reasoning ?? false,
    input: def.input ?? ["text"],
    cost: def.cost ?? DEFAULT_COST,
    contextWindow: def.contextWindow,
    maxTokens: def.maxTokens,
    ...(def.compat ? { compat: def.compat } : {}),
  } as Model<any>;
}

/**
 * Resolve a model not found in pi-ai's registry.
 * Checks user config `customModels` first, then built-in defaults.
 */
export function resolveCustomModel(
  provider: string,
  modelId: string,
  cfg: OpenWolfConfig,
): Model<any> | undefined {
  const key = `${provider}/${modelId}`;

  // User-defined custom model takes priority
  const userDef = cfg.customModels?.[key] as CustomModelDef | undefined;
  if (userDef) {
    return defToModel(key, userDef, provider, modelId);
  }

  // Built-in defaults
  const builtinDef = BUILTIN_CUSTOM_MODELS[key];
  if (builtinDef) {
    return defToModel(key, builtinDef, provider, modelId);
  }

  // F7: Auto-resolve from OPENWOLF_OPENAI_BASE_URL for OpenAI-compatible local inference (Ollama, vLLM, etc.)
  const envBaseUrl = process.env.OPENWOLF_OPENAI_BASE_URL?.trim();
  if (envBaseUrl && provider === "openai") {
    return defToModel(key, {
      api: "openai-completions",
      baseUrl: envBaseUrl,
      contextWindow: 128_000,
      maxTokens: 16_384,
      input: ["text"],
    }, provider, modelId);
  }

  return undefined;
}

/**
 * List all available custom models (built-in + user-defined).
 */
export function listCustomModels(cfg: OpenWolfConfig): Array<{ key: string; def: CustomModelDef; source: "builtin" | "config" }> {
  const result: Array<{ key: string; def: CustomModelDef; source: "builtin" | "config" }> = [];

  // Built-ins first
  for (const [key, def] of Object.entries(BUILTIN_CUSTOM_MODELS)) {
    result.push({ key, def, source: "builtin" });
  }

  // User overrides / additions
  if (cfg.customModels) {
    for (const [key, def] of Object.entries(cfg.customModels)) {
      const customDef = def as CustomModelDef;
      // Remove the built-in entry if user overrides it
      const idx = result.findIndex((r) => r.key === key);
      if (idx >= 0) {
        result[idx] = { key, def: customDef, source: "config" };
      } else {
        result.push({ key, def: customDef, source: "config" });
      }
    }
  }

  return result;
}
