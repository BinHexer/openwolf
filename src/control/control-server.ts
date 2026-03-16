import crypto from "node:crypto";
import http from "node:http";
import type { OpenWolfCore } from "../core/agent-runner.js";
import type { OpenWolfConfig } from "../core/config.js";
import type { OpenWolfServer } from "../core/server.js";
import type { TeamEvent, TeamOrchestrator } from "../core/team-orchestrator.js";
import type { TeamActivityEventEmitter } from "../core/team-events.js";
import { RuntimeEventBus, type RuntimeEvent } from "./runtime-events.js";
import { NodeRegistry } from "./node-registry.js";
import { TeamRunTracker } from "./run-tracker.js";
import { dispatchRpc, listRpcMethods, resolveInstanceId, type RpcContext } from "./rpc-methods.js";
import type { RpcRequest, RpcResponse } from "./types.js";

export type ControlServerConfig = {
  cfg: OpenWolfConfig;
  core: OpenWolfCore;
  server: OpenWolfServer;
  host?: string;
  port?: number;
  token?: string;
  readToken?: string;
  writeToken?: string;
  allowCidrs?: string[];
  runStatePath?: string;
  instanceId?: string;
  cors?: boolean;
  orchestrator?: TeamOrchestrator;
  eventEmitter?: TeamActivityEventEmitter;
  runtimeEvents?: RuntimeEventBus;
};

type AuthRole = "read" | "write";

type AuthFailureState = {
  count: number;
  firstFailedAt: number;
  blockedUntil: number;
};

const DEFAULT_PORT = 9100;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_DASHBOARD_SESSION_TTL_SEC = 900;
const MAX_BODY_BYTES = 65_536;
const MUTATING_RPC_METHODS = new Set(["team.dispatch", "team.cancel"]);
const SSE_HEARTBEAT_MS = 20_000;
const SSE_STATE_POLL_MS = 1_500;
const TEAM_ACTIVITY_SUMMARY_MAX_CHARS = 240;
const DASHBOARD_COOKIE_NAME = "__openwolf_dashboard";
const AUTH_RATE_WINDOW_MS = 60_000;
const AUTH_RATE_MAX_FAILURES = 8;
const AUTH_RATE_BLOCK_MS = 60_000;

function mapRpcStatusCode(code?: string): number {
  if (!code) return 500;

  switch (code) {
    case "METHOD_NOT_FOUND":
    case "NOT_FOUND":
      return 404;
    case "FORBIDDEN":
      return 403;
    case "UNAUTHORIZED":
      return 401;
    case "INVALID_PARAMS":
    case "INVALID_REQUEST":
      return 400;
    case "NOT_AVAILABLE":
      return 503;
    default:
      return 500;
  }
}

/**
 * HTTP control server for remote fleet management.
 *
 * Follows the same `node:http` pattern as `InboundWebhookServer`.
 *
 * Routes:
 *  - GET  /health  — unauthenticated liveness probe
 *  - POST /rpc     — authenticated JSON-RPC dispatch
 *  - GET  /methods — unauthenticated method listing
 */
export class ControlServer {
  private httpServer: http.Server | null = null;
  private host: string;
  private port: number;
  private readToken: string | null;
  private writeToken: string | null;
  private allowCidrs: string[];
  private cors: boolean;
  private securityHeaders: boolean;
  private strictTransportSecurity: string | null;
  private eventsEnabled: boolean;
  private dashboardEnabled: boolean;
  private dashboardBasePath: string;
  private allowLegacyDashboardQueryToken: boolean;
  private dashboardSessionTtlSec: number;
  private dashboardCookieSecret: string;
  private runtimeEvents: RuntimeEventBus;
  private nodeRegistry: NodeRegistry;
  private ctx: RpcContext;
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;
  private statePollInterval: ReturnType<typeof setInterval> | null = null;
  private sseHeartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private sseClients = new Set<http.ServerResponse>();
  private unsubscribeRuntimeEvents: (() => void) | null = null;
  private sessionUpdatedAt = new Map<string, number>();
  private runStateFingerprint = new Map<string, string>();
  private runEventCursor = new Map<string, number>();
  private pendingApprovalIds = new Set<string>();
  private authFailures = new Map<string, AuthFailureState>();

