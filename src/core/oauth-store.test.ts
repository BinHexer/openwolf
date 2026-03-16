import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  loadOAuthCredentials,
  saveOAuthCredentials,
  deleteOAuthCredentials,
  isOAuthProvider,
  resolveOAuthApiKey,
  resolveOAuthDir,
  resolveCredentialsPath,
} from "./oauth-store.js";

// Mock the pi-ai OAuth registry
vi.mock("@mariozechner/pi-ai", () => {
  const mockProvider = {
    id: "anthropic",
    name: "Anthropic",
    login: vi.fn(),
    refreshToken: vi.fn(),
    getApiKey: vi.fn((creds: { access: string }) => creds.access),
    modifyModels: vi.fn(),
  };
  return {
    getOAuthProvider: vi.fn((id: string) =>
      id === "anthropic" ? mockProvider : undefined,
    ),
  };
});

// Re-import so we can access the mock
import { getOAuthProvider } from "@mariozechner/pi-ai";

async function tmpOAuthDir(): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-oauth-test-"));
}

describe("oauth-store", () => {
  describe("resolveOAuthDir / resolveCredentialsPath", () => {
    it("returns path under ~/.openwolf/oauth", () => {
      const dir = resolveOAuthDir();
      expect(dir).toContain(".openwolf");
      expect(dir).toContain("oauth");
    });

    it("returns json file for provider", () => {
      const p = resolveCredentialsPath("anthropic");
      expect(p).toContain("anthropic.json");
    });
  });

  describe("persistence (load/save/delete)", () => {
    let tmpDir: string;
    let origResolve: typeof resolveOAuthDir;

    beforeEach(async () => {
      tmpDir = await tmpOAuthDir();
      // Patch resolveOAuthDir to use tmpDir — we do this by patching the module
      // We'll use the paths directly instead
    });

    afterEach(async () => {
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it("returns null for missing file", async () => {
      // loadOAuthCredentials reads from ~/.openwolf/oauth/<id>.json
      // With a non-existent provider name, it should return null
      const result = await loadOAuthCredentials(
        `nonexistent-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
      expect(result).toBeNull();
    });

    it("roundtrips credentials via save + load", async () => {
      const providerId = `test-roundtrip-${Date.now()}`;
      const creds = {
        refresh: "ref-token",
        access: "acc-token",
        expires: Date.now() + 3600_000,
      };

      await saveOAuthCredentials(providerId, creds);
      const loaded = await loadOAuthCredentials(providerId);
      expect(loaded).toEqual(creds);

      // Cleanup
      await deleteOAuthCredentials(providerId);
    });

    it("delete removes the file and returns true", async () => {
      const providerId = `test-delete-${Date.now()}`;
      const creds = {
        refresh: "ref",
        access: "acc",
        expires: Date.now() + 3600_000,
      };

      await saveOAuthCredentials(providerId, creds);
      const deleted = await deleteOAuthCredentials(providerId);
      expect(deleted).toBe(true);

      const loaded = await loadOAuthCredentials(providerId);
      expect(loaded).toBeNull();
    });

    it("delete returns false for non-existent file", async () => {
      const result = await deleteOAuthCredentials(
        `no-such-provider-${Date.now()}`,
      );
      expect(result).toBe(false);
    });

    it("returns null for malformed JSON", async () => {
      const providerId = `test-malformed-${Date.now()}`;
      const dir = resolveOAuthDir();
      await fs.mkdir(dir, { recursive: true });
      const filePath = resolveCredentialsPath(providerId);
      await fs.writeFile(filePath, "not json{{{", "utf8");

      const loaded = await loadOAuthCredentials(providerId);
      expect(loaded).toBeNull();

      await fs.unlink(filePath);
    });

    it("returns null for invalid schema (missing fields)", async () => {
      const providerId = `test-schema-${Date.now()}`;
      const dir = resolveOAuthDir();
      await fs.mkdir(dir, { recursive: true });
      const filePath = resolveCredentialsPath(providerId);
      await fs.writeFile(filePath, JSON.stringify({ refresh: "ok" }), "utf8");

      const loaded = await loadOAuthCredentials(providerId);
      expect(loaded).toBeNull();

      await fs.unlink(filePath);
    });
  });

  describe("isOAuthProvider", () => {
    it("returns true for known OAuth provider", () => {
      expect(isOAuthProvider("anthropic")).toBe(true);
    });

    it("returns false for non-OAuth provider", () => {
      expect(isOAuthProvider("openai")).toBe(false);
    });

    it("returns false for empty string", () => {
      expect(isOAuthProvider("")).toBe(false);
    });
  });

  describe("resolveOAuthApiKey", () => {
    it("throws for unknown provider", async () => {
      await expect(resolveOAuthApiKey("unknown-provider")).rejects.toThrow(
        "not a known OAuth provider",
      );
    });

    it("throws when no credentials exist", async () => {
      // anthropic is mocked as a known provider, but no credentials file
      // We need to make sure no credentials file exists for this test
      const deletedAny = await deleteOAuthCredentials("anthropic");
      await expect(resolveOAuthApiKey("anthropic")).rejects.toThrow(
        "No OAuth credentials",
      );
    });

    it("returns API key from valid, non-expired credentials", async () => {
      const creds = {
        refresh: "ref-tok",
        access: "my-api-key",
        expires: Date.now() + 3600_000, // 1 hour from now
      };
      await saveOAuthCredentials("anthropic", creds);

      const key = await resolveOAuthApiKey("anthropic");
      expect(key).toBe("my-api-key");

      // Cleanup
      await deleteOAuthCredentials("anthropic");
    });

    it("refreshes expired credentials before returning key", async () => {
      const expiredCreds = {
        refresh: "ref-tok",
        access: "old-key",
        expires: Date.now() - 1000, // already expired
      };
      await saveOAuthCredentials("anthropic", expiredCreds);

      const provider = getOAuthProvider("anthropic")!;
      const refreshedCreds = {
        refresh: "new-ref",
        access: "new-key",
        expires: Date.now() + 3600_000,
      };
      (provider.refreshToken as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
        refreshedCreds,
      );

      const key = await resolveOAuthApiKey("anthropic");
      expect(key).toBe("new-key");
      expect(provider.refreshToken).toHaveBeenCalledWith(expiredCreds);

      // Verify refreshed creds were persisted
      const loaded = await loadOAuthCredentials("anthropic");
      expect(loaded).toEqual(refreshedCreds);

      // Cleanup
      await deleteOAuthCredentials("anthropic");
    });
  });
});
