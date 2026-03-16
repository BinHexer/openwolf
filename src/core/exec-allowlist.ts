import fs from "node:fs/promises";
import crypto from "node:crypto";
import path from "node:path";

export type AllowlistEntry = {
  id: string;
  pattern: string;
  agentId?: string;
  toolName: string;
  createdAt: number;
  lastUsedAt?: number;
  lastUsedCommand?: string;
};

export type AllowlistFile = {
  version: 1;
  entries: AllowlistEntry[];
};

/**
 * Read-only safe executables that never require approval.
 * These can't modify system state in dangerous ways.
 */
export const SAFE_BINS = new Set([
  "jq",
  "grep",
  "rg",
  "cut",
  "sort",
  "uniq",
  "head",
  "tail",
  "tr",
  "wc",
  "cat",
  "echo",
  "pwd",
  "date",
  "which",
  "env",
  "true",
  "false",
  "test",
  "ls",
  "find",
  "diff",
  "less",
  "more",
  "file",
  "basename",
  "dirname",
  "realpath",
  "stat",
  "du",
  "df",
  "whoami",
  "hostname",
  "uname",
  "id",
  "printenv",
  "seq",
  "yes",
  "tee",
  "xargs",
  "awk",
  "sed",
  "node",
  "python",
  "python3",
  "git",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "npx",
  "tsx",
  "tsc",
]);

type TrustedExecutableOptions = {
  trustedExecutableRoots?: string[];
  pathEnv?: string;
  cwd?: string;
  pathextEnv?: string;
  platform?: NodeJS.Platform;
};

const DEFAULT_POSIX_TRUSTED_ROOTS = [
  "/bin",
  "/usr/bin",
  "/usr/sbin",
  "/sbin",
  "/usr/local/bin",
  "/usr/local/sbin",
  "/opt/homebrew/bin",
  "/opt/homebrew/sbin",
  "/opt/local/bin",
];

function uniqueNonEmpty(items: string[]): string[] {
  return Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));
}

function trimTrailingSeparator(value: string): string {
  return value.replace(/[\\/]+$/, "");
}

function normalizeForComparison(value: string, platform: NodeJS.Platform): string {
  const normalized = trimTrailingSeparator(path.resolve(value));
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isPathWithinRoot(candidatePath: string, rootPath: string, platform: NodeJS.Platform): boolean {
  const normalizedCandidate = normalizeForComparison(candidatePath, platform);
  const normalizedRoot = normalizeForComparison(rootPath, platform);
  if (normalizedCandidate === normalizedRoot) return true;
  return normalizedCandidate.startsWith(`${normalizedRoot}${path.sep}`);
}

async function canonicalizePath(inputPath: string): Promise<string> {
  try {
    return await fs.realpath(inputPath);
  } catch {
    return path.resolve(inputPath);
  }
}

function parsePathLikeEnv(pathEnv: string | undefined): string[] {
  if (!pathEnv) return [];
  return pathEnv
    .split(path.delimiter)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

function parseWindowsPathext(pathextEnv: string | undefined): string[] {
  const raw = pathextEnv ?? process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD";
  const parts = raw
    .split(";")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
    .map((segment) => segment.startsWith(".") ? segment : `.${segment}`)
    .map((segment) => segment.toLowerCase());
  return uniqueNonEmpty(parts);
}

async function findFirstExistingExecutable(candidateBasePath: string, platform: NodeJS.Platform, pathextEnv?: string): Promise<string | undefined> {
  const candidatePaths =
    platform === "win32" && !path.extname(candidateBasePath)
      ? [candidateBasePath, ...parseWindowsPathext(pathextEnv).map((ext) => `${candidateBasePath}${ext}`)]
      : [candidateBasePath];

  for (const candidatePath of candidatePaths) {
    try {
      const stat = await fs.stat(candidatePath);
      if (stat.isFile()) return candidatePath;
    } catch {
      // Ignore missing/unreadable candidates.
    }
  }
  return undefined;
}

async function resolveExecutablePath(executable: string, opts: TrustedExecutableOptions): Promise<string | undefined> {
  const platform = opts.platform ?? process.platform;
  const cwd = opts.cwd ?? process.cwd();
  const hasPathSeparator = executable.includes("/") || executable.includes("\\");

  if (hasPathSeparator || path.isAbsolute(executable)) {
    const absoluteExecutable = path.isAbsolute(executable) ? executable : path.resolve(cwd, executable);
    return findFirstExistingExecutable(absoluteExecutable, platform, opts.pathextEnv);
  }

  const pathEnv = opts.pathEnv ?? process.env.PATH;
  for (const pathDir of parsePathLikeEnv(pathEnv)) {
    const candidate = path.join(pathDir, executable);
    const resolved = await findFirstExistingExecutable(candidate, platform, opts.pathextEnv);
    if (resolved) return resolved;
  }

  return undefined;
}

function normalizeExecutableName(executable: string, platform: NodeJS.Platform): string {
  const baseName = path.basename(executable).toLowerCase();
  if (platform === "win32") {
    return baseName.replace(/\.(exe|cmd|bat|com)$/i, "");
  }
  return baseName;
}

export function getDefaultTrustedExecutableRoots(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (platform !== "win32") {
    return [...DEFAULT_POSIX_TRUSTED_ROOTS];
  }

  const systemRoot = env.SystemRoot?.trim() || "C:\\Windows";
  const programFiles = env.ProgramFiles?.trim() || "C:\\Program Files";
  const programFilesX86 = env["ProgramFiles(x86)"]?.trim() || "C:\\Program Files (x86)";
  return uniqueNonEmpty([
    path.join(systemRoot, "System32"),
    path.join(systemRoot, "SysWOW64"),
    systemRoot,
    path.join(programFiles, "Git", "cmd"),
    path.join(programFiles, "Git", "bin"),
    path.join(programFiles, "nodejs"),
    path.join(programFilesX86, "Git", "cmd"),
    path.join(programFilesX86, "Git", "bin"),
    path.join(programFilesX86, "nodejs"),
  ]);
}

async function isTrustedSafeBin(executable: string, opts: TrustedExecutableOptions): Promise<boolean> {
  const platform = opts.platform ?? process.platform;
  const trustedRoots = opts.trustedExecutableRoots ?? getDefaultTrustedExecutableRoots(platform);
  if (!trustedRoots.length) return false;

  const resolvedPath = await resolveExecutablePath(executable, opts);
  if (!resolvedPath) return false;

  const canonicalCandidate = await canonicalizePath(resolvedPath);
  const canonicalRoots = await Promise.all(
    trustedRoots.map(async (root) => canonicalizePath(root)),
  );
  return canonicalRoots.some((root) => isPathWithinRoot(canonicalCandidate, root, platform));
}

/**
 * Extract the first token (executable name) from a shell command string.
 * Strips leading env assignments like `FOO=bar cmd`.
 */
export function extractExecutable(command: string): string {
  const trimmed = command.trim();
  // Skip env-style variable assignments at the start
  const tokens = trimmed.split(/\s+/);
  for (const token of tokens) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) continue;
    return token;
  }
  return tokens[0] ?? trimmed;
}

