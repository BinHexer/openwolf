import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

function isValidEnvKey(key: string): boolean {
  return /^[A-Z_][A-Z0-9_]*$/.test(key);
}

function stripInlineComment(value: string): string {
  // Treat `#` as a comment delimiter only when it appears after whitespace.
  // This is intentionally conservative and avoids parsing quoted strings.
  const idx = value.search(/\s#/);
  if (idx === -1) return value;
  return value.slice(0, idx).trimEnd();
}

function unquote(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && v.startsWith("\"") && v.endsWith("\"")) {
    const inner = v.slice(1, -1);
    return inner
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "\r")
      .replace(/\\t/g, "\t")
      .replace(/\\"/g, "\"")
      .replace(/\\\\/g, "\\");
  }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) {
    return v.slice(1, -1);
  }
  return v;
}

export function parseEnvFile(contents: string): Array<{ key: string; value: string }> {
  const out: Array<{ key: string; value: string }> = [];
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const withoutExport = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const eq = withoutExport.indexOf("=");
    if (eq === -1) continue;

    const key = withoutExport.slice(0, eq).trim();
    if (!isValidEnvKey(key)) continue;

    const valueRaw = withoutExport.slice(eq + 1);
    const value = unquote(stripInlineComment(valueRaw).trim());
    out.push({ key, value });
  }
  return out;
}

/**
 * Load one or more dotenv-style env files.
 *
 * - External env variables always win (we never override keys that were set before loading).
 * - Later files override earlier files for keys set by this loader.
 */
export async function loadEnvFiles(filePaths: string[]): Promise<void> {
  const locked = new Set<string>();
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) locked.add(key);
  }

  for (const filePath of filePaths) {
    try {
      const data = await fs.readFile(filePath, "utf8");
      const entries = parseEnvFile(data);
      for (const { key, value } of entries) {
        if (locked.has(key)) continue;
        process.env[key] = value;
      }
    } catch (err) {
      const code = err && typeof err === "object" ? (err as { code?: unknown }).code : undefined;
      if (code === "ENOENT") continue;
      // Non-fatal: env loading is best-effort for local dev.
    }
  }
}

export function getDefaultOpenWolfEnvPaths(): string[] {
  return [
    path.join(os.homedir(), ".openwolf", "openwolf.env"),
    path.join(process.cwd(), ".env"),
  ];
}