  constructor(config: ControlServerConfig) {
    this.host = config.host?.trim() || config.cfg.controlServer?.host?.trim() || DEFAULT_HOST;
    this.port = config.port ?? DEFAULT_PORT;
    const writeToken = config.writeToken?.trim() || config.token?.trim() || "";
    const readToken = config.readToken?.trim() || "";
    this.writeToken = writeToken || null;
    this.readToken = (readToken || writeToken).trim() || null;
    this.allowCidrs = Array.isArray(config.allowCidrs)
      ? config.allowCidrs.map((value) => value.trim()).filter(Boolean)
      : [];
    this.cors = config.cors ?? false;
    this.securityHeaders = config.cfg.controlServer?.securityHeaders ?? true;
    const strictTransportSecurity = config.cfg.controlServer?.strictTransportSecurity;
    this.strictTransportSecurity =
      typeof strictTransportSecurity === "string" && strictTransportSecurity.trim()
        ? strictTransportSecurity.trim()
        : null;
    this.eventsEnabled = config.cfg.controlServer?.events?.enabled ?? true;
    this.dashboardEnabled = config.cfg.controlServer?.dashboard?.enabled ?? false;
    this.dashboardBasePath = normalizeDashboardBasePath(
      config.cfg.controlServer?.dashboard?.basePath,
    );
    this.allowLegacyDashboardQueryToken =
      config.cfg.controlServer?.allowLegacyDashboardQueryToken ?? false;
    this.dashboardSessionTtlSec = Math.max(
      1,
      config.cfg.controlServer?.dashboardSessionTtlSec ?? DEFAULT_DASHBOARD_SESSION_TTL_SEC,
    );
    this.dashboardCookieSecret = crypto
      .createHash("sha256")
      .update([
        this.readToken ?? "",
        this.writeToken ?? "",
        config.cfg.configHash ?? "",
        config.instanceId ?? "",
      ].join(":"))
      .digest("hex");
    this.runtimeEvents = config.runtimeEvents ?? new RuntimeEventBus();
    this.nodeRegistry = new NodeRegistry();

    const runTracker = new TeamRunTracker({
      persistPath: config.runStatePath,
    });

    this.ctx = {
      cfg: config.cfg,
      core: config.core,
      server: config.server,
      instanceId: config.instanceId ?? resolveInstanceId(config.cfg),
      orchestrator: config.orchestrator,
      runTracker,
      eventEmitter: config.eventEmitter,
      nodeRegistry: this.nodeRegistry,
    };
  }

