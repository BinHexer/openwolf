import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import type { OpenWolfConfig } from "./config.js";

const execFileAsync = promisify(execFile);

export type HostRamMetrics = {
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  usedPct: number;
};

export type HostCpuMetrics = {
  cores: number;
  arch: string;
  model?: string;
  loadAvg: { one: number; five: number; fifteen: number };
  processCpuPct?: number;
};

export type HostStorageMetrics = {
  filesystem?: string;
  mount: string;
  path: string;
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  usedPct: number;
};

export type HostProcessMetrics = {
  pid: number;
  nodeVersion: string;
  uptimeSeconds: number;
  rssBytes: number;
  heapUsedBytes: number;
  heapTotalBytes: number;
  externalBytes: number;
  arrayBuffersBytes: number;
};

export type HostMetrics = {
  hostname?: string;
  ip?: string;
  platform: string;
  release: string;
  arch: string;
  uptimeSeconds: number;
  ram: HostRamMetrics;
  cpu: HostCpuMetrics;
  storage?: HostStorageMetrics;
  process: HostProcessMetrics;
};

type ResolvedRuntimeInsights = {
  enabled: boolean;
  expose: {
    ip: "masked_public" | "private_only" | "none";
    hostname: boolean;
    disk: "summary" | "none";
  };
};

const DEFAULT_RUNTIME_INSIGHTS: ResolvedRuntimeInsights = {
  enabled: true,
  expose: {
    ip: "masked_public",
    hostname: true,
    disk: "summary",
  },
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function round(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function isPrivateIpv4(ip: string): boolean {
  if (ip.startsWith("10.")) return true;
  if (ip.startsWith("192.168.")) return true;
  if (ip.startsWith("127.")) return true;
  if (ip.startsWith("169.254.")) return true;
  const match = ip.match(/^172\.(\d+)\./);
  if (match) {
    const octet = Number(match[1]);
    if (octet >= 16 && octet <= 31) return true;
  }
  return false;
}

function maskIpv4(ip: string): string {
  const parts = ip.split(".");
  if (parts.length !== 4) return ip;
  return `${parts[0]}.${parts[1]}.${parts[2]}.*`;
}

function maskIpv6(ip: string): string {
  const segments = ip.split(":");
  if (segments.length < 2) return ip;
  return `${segments.slice(0, 3).join(":")}:****`;
}

function resolvePrimaryIpv4(): string | undefined {
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const item of entries ?? []) {
      if (!item || item.internal || item.family !== "IPv4") continue;
      if (!item.address?.trim()) continue;
      return item.address.trim();
    }
  }
  return undefined;
}

function exposeIp(ip: string | undefined, mode: "masked_public" | "private_only" | "none"): string | undefined {
  if (!ip || mode === "none") return undefined;
  if (mode === "private_only") {
    return isPrivateIpv4(ip) ? ip : undefined;
  }
  if (ip.includes(":")) {
    return maskIpv6(ip);
  }
  if (isPrivateIpv4(ip)) {
    return ip;
  }
  return maskIpv4(ip);
}

function resolveRuntimeInsights(cfg: OpenWolfConfig | undefined): ResolvedRuntimeInsights {
  const configured = cfg?.runtimeInsights ?? {};
  const expose = configured.expose ?? {};
  return {
    enabled: configured.enabled ?? DEFAULT_RUNTIME_INSIGHTS.enabled,
    expose: {
      ip: expose.ip ?? DEFAULT_RUNTIME_INSIGHTS.expose.ip,
      hostname: expose.hostname ?? DEFAULT_RUNTIME_INSIGHTS.expose.hostname,
      disk: expose.disk ?? DEFAULT_RUNTIME_INSIGHTS.expose.disk,
    },
  };
}

async function sampleProcessCpuPct(durationMs = 120): Promise<number | undefined> {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return undefined;
  const startUsage = process.cpuUsage();
  const startTime = process.hrtime.bigint();
  await sleep(durationMs);
  const endUsage = process.cpuUsage(startUsage);
  const endTime = process.hrtime.bigint();
  const elapsedUs = Number(endTime - startTime) / 1000;
  if (!Number.isFinite(elapsedUs) || elapsedUs <= 0) return undefined;
  const cpuUs = endUsage.user + endUsage.system;
  const cores = Math.max(1, os.cpus().length);
  const pct = (cpuUs / (elapsedUs * cores)) * 100;
  if (!Number.isFinite(pct) || pct < 0) return undefined;
  return round(pct, 2);
}

