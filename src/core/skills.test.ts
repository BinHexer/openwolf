import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listSkills, loadSkillManifest } from "./skills.js";

async function tmpDir(prefix: string): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

const validSkillMd = `---
name: my-skill
description: A test skill
version: 1.0.0
author: tester
tools: [read_file, write_file]
---

# My Skill

This is a test skill.
`;

const minimalSkillMd = `---
name: minimal
description: Minimal skill
version: 0.1.0
tools: [bash]
---
`;

const invalidSkillMd = `---
name: broken
---
No version or description or tools.
`;

const noFrontmatter = `# Just Markdown

No YAML frontmatter here.
`;

describe("loadSkillManifest", () => {
  it("parses valid SKILL.md with all fields", async () => {
    const dir = await tmpDir("openwolf-skill-");
    await fs.writeFile(path.join(dir, "SKILL.md"), validSkillMd, "utf8");
    const manifest = await loadSkillManifest(dir);
    expect(manifest).toEqual({
      name: "my-skill",
      description: "A test skill",
      version: "1.0.0",
      author: "tester",
      tools: ["read_file", "write_file"],
    });
  });

  it("parses minimal SKILL.md without author", async () => {
    const dir = await tmpDir("openwolf-skill-");
    await fs.writeFile(path.join(dir, "SKILL.md"), minimalSkillMd, "utf8");
    const manifest = await loadSkillManifest(dir);
    expect(manifest).toEqual({
      name: "minimal",
      description: "Minimal skill",
      version: "0.1.0",
      author: undefined,
      tools: ["bash"],
    });
  });

  it("returns undefined for SKILL.md missing required fields", async () => {
    const dir = await tmpDir("openwolf-skill-");
    await fs.writeFile(path.join(dir, "SKILL.md"), invalidSkillMd, "utf8");
    const manifest = await loadSkillManifest(dir);
    expect(manifest).toBeUndefined();
  });

  it("returns undefined for SKILL.md without frontmatter", async () => {
    const dir = await tmpDir("openwolf-skill-");
    await fs.writeFile(path.join(dir, "SKILL.md"), noFrontmatter, "utf8");
    const manifest = await loadSkillManifest(dir);
    expect(manifest).toBeUndefined();
  });

  it("returns undefined when SKILL.md does not exist", async () => {
    const dir = await tmpDir("openwolf-skill-");
    const manifest = await loadSkillManifest(dir);
    expect(manifest).toBeUndefined();
  });
});

describe("listSkills", () => {
  it("lists skill directories with and without SKILL.md", async () => {
    const root = await tmpDir("openwolf-skills-root-");

    // Skill with valid SKILL.md
    const skillADir = path.join(root, "skill-a");
    await fs.mkdir(skillADir);
    await fs.writeFile(path.join(skillADir, "SKILL.md"), validSkillMd, "utf8");

    // Skill without SKILL.md
    const skillBDir = path.join(root, "skill-b");
    await fs.mkdir(skillBDir);

    // Non-directory file (should be skipped)
    await fs.writeFile(path.join(root, "not-a-dir.txt"), "ignored", "utf8");

    const skills = await listSkills(root);
    expect(skills).toHaveLength(2);

    const a = skills.find((s) => s.id === "skill-a");
    expect(a).toBeDefined();
    expect(a!.dir).toBe(skillADir);
    expect(a!.manifest).toBeDefined();
    expect(a!.manifest!.name).toBe("my-skill");

    const b = skills.find((s) => s.id === "skill-b");
    expect(b).toBeDefined();
    expect(b!.dir).toBe(skillBDir);
    expect(b!.manifest).toBeUndefined();
  });

  it("returns empty array when skills root does not exist", async () => {
    const root = path.join(os.tmpdir(), "openwolf-nonexistent-" + Date.now());
    const skills = await listSkills(root);
    expect(skills).toEqual([]);
  });

  it("returns empty array for empty directory", async () => {
    const root = await tmpDir("openwolf-skills-empty-");
    const skills = await listSkills(root);
    expect(skills).toEqual([]);
  });
});
