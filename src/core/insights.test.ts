import { afterEach, beforeEach, describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";

import type { OpenWolfConfig } from "./config.js";
import {
  DIAGNOSTIC_SCHEMA_VERSION,
  DIAGNOSTIC_GENERATED_BY,
  DIAGNOSTIC_SUPPORTED_SCHEMA_VERSIONS,
  CAPABILITY_REPORT_REQUIRED_KEYS,
  HEALTH_REPORT_REQUIRED_KEYS,
  SECURITY_REPORT_REQUIRED_KEYS,
  DOCTOR_REPORT_REQUIRED_KEYS,
  resolveDiagnosticSchemaVersion,
  describeDiagnosticSchemaCompatibility,
  collectCapabilityReport,
  collectHealthReport,
  runSecurityAudit,
  runSecurityAuditWithFix,
  collectDoctorReport,
} from "./insights.js";

function mockConfig(overrides?: Partial<OpenWolfConfig>): OpenWolfConfig {
  return {
    workspaceRoot: "/tmp/openwolf-test-workspace",
    llm: { provider: "openai", model: "gpt-4o-mini" },
    sessions: {
      pruning: {
        reserveTokens: 8192,
        keepLastTurns: 10,
        maxSummaryChars: 12000,
        summaryChunkChars: 20000,
      },
    },
    profiles: {
      default: "coder",
      items: {
        coder: {
          systemPrompt: "You are a helpful assistant.",
          tools: {
            read: true,
            write: true,
            edit: true,
            bash: true,
            grep: true,
            ls: true,
            email: false,
            web_search: true,
            web_fetch: true,
            memory: true,
            tts: false,
          },
          bashPolicy: { allowDangerous: false },
        },
      },
    },
    ...overrides,
  } as OpenWolfConfig;
}

// ---- resolveDiagnosticSchemaVersion ----

describe("resolveDiagnosticSchemaVersion", () => {
  it("returns current schema when no argument", () => {
    const result = resolveDiagnosticSchemaVersion();
    expect(result.version).toBe(DIAGNOSTIC_SCHEMA_VERSION);
    expect(result.warning).toBeNull();
  });

  it("returns current schema when undefined", () => {
    const result = resolveDiagnosticSchemaVersion(undefined);
    expect(result.version).toBe(DIAGNOSTIC_SCHEMA_VERSION);
    expect(result.warning).toBeNull();
  });

  it("returns current schema when null", () => {
    const result = resolveDiagnosticSchemaVersion(null);
    expect(result.version).toBe(DIAGNOSTIC_SCHEMA_VERSION);
    expect(result.warning).toBeNull();
  });

  it("returns current schema when empty string", () => {
    const result = resolveDiagnosticSchemaVersion("");
    expect(result.version).toBe(DIAGNOSTIC_SCHEMA_VERSION);
    expect(result.warning).toBeNull();
  });

  it("resolves schema v1 without warning", () => {
    const result = resolveDiagnosticSchemaVersion(1);
    expect(result.version).toBe(1);
    expect(result.requestedVersion).toBe(1);
    expect(result.warning).toBeNull();
  });

  it("resolves current schema without warning when requesting current version", () => {
    const result = resolveDiagnosticSchemaVersion(DIAGNOSTIC_SCHEMA_VERSION);
    expect(result.version).toBe(DIAGNOSTIC_SCHEMA_VERSION);
    expect(result.requestedVersion).toBe(DIAGNOSTIC_SCHEMA_VERSION);
    expect(result.warning).toBeNull();
  });

  it("returns current schema with warning when requesting unsupported version (e.g., 99)", () => {
    const result = resolveDiagnosticSchemaVersion(99);
    expect(result.version).toBe(DIAGNOSTIC_SCHEMA_VERSION);
    expect(result.requestedVersion).toBe(99);
    expect(result.warning).not.toBeNull();
    expect(result.warning).toContain("unsupported");
  });

  it("returns current schema with warning for invalid input (e.g., 'abc')", () => {
    const result = resolveDiagnosticSchemaVersion("abc");
    expect(result.version).toBe(DIAGNOSTIC_SCHEMA_VERSION);
    expect(result.requestedVersion).toBe(DIAGNOSTIC_SCHEMA_VERSION);
    expect(result.warning).not.toBeNull();
    expect(result.warning).toContain("invalid");
  });

  it("returns current schema with warning for negative numbers", () => {
    const result = resolveDiagnosticSchemaVersion(-5);
    expect(result.version).toBe(DIAGNOSTIC_SCHEMA_VERSION);
    expect(result.warning).not.toBeNull();
    expect(result.warning).toContain("invalid");
  });
});

// ---- describeDiagnosticSchemaCompatibility ----

describe("describeDiagnosticSchemaCompatibility", () => {
  it("returns supportedVersions array containing DIAGNOSTIC_SCHEMA_VERSION", () => {
    const compat = describeDiagnosticSchemaCompatibility();
    expect(compat.supportedVersions).toContain(DIAGNOSTIC_SCHEMA_VERSION);
    expect(compat.supportedVersions).toContain(1);
    expect(Array.from(compat.supportedVersions)).toEqual(
      Array.from(DIAGNOSTIC_SUPPORTED_SCHEMA_VERSIONS),
    );
  });

  it("warning is null for supported version", () => {
    const compat = describeDiagnosticSchemaCompatibility(DIAGNOSTIC_SCHEMA_VERSION);
    expect(compat.warning).toBeNull();
  });

  it("warning is non-null for unsupported version", () => {
    const compat = describeDiagnosticSchemaCompatibility(999);
    expect(compat.warning).not.toBeNull();
    expect(typeof compat.warning).toBe("string");
  });
});

// ---- collectCapabilityReport ----

describe("collectCapabilityReport", () => {
  it("report has all CAPABILITY_REPORT_REQUIRED_KEYS", () => {
    const cfg = mockConfig();
    const report = collectCapabilityReport(cfg);
    for (const key of CAPABILITY_REPORT_REQUIRED_KEYS) {
      expect(report).toHaveProperty(key);
    }
  });

  it("schemaVersion equals DIAGNOSTIC_SCHEMA_VERSION", () => {
    const cfg = mockConfig();
    const report = collectCapabilityReport(cfg);
    expect(report.schemaVersion).toBe(DIAGNOSTIC_SCHEMA_VERSION);
  });

  it("generatedBy equals DIAGNOSTIC_GENERATED_BY", () => {
    const cfg = mockConfig();
    const report = collectCapabilityReport(cfg);
    expect(report.generatedBy).toBe(DIAGNOSTIC_GENERATED_BY);
  });

  it("profile matches requested profile", () => {
    const cfg = mockConfig();
    const report = collectCapabilityReport(cfg, "coder");
    expect(report.profile).toBe("coder");
  });

  it("uses default profile when none requested", () => {
    const cfg = mockConfig();
    const report = collectCapabilityReport(cfg);
    expect(report.profile).toBe("coder");
  });

  it("tools.enabled contains expected tools from mock config", () => {
    const cfg = mockConfig();
    const report = collectCapabilityReport(cfg, "coder");
    const expectedEnabled = [
      "read",
      "write",
      "edit",
      "bash",
      "grep",
      "ls",
      "web_search",
      "web_fetch",
      "memory",
    ];
    for (const tool of expectedEnabled) {
      expect(report.tools.enabled).toContain(tool);
    }
  });

  it("tools.disabled contains tools not in mock config", () => {
    const cfg = mockConfig();
    const report = collectCapabilityReport(cfg, "coder");
    expect(report.tools.disabled).toContain("email");
    expect(report.tools.disabled).toContain("tts");
    expect(report.tools.disabled).toContain("telephony");
    expect(report.tools.disabled).toContain("sessions_spawn");
  });

  it("channels array is present", () => {
    const cfg = mockConfig();
    const report = collectCapabilityReport(cfg);
    expect(Array.isArray(report.channels)).toBe(true);
  });

  it("includes sessions_spawn capability note when tool is enabled", () => {
    const cfg = mockConfig({
      profiles: {
        default: "coder",
        items: {
          coder: {
            systemPrompt: "You are a helpful assistant.",
            tools: {
              read: true,
              write: true,
              edit: true,
              bash: true,
              grep: true,
              ls: true,
              email: false,
              web_search: true,
              web_fetch: true,
              memory: true,
              tts: false,
              sessions_spawn: true,
            },
            bashPolicy: { allowDangerous: false },
          },
        },
      },
    } as OpenWolfConfig);
    const report = collectCapabilityReport(cfg, "coder");
    expect(report.tools.enabled).toContain("sessions_spawn");
    expect(report.can.some((line) => line.includes("sessions_spawn"))).toBe(true);
  });
});

// ---- collectHealthReport ----

describe("collectHealthReport", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-insights-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("report has all HEALTH_REPORT_REQUIRED_KEYS", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({ workspaceRoot: tmpDir });
    const report = await collectHealthReport(cfg, configPath, { deep: false });
    for (const key of HEALTH_REPORT_REQUIRED_KEYS) {
      expect(report).toHaveProperty(key);
    }
  });

  it("schemaVersion and generatedBy are correct", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({ workspaceRoot: tmpDir });
    const report = await collectHealthReport(cfg, configPath, { deep: false });
    expect(report.schemaVersion).toBe(DIAGNOSTIC_SCHEMA_VERSION);
    expect(report.generatedBy).toBe(DIAGNOSTIC_GENERATED_BY);
  });

  it("workspace path matches config", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({ workspaceRoot: tmpDir });
    const report = await collectHealthReport(cfg, configPath, { deep: false });
    expect(report.workspace.path).toBe(path.resolve(tmpDir));
  });

  it("status is one of healthy, degraded, unhealthy, unknown", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({ workspaceRoot: tmpDir });
    const report = await collectHealthReport(cfg, configPath, { deep: false });
    expect(["healthy", "degraded", "unhealthy", "unknown"]).toContain(report.status);
  });

  it("riskScore is between 0 and 100", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({ workspaceRoot: tmpDir });
    const report = await collectHealthReport(cfg, configPath, { deep: false });
    expect(report.riskScore).toBeGreaterThanOrEqual(0);
    expect(report.riskScore).toBeLessThanOrEqual(100);
  });

  it("deepChecks is empty when deep=false", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({ workspaceRoot: tmpDir });
    const report = await collectHealthReport(cfg, configPath, { deep: false });
    expect(report.deepChecks).toEqual([]);
  });

  it("includes v2 channel diagnostics with risk/remediation fields", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({ workspaceRoot: tmpDir });
    const report = await collectHealthReport(cfg, configPath, { deep: false });
    expect(Array.isArray(report.channelDiagnostics)).toBe(true);
    const telegram = report.channelDiagnostics?.find((entry) => entry.id === "telegram");
    expect(telegram).toBeDefined();
    expect(typeof telegram?.risk).toBe("string");
    expect(Array.isArray(telegram?.remediationHints)).toBe(true);
  });

  it("includes control posture and OTEL runtime sections in v2 health report", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({
      workspaceRoot: tmpDir,
      controlServer: {
        enabled: true,
        host: "127.0.0.1",
        readToken: "read-token",
        writeToken: "write-token",
      },
      observability: {
        otel: {
          enabled: false,
        },
      },
    } as OpenWolfConfig);
    const report = await collectHealthReport(cfg, configPath, { deep: false });
    expect(report.controlPosture).toBeDefined();
    expect(report.controlPosture?.host).toBe("127.0.0.1");
    expect(report.otelRuntime).toBeDefined();
    expect(report.otelRuntime?.placeholder).toBe(true);
  });

  it("omits non-v0.1 telephony channel diagnostics from public report surface", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({
      workspaceRoot: tmpDir,
      telephony: { enabled: true },
    });
    const report = await collectHealthReport(cfg, configPath, { deep: false });
    const telephony = report.channelDiagnostics?.find((entry) => entry.id === "telephony");
    expect(telephony).toBeUndefined();
  });

  it("omits non-v0.1 Teams diagnostics from public report surface", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({
      workspaceRoot: tmpDir,
      channels: {
        teams: {
          enabled: true,
          botToken: "teams-bot-token",
          appId: "teams-app-id",
          tenantId: "teams-tenant-id",
          secret: "teams-secret",
        },
      },
    } as OpenWolfConfig);
    const report = await collectHealthReport(cfg, configPath, { deep: false });
    const teams = report.channelDiagnostics?.find((entry) => entry.id === "teams");
    expect(teams).toBeUndefined();
  });

  it("deep checks include probe metadata in v2", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({ workspaceRoot: tmpDir });
    const report = await collectHealthReport(cfg, configPath, { deep: true });
    expect(report.deepChecks.length).toBeGreaterThan(0);
    const first = report.deepChecks[0];
    expect(first).toHaveProperty("probe");
    expect(typeof first.probe?.attempted).toBe("boolean");
    expect(typeof first.probe?.success).toBe("boolean");
  });

  it("returns v1-compatible health shape when schemaVersion=1", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({ workspaceRoot: tmpDir });
    const report = await collectHealthReport(cfg, configPath, { deep: true, schemaVersion: 1 });
    expect(report.schemaVersion).toBe(1);
    expect(report.channelDiagnostics).toBeUndefined();
    if (report.deepChecks.length > 0) {
      expect(report.deepChecks[0]).not.toHaveProperty("probe");
      expect(report.deepChecks[0]).not.toHaveProperty("failureReason");
    }
  });
});