  async start(): Promise<void> {
    this.httpServer = http.createServer((req, res) => {
      void this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          this.setSecurityHeaders(res);
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Internal server error", code: "INTERNAL_ERROR" }));
        }
        process.stderr.write(
          `ControlServer error: ${err instanceof Error ? err.message : String(err)}\n`,
        );
      });
    });

    // Cleanup old run records every 5 minutes (keep runs for 24h)
    this.cleanupInterval = setInterval(() => {
      this.ctx.runTracker?.cleanup(24 * 60 * 60 * 1000);
      this.nodeRegistry.markStale();
    }, 5 * 60 * 1000);

    if (this.eventsEnabled) {
      this.statePollInterval = setInterval(() => {
        void this.pollRuntimeState().catch((err) => {
          process.stderr.write(
            `ControlServer state poll error: ${err instanceof Error ? err.message : String(err)}\n`,
          );
        });
      }, SSE_STATE_POLL_MS);
      this.sseHeartbeatInterval = setInterval(() => {
        this.broadcastSseComment("keepalive");
      }, SSE_HEARTBEAT_MS);
      this.unsubscribeRuntimeEvents = this.runtimeEvents.subscribe((event) => {
        this.broadcastRuntimeEvent(event);
      });
    }

    if (!isLoopbackBindHost(this.host) && this.allowCidrs.length === 0) {
      process.stderr.write(
        `ControlServer warning: binding to non-loopback host "${this.host}" without allowCidrs restrictions.\n`,
      );
    }

    return new Promise<void>((resolve) => {
      this.httpServer!.listen(this.port, this.host, () => {
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (this.unsubscribeRuntimeEvents) {
      this.unsubscribeRuntimeEvents();
      this.unsubscribeRuntimeEvents = null;
    }

    if (this.statePollInterval) {
      clearInterval(this.statePollInterval);
      this.statePollInterval = null;
    }
    if (this.sseHeartbeatInterval) {
      clearInterval(this.sseHeartbeatInterval);
      this.sseHeartbeatInterval = null;
    }

    for (const client of this.sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();

    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }

    if (this.httpServer) {
      return new Promise<void>((resolve) => {
        this.httpServer!.close(() => resolve());
        this.httpServer = null;
      });
    }
  }

  getPort(): number {
    const addr = this.httpServer?.address();
    if (addr && typeof addr === "object") {
      return addr.port;
    }
    return this.port;
  }

  getHost(): string {
    const addr = this.httpServer?.address();
    if (addr && typeof addr === "object") {
      return addr.address;
    }
    return this.host;
  }

  getInstanceId(): string {
    return this.ctx.instanceId;
  }

  getRunTracker(): TeamRunTracker {
    return this.ctx.runTracker!;
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const rawUrl = req.url ?? "/";
    const parsed = new URL(rawUrl, "http://localhost");
    const method = req.method ?? "GET";
    const pathname = parsed.pathname;
    const queryToken = parsed.searchParams.get("token") ?? undefined;

    const remoteAddress = normalizeRemoteAddress(req.socket.remoteAddress);
    if (this.allowCidrs.length > 0 && !isAllowedIp(remoteAddress, this.allowCidrs)) {
      this.sendError(res, 403, "FORBIDDEN", "Forbidden");
      return;
    }

    this.setSecurityHeaders(res);

    // CORS preflight
    if (this.cors && method === "OPTIONS") {
      this.setCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    if (this.cors) {
      this.setCorsHeaders(res);
    }

    // GET /health — unauthenticated liveness probe
    if (pathname === "/health" && method === "GET") {
      this.sendJson(res, 200, { ok: true, instanceId: this.ctx.instanceId });
      return;
    }

    // GET /methods — unauthenticated method listing
    if (pathname === "/methods" && method === "GET") {
      this.sendJson(res, 200, { methods: listRpcMethods() });
      return;
    }

    if (this.dashboardEnabled && method === "GET" && pathname === this.dashboardLoginPath()) {
      this.handleDashboardLogin(req, res, parsed, remoteAddress);
      return;
    }

    if (this.eventsEnabled && pathname === "/events" && method === "GET") {
      const authRole = this.requireAuth(req, res, {
        remoteAddress,
        queryToken,
      });
      if (!authRole) {
        return;
      }
      this.attachSseClient(req, res);
      return;
    }

    if (this.dashboardEnabled && method === "GET" && pathname === this.dashboardEventsPath()) {
      const authRole = this.requireAuth(req, res, {
        remoteAddress,
        queryToken,
        allowCookie: true,
        allowQueryToken: this.allowLegacyDashboardQueryToken,
      });
      if (!authRole) {
        return;
      }
      this.attachSseClient(req, res);
      return;
    }

    if (this.dashboardEnabled && method === "GET" && this.isDashboardPath(pathname)) {
      const authRole = this.requireAuth(req, res, {
        remoteAddress,
        queryToken,
        allowCookie: true,
        allowQueryToken: this.allowLegacyDashboardQueryToken,
      });
      if (!authRole) {
        return;
      }
      this.serveDashboard(pathname, res);
      return;
    }

    if ((pathname === "/nodes/register" || pathname === "/nodes/heartbeat") && method === "POST") {
      const authRole = this.requireAuth(req, res, {
        remoteAddress,
        queryToken,
        requireWrite: true,
      });
      if (!authRole) {
        return;
      }
      let body: Buffer;
      try {
        body = await this.readBody(req);
      } catch (err) {
        if (err instanceof Error && err.message === "BODY_TOO_LARGE") {
          this.sendError(res, 413, "PAYLOAD_TOO_LARGE", "Payload too large");
          return;
        }
        throw err;
      }

      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
      } catch {
        this.sendError(res, 400, "INVALID_REQUEST", "invalid_json");
        return;
      }

      const nodeId = typeof payload.nodeId === "string" ? payload.nodeId.trim() : "";
      if (!nodeId) {
        this.sendError(res, 400, "INVALID_PARAMS", "nodeId is required");
        return;
      }

      try {
        const record = pathname === "/nodes/register"
          ? this.nodeRegistry.upsert({
              nodeId,
              capabilities: Array.isArray(payload.capabilities) ? payload.capabilities as string[] : undefined,
              tags: Array.isArray(payload.tags) ? payload.tags as string[] : undefined,
              metadata: isObject(payload.metadata) ? payload.metadata : undefined,
            })
          : this.nodeRegistry.heartbeat({
              nodeId,
              metadata: isObject(payload.metadata) ? payload.metadata : undefined,
            });
        this.broadcastRuntimeEvent({
          type: "session_update",
          timestamp: Date.now(),
          data: {
            nodeUpdate: true,
            nodeId: record.nodeId,
            status: record.status,
            lastSeenAt: record.lastSeenAt,
          },
        });
        this.sendJson(res, 200, { ok: true, node: record });
      } catch (err) {
        this.sendError(
          res,
          400,
          "INVALID_PARAMS",
          err instanceof Error ? err.message : String(err),
        );
      }
      return;
    }

    // POST /rpc — authenticated RPC dispatch
    if (pathname === "/rpc" && method === "POST") {
      // Authenticate
      const authRole = this.requireAuth(req, res, {
        remoteAddress,
        queryToken,
        allowCookie: this.dashboardEnabled,
      });
      if (!authRole) {
        return;
      }

      // Read body
      let body: Buffer;
      try {
        body = await this.readBody(req);
      } catch (err) {
        if (err instanceof Error && err.message === "BODY_TOO_LARGE") {
          this.sendError(res, 413, "PAYLOAD_TOO_LARGE", "Payload too large");
          return;
        }
        throw err;
      }

      // Parse JSON
      let rpcReq: RpcRequest;
      try {
        const raw = JSON.parse(body.toString("utf8"));
        if (!raw || typeof raw !== "object" || typeof raw.method !== "string") {
          throw new Error("Invalid RPC request: 'method' field required");
        }
        rpcReq = raw as RpcRequest;
      } catch (err) {
        this.sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : "Invalid JSON",
          code: "INVALID_REQUEST",
        });
        return;
      }

      if (authRole === "read" && MUTATING_RPC_METHODS.has(rpcReq.method)) {
        this.sendError(res, 403, "FORBIDDEN", "Forbidden");
        return;
      }

      this.nodeRegistry.markStale();

      // Dispatch
      const response: RpcResponse = await dispatchRpc(
        rpcReq.method,
        rpcReq.params ?? {},
        this.ctx,
        rpcReq.id,
      );

      const statusCode = response.ok ? 200 : mapRpcStatusCode(response.code);
      this.sendJson(res, statusCode, response as Record<string, unknown>);
      return;
    }

    // Fallthrough: 404
    this.sendError(res, 404, "NOT_FOUND", "Not found");
  }

  private requireAuth(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    options: {
      remoteAddress: string;
      queryToken?: string;
      allowCookie?: boolean;
      allowQueryToken?: boolean;
      requireWrite?: boolean;
    },
  ): AuthRole | null {
    const blockedMs = this.getRemainingAuthBlockMs(options.remoteAddress);
    if (blockedMs > 0) {
      res.setHeader("Retry-After", String(Math.ceil(blockedMs / 1000)));
      this.sendError(res, 429, "AUTH_RATE_LIMITED", "Too many authentication failures");
      return null;
    }

    const authRole = this.authenticate(req, {
      allowCookie: options.allowCookie ?? false,
      queryToken: options.allowQueryToken ? options.queryToken : undefined,
    });
    if (!authRole) {
      this.recordAuthFailure(options.remoteAddress);
      this.sendUnauthorized(res);
      return null;
    }

    this.clearAuthFailures(options.remoteAddress);
    if (options.requireWrite && authRole !== "write") {
      this.sendError(res, 403, "FORBIDDEN", "Forbidden");
      return null;
    }
    return authRole;
  }

  private authenticate(
    req: http.IncomingMessage,
    options: { queryToken?: string; allowCookie?: boolean } = {},
  ): AuthRole | null {
    const headerRole = this.resolveRoleFromAuthorization(req.headers.authorization);
    if (headerRole) return headerRole;
    if (options.allowCookie) {
      const cookieRole = this.resolveRoleFromDashboardCookie(req);
      if (cookieRole) return cookieRole;
    }
    return this.resolveRoleFromToken(options.queryToken);
  }

  private resolveRoleFromAuthorization(
    rawHeader: string | string[] | undefined,
  ): AuthRole | null {
    const source = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (!source) return null;
    const value = source.trim();
    if (!value) return null;
    const parts = value.split(/\s+/, 2);
    const candidate = parts.length === 2 && parts[0]!.toLowerCase() === "bearer"
      ? parts[1] ?? ""
      : value;
    return this.resolveRoleFromToken(candidate);
  }

  private resolveRoleFromToken(token: string | undefined): AuthRole | null {
    const candidate = token?.trim();
    if (!candidate) return null;
    if (this.writeToken && candidate === this.writeToken) return "write";
    if (this.readToken && candidate === this.readToken) return "read";
    return null;
  }

  private handleDashboardLogin(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsed: URL,
    remoteAddress: string,
  ): void {
    const blockedMs = this.getRemainingAuthBlockMs(remoteAddress);
    if (blockedMs > 0) {
      res.setHeader("Retry-After", String(Math.ceil(blockedMs / 1000)));
      this.sendError(res, 429, "AUTH_RATE_LIMITED", "Too many authentication failures");
      return;
    }

    const role = this.resolveRoleFromToken(parsed.searchParams.get("token") ?? undefined);
    if (!role) {
      this.recordAuthFailure(remoteAddress);
      this.sendUnauthorized(res);
      return;
    }

    this.clearAuthFailures(remoteAddress);
    const session = this.createDashboardSession(role);
    const setCookie = this.buildDashboardCookieHeader(session.value);
    const wantsJson =
      parsed.searchParams.get("json") === "1" ||
      (req.headers.accept ?? "").includes("application/json");
    if (wantsJson) {
      this.sendJson(
        res,
        200,
        {
          ok: true,
          role,
          expiresAt: new Date(session.expiresAtSec * 1000).toISOString(),
        },
        { "Set-Cookie": setCookie },
      );
      return;
    }

    res.writeHead(302, {
      Location: this.dashboardBasePath,
      "Set-Cookie": setCookie,
    });
    res.end();
  }

  private dashboardLoginPath(): string {
    return `${this.dashboardBasePath}/login`;
  }

  private dashboardEventsPath(): string {
    return `${this.dashboardBasePath}/events`;
  }

  private createDashboardSession(role: AuthRole): { value: string; expiresAtSec: number } {
    const expiresAtSec = Math.floor(Date.now() / 1000) + this.dashboardSessionTtlSec;
    const payload = Buffer.from(
      JSON.stringify({ role, exp: expiresAtSec }),
      "utf8",
    ).toString("base64url");
    const sig = crypto
      .createHmac("sha256", this.dashboardCookieSecret)
      .update(payload)
      .digest("base64url");
    return { value: `${payload}.${sig}`, expiresAtSec };
  }

  private buildDashboardCookieHeader(value: string): string {
    return [
      `${DASHBOARD_COOKIE_NAME}=${value}`,
      `Path=${this.dashboardBasePath}`,
      `Max-Age=${this.dashboardSessionTtlSec}`,
      "HttpOnly",
      "SameSite=Strict",
    ].join("; ");
  }

  private resolveRoleFromDashboardCookie(req: http.IncomingMessage): AuthRole | null {
    const rawCookie = req.headers.cookie;
    const source = Array.isArray(rawCookie) ? rawCookie.join(";") : rawCookie;
    if (!source) return null;

    const value = source
      .split(";")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const idx = entry.indexOf("=");
        if (idx <= 0) return null;
        return {
          key: entry.slice(0, idx).trim(),
          value: entry.slice(idx + 1).trim(),
        };
      })
      .find((entry) => entry?.key === DASHBOARD_COOKIE_NAME)?.value;

    if (!value || !value.includes(".")) return null;
    const [payload, sig] = value.split(".", 2);
    const expectedSig = crypto
      .createHmac("sha256", this.dashboardCookieSecret)
      .update(payload)
      .digest("base64url");
    if (!timingSafeEqualString(sig ?? "", expectedSig)) return null;

    let parsed: { role?: unknown; exp?: unknown };
    try {
      parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    } catch {
      return null;
    }

    const role = parsed.role === "write" ? "write" : parsed.role === "read" ? "read" : null;
    const exp = typeof parsed.exp === "number" ? parsed.exp : NaN;
    if (!role || !Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return role;
  }

  private getRemainingAuthBlockMs(remoteAddress: string): number {
    const key = remoteAddress || "unknown";
    const entry = this.authFailures.get(key);
    if (!entry) return 0;
    const now = Date.now();
    if (entry.blockedUntil <= now) {
      if (now - entry.firstFailedAt > AUTH_RATE_WINDOW_MS) {
        this.authFailures.delete(key);
      }
      return 0;
    }
    return entry.blockedUntil - now;
  }

  private recordAuthFailure(remoteAddress: string): void {
    const key = remoteAddress || "unknown";
    const now = Date.now();
    const prior = this.authFailures.get(key);
    if (!prior || now - prior.firstFailedAt > AUTH_RATE_WINDOW_MS) {
      this.authFailures.set(key, {
        count: 1,
        firstFailedAt: now,
        blockedUntil: 0,
      });
      return;
    }

    prior.count += 1;
    if (prior.count >= AUTH_RATE_MAX_FAILURES) {
      prior.blockedUntil = now + AUTH_RATE_BLOCK_MS;
    }
    this.authFailures.set(key, prior);
  }

  private clearAuthFailures(remoteAddress: string): void {
    const key = remoteAddress || "unknown";
    this.authFailures.delete(key);
  }

  private sendUnauthorized(res: http.ServerResponse): void {
    this.sendError(res, 401, "UNAUTHORIZED", "Unauthorized");
  }

  private sendError(
    res: http.ServerResponse,
    statusCode: number,
    code: string,
    error: string,
  ): void {
    this.sendJson(res, statusCode, { ok: false, error, code });
  }

  private sendJson(
    res: http.ServerResponse,
    statusCode: number,
    payload: Record<string, unknown>,
    headers: Record<string, string> = {},
  ): void {
    res.writeHead(statusCode, { "Content-Type": "application/json", ...headers });
    res.end(JSON.stringify(payload));
  }

  private isDashboardPath(pathname: string): boolean {
    if (pathname === this.dashboardBasePath) return true;
    if (pathname === `${this.dashboardBasePath}/`) return true;
    return pathname === `${this.dashboardBasePath}/app.js`;
  }

  private serveDashboard(pathname: string, res: http.ServerResponse): void {
    if (pathname === `${this.dashboardBasePath}/app.js`) {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(buildDashboardAppJs(this.dashboardBasePath));
      return;
    }

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(buildDashboardHtml(this.dashboardBasePath, this.ctx.instanceId));
  }

  private attachSseClient(req: http.IncomingMessage, res: http.ServerResponse): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(": connected\n\n");
    this.sseClients.add(res);

    req.on("close", () => {
      this.sseClients.delete(res);
      try {
        res.end();
      } catch {
        // ignore
      }
    });

    void this.bootstrapSseState().catch((err) => {
      process.stderr.write(
        `ControlServer SSE bootstrap error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    });
  }

  private async bootstrapSseState(): Promise<void> {
    if (this.sseClients.size === 0) return;
    const controlStatus = await dispatchRpc("control.status", {}, this.ctx);
    if (controlStatus.ok) {
      this.broadcastRuntimeEvent({
        type: "session_update",
        timestamp: Date.now(),
        data: {
          bootstrap: true,
          control: controlStatus.result as Record<string, unknown>,
        },
      });
    }
  }

  private broadcastRuntimeEvent(event: RuntimeEvent): void {
    if (this.sseClients.size === 0) return;
    const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of this.sseClients) {
      try {
        client.write(payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  private broadcastSseComment(comment: string): void {
    if (this.sseClients.size === 0) return;
    const line = `: ${comment}\n\n`;
    for (const client of this.sseClients) {
      try {
        client.write(line);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  private async pollRuntimeState(): Promise<void> {
    if (this.sseClients.size === 0) return;

    const runs = this.ctx.runTracker?.listRuns() ?? [];
    const seenRunIds = new Set<string>();
    for (const run of runs) {
      const fingerprint = `${run.status}:${run.events.length}:${run.completedAt ?? 0}:${run.error ?? ""}`;
      seenRunIds.add(run.runId);
      if (this.runStateFingerprint.get(run.runId) !== fingerprint) {
        this.runStateFingerprint.set(run.runId, fingerprint);
        this.broadcastRuntimeEvent({
          type: "team_run_update",
          timestamp: Date.now(),
          data: {
            runId: run.runId,
            teamId: run.teamId,
            status: run.status,
            goal: run.goal,
            startedAt: run.startedAt,
            completedAt: run.completedAt,
            totalSteps: run.totalSteps,
            error: run.error,
          },
        });
      }

      const prevCursor = this.runEventCursor.get(run.runId) ?? 0;
      const cursor = Math.min(Math.max(0, prevCursor), run.events.length);
      if (run.events.length > cursor) {
        for (let idx = cursor; idx < run.events.length; idx += 1) {
          const teamEvent = run.events[idx];
          const summary = summarizeTeamEvent(teamEvent);
          const step = getTeamEventStep(teamEvent);
          const agentId = getTeamEventAgentId(teamEvent);
          this.broadcastRuntimeEvent({
            type: "team_activity",
            timestamp: Date.now(),
            data: {
              runId: run.runId,
              teamId: run.teamId,
              status: run.status,
              eventType: teamEvent.type,
              agentId,
              step,
              summary,
              sessionKey: run.sessionKey,
              timestamp: Date.now(),
            },
          });
        }
        this.runEventCursor.set(run.runId, run.events.length);
      } else if (!this.runEventCursor.has(run.runId)) {
        this.runEventCursor.set(run.runId, run.events.length);
      }
    }
    for (const runId of [...this.runStateFingerprint.keys()]) {
      if (!seenRunIds.has(runId)) {
        this.runStateFingerprint.delete(runId);
      }
    }
    for (const runId of [...this.runEventCursor.keys()]) {
      if (!seenRunIds.has(runId)) {
        this.runEventCursor.delete(runId);
      }
    }

    const sessions = await this.ctx.core.listSessions();
    const seenSessions = new Set<string>();
    for (const session of sessions) {
      seenSessions.add(session.sessionKey);
      const prev = this.sessionUpdatedAt.get(session.sessionKey);
      if (prev !== session.entry.updatedAt) {
        this.sessionUpdatedAt.set(session.sessionKey, session.entry.updatedAt);
        this.broadcastRuntimeEvent({
          type: "session_update",
          timestamp: Date.now(),
          data: {
            sessionKey: session.sessionKey,
            sessionId: session.entry.sessionId,
            profile: session.entry.profile,
            updatedAt: session.entry.updatedAt,
            agentId: session.entry.agentId,
            teamId: session.entry.teamId,
          },
        });
      }
    }
    for (const sessionKey of [...this.sessionUpdatedAt.keys()]) {
      if (!seenSessions.has(sessionKey)) {
        this.sessionUpdatedAt.delete(sessionKey);
      }
    }

    const pending = this.ctx.core.getApprovalManager?.()?.listPending() ?? [];
    const seenPendingIds = new Set<string>();
    for (const approval of pending) {
      seenPendingIds.add(approval.id);
      if (!this.pendingApprovalIds.has(approval.id)) {
        this.pendingApprovalIds.add(approval.id);
        this.broadcastRuntimeEvent({
          type: "approval_pending",
          timestamp: Date.now(),
          data: {
            id: approval.id,
            toolName: approval.toolName,
            displayCommand: approval.displayCommand,
            sessionKey: approval.sessionKey,
            channel: approval.channel,
            userId: approval.userId,
            agentId: approval.agentId,
            createdAt: approval.createdAt,
            expiresAt: approval.expiresAt,
          },
        });
      }
    }
    for (const id of [...this.pendingApprovalIds]) {
      if (!seenPendingIds.has(id)) {
        this.pendingApprovalIds.delete(id);
      }
    }
  }

  private setCorsHeaders(res: http.ServerResponse): void {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Access-Control-Max-Age", "86400");
  }

  private setSecurityHeaders(res: http.ServerResponse): void {
    if (!this.securityHeaders) return;
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Cache-Control", "no-store");
    if (this.strictTransportSecurity) {
      res.setHeader("Strict-Transport-Security", this.strictTransportSecurity);
    }
  }

  private readBody(req: http.IncomingMessage): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let rejected = false;

      req.on("data", (chunk: Buffer) => {
        if (rejected) return;
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          rejected = true;
          reject(new Error("BODY_TOO_LARGE"));
          return;
        }
        chunks.push(chunk);
      });

      req.on("end", () => {
        if (!rejected) {
          resolve(Buffer.concat(chunks));
        }
      });
      req.on("error", (err) => {
        if (!rejected) {
          reject(err);
        }
      });
    });
  }
}

function truncateTeamActivitySummary(value: string, maxChars = TEAM_ACTIVITY_SUMMARY_MAX_CHARS): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 3)}...`;
}

function getTeamEventStep(event: TeamEvent): number | undefined {
  if ("step" in event && typeof event.step === "number") {
    return event.step;
  }
  return undefined;
}

function getTeamEventAgentId(event: TeamEvent): string | undefined {
  if ("agentId" in event && typeof event.agentId === "string") {
    return event.agentId;
  }
  if ("from" in event && typeof event.from === "string") {
    return event.from;
  }
  return undefined;
}

function summarizeTeamEvent(event: TeamEvent): string {
  switch (event.type) {
    case "chain_start":
      return truncateTeamActivitySummary(
        `Team ${event.teamId} started by ${event.leader}: ${event.goal}`,
      );
    case "agent_start":
      return truncateTeamActivitySummary(
        `Agent ${event.agentId} started step ${event.step}: ${event.prompt}`,
      );
    case "agent_done":
      return truncateTeamActivitySummary(
        `Agent ${event.agentId} completed step ${event.step}: ${event.response}`,
      );
    case "handoff": {
      const targets = Array.isArray(event.to) ? event.to.join(", ") : event.to;
      return truncateTeamActivitySummary(
        `Handoff at step ${event.step}: ${event.from} -> ${targets}`,
      );
    }
    case "fanout_start":
      return truncateTeamActivitySummary(
        `Fanout started at step ${event.step}: ${event.agents.join(", ")}`,
      );
    case "fanout_done":
      return truncateTeamActivitySummary(
        `Fanout completed at step ${event.step}: ${event.results.map((item) => item.agentId).join(", ")}`,
      );
    case "chain_end":
      return truncateTeamActivitySummary(
        `Team ${event.teamId} finished in ${event.totalSteps} step(s): ${event.agents.join(", ")}`,
      );
    default:
      return "Team event received";
  }
}

function normalizeRemoteAddress(value: string | undefined): string {
  if (!value) return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("::ffff:")) {
    return trimmed.slice("::ffff:".length);
  }
  return trimmed;
}

function isLoopbackBindHost(value: string): boolean {
  const host = value.trim().toLowerCase();
  if (!host) return false;
  if (host === "localhost" || host === "::1" || host === "127.0.0.1") return true;
  if (host.startsWith("127.")) return true;
  if (host.startsWith("::ffff:127.")) return true;
  return false;
}

function timingSafeEqualString(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseIpv4(value: string): number | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  let out = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    out = (out << 8) + n;
  }
  return out >>> 0;
}

