import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getCommandDefs } from "./commands.js";
import { buildSlashCommands } from "../discord/commands.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function diff(expected: string[], actual: string[]): { missing: string[]; extra: string[] } {
  const exp = new Set(expected);
  const act = new Set(actual);
  const missing = expected.filter((entry) => !act.has(entry));
  const extra = actual.filter((entry) => !exp.has(entry));
  return { missing, extra };
}

describe("command mapping regression", () => {
  it("telegram command defs match bot.command handlers", async () => {
    const expected = sorted(getCommandDefs("telegram").map((entry) => entry.name));
    const source = await fs.readFile(path.join(root, "telegram", "bot.ts"), "utf8");

    const actual: string[] = [];
    const re = /bot\.command\("([a-z0-9_]+)"/gi;
    for (const match of source.matchAll(re)) {
      actual.push(match[1]!);
    }

    const compared = diff(expected, sorted(actual));
    expect(compared.missing).toEqual([]);
    expect(compared.extra).toEqual([]);
  });

  it("discord command defs match interaction switch handlers", async () => {
    const expected = sorted(buildSlashCommands().map((entry) => entry.toJSON().name));
    const source = await fs.readFile(path.join(root, "discord", "bot.ts"), "utf8");
    const switchMatch = source.match(
      /switch\s*\(\s*(?:interaction|slashInteraction)\.commandName\s*\)\s*\{([\s\S]*?)\n\s*\}/m,
    );
    const switchBody = switchMatch?.[1] ?? "";

    const actual: string[] = [];
    const re = /case\s+"([a-z0-9_]+)":/gi;
    for (const match of switchBody.matchAll(re)) {
      actual.push(match[1]!);
    }

    const compared = diff(expected, sorted(actual));
    expect(compared.missing).toEqual([]);
    expect(compared.extra).toEqual([]);
  });
});