/**
 * Detect dangerous command substitution patterns in a shell command string.
 * Matches $(...), `...`, and $((...)) which could bypass exec allowlist checks.
 */
export function containsCommandSubstitution(command: string): boolean {
  // $(...) or $((...))
  if (/\$\(/.test(command)) return true;
  // Backtick substitution
  if (/`[^`]*`/.test(command)) return true;
  return false;
}

const WRAPPER_EXECUTABLES = new Set([
  "bash",
  "sh",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "pwsh",
  "powershell",
  "cmd",
  "cmd.exe",
]);

const SHELL_CONTROL_OPERATOR_RE = /&&|\|\||;|\|>|<\(|>\(|\|/;
const WRAPPER_COMMAND_FLAG_RE = /(?:^|\s)(?:-c|-lc|-ic|-ilc|\/c|\/C)\s+([\s\S]+)$/;

export function containsShellControlOperators(command: string): boolean {
  return SHELL_CONTROL_OPERATOR_RE.test(command);
}

function extractWrapperCommand(command: string): string | undefined {
  const trimmed = command.trim();
  if (!trimmed) return undefined;

  const executable = extractExecutable(trimmed);
  const executableName = normalizeExecutableName(executable, process.platform);
  if (!WRAPPER_EXECUTABLES.has(executableName)) {
    return undefined;
  }

  const wrapperMatch = trimmed.match(WRAPPER_COMMAND_FLAG_RE);
  if (!wrapperMatch?.[1]) {
    return undefined;
  }

  let inner = wrapperMatch[1].trim();
  if (
    (inner.startsWith("\"") && inner.endsWith("\""))
    || (inner.startsWith("'") && inner.endsWith("'"))
    || (inner.startsWith("`") && inner.endsWith("`"))
  ) {
    inner = inner.slice(1, -1).trim();
  }
  return inner || undefined;
}

export function extractExecutableCandidates(command: string): string[] {
  const primary = extractExecutable(command);
  const innerCommand = extractWrapperCommand(command);
  if (!innerCommand) {
    return [primary].filter(Boolean);
  }
  const innerExecutable = extractExecutable(innerCommand);
  if (!innerExecutable) {
    return [primary].filter(Boolean);
  }
  if (innerExecutable === primary) {
    return [primary];
  }
  return [primary, innerExecutable];
}

export function extractEffectiveExecutable(command: string): string {
  const candidates = extractExecutableCandidates(command);
  return candidates[candidates.length - 1] ?? extractExecutable(command);
}

function wildcardMatch(pattern: string, value: string): boolean {
  if (!pattern.includes("*")) {
    return pattern === value;
  }
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(value);
}

function matchesAllowlistPattern(
  pattern: string,
  executable: string,
  platform: NodeJS.Platform,
): boolean {
  const normalizedPattern = pattern.trim();
  if (!normalizedPattern) return false;

  const patternLooksLikePath = normalizedPattern.includes("/") || normalizedPattern.includes("\\");
  if (patternLooksLikePath) {
    const candidate = platform === "win32" ? executable.toLowerCase() : executable;
    const comparePattern = platform === "win32" ? normalizedPattern.toLowerCase() : normalizedPattern;
    return wildcardMatch(comparePattern, candidate);
  }

  const candidate = normalizeExecutableName(executable, platform);
  const comparePattern = normalizeExecutableName(normalizedPattern, platform);
  return wildcardMatch(comparePattern, candidate);
}

export class ExecAllowlistStore {
  private filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  async load(): Promise<AllowlistFile> {
    const raw = await fs.readFile(this.filePath, "utf8").catch((err: unknown) => {
      if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "ENOENT") {
        return "";
      }
      throw err;
    });
    if (!raw.trim()) return { version: 1, entries: [] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { version: 1, entries: [] };
    }
    if (!parsed || typeof parsed !== "object" || !("version" in parsed)) {
      return { version: 1, entries: [] };
    }
    return parsed as AllowlistFile;
  }

  private async save(file: AllowlistFile): Promise<void> {
    const dir = this.filePath.replace(/[/\\][^/\\]*$/, "");
    await fs.mkdir(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    const json = JSON.stringify(file, null, 2) + "\n";
    await fs.writeFile(tmpPath, json, { encoding: "utf8", mode: 0o600 });
    await fs.rename(tmpPath, this.filePath);
  }

  async addEntry(params: {
    pattern: string;
    agentId?: string;
    toolName: string;
  }): Promise<AllowlistEntry> {
    const file = await this.load();
    const entry: AllowlistEntry = {
      id: crypto.randomUUID(),
      pattern: params.pattern,
      agentId: params.agentId,
      toolName: params.toolName,
      createdAt: Date.now(),
    };
    file.entries.push(entry);
    await this.save(file);
    return entry;
  }

  async removeEntry(entryId: string): Promise<boolean> {
    const file = await this.load();
    const idx = file.entries.findIndex((e) => e.id === entryId);
    if (idx === -1) return false;
    file.entries.splice(idx, 1);
    await this.save(file);
    return true;
  }

  async listEntries(filter?: { agentId?: string; toolName?: string }): Promise<AllowlistEntry[]> {
    const file = await this.load();
    if (!filter) return file.entries;
    return file.entries.filter((e) => {
      if (filter.agentId !== undefined && e.agentId !== filter.agentId && e.agentId !== undefined) return false;
      if (filter.toolName && e.toolName !== filter.toolName) return false;
      return true;
    });
  }

  /**
   * Check whether a command is allowed by the allowlist.
   * Checks safe bins first, then per-agent entries, then global entries.
   */
  async isAllowed(params: {
    command: string;
    agentId?: string;
    toolName: string;
    trustedExecutableRoots?: string[];
    pathEnv?: string;
    cwd?: string;
  }): Promise<{ allowed: boolean; entryId?: string }> {
    // Guard against command substitution patterns that bypass executable extraction
    if (containsCommandSubstitution(params.command)) {
      return { allowed: false };
    }

    const candidates = extractExecutableCandidates(params.command);
    const wrapperCarried = candidates.length > 1;
    const executable = extractEffectiveExecutable(params.command);

    // For wrapper-carried commands, reject shell control operators to prevent argv smuggling.
    if (wrapperCarried && containsShellControlOperators(params.command)) {
      return { allowed: false };
    }

    const platform = process.platform;
    const executableName = normalizeExecutableName(executable, platform);

    // Safe bins auto-pass only when the resolved binary path is trusted.
    // Wrapper-carried commands never qualify for auto-pass.
    if (!wrapperCarried && SAFE_BINS.has(executableName)) {
      const trustedSafeBin = await isTrustedSafeBin(executable, {
        trustedExecutableRoots: params.trustedExecutableRoots,
        pathEnv: params.pathEnv,
        cwd: params.cwd,
        platform,
      });
      if (trustedSafeBin) {
        return { allowed: true };
      }
    }

    const file = await this.load();
    const matching = file.entries.filter((e) => {
      if (e.toolName !== params.toolName) return false;
      if (!matchesAllowlistPattern(e.pattern, executable, platform)) return false;
      // Per-agent entry matches this agent, or global (no agentId) matches all.
      if (e.agentId !== undefined && e.agentId !== params.agentId) return false;
      return true;
    });

    // Prefer per-agent match over global.
    const agentMatch = matching.find((e) => e.agentId === params.agentId);
    const globalMatch = matching.find((e) => e.agentId === undefined);
    const match = agentMatch ?? globalMatch;

    if (match) {
      return { allowed: true, entryId: match.id };
    }
    return { allowed: false };
  }

  async recordUse(entryId: string, command: string): Promise<void> {
    const file = await this.load();
    const entry = file.entries.find((e) => e.id === entryId);
    if (!entry) return;
    entry.lastUsedAt = Date.now();
    entry.lastUsedCommand = command;
    await this.save(file);
  }

  async clear(): Promise<void> {
    await this.save({ version: 1, entries: [] });
  }
}