function parseDfStdout(stdout: string, requestedPath: string): HostStorageMetrics | undefined {
  const lines = stdout.trim().split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length < 2) return undefined;
  const row = lines[lines.length - 1]?.trim();
  if (!row) return undefined;
  const parts = row.split(/\s+/);
  if (parts.length < 6) return undefined;
  const [filesystem, blocks, used, available, capacity, mount] = parts;
  const totalBytes = Number(blocks) * 1024;
  const usedBytes = Number(used) * 1024;
  const availableBytes = Number(available) * 1024;
  let usedPct = Number(capacity.replace("%", ""));
  if (!Number.isFinite(usedPct)) {
    usedPct = totalBytes > 0 ? (usedBytes / totalBytes) * 100 : 0;
  }
  if (![totalBytes, usedBytes, availableBytes, usedPct].every(Number.isFinite)) {
    return undefined;
  }
  return {
    filesystem,
    mount,
    path: requestedPath,
    totalBytes,
    usedBytes,
    availableBytes,
    usedPct: round(usedPct, 1),
  };
}

async function probeStorage(workspaceRoot: string): Promise<HostStorageMetrics | undefined> {
  const candidates = [path.resolve(workspaceRoot), path.parse(path.resolve(workspaceRoot)).root || "/"];
  for (const candidate of candidates) {
    try {
      const { stdout } = await execFileAsync("df", ["-kP", candidate], { timeout: 3_000 });
      const parsed = parseDfStdout(stdout, candidate);
      if (parsed) return parsed;
    } catch {
      // Try next candidate.
    }
  }
  return undefined;
}

export async function collectHostMetrics(params: {
  workspaceRoot: string;
  cfg?: OpenWolfConfig;
  includeStorage?: boolean;
  includeProcessCpu?: boolean;
  cpuSampleMs?: number;
}): Promise<HostMetrics> {
  const insights = resolveRuntimeInsights(params.cfg);
  const includeProcessCpu = params.includeProcessCpu ?? true;
  const includeStorage = params.includeStorage ?? true;
  const uptimeSeconds = Math.floor(os.uptime());
  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const usedPct = totalBytes > 0 ? round((usedBytes / totalBytes) * 100, 1) : 0;
  const processMem = process.memoryUsage();
  const cpus = os.cpus();
  const processCpuPct = includeProcessCpu ? await sampleProcessCpuPct(params.cpuSampleMs ?? 120) : undefined;
  const ip = insights.enabled ? exposeIp(resolvePrimaryIpv4(), insights.expose.ip) : undefined;
  const storage =
    insights.enabled && insights.expose.disk !== "none" && includeStorage
      ? await probeStorage(params.workspaceRoot)
      : undefined;

  return {
    hostname: insights.enabled && insights.expose.hostname ? os.hostname() : undefined,
    ip,
    platform: process.platform,
    release: os.release(),
    arch: process.arch,
    uptimeSeconds,
    ram: {
      totalBytes,
      usedBytes,
      freeBytes,
      usedPct,
    },
    cpu: {
      cores: cpus.length,
      arch: process.arch,
      model: cpus[0]?.model?.trim() || undefined,
      loadAvg: {
        one: round(os.loadavg()[0] ?? 0, 2),
        five: round(os.loadavg()[1] ?? 0, 2),
        fifteen: round(os.loadavg()[2] ?? 0, 2),
      },
      processCpuPct,
    },
    storage,
    process: {
      pid: process.pid,
      nodeVersion: process.version,
      uptimeSeconds: Math.floor(process.uptime()),
      rssBytes: processMem.rss,
      heapUsedBytes: processMem.heapUsed,
      heapTotalBytes: processMem.heapTotal,
      externalBytes: processMem.external,
      arrayBuffersBytes: processMem.arrayBuffers,
    },
  };
}
