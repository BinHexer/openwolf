import { describe, expect, it } from "vitest";
import path from "node:path";
import {
  isDelegateProvider,
  buildClaudeArgs,
  buildCodexArgs,
  sanitizeDelegateEnv,
  type DelegateConfig,
} from "./cli-delegate.js";

function expectFlagWithValue(args: string[], flag: string, value: string): void {
  const idx = args.indexOf(flag);
  expect(idx).toBeGreaterThan(-1);
  expect(args[idx + 1]).toBe(value);
}

function getPathValue(env: NodeJS.ProcessEnv): string {
  return env.PATH ?? env.Path ?? "";
}

describe("cli-delegate", () => {
  describe("isDelegateProvider", () => {
    it("returns true for claude-cli", () => {
      expect(isDelegateProvider("claude-cli")).toBe(true);
    });

    it("returns true for codex-cli", () => {
      expect(isDelegateProvider("codex-cli")).toBe(true);
    });

    it("returns false for regular providers", () => {
      expect(isDelegateProvider("openai")).toBe(false);
      expect(isDelegateProvider("anthropic")).toBe(false);
      expect(isDelegateProvider("openrouter")).toBe(false);
    });

    it("returns false for empty string", () => {
      expect(isDelegateProvider("")).toBe(false);
    });
  });

  describe("buildClaudeArgs", () => {
    const base: DelegateConfig = {
      provider: "claude-cli",
      workingDirectory: "/tmp/test",
    };

    it("builds minimal args with legacy dangerous default", () => {
      const args = buildClaudeArgs(base, "hello");
      expect(args).toContain("--dangerously-skip-permissions");
      expect(args).not.toContain("--permission-mode");
      expect(args).toContain("--output-format");
      expect(args).toContain("stream-json");
      expect(args).toContain("-p");
      expect(args[args.length - 1]).toBe("hello");
    });

    it("maps always-ask mode to permission-mode default", () => {
      const args = buildClaudeArgs({ ...base, claude: { mode: "always-ask" } }, "test");
      expectFlagWithValue(args, "--permission-mode", "default");
      expect(args).not.toContain("--dangerously-skip-permissions");
    });

    it("maps auto-edit mode to permission-mode acceptEdits", () => {
      const args = buildClaudeArgs({ ...base, claude: { mode: "auto-edit" } }, "test");
      expectFlagWithValue(args, "--permission-mode", "acceptEdits");
      expect(args).not.toContain("--dangerously-skip-permissions");
    });

    it("maps plan mode to permission-mode plan", () => {
      const args = buildClaudeArgs({ ...base, claude: { mode: "plan" } }, "test");
      expectFlagWithValue(args, "--permission-mode", "plan");
      expect(args).not.toContain("--dangerously-skip-permissions");
    });

    it("maps dangerous mode to dangerously-skip-permissions", () => {
      const args = buildClaudeArgs({ ...base, claude: { mode: "dangerous" } }, "test");
      expect(args).toContain("--dangerously-skip-permissions");
      expect(args).not.toContain("--permission-mode");
    });

    it("includes model when specified", () => {
      const args = buildClaudeArgs({ ...base, model: "claude-sonnet-4-5" }, "test");
      expectFlagWithValue(args, "--model", "claude-sonnet-4-5");
    });

    it("includes -c for continue session fallback", () => {
      const args = buildClaudeArgs({ ...base, continueSession: true }, "test");
      expect(args).toContain("-c");
    });

    it("uses resumeArgs when continueSession is true", () => {
      const args = buildClaudeArgs({
        ...base,
        continueSession: true,
        claude: { resumeArgs: ["--permission-mode", "default", "--resume", "abc"] },
      }, "test");
      expect(args.slice(0, 4)).toEqual(["--permission-mode", "default", "--resume", "abc"]);
      expect(args).not.toContain("-c");
    });

    it("prefers resumeArgs over args when continueSession is true", () => {
      const args = buildClaudeArgs({
        ...base,
        continueSession: true,
        claude: {
          args: ["--permission-mode", "default"],
          resumeArgs: ["--permission-mode", "plan"],
        },
      }, "test");
      expect(args[0]).toBe("--permission-mode");
      expect(args[1]).toBe("plan");
    });

    it("uses args as base when provided", () => {
      const args = buildClaudeArgs({
        ...base,
        claude: { mode: "dangerous", args: ["--permission-mode", "default"] },
      }, "test");
      expect(args.slice(0, 2)).toEqual(["--permission-mode", "default"]);
      expect(args).not.toContain("--dangerously-skip-permissions");
    });

    it("appends extraArgs after base args", () => {
      const args = buildClaudeArgs({
        ...base,
        claude: { args: ["--permission-mode", "default"], extraArgs: ["--debug"] },
      }, "test");
      expect(args).toContain("--debug");
      expect(args.indexOf("--debug")).toBeGreaterThan(args.indexOf("--permission-mode"));
    });

    it("includes max-turns", () => {
      const args = buildClaudeArgs({ ...base, maxTurns: 10 }, "test");
      expectFlagWithValue(args, "--max-turns", "10");
    });

    it("includes max-budget-usd", () => {
      const args = buildClaudeArgs({ ...base, maxBudgetUsd: 5 }, "test");
      expectFlagWithValue(args, "--max-budget-usd", "5");
    });

    it("includes allowedTools", () => {
      const args = buildClaudeArgs(
        { ...base, allowedTools: ["Bash", "Read", "Write"] },
        "test",
      );
      expectFlagWithValue(args, "--allowedTools", "Bash,Read,Write");
    });

    it("includes system prompt", () => {
      const args = buildClaudeArgs({ ...base, systemPrompt: "Be helpful." }, "test");
      expectFlagWithValue(args, "--append-system-prompt", "Be helpful.");
    });

    it("omits stream-json when streaming is false", () => {
      const args = buildClaudeArgs({ ...base, streaming: false }, "test");
      expect(args).not.toContain("--output-format");
      expect(args).not.toContain("stream-json");
    });
  });

  describe("buildCodexArgs", () => {
    const base: DelegateConfig = {
      provider: "codex-cli",
      workingDirectory: "/tmp/test",
    };

    it("builds minimal args with legacy dangerous default", () => {
      const args = buildCodexArgs(base, "hello");
      expect(args[0]).toBe("exec");
      expect(args).toContain("--skip-git-repo-check");
      expect(args).toContain("--dangerously-bypass-approvals-and-sandbox");
      expect(args).toContain("--json");
      expect(args[args.length - 1]).toBe("hello");
    });

    it("maps always-ask mode", () => {
      const args = buildCodexArgs({ ...base, codex: { mode: "always-ask" } }, "test");
      expectFlagWithValue(args, "--sandbox", "workspace-write");
      expect(args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    });

    it("maps auto-edit mode", () => {
      const args = buildCodexArgs({ ...base, codex: { mode: "auto-edit" } }, "test");
      expect(args).toContain("--full-auto");
      expect(args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    });

    it("maps plan mode", () => {
      const args = buildCodexArgs({ ...base, codex: { mode: "plan" } }, "test");
      expectFlagWithValue(args, "--sandbox", "read-only");
      expect(args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    });

    it("maps dangerous mode", () => {
      const args = buildCodexArgs({ ...base, codex: { mode: "dangerous" } }, "test");
      expect(args).toContain("--dangerously-bypass-approvals-and-sandbox");
    });

    it("includes model when specified", () => {
      const args = buildCodexArgs({ ...base, model: "gpt-5.3-codex" }, "test");
      expectFlagWithValue(args, "--model", "gpt-5.3-codex");
    });

    it("includes exec resume --last for continue session fallback", () => {
      const args = buildCodexArgs({ ...base, continueSession: true }, "test");
      expect(args[1]).toBe("resume");
      expect(args[2]).toBe("--last");
    });

    it("uses resumeArgs when continueSession is true", () => {
      const args = buildCodexArgs({
        ...base,
        continueSession: true,
        codex: { resumeArgs: ["exec", "--sandbox", "workspace-write"] },
      }, "test");
      expect(args.slice(0, 3)).toEqual(["exec", "--sandbox", "workspace-write"]);
      expect(args[1]).not.toBe("resume");
    });

    it("prefers resumeArgs over args when continueSession is true", () => {
      const args = buildCodexArgs({
        ...base,
        continueSession: true,
        codex: {
          args: ["exec", "--sandbox", "workspace-write"],
          resumeArgs: ["exec", "--sandbox", "read-only"],
        },
      }, "test");
      expect(args.slice(0, 3)).toEqual(["exec", "--sandbox", "read-only"]);
    });

    it("uses args as base when provided", () => {
      const args = buildCodexArgs({
        ...base,
        codex: { mode: "dangerous", args: ["exec", "--sandbox", "workspace-write"] },
      }, "test");
      expect(args.slice(0, 3)).toEqual(["exec", "--sandbox", "workspace-write"]);
      expect(args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    });

    it("appends extraArgs after base args", () => {
      const args = buildCodexArgs({
        ...base,
        codex: { args: ["exec", "--sandbox", "workspace-write"], extraArgs: ["--color", "never"] },
      }, "test");
      expect(args).toContain("--color");
      expect(args.indexOf("--color")).toBeGreaterThan(args.indexOf("--sandbox"));
    });

    it("applies continue fallback when custom args are set without resumeArgs", () => {
      const args = buildCodexArgs({
        ...base,
        continueSession: true,
        codex: { args: ["exec", "--sandbox", "workspace-write"] },
      }, "test");
      expect(args[1]).toBe("resume");
      expect(args[2]).toBe("--last");
    });

    it("does not include resume when continueSession is false", () => {
      const args = buildCodexArgs({ ...base, continueSession: false }, "test");
      expect(args).not.toContain("resume");
      expect(args).not.toContain("--last");
    });
  });

  describe("sanitizeDelegateEnv", () => {
    it("sanitizes PATH by dropping relative entries and de-duplicating", () => {
      const absoluteA = process.platform === "win32" ? "C:\\Windows\\System32" : "/usr/bin";
      const absoluteB = process.platform === "win32" ? "C:\\Program Files\\nodejs" : "/usr/local/bin";
      const sourceEnv: NodeJS.ProcessEnv = {
        PATH: [
          ".",
          "./bin",
          absoluteA,
          absoluteB,
          absoluteA,
          "",
        ].join(path.delimiter),
        HOME: "/tmp/home",
      };

      const sanitized = sanitizeDelegateEnv(sourceEnv);
      expect(getPathValue(sanitized)).toBe([absoluteA, absoluteB].join(path.delimiter));
    });

    it("removes dangerous loader/runtime env keys and protected OpenWolf credentials", () => {
      const sourceEnv: NodeJS.ProcessEnv = {
        PATH: process.platform === "win32" ? "C:\\Windows\\System32" : "/usr/bin",
        NODE_OPTIONS: "--require ./evil.js",
        LD_PRELOAD: "/tmp/injected.so",
        OPENWOLF_CONTROL_TOKEN: "secret-123",
        OPENWOLF_OPENAI_API_KEY: "secret-key",
        OPENAI_API_KEY: "keep-this",
      };

      const sanitized = sanitizeDelegateEnv(sourceEnv);
      expect(sanitized.NODE_OPTIONS).toBeUndefined();
      expect(sanitized.LD_PRELOAD).toBeUndefined();
      expect(sanitized.OPENWOLF_CONTROL_TOKEN).toBeUndefined();
      expect(sanitized.OPENWOLF_OPENAI_API_KEY).toBeUndefined();
      expect(sanitized.OPENAI_API_KEY).toBe("keep-this");
    });

    it("falls back to a safe default PATH when input PATH has no absolute entries", () => {
      const sourceEnv: NodeJS.ProcessEnv = {
        PATH: [".", "./bin", "../scripts"].join(path.delimiter),
      };

      const sanitized = sanitizeDelegateEnv(sourceEnv);
      expect(getPathValue(sanitized).length).toBeGreaterThan(0);
      expect(getPathValue(sanitized)).not.toContain(`.${path.delimiter}`);
    });
  });
});
