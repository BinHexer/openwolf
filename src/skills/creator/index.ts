import fs from "node:fs/promises";
import path from "node:path";
import type { Skill } from "../../core/skills.js";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";

const CreateSkillParams = Type.Object({
  name: Type.String({ description: "Skill name (used as directory name, e.g. 'web-scraper')" }),
  description: Type.String({ description: "One-line description of what the skill does" }),
});
type CreateSkillParams = Static<typeof CreateSkillParams>;

function generateSkillMd(name: string, description: string): string {
  return `---
name: ${name}
description: ${description}
version: 1.0.0
tools: [${name}_action]
---
# ${name} Skill
${description}
`;
}

function generateIndexTs(name: string, description: string): string {
  const toolName = name.replace(/-/g, "_") + "_action";
  return `import type { Skill } from "../../core/skills.js";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";

const ActionParams = Type.Object({
  input: Type.String({ description: "Input for the action" }),
});
type ActionParams = Static<typeof ActionParams>;

export function create${toPascalCase(name)}Skill(): Skill {
  const tools: AgentTool[] = [
    {
      name: "${toolName}",
      label: "${toPascalCase(name)} Action",
      description: "${description}",
      parameters: ActionParams,
      execute: async (_toolCallId, input, _signal) => {
        const parsed = input as ActionParams;
        // TODO: Implement skill logic
        return {
          content: [{ type: "text", text: \`Executed ${toolName} with input: \${parsed.input}\` }],
          details: { input: parsed.input },
        };
      },
    },
  ];

  return {
    id: "${name}",
    name: "${toPascalCase(name)}",
    description: "${description}",
    tools,
    async init() {
      // TODO: initialization logic
    },
    async cleanup() {
      // TODO: cleanup logic
    },
  };
}
`;
}

function toPascalCase(str: string): string {
  return str
    .split(/[-_\s]+/)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())
    .join("");
}

export function createCreatorSkill(params: { skillsRoot: string }): Skill {
  const { skillsRoot } = params;

  const tools: AgentTool[] = [
    {
      name: "create_skill",
      label: "Create Skill",
      description: "Scaffold a new OpenWolf skill with SKILL.md and index.ts templates.",
      parameters: CreateSkillParams,
      execute: async (_toolCallId, input, _signal) => {
        const { name, description } = input as CreateSkillParams;

        // Validate name: lowercase, alphanumeric, hyphens
        if (!/^[a-z][a-z0-9-]*$/.test(name)) {
          throw new Error(
            `Invalid skill name: "${name}". Must start with a letter and contain only lowercase letters, digits, and hyphens.`,
          );
        }

        const skillDir = path.join(skillsRoot, name);

        // Check if already exists
        try {
          await fs.access(skillDir);
          throw new Error(`Skill directory already exists: ${skillDir}`);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        }

        await fs.mkdir(skillDir, { recursive: true });

        const skillMdPath = path.join(skillDir, "SKILL.md");
        const indexTsPath = path.join(skillDir, "index.ts");

        await fs.writeFile(skillMdPath, generateSkillMd(name, description), "utf8");
        await fs.writeFile(indexTsPath, generateIndexTs(name, description), "utf8");

        return {
          content: [
            {
              type: "text",
              text: `Created skill "${name}" at ${skillDir}\nFiles: SKILL.md, index.ts`,
            },
          ],
          details: { path: skillDir, name, files: ["SKILL.md", "index.ts"] },
        };
      },
    },
  ];

  return {
    id: "creator",
    name: "Skill Creator",
    description: "Scaffold new OpenWolf skills from templates",
    tools,
    async init() {
      await fs.mkdir(skillsRoot, { recursive: true });
    },
    async cleanup() {
      // Nothing to clean up
    },
  };
}
