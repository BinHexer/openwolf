import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type UpdateChannel = "stable" | "beta" | "dev";

export const UPDATE_CHANNEL_DIST_TAG: Record<UpdateChannel, string> = {
  stable: "latest",
  beta: "beta",
  dev: "dev",
};

const DEFAULT_PACKAGE_NAME = "openwolf";
const DEFAULT_VERSION = "0.0.0";
const UPDATE_CACHE_TTL_MS = 3600_000; // 1 hour

type ParsedPackageJson = {
  name?: unknown;
  version?: unknown;
};

export type PackageMetadata = {
  packageName: string;
  version: string;
  packageJsonPath?: string;
};

export type UpdateTarget = {
  channel: UpdateChannel;
  distTag: string;
  targetVersion: string;
  explicitVersion: boolean;
};

export type UpdateInfo = {
  packageName: string;
  channel: UpdateChannel;
  distTag: string;
  current: string;
  latest: string;
  available: boolean;
  checkedAt: number;
};

function cachePathFor(packageName: string, channel: UpdateChannel): string {
  const safePackageName = packageName.replace(/[^a-z0-9._-]+/gi, "_");
  return path.join(os.homedir(), ".openwolf", `.update-check.${safePackageName}.${channel}.json`);
}

function resolvePackageJsonCandidates(explicitPath?: string): string[] {
  if (explicitPath?.trim()) {
    return [path.resolve(explicitPath.trim())];
  }
  const viaCwd = path.join(process.cwd(), "package.json");
  const here = path.dirname(fileURLToPath(import.meta.url));
  const viaModule = path.join(here, "..", "..", "package.json");
  return [viaCwd, viaModule];
}

async function readPackageJson(packageJsonPath: string): Promise<ParsedPackageJson | undefined> {
  try {
    const raw = await fs.readFile(packageJsonPath, "utf8");
    return JSON.parse(raw) as ParsedPackageJson;
  } catch {
    return undefined;
  }
}

function normalizeVersion(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  return normalized || undefined;
}

function normalizePackageName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  return normalized || undefined;
}

export function normalizeUpdateChannel(channel?: string): UpdateChannel {
  const value = channel?.trim().toLowerCase();
  if (!value) {
    return "stable";
  }
  if (value === "stable" || value === "beta" || value === "dev") {
    return value;
  }
  throw new Error(`Unknown update channel: ${channel}. Use stable, beta, or dev.`);
}

export function resolveUpdateTarget(params: { version?: string; channel?: string }): UpdateTarget {
  const channel = normalizeUpdateChannel(params.channel);
  const distTag = UPDATE_CHANNEL_DIST_TAG[channel];
  const explicit = params.version?.trim();
  if (explicit) {
    return {
      channel,
      distTag,
      targetVersion: explicit,
      explicitVersion: true,
    };
  }
  return {
    channel,
    distTag,
    targetVersion: distTag,
    explicitVersion: false,
  };
}

export async function resolvePackageMetadata(packageJsonPath?: string): Promise<PackageMetadata> {
  for (const candidate of resolvePackageJsonCandidates(packageJsonPath)) {
    const parsed = await readPackageJson(candidate);
    if (!parsed) continue;
    const packageName = normalizePackageName(parsed.name) ?? DEFAULT_PACKAGE_NAME;
    const version = normalizeVersion(parsed.version) ?? DEFAULT_VERSION;
    return {
      packageName,
      version,
      packageJsonPath: candidate,
    };
  }

  return {
    packageName: DEFAULT_PACKAGE_NAME,
    version: DEFAULT_VERSION,
  };
}

/**
 * Get the current version from package.json.
 */
export async function getCurrentVersion(packageJsonPath?: string): Promise<string> {
  const pkg = await resolvePackageMetadata(packageJsonPath);
  return pkg.version;
}

