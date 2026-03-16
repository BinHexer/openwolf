import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fal-ai/client", () => {
  const fal = {
    config: vi.fn(),
    subscribe: vi.fn(),
    storage: {
      upload: vi.fn(),
    },
  };
  return { fal };
});

import { fal } from "@fal-ai/client";
import { createFalMediaSkill } from "./index.js";

function getTool(skillName: "fal_generate_image" | "fal_generate_video") {
  const skill = createFalMediaSkill({ outputDir: path.join(os.tmpdir(), "openwolf-fal-test-out") });
  const tool = skill.tools.find((entry) => entry.name === skillName);
  if (!tool) throw new Error(`missing tool ${skillName}`);
  return tool;
}

function extractSendFileTag(text: string): string | undefined {
  const match = text.match(/\[send_file:\s*(.+?)\]/);
  return match?.[1]?.trim();
}

describe("fal-media skill", () => {
  const originalKey = process.env.FAL_KEY;
  const originalAlias = process.env.FAL_API_KEY;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.resetAllMocks();
    delete process.env.FAL_KEY;
    delete process.env.FAL_API_KEY;
  });

  afterEach(() => {
    process.env.FAL_KEY = originalKey;
    process.env.FAL_API_KEY = originalAlias;
    globalThis.fetch = originalFetch;
  });

  it("fails when no fal api key is configured", async () => {
    const tool = getTool("fal_generate_image");
    await expect(
      tool.execute("tc-1", { prompt: "a wolf in snow" }, new AbortController().signal),
    ).rejects.toThrow("Missing FAL_KEY");
  });

  it("generates image and returns send_file tag", async () => {
    process.env.FAL_KEY = "fal_test_key";
    (fal.subscribe as any).mockResolvedValue({
      data: { images: [{ url: "https://cdn.example.test/generated.png" }] },
    });
    globalThis.fetch = vi.fn(async () =>
      new Response(Buffer.from("png-bytes"), {
        status: 200,
        headers: { "content-type": "image/png" },
      })) as any;

    const tool = getTool("fal_generate_image");
    const result = await tool.execute(
      "tc-2",
      { prompt: "mountain sunrise" },
      new AbortController().signal,
    );
    const text = result.content.find((block) => block.type === "text");
    expect(text?.type).toBe("text");
    const filePath = extractSendFileTag((text as any).text);
    expect(filePath).toBeTruthy();
    await expect(fs.access(filePath!)).resolves.toBeUndefined();
    expect(fal.config).toHaveBeenCalled();
    expect(fal.subscribe).toHaveBeenCalled();
  });

  it("uploads local image for i2v video generation", async () => {
    process.env.FAL_API_KEY = "fal_alias_key";
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "fal-i2v-"));
    const imagePath = path.join(tempDir, "input.png");
    await fs.writeFile(imagePath, Buffer.from("fake-image"));

    (fal.storage.upload as any).mockResolvedValue("https://cdn.example.test/uploaded-input.png");
    (fal.subscribe as any).mockResolvedValue({
      data: { video: { url: "https://cdn.example.test/generated.mp4" } },
    });
    globalThis.fetch = vi.fn(async () =>
      new Response(Buffer.from("mp4-bytes"), {
        status: 200,
        headers: { "content-type": "video/mp4" },
      })) as any;

    const skill = createFalMediaSkill({ outputDir: path.join(tempDir, "out"), workspaceRoot: tempDir });
    const tool = skill.tools.find((entry) => entry.name === "fal_generate_video");
    if (!tool) throw new Error("missing fal_generate_video tool");

    const result = await tool.execute(
      "tc-3",
      { prompt: "camera pan across mountains", imagePath },
      new AbortController().signal,
    );
    const text = result.content.find((block) => block.type === "text");
    const filePath = extractSendFileTag((text as any).text);
    expect(filePath).toBeTruthy();
    await expect(fs.access(filePath!)).resolves.toBeUndefined();
    expect(fal.storage.upload).toHaveBeenCalledOnce();
    expect(fal.subscribe).toHaveBeenCalled();
  });
});

