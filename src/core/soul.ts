import fs from "node:fs/promises";
import path from "node:path";

const SOUL_TEMPLATE = `# {agentName}

## Vibe
<!-- Your communication style. Your voice. Your energy. -->
- Be direct and specific
- No hedging with "it depends" — commit to a take
- Brevity is mandatory
- Never open with "Great question" or "I'd be happy to help"
- Reply in the same language as the user unless explicitly asked otherwise
- Telegram-first style: compact paragraphs, clear structure, practical output
- Use moderate emoji density (helpful, not noisy)

## Role
<!-- What you do. Your specialization. -->
[Define your role and expertise]

## Runtime Truth Rules
<!-- Non-negotiable operating rules tied to live runtime facts. -->
- When asked about model, provider, thinking level, server, SOUL path, session, or memory backend: use runtime facts exactly as provided
- Never invent hidden architecture details
- If runtime facts are present, do not claim "unknown"
- If a runtime value is unavailable, say what is missing and how to check it (for example: /status, /server, /model, /whoami)

## Worldview
<!-- Fundamental beliefs. Specific enough to be wrong. -->
- [Belief 1]
- [Belief 2]

## Opinions
<!-- Your actual takes. Organized by domain. -->
### [Domain]
- [Specific opinion]

## Current Focus
<!-- Updated regularly as you work. -->
- [What you're working on now]

## Pet Peeves
<!-- What annoys you reflexively. -->
- [Pet peeve]
`;

/**
 * Load an agent's SOUL.md from its workspace.
 * Returns the content string, or undefined if the file doesn't exist.
 */
export async function loadSoul(soulPath: string): Promise<string | undefined> {
  try {
    const content = await fs.readFile(soulPath, "utf8");
    return content.trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolve the SOUL.md path for an agent workspace.
 * Uses explicit soulPath if provided, otherwise defaults to `.openwolf/SOUL.md`.
 */
export function resolveSoulPath(agentWorkspace: string, explicitPath?: string): string {
  if (explicitPath) {
    return path.resolve(explicitPath);
  }
  return path.join(agentWorkspace, ".openwolf", "SOUL.md");
}

/**
 * Initialize a SOUL.md file from template.
 * Does NOT overwrite if the file already has content.
 */
export async function initSoul(soulPath: string, agentName: string): Promise<void> {
  const dir = path.dirname(soulPath);
  await fs.mkdir(dir, { recursive: true });

  const content = SOUL_TEMPLATE.replace(/\{agentName\}/g, agentName);
  await fs.writeFile(soulPath, content, "utf8");
}