function parseVersionFromNpmView(stdout: string): string {
  try {
    const parsed = JSON.parse(stdout.trim()) as unknown;
    if (typeof parsed === "string" && parsed.trim()) {
      return parsed.trim();
    }
    if (Array.isArray(parsed) && parsed.length > 0) {
      const first = parsed[0];
      if (typeof first === "string" && first.trim()) {
        return first.trim();
      }
    }
  } catch {
    // npm may return plain output depending on version/config.
  }

  const trimmed = stdout.trim().replace(/^"/, "").replace(/"$/, "");
  if (trimmed) {
    return trimmed;
  }
  throw new Error(`Unexpected npm view output: ${stdout}`);
}

/**
 * Fetch the latest version from npm registry.
 */
export async function getLatestVersion(packageName: string, distTagOrVersion = "latest"): Promise<string> {
  const spec = `${packageName}@${distTagOrVersion}`;
  return new Promise((resolve, reject) => {
    execFile("npm", ["view", spec, "version", "--json"], { timeout: 10_000 }, (err, stdout) => {
      if (err) {
        reject(new Error(`Failed to check latest version for ${spec}: ${err.message}`));
        return;
      }
      try {
        resolve(parseVersionFromNpmView(Buffer.isBuffer(stdout) ? stdout.toString() : `${stdout}`));
      } catch (parseErr) {
        reject(parseErr instanceof Error ? parseErr : new Error(String(parseErr)));
      }
    });
  });
}

type ParsedSemver = {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
};

const SEMVER_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parseSemver(value: string): ParsedSemver | null {
  const match = value.trim().match(SEMVER_RE);
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

function compareIdentifier(a: string, b: string): number {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) {
    const diff = Number(a) - Number(b);
    return diff === 0 ? 0 : diff > 0 ? 1 : -1;
  }
  if (aNum && !bNum) return -1;
  if (!aNum && bNum) return 1;
  return a.localeCompare(b);
}

function compareSemver(a: string, b: string): number | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return null;
  }

  const direct = [
    pa.major - pb.major,
    pa.minor - pb.minor,
    pa.patch - pb.patch,
  ];
  for (const diff of direct) {
    if (diff !== 0) {
      return diff > 0 ? 1 : -1;
    }
  }

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) {
    return 0;
  }
  if (pa.prerelease.length === 0) {
    return 1;
  }
  if (pb.prerelease.length === 0) {
    return -1;
  }

  const max = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < max; i++) {
    const aId = pa.prerelease[i];
    const bId = pb.prerelease[i];
    if (aId === undefined) return -1;
    if (bId === undefined) return 1;
    const diff = compareIdentifier(aId, bId);
    if (diff !== 0) {
      return diff;
    }
  }

  return 0;
}

/**
 * Compare two version strings. Returns true if current is older than candidate.
 */
export function isOlderVersion(current: string, candidate: string): boolean {
  const semverResult = compareSemver(current, candidate);
  if (semverResult !== null) {
    return semverResult < 0;
  }
  return current.trim() !== candidate.trim();
}

/**
 * Check for updates with caching.
 */
export async function checkForUpdate(params: {
  packageName: string;
  packageJsonPath?: string;
  forceCheck?: boolean;
  channel?: UpdateChannel;
}): Promise<UpdateInfo | null> {
  const channel = params.channel ?? "stable";
  const distTag = UPDATE_CHANNEL_DIST_TAG[channel];
  const cachePath = cachePathFor(params.packageName, channel);

  // Check cache first (unless forced)
  if (!params.forceCheck) {
    try {
      const raw = await fs.readFile(cachePath, "utf8");
      const cached = JSON.parse(raw) as UpdateInfo;
      if (
        cached.packageName === params.packageName
        && cached.channel === channel
        && Date.now() - cached.checkedAt < UPDATE_CACHE_TTL_MS
      ) {
        return cached;
      }
    } catch {
      // no cache or invalid cache, proceed with check
    }
  }

  try {
    const [current, latest] = await Promise.all([
      getCurrentVersion(params.packageJsonPath),
      getLatestVersion(params.packageName, distTag),
    ]);

    const info: UpdateInfo = {
      packageName: params.packageName,
      channel,
      distTag,
      current,
      latest,
      available: isOlderVersion(current, latest),
      checkedAt: Date.now(),
    };

    const cacheDir = path.dirname(cachePath);
    await fs.mkdir(cacheDir, { recursive: true });
    const tmpPath = `${cachePath}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmpPath, JSON.stringify(info, null, 2), "utf8");
    await fs.rename(tmpPath, cachePath);

    return info;
  } catch {
    return null;
  }
}

export type InstallUpdateResult = {
  packageName: string;
  targetVersion: string;
  packageRef: string;
  command: string;
  dryRun: boolean;
  executed: boolean;
  stdout: string;
  stderr: string;
  npmPrefix?: string;
  registry?: string;
};

export type InstallUpdateParams = {
  packageName: string;
  targetVersion?: string;
  dryRun?: boolean;
  timeoutMs?: number;
  npmPrefix?: string;
  registry?: string;
};

function shellEscape(arg: string): string {
  if (!/[\s"'`$\\]/.test(arg)) {
    return arg;
  }
  return `'${arg.replace(/'/g, `'"'"'`)}'`;
}

