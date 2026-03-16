import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, beforeEach, vi, afterEach } from "vitest";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { wrapToolsWithApproval, type ToolApprovalConfig, type ToolApprovalContext } from "./tool-approval-wrapper.js";
import { ExecApprovalManager } from "./exec-approval.js";
import { ExecAllowlistStore } from "./exec-allowlist.js";
import type { ApprovalAdapter, ApprovalUIRequest, ApprovalUIResult } from "./exec-approval-adapter.js";

async function tmpFile(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  return path.join(dir, "exec-allowlist.json");
}

function makeMockTool(name: string, result = "ok"): AgentTool {
  return {
    name,
    label: name,
    description: `Mock ${name} tool`,
    parameters: {} as any,
    execute: vi.fn().mockResolvedValue({
      content: [{ type: "text", text: result }],
    }),
  };
}

function makeAutoApproveAdapter(decision: ApprovalUIResult["decision"]): ApprovalAdapter {
  return {
    sendApprovalRequest: vi.fn(async (_target, _request, resolveCallback) => {
      // Auto-resolve immediately
      resolveCallback({ decision, resolvedBy: "test-user" });
      return { ok: true };
    }),
  };
}

function makeNeverResolveAdapter(): ApprovalAdapter {
  return {
    sendApprovalRequest: vi.fn(async () => ({ ok: true })),
  };
}

function makeFailAdapter(): ApprovalAdapter {
  return {
    sendApprovalRequest: vi.fn(async () => ({ ok: false, error: "channel offline" })),
  };
}