function ipv4Mask(prefix: number): number {
  if (prefix <= 0) return 0;
  if (prefix >= 32) return 0xffffffff;
  return (0xffffffff << (32 - prefix)) >>> 0;
}

function matchCidr(remoteAddress: string, allow: string): boolean {
  const value = allow.trim();
  if (!value) return false;

  if (!value.includes("/")) {
    return remoteAddress === value;
  }

  const [ip, prefixRaw] = value.split("/", 2);
  const prefix = Number(prefixRaw);
  const remote4 = parseIpv4(remoteAddress);
  const allow4 = parseIpv4(ip);
  if (remote4 === null || allow4 === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    if (ip.includes(":") && Number(prefixRaw) === 128) {
      return remoteAddress === ip;
    }
    return false;
  }

  const mask = ipv4Mask(prefix);
  return (remote4 & mask) === (allow4 & mask);
}

function isAllowedIp(remoteAddress: string, allowCidrs: string[]): boolean {
  if (!remoteAddress) return false;
  return allowCidrs.some((entry) => matchCidr(remoteAddress, entry));
}

function normalizeDashboardBasePath(raw: string | undefined): string {
  const value = raw?.trim() || "/dashboard";
  if (value === "/") return "/dashboard";
  const withPrefix = value.startsWith("/") ? value : `/${value}`;
  return withPrefix.endsWith("/") ? withPrefix.slice(0, -1) : withPrefix;
}