export function buildInstallArgs(params: InstallUpdateParams): {
  args: string[];
  command: string;
  targetVersion: string;
  packageRef: string;
} {
  const targetVersion = params.targetVersion?.trim() || "latest";
  const packageRef = `${params.packageName}@${targetVersion}`;
  const args = ["install", "-g"];
  const npmPrefix = params.npmPrefix?.trim();
  const registry = params.registry?.trim();
  if (npmPrefix) {
    args.push("--prefix", npmPrefix);
  }
  if (registry) {
    args.push("--registry", registry);
  }
  args.push(packageRef);

  return {
    args,
    command: `npm ${args.map(shellEscape).join(" ")}`,
    targetVersion,
    packageRef,
  };
}

/**
 * Install/update the package from npm.
 */
export async function installLatestVersion(params: InstallUpdateParams): Promise<InstallUpdateResult> {
  const timeoutMs = params.timeoutMs ?? 120_000;
  const install = buildInstallArgs(params);

  if (params.dryRun) {
    return {
      packageName: params.packageName,
      targetVersion: install.targetVersion,
      packageRef: install.packageRef,
      command: install.command,
      dryRun: true,
      executed: false,
      stdout: "",
      stderr: "",
      npmPrefix: params.npmPrefix?.trim() || undefined,
      registry: params.registry?.trim() || undefined,
    };
  }

  return new Promise((resolve, reject) => {
    execFile("npm", install.args, { timeout: timeoutMs }, (err, stdout: string | Buffer, stderr: string | Buffer) => {
      const out = Buffer.isBuffer(stdout) ? stdout.toString() : `${stdout}`;
      const errOut = Buffer.isBuffer(stderr) ? stderr.toString() : `${stderr}`;

      if (err) {
        const installErr = new Error(`Update failed: ${install.command} -> ${err.message}`) as Error & { stdout: string; stderr: string };
        installErr.stdout = out;
        installErr.stderr = errOut;
        reject(installErr);
        return;
      }

      resolve({
        packageName: params.packageName,
        targetVersion: install.targetVersion,
        packageRef: install.packageRef,
        command: install.command,
        dryRun: false,
        executed: true,
        stdout: out,
        stderr: errOut,
        npmPrefix: params.npmPrefix?.trim() || undefined,
        registry: params.registry?.trim() || undefined,
      });
    });
  });
}

/**
 * Create a backup of the current installation.
 */
export async function createBackup(params: {
  installDir: string;
  version: string;
}): Promise<string> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const backupDir = path.join(os.homedir(), ".openwolf", "backups", `v${params.version}-${timestamp}`);
  await fs.mkdir(backupDir, { recursive: true });

  // Backup key files only (not node_modules, not user data)
  const filesToBackup = ["package.json", "tsconfig.json"];
  const dirsToBackup = ["dist", "src"];

  for (const file of filesToBackup) {
    const src = path.join(params.installDir, file);
    try {
      await fs.copyFile(src, path.join(backupDir, file));
    } catch {
      // file may not exist, skip
    }
  }

  for (const dir of dirsToBackup) {
    const src = path.join(params.installDir, dir);
    try {
      await fs.cp(src, path.join(backupDir, dir), { recursive: true });
    } catch {
      // dir may not exist, skip
    }
  }

  return backupDir;
}