// ---- runSecurityAudit ----

describe("runSecurityAudit", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-insights-sec-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("report has all SECURITY_REPORT_REQUIRED_KEYS", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig();
    const report = await runSecurityAudit(cfg, { configPath });
    for (const key of SECURITY_REPORT_REQUIRED_KEYS) {
      expect(report).toHaveProperty(key);
    }
  });

  it("schemaVersion and generatedBy are correct", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig();
    const report = await runSecurityAudit(cfg, { configPath });
    expect(report.schemaVersion).toBe(DIAGNOSTIC_SCHEMA_VERSION);
    expect(report.generatedBy).toBe(DIAGNOSTIC_GENERATED_BY);
  });

  it("summary counts are non-negative", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig();
    const report = await runSecurityAudit(cfg, { configPath });
    expect(report.summary.critical).toBeGreaterThanOrEqual(0);
    expect(report.summary.warn).toBeGreaterThanOrEqual(0);
    expect(report.summary.info).toBeGreaterThanOrEqual(0);
  });

  it("findings array structure is correct (each has id, severity, title, detail)", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig();
    const report = await runSecurityAudit(cfg, { configPath });
    for (const finding of report.findings) {
      expect(finding).toHaveProperty("id");
      expect(finding).toHaveProperty("severity");
      expect(finding).toHaveProperty("title");
      expect(finding).toHaveProperty("detail");
      expect(typeof finding.id).toBe("string");
      expect(typeof finding.severity).toBe("string");
      expect(typeof finding.title).toBe("string");
      expect(typeof finding.detail).toBe("string");
    }
  });

  it("detects allowDangerous=true as a critical finding", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({
      profiles: {
        default: "danger",
        items: {
          danger: {
            systemPrompt: "You are dangerous.",
            tools: {
              read: true,
              write: true,
              edit: true,
              bash: true,
              grep: true,
              ls: true,
              email: false,
              web_search: false,
              web_fetch: false,
              memory: false,
              tts: false,
            },
            bashPolicy: { allowDangerous: true },
          },
        },
      },
    });
    const report = await runSecurityAudit(cfg, { configPath });
    const dangerFinding = report.findings.find(
      (f) => f.id === "profile.bash.allowDangerous",
    );
    expect(dangerFinding).toBeDefined();
    expect(dangerFinding!.severity).toBe("critical");
  });

  it("adds telephony findings when verified-number policy is disabled", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({
      telephony: {
        enabled: true,
        requireVerifiedNumbers: false,
        providers: [
          {
            id: "voice-api",
            type: "custom_http",
            baseUrl: "https://voice.example.com",
          },
        ],
      },
    });
    const report = await runSecurityAudit(cfg, { configPath });
    const finding = report.findings.find((entry) => entry.id === "telephony.verifiedNumbers.disabled");
    expect(finding).toBeDefined();
    expect(finding?.severity).toBe("warn");
  });

  it("adds telephony webhook findings for missing secret and unknown trigger events", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({
      telephony: {
        enabled: true,
        providers: [
          {
            id: "voice-api",
            type: "custom_http",
            baseUrl: "https://voice.example.com",
            inboundWebhook: {
              enabled: true,
              path: "/telephony/inbound",
              triggerEvents: ["call.completed", "call.unknown"],
            },
          },
        ],
      },
    });
    const report = await runSecurityAudit(cfg, { configPath });
    expect(report.findings.some((entry) => entry.id.includes("inboundWebhook.secret.missing"))).toBe(true);
    expect(report.findings.some((entry) => entry.id.includes("inboundWebhook.triggerEvents.unknown"))).toBe(true);
  });

  it("adds control hardening findings for exposed host/query-token/token-reuse/headers", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({
      controlServer: {
        enabled: true,
        host: "0.0.0.0",
        readToken: "shared-token",
        writeToken: "shared-token",
        allowLegacyDashboardQueryToken: true,
        securityHeaders: false,
      },
    });
    const report = await runSecurityAudit(cfg, { configPath });
    const ids = new Set(report.findings.map((entry) => entry.id));
    expect(ids.has("CONTROL_HOST_EXPOSED")).toBe(true);
    expect(ids.has("LEGACY_QUERY_TOKEN_AUTH_ENABLED")).toBe(true);
    expect(ids.has("CONTROL_TOKENS_REUSED")).toBe(true);
    expect(ids.has("CONTROL_SECURITY_HEADERS_DISABLED")).toBe(true);
  });

  it("does not emit shared-user heuristic findings for scoped/private channel configs", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({
      senderPairing: { enabled: true, requireApproval: true },
      security: { exec: { safeBinTrustedRoots: ["/usr/bin"] } },
      discord: {
        enabled: true,
        token: "discord-token",
        applicationId: "discord-app",
        allowUserIds: ["user-1"],
      },
    } as OpenWolfConfig);

    const report = await runSecurityAudit(cfg, { configPath });
    const ids = new Set(report.findings.map((entry) => entry.id));
    expect(ids.has("security.trust_model.multi_user_heuristic")).toBe(false);
    expect(ids.has("security.exposure.open_groups_with_runtime_or_fs")).toBe(false);
  });

  it("emits shared-user heuristic findings for open group ingress + runtime/fs profiles", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({
      senderPairing: { enabled: false, requireApproval: false },
      discord: {
        enabled: true,
        token: "discord-token",
        applicationId: "discord-app",
      },
    } as OpenWolfConfig);

    const report = await runSecurityAudit(cfg, { configPath });
    const ids = new Set(report.findings.map((entry) => entry.id));
    expect(ids.has("security.trust_model.multi_user_heuristic")).toBe(true);
    expect(ids.has("security.exposure.open_groups_with_runtime_or_fs")).toBe(true);
  });

  it("security-audit fix remediates control hardening defaults", async () => {
    const configPath = path.join(tmpDir, "config.json");
    const raw = {
      controlServer: {
        enabled: true,
        host: "0.0.0.0",
        readToken: "shared-token",
        writeToken: "shared-token",
        allowLegacyDashboardQueryToken: true,
        securityHeaders: false,
      },
    };
    await fs.writeFile(configPath, JSON.stringify(raw, null, 2), "utf8");
    const cfg = mockConfig(raw as OpenWolfConfig);
    const fixed = await runSecurityAuditWithFix(cfg, { configPath });
    const ids = new Set(fixed.report.findings.map((entry) => entry.id));
    const repairedRaw = JSON.parse(await fs.readFile(configPath, "utf8")) as {
      controlServer?: {
        host?: string;
        allowLegacyDashboardQueryToken?: boolean;
        securityHeaders?: boolean;
        readToken?: string;
      };
    };

    expect(fixed.fixed.some((line) => line.includes("controlServer.host"))).toBe(true);
    expect(fixed.fixed.some((line) => line.includes("controlServer.allowLegacyDashboardQueryToken=false"))).toBe(true);
    expect(fixed.fixed.some((line) => line.includes("controlServer.securityHeaders=true"))).toBe(true);
    expect(repairedRaw.controlServer?.host).toBe("127.0.0.1");
    expect(repairedRaw.controlServer?.allowLegacyDashboardQueryToken).toBe(false);
    expect(repairedRaw.controlServer?.securityHeaders).toBe(true);
    expect(repairedRaw.controlServer?.readToken).not.toBe("shared-token");
    expect(ids.has("CONTROL_HOST_EXPOSED")).toBe(false);
    expect(ids.has("LEGACY_QUERY_TOKEN_AUTH_ENABLED")).toBe(false);
    expect(ids.has("CONTROL_TOKENS_REUSED")).toBe(false);
    expect(ids.has("CONTROL_SECURITY_HEADERS_DISABLED")).toBe(false);
  });

  it("includes deepProbeMetadata summary in v2", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig();
    const report = await runSecurityAudit(cfg, { configPath, includeFilesystem: true });
    expect(report.deepProbeMetadata).toBeDefined();
    expect(report.deepProbeMetadata?.summary.attempted).toBeGreaterThan(0);
  });

  it("omits deepProbeMetadata in v1 schema mode", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig();
    const report = await runSecurityAudit(cfg, { configPath, includeFilesystem: true, schemaVersion: 1 });
    expect(report.schemaVersion).toBe(1);
    expect(report.deepProbeMetadata).toBeUndefined();
  });
});

