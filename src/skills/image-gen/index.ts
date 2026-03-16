import fs from "node:fs/promises";
import path from "node:path";
import type { Skill } from "../../core/skills.js";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";

const GenerateImageParams = Type.Object({
  prompt: Type.String({ description: "Text prompt describing the image to generate" }),
  size: Type.Optional(
    Type.Union([
      Type.Literal("1024x1024"),
      Type.Literal("1792x1024"),
      Type.Literal("1024x1792"),
    ], { description: "Image dimensions (default: 1024x1024)" }),
  ),
  quality: Type.Optional(
    Type.Union([
      Type.Literal("standard"),
      Type.Literal("hd"),
    ], { description: "Image quality (default: standard)" }),
  ),
});
type GenerateImageParams = Static<typeof GenerateImageParams>;

type DallEResponse = {
  data: Array<{
    url: string;
    revised_prompt?: string;
  }>;
};

export function createImageGenSkill(params?: { outputDir?: string }): Skill {
  const outputDir = params?.outputDir ?? ".";

  const tools: AgentTool[] = [
    {
      name: "generate_image",
      label: "Generate Image",
      description: "Generate an image using DALL-E 3. Returns the local file path, URL, and revised prompt.",
      parameters: GenerateImageParams,
      execute: async (_toolCallId, input, _signal) => {
        const parsed = input as GenerateImageParams;
        const apiKey = process.env.OPENAI_API_KEY;
        if (!apiKey) {
          throw new Error("OPENAI_API_KEY environment variable is not set");
        }

        const size = parsed.size ?? "1024x1024";
        const quality = parsed.quality ?? "standard";

        const response = await fetch("https://api.openai.com/v1/images/generations", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: "dall-e-3",
            prompt: parsed.prompt,
            n: 1,
            size,
            quality,
          }),
        });

        if (!response.ok) {
          const body = await response.text().catch(() => "(unreadable)");
          throw new Error(`DALL-E API error ${response.status}: ${body}`);
        }

        const json = (await response.json()) as DallEResponse;
        const imageData = json.data[0];
        if (!imageData?.url) {
          throw new Error("No image URL in DALL-E response");
        }

        // Download the image
        const imageResponse = await fetch(imageData.url);
        if (!imageResponse.ok) {
          throw new Error(`Failed to download image: ${imageResponse.status}`);
        }
        const imageBuffer = Buffer.from(await imageResponse.arrayBuffer());

        // Save to output directory
        await fs.mkdir(outputDir, { recursive: true });
        const filename = `dalle-${Date.now()}.png`;
        const filePath = path.join(outputDir, filename);
        await fs.writeFile(filePath, imageBuffer);

        const result = {
          path: filePath,
          url: imageData.url,
          revisedPrompt: imageData.revised_prompt ?? parsed.prompt,
        };

        return {
          content: [
            {
              type: "text",
              text: `Image generated and saved to ${filePath}\nRevised prompt: ${result.revisedPrompt}`,
            },
          ],
          details: result,
        };
      },
    },
  ];

  return {
    id: "image-gen",
    name: "Image Generation",
    description: "Generate images using OpenAI DALL-E API",
    tools,
    async init() {
      if (!process.env.OPENAI_API_KEY) {
        throw new Error("OPENAI_API_KEY environment variable is required for image-gen skill");
      }
    },
    async cleanup() {
      // Nothing to clean up
    },
  };
}