function buildDashboardHtml(basePath: string, instanceId: string): string {
  const escapedBasePath = JSON.stringify(basePath);
  const escapedInstanceId = JSON.stringify(instanceId);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>OpenWolf Dashboard</title>
  <style>
    :root { color-scheme: light; --bg: #f7fafc; --card: #ffffff; --line: #dfe7ef; --text: #112031; --muted: #4a5d70; --ok: #1f9d55; --warn: #d9822b; --err: #c23030; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "IBM Plex Sans", "Avenir Next", "Segoe UI", sans-serif; background: linear-gradient(135deg, #eef4ff, #f8fbf7); color: var(--text); }
    header { padding: 20px; border-bottom: 1px solid var(--line); background: #ffffffcc; backdrop-filter: blur(4px); position: sticky; top: 0; z-index: 2; }
    .wrap { max-width: 1200px; margin: 0 auto; padding: 18px; }
    .row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 14px; }
    .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 12px; box-shadow: 0 6px 20px rgba(16, 35, 55, 0.06); }
    .label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.06em; }
    .value { font-size: 24px; font-weight: 700; margin-top: 4px; }
    .status-ok { color: var(--ok); }
    .status-degraded { color: var(--warn); }
    .status-error { color: var(--err); }
    h2 { margin: 16px 0 8px; font-size: 16px; }
    table { width: 100%; border-collapse: collapse; background: var(--card); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
    th, td { text-align: left; padding: 10px; border-bottom: 1px solid var(--line); font-size: 13px; vertical-align: top; }
    th { background: #f3f7fa; font-weight: 600; }
    .mono { font-family: "IBM Plex Mono", "SFMono-Regular", Menlo, monospace; }
    .toolbar { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    input { border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; min-width: 280px; }
    button { border: 0; border-radius: 8px; padding: 8px 12px; background: #1f6feb; color: #fff; cursor: pointer; }
    button.secondary { background: #5f6b7a; }
    .feed { max-height: 220px; overflow: auto; white-space: pre-wrap; background: #0f1720; color: #eaf4ff; padding: 10px; border-radius: 12px; font-size: 12px; border: 1px solid #1e2a38; }
    @media (max-width: 900px) { .row { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 560px) { .row { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
  <header>
    <div class="wrap">
      <div class="toolbar">
        <strong>OpenWolf Dashboard</strong>
        <span class="mono" id="instance"></span>
        <input id="token" type="password" placeholder="Read token (Bearer or raw)" />
        <button id="saveToken">Connect</button>
        <button id="clearToken" class="secondary">Clear</button>
      </div>
    </div>
  </header>
  <main class="wrap">
    <div class="row">
      <div class="card"><div class="label">Control Status</div><div class="value" id="statusValue">-</div></div>
      <div class="card"><div class="label">Risk Score</div><div class="value" id="riskValue">-</div></div>
      <div class="card"><div class="label">Sessions</div><div class="value" id="sessionsValue">-</div></div>
      <div class="card"><div class="label">Approvals Pending</div><div class="value" id="approvalsValue">-</div></div>
    </div>
    <h2>Channels</h2>
    <table>
      <thead><tr><th>ID</th><th>Status</th><th>Capabilities</th><th>Last Seen</th><th>Error</th></tr></thead>
      <tbody id="channelsBody"></tbody>
    </table>
    <h2>Agents</h2>
    <table>
      <thead><tr><th>Agent</th><th>Profile</th><th>Workspace</th><th>Active Sessions</th><th>Approvals</th></tr></thead>
      <tbody id="agentsBody"></tbody>
    </table>
    <h2>Live Feed</h2>
    <div class="feed mono" id="feed"></div>
  </main>
  <script>
    window.__OPENWOLF_DASHBOARD = { basePath: ${escapedBasePath}, instanceId: ${escapedInstanceId} };
  </script>
  <script src="${basePath}/app.js"></script>
</body>
</html>`;
}

function buildDashboardAppJs(_basePath: string): string {
  return `(() => {
  const state = window.__OPENWOLF_DASHBOARD || { basePath: "/dashboard", instanceId: "unknown" };
  const instance = document.getElementById("instance");
  const feed = document.getElementById("feed");
  const tokenInput = document.getElementById("token");
  const saveBtn = document.getElementById("saveToken");
  const clearBtn = document.getElementById("clearToken");
  instance.textContent = "instance=" + state.instanceId;

  function fmtTime(value) {
    if (!value) return "-";
    try { return new Date(value).toLocaleString(); } catch { return String(value); }
  }

  async function rpc(method, params = {}) {
    const headers = { "Content-Type": "application/json" };
    const token = tokenInput.value.trim();
    if (token) {
      headers.Authorization = token;
    }
    const res = await fetch("/rpc", {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({ method, params })
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error("RPC " + method + " failed (" + res.status + "): " + text);
    }
    const body = await res.json();
    if (!body.ok) throw new Error(body.error || ("RPC " + method + " failed"));
    return body.result;
  }

  function appendFeed(line) {
    const now = new Date().toLocaleTimeString();
    feed.textContent = "[" + now + "] " + line + "\\n" + feed.textContent;
    feed.textContent = feed.textContent.slice(0, 15000);
  }

  function renderControl(status) {
    const elStatus = document.getElementById("statusValue");
    const elRisk = document.getElementById("riskValue");
    const elSessions = document.getElementById("sessionsValue");
    const elApprovals = document.getElementById("approvalsValue");
    elStatus.textContent = status.status;
    elStatus.className = "value status-" + status.status;
    elRisk.textContent = String(status.riskScore);
    elSessions.textContent = String(status.sessions.total);
    elApprovals.textContent = String(status.approvals.pending);
  }

  function renderChannels(payload) {
    const body = document.getElementById("channelsBody");
    body.innerHTML = "";
    for (const ch of payload.channels || []) {
      const tr = document.createElement("tr");
      const caps = ch.capabilities || {};
      tr.innerHTML =
        "<td class='mono'>" + ch.id + "</td>" +
        "<td>" + ch.status + (ch.enabled ? "" : " (disabled)") + "</td>" +
        "<td class='mono'>in=" + !!caps.inbound + " out=" + !!caps.outbound + " stream=" + !!caps.streaming + " media=" + !!caps.mediaInbound + " voice=" + !!caps.voiceInbound + "</td>" +
        "<td>" + fmtTime(ch.lastSeenAt) + "</td>" +
        "<td>" + (ch.lastError || "-") + "</td>";
      body.appendChild(tr);
    }
  }

  function renderAgents(payload) {
    const body = document.getElementById("agentsBody");
    body.innerHTML = "";
    for (const agent of payload.agents || []) {
      const tr = document.createElement("tr");
      tr.innerHTML =
        "<td class='mono'>" + agent.id + (agent.degraded ? " (degraded)" : "") + "</td>" +
        "<td>" + agent.profile + "</td>" +
        "<td class='mono'>" + agent.workspacePath + (agent.workspaceExists ? "" : " (missing)") + "</td>" +
        "<td>" + agent.activeSessions + "</td>" +
        "<td>" + agent.pendingApprovals + "</td>";
      body.appendChild(tr);
    }
  }

  async function refresh() {
    const [control, channels, agents] = await Promise.all([
      rpc("control.status"),
      rpc("channels.status"),
      rpc("agents.status"),
    ]);
    renderControl(control);
    renderChannels(channels);
    renderAgents(agents);
  }

  async function establishDashboardSession() {
    const token = tokenInput.value.trim();
    if (!token) {
      return;
    }
    const loginUrl = state.basePath + "/login?json=1&token=" + encodeURIComponent(token);
    const res = await fetch(loginUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "include",
    });
    if (!res.ok) {
      let details = "";
      try {
        const payload = await res.json();
        details = payload && payload.error ? (": " + payload.error) : "";
      } catch {}
      throw new Error("Dashboard login failed (" + res.status + ")" + details);
    }
  }

  let eventSource = null;
  function connectEvents() {
    if (eventSource) eventSource.close();
    eventSource = new EventSource(state.basePath + "/events");
    for (const eventType of ["team_run_update", "team_activity", "session_update", "channel_delivery", "approval_pending"]) {
      eventSource.addEventListener(eventType, (ev) => {
        try {
          const parsed = JSON.parse(ev.data);
          appendFeed(eventType + " " + JSON.stringify(parsed.data || {}));
        } catch {
          appendFeed(eventType + " " + ev.data);
        }
        void refresh().catch((err) => appendFeed(err.message));
      });
    }
    eventSource.onerror = () => appendFeed("event stream disconnected");
  }

  saveBtn.addEventListener("click", async () => {
    try {
      await establishDashboardSession();
      appendFeed("dashboard session ready");
    } catch (err) {
      appendFeed(err && err.message ? err.message : String(err));
      return;
    }
    connectEvents();
    void refresh().catch((err) => appendFeed(err && err.message ? err.message : String(err)));
  });
  clearBtn.addEventListener("click", () => {
    tokenInput.value = "";
    if (eventSource) eventSource.close();
    appendFeed("token cleared (cookie session remains until ttl)");
  });

  connectEvents();
  void refresh().catch((err) => appendFeed(err && err.message ? err.message : String(err)));
  appendFeed("enter read token + Connect once to establish dashboard session");
})();`;
}