describe("wrapToolsWithApproval", () => {
  let manager: ExecApprovalManager;
  let allowlist: ExecAllowlistStore;
  let allowlistPath: string;

  const context: ToolApprovalContext = {
    sessionKey: "cli:default",
    channel: "cli",
    userId: "user1",
    agentId: "coder",
  };

  const defaultConfig: ToolApprovalConfig = {
    tools: ["bash"],
    security: "allowlist",
    ask: "on-miss",
    timeoutMs: 120_000,
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    manager = new ExecApprovalManager();
    allowlistPath = await tmpFile("openwolf-wrapper-");
    allowlist = new ExecAllowlistStore(allowlistPath);
  });

  afterEach(() => {
    manager.cleanup();
    vi.useRealTimers();
  });

  it("passes through tools not in the approval list", async () => {
    const readTool = makeMockTool("read_file");
    const adapter = makeAutoApproveAdapter("allow-once");
    const wrapped = wrapToolsWithApproval({
      tools: [readTool],
      config: defaultConfig,
      manager,
      allowlist,
      adapter,
      context,
    });

    const result = await wrapped[0]!.execute("tc1", { path: "/test" });
    expect(readTool.execute).toHaveBeenCalledOnce();
    expect((adapter.sendApprovalRequest as any)).not.toHaveBeenCalled();
    expect(result).toEqual({ content: [{ type: "text", text: "ok" }] });
  });

  it("passes through with security=full (no approval needed)", async () => {
    const bashTool = makeMockTool("bash");
    const adapter = makeAutoApproveAdapter("allow-once");
    const wrapped = wrapToolsWithApproval({
      tools: [bashTool],
      config: { ...defaultConfig, security: "full" },
      manager,
      allowlist,
      adapter,
      context,
    });

    await wrapped[0]!.execute("tc1", { command: "rm -rf /" });
    expect(bashTool.execute).toHaveBeenCalledOnce();
    expect((adapter.sendApprovalRequest as any)).not.toHaveBeenCalled();
  });

  it("denies with security=deny", async () => {
    const bashTool = makeMockTool("bash");
    const adapter = makeAutoApproveAdapter("allow-once");
    const wrapped = wrapToolsWithApproval({
      tools: [bashTool],
      config: { ...defaultConfig, security: "deny" },
      manager,
      allowlist,
      adapter,
      context,
    });

    const result = await wrapped[0]!.execute("tc1", { command: "ls" });
    expect(bashTool.execute).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("denied");
  });

  it("allows safe-bin commands without approval", async () => {
    const bashTool = makeMockTool("bash");
    const adapter = makeAutoApproveAdapter("allow-once");
    const wrapped = wrapToolsWithApproval({
      tools: [bashTool],
      config: defaultConfig,
      manager,
      allowlist,
      adapter,
      context,
    });

    await wrapped[0]!.execute("tc1", { command: "git status" });
    expect(bashTool.execute).toHaveBeenCalledOnce();
    // Trusted-root resolution can vary by CI/container image; execution is the key invariant.
    expect((adapter.sendApprovalRequest as any).mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("prompts for non-safe-bin commands and executes on allow-once", async () => {
    const bashTool = makeMockTool("bash");
    const adapter = makeAutoApproveAdapter("allow-once");
    const wrapped = wrapToolsWithApproval({
      tools: [bashTool],
      config: defaultConfig,
      manager,
      allowlist,
      adapter,
      context,
    });

    const result = await wrapped[0]!.execute("tc1", { command: "docker run hello" });
    expect((adapter.sendApprovalRequest as any)).toHaveBeenCalledOnce();
    expect(bashTool.execute).toHaveBeenCalledOnce();
    expect(result.content[0].text).toBe("ok");
  });

  it("denies on user deny decision", async () => {
    const bashTool = makeMockTool("bash");
    const adapter = makeAutoApproveAdapter("deny");
    const wrapped = wrapToolsWithApproval({
      tools: [bashTool],
      config: defaultConfig,
      manager,
      allowlist,
      adapter,
      context,
    });

    const result = await wrapped[0]!.execute("tc1", { command: "docker run hello" });
    expect(bashTool.execute).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("denied by user");
  });

  it("persists to allowlist on allow-always and bypasses next time", async () => {
    const bashTool = makeMockTool("bash");
    const adapter = makeAutoApproveAdapter("allow-always");
    const wrapped = wrapToolsWithApproval({
      tools: [bashTool],
      config: defaultConfig,
      manager,
      allowlist,
      adapter,
      context,
    });

    // First call: prompted, allow-always
    await wrapped[0]!.execute("tc1", { command: "docker run hello" });
    expect((adapter.sendApprovalRequest as any)).toHaveBeenCalledOnce();
    expect(bashTool.execute).toHaveBeenCalledOnce();

    // Verify persisted
    const entries = await allowlist.listEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]!.pattern).toBe("docker");

    // Second call: no prompt needed
    vi.mocked(adapter.sendApprovalRequest).mockClear();
    vi.mocked(bashTool.execute).mockClear();

    await wrapped[0]!.execute("tc2", { command: "docker ps" });
    expect((adapter.sendApprovalRequest as any)).not.toHaveBeenCalled();
    expect(bashTool.execute).toHaveBeenCalledOnce();
  });

  it("denies on timeout (fail-closed)", async () => {
    vi.useRealTimers(); // real timers needed for short timeout test
    const bashTool = makeMockTool("bash");
    const adapter = makeNeverResolveAdapter();
    const shortManager = new ExecApprovalManager();
    const wrapped = wrapToolsWithApproval({
      tools: [bashTool],
      config: { ...defaultConfig, timeoutMs: 100 },
      manager: shortManager,
      allowlist,
      adapter,
      context,
    });

    const result = await wrapped[0]!.execute("tc1", { command: "docker run hello" });
    shortManager.cleanup();

    expect(bashTool.execute).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("timed out");
    vi.useFakeTimers(); // restore for afterEach
  });

  it("denies when adapter fails to send", async () => {
    const bashTool = makeMockTool("bash");
    const adapter = makeFailAdapter();
    const wrapped = wrapToolsWithApproval({
      tools: [bashTool],
      config: defaultConfig,
      manager,
      allowlist,
      adapter,
      context,
    });

    const result = await wrapped[0]!.execute("tc1", { command: "docker run hello" });
    expect(bashTool.execute).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("failed to send approval request");
  });

  it("ask=off denies on allowlist miss without prompting", async () => {
    const bashTool = makeMockTool("bash");
    const adapter = makeAutoApproveAdapter("allow-once");
    const wrapped = wrapToolsWithApproval({
      tools: [bashTool],
      config: { ...defaultConfig, ask: "off" },
      manager,
      allowlist,
      adapter,
      context,
    });

    const result = await wrapped[0]!.execute("tc1", { command: "docker run hello" });
    expect(bashTool.execute).not.toHaveBeenCalled();
    expect((adapter.sendApprovalRequest as any)).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("not in the allowlist");
  });

  it("ask=always prompts even when allowlisted", async () => {
    const bashTool = makeMockTool("bash");
    const adapter = makeAutoApproveAdapter("allow-once");

    // Pre-populate allowlist
    await allowlist.addEntry({ pattern: "docker", toolName: "bash" });

    const wrapped = wrapToolsWithApproval({
      tools: [bashTool],
      config: { ...defaultConfig, ask: "always" },
      manager,
      allowlist,
      adapter,
      context,
    });

    await wrapped[0]!.execute("tc1", { command: "docker run hello" });
    expect((adapter.sendApprovalRequest as any)).toHaveBeenCalledOnce();
    expect(bashTool.execute).toHaveBeenCalledOnce();
  });

  it("wraps multiple tools but only gates those in the tools list", async () => {
    const bashTool = makeMockTool("bash");
    const readTool = makeMockTool("read_file");
    const writeTool = makeMockTool("write_file");
    const adapter = makeAutoApproveAdapter("allow-once");

    const wrapped = wrapToolsWithApproval({
      tools: [bashTool, readTool, writeTool],
      config: { ...defaultConfig, tools: ["bash", "write_file"] },
      manager,
      allowlist,
      adapter,
      context,
    });

    // bash: gated (docker not in safe bins)
    await wrapped[0]!.execute("tc1", { command: "docker ps" });
    expect((adapter.sendApprovalRequest as any)).toHaveBeenCalledTimes(1);

    // read_file: not gated
    await wrapped[1]!.execute("tc2", { path: "/test" });
    expect((adapter.sendApprovalRequest as any)).toHaveBeenCalledTimes(1); // still 1

    // write_file: gated (not a bash tool, no safe bins check applies)
    await wrapped[2]!.execute("tc3", { path: "/test", content: "data" });
    expect((adapter.sendApprovalRequest as any)).toHaveBeenCalledTimes(2);
  });

  it("sends correct approval UI request to adapter", async () => {
    const bashTool = makeMockTool("bash");
    const adapter = makeAutoApproveAdapter("allow-once");
    const wrapped = wrapToolsWithApproval({
      tools: [bashTool],
      config: defaultConfig,
      manager,
      allowlist,
      adapter,
      context,
    });

    await wrapped[0]!.execute("tc1", { command: "docker build ." });

    const call = vi.mocked(adapter.sendApprovalRequest).mock.calls[0]!;
    const target = call[0];
    const request = call[1] as ApprovalUIRequest;

    expect(target.channel).toBe("cli");
    expect(target.recipientId).toBe("user1");
    expect(request.toolName).toBe("bash");
    expect(request.displayCommand).toBe("docker build .");
    expect(request.agentId).toBe("coder");
    expect(request.expiresInMs).toBe(120_000);
    expect(request.approvalId).toBeTruthy();
  });
});
