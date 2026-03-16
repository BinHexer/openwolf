import { describe, expect, it } from "vitest";
import { resolveCustomModel, listCustomModels, type CustomModelDef } from "./custom-models.js";
import { defaultConfig, type OpenWolfConfig } from "./config.js";

function cfg(customModels?: Record<string, CustomModelDef>): OpenWolfConfig {
  return { ...defaultConfig(), customModels };
}

describe("custom-models", () => {
  describe("resolveCustomModel", () => {
    it("returns GLM-5 from builtins", () => {
      const model = resolveCustomModel("zai", "glm-5", cfg());
      expect(model).toBeDefined();
      expect(model!.id).toBe("glm-5");
      expect(model!.provider).toBe("zai");
      expect(model!.api).toBe("openai-completions");
      expect(model!.baseUrl).toBe("https://api.z.ai/api/coding/paas/v4");
      expect(model!.contextWindow).toBe(200000);
      expect(model!.maxTokens).toBe(128000);
      expect(model!.reasoning).toBe(true);
    });

    it("returns MiniMax M2.5 from builtins", () => {
      const model = resolveCustomModel("minimax", "MiniMax-M2.5", cfg());
      expect(model).toBeDefined();
      expect(model!.id).toBe("MiniMax-M2.5");
      expect(model!.provider).toBe("minimax");
      expect(model!.api).toBe("anthropic-messages");
      expect(model!.baseUrl).toBe("https://api.minimax.io/anthropic");
    });

    it("returns MiniMax-CN M2.5 from builtins", () => {
      const model = resolveCustomModel("minimax-cn", "MiniMax-M2.5", cfg());
      expect(model).toBeDefined();
      expect(model!.baseUrl).toBe("https://api.minimaxi.com/anthropic");
    });

    it("returns MiniMax M2.5 Lightning from builtins", () => {
      const model = resolveCustomModel("minimax", "MiniMax-M2.5-Lightning", cfg());
      expect(model).toBeDefined();
      expect(model!.id).toBe("MiniMax-M2.5-Lightning");
    });

    it("returns MiniMax M2.5 Coding Preview from builtins", () => {
      const model = resolveCustomModel("minimax", "MiniMax-M2.5-Coding-Preview", cfg());
      expect(model).toBeDefined();
      expect(model!.id).toBe("MiniMax-M2.5-Coding-Preview");
      expect(model!.baseUrl).toBe("https://api.minimax.io/anthropic");
    });

    it("returns undefined for unknown model", () => {
      const model = resolveCustomModel("unknown", "nonexistent", cfg());
      expect(model).toBeUndefined();
    });

    it("user config overrides builtin", () => {
      const model = resolveCustomModel(
        "zai",
        "glm-5",
        cfg({
          "zai/glm-5": {
            api: "openai-completions",
            baseUrl: "https://custom.endpoint.com/v1",
            contextWindow: 100000,
            maxTokens: 50000,
          },
        }),
      );
      expect(model).toBeDefined();
      expect(model!.baseUrl).toBe("https://custom.endpoint.com/v1");
      expect(model!.contextWindow).toBe(100000);
      expect(model!.maxTokens).toBe(50000);
    });

    it("user can define entirely new models", () => {
      const model = resolveCustomModel(
        "deepseek",
        "deepseek-v3",
        cfg({
          "deepseek/deepseek-v3": {
            api: "openai-completions",
            baseUrl: "https://api.deepseek.com/v1",
            contextWindow: 128000,
            maxTokens: 64000,
            reasoning: true,
            input: ["text"],
          },
        }),
      );
      expect(model).toBeDefined();
      expect(model!.id).toBe("deepseek-v3");
      expect(model!.provider).toBe("deepseek");
      expect(model!.api).toBe("openai-completions");
      expect(model!.reasoning).toBe(true);
    });

    it("defaults cost to zero when not specified in user config", () => {
      const model = resolveCustomModel(
        "custom",
        "my-model",
        cfg({
          "custom/my-model": {
            api: "openai-completions",
            baseUrl: "https://example.com/v1",
            contextWindow: 8192,
            maxTokens: 4096,
          },
        }),
      );
      expect(model).toBeDefined();
      expect(model!.cost).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    });
  });

  describe("listCustomModels", () => {
    it("lists builtins when no user config", () => {
      const models = listCustomModels(cfg());
      expect(models.length).toBeGreaterThanOrEqual(3);
      expect(models.every((m) => m.source === "builtin")).toBe(true);
      expect(models.some((m) => m.key === "zai/glm-5")).toBe(true);
      expect(models.some((m) => m.key === "minimax/MiniMax-M2.5")).toBe(true);
    });

    it("includes user-defined models", () => {
      const models = listCustomModels(
        cfg({
          "custom/my-model": {
            api: "openai-completions",
            baseUrl: "https://example.com/v1",
            contextWindow: 8192,
            maxTokens: 4096,
          },
        }),
      );
      const custom = models.find((m) => m.key === "custom/my-model");
      expect(custom).toBeDefined();
      expect(custom!.source).toBe("config");
    });

    it("marks user overrides as config source", () => {
      const models = listCustomModels(
        cfg({
          "zai/glm-5": {
            api: "openai-completions",
            baseUrl: "https://custom.endpoint.com/v1",
            contextWindow: 100000,
            maxTokens: 50000,
          },
        }),
      );
      const glm5 = models.find((m) => m.key === "zai/glm-5");
      expect(glm5).toBeDefined();
      expect(glm5!.source).toBe("config");
      expect(glm5!.def.baseUrl).toBe("https://custom.endpoint.com/v1");
    });
  });
});