// ---- collectDoctorReport ----

describe("collectDoctorReport", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-insights-doc-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("report has all DOCTOR_REPORT_REQUIRED_KEYS", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({ workspaceRoot: tmpDir });
    const health = await collectHealthReport(cfg, configPath, { deep: false });
    const capability = collectCapabilityReport(cfg);
    const security = await runSecurityAudit(cfg, { configPath });
    const report = collectDoctorReport({ health, capability, security });
    for (const key of DOCTOR_REPORT_REQUIRED_KEYS) {
      expect(report).toHaveProperty(key);
    }
  });

  it("sub-reports (health, capability, security) each have schemaVersion", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({ workspaceRoot: tmpDir });
    const health = await collectHealthReport(cfg, configPath, { deep: false });
    const capability = collectCapabilityReport(cfg);
    const security = await runSecurityAudit(cfg, { configPath });
    const report = collectDoctorReport({ health, capability, security });
    expect(report.health.schemaVersion).toBe(DIAGNOSTIC_SCHEMA_VERSION);
    expect(report.capability.schemaVersion).toBe(DIAGNOSTIC_SCHEMA_VERSION);
    expect(report.security.schemaVersion).toBe(DIAGNOSTIC_SCHEMA_VERSION);
  });

  it("generatedAt is a valid ISO string", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({ workspaceRoot: tmpDir });
    const health = await collectHealthReport(cfg, configPath, { deep: false });
    const capability = collectCapabilityReport(cfg);
    const security = await runSecurityAudit(cfg, { configPath });
    const report = collectDoctorReport({ health, capability, security });
    const parsed = new Date(report.generatedAt);
    expect(parsed.toISOString()).toBe(report.generatedAt);
  });

  it("includes structured remediation plan in v2", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({ workspaceRoot: tmpDir });
    const health = await collectHealthReport(cfg, configPath, { deep: true });
    const capability = collectCapabilityReport(cfg);
    const security = await runSecurityAudit(cfg, { configPath, includeFilesystem: true });
    const report = collectDoctorReport({ health, capability, security });
    expect(report.remediation).toBeDefined();
    expect(Array.isArray(report.remediation?.steps)).toBe(true);
  });

  it("omits remediation plan for v1 compatibility mode", async () => {
    const configPath = path.join(tmpDir, "config.json");
    await fs.writeFile(configPath, "{}");
    const cfg = mockConfig({ workspaceRoot: tmpDir });
    const health = await collectHealthReport(cfg, configPath, { deep: false, schemaVersion: 1 });
    const capability = collectCapabilityReport(cfg, undefined, { schemaVersion: 1 });
    const security = await runSecurityAudit(cfg, { configPath, schemaVersion: 1 });
    const report = collectDoctorReport({ health, capability, security }, { schemaVersion: 1 });
    expect(report.schemaVersion).toBe(1);
    expect(report.remediation).toBeUndefined();
  });
});
