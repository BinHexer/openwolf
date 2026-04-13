import { describe, it, expect } from "vitest";
import {
  REDACTED,
  maskToken,
  isSensitiveKey,
  redactObject,
  redactText,
  redactForLogging,
} from "./redact.js";

describe("maskToken", () => {
  it("returns REDACTED for short tokens", () => {
    expect(maskToken("abc")).toBe(REDACTED);
    expect(maskToken("short-key-1234")).toBe(REDACTED);
  });

  it("masks long tokens keeping first 6 and last 4", () => {
    const token = "sk-abcdefghijklmnopqrstuvwxyz";
    expect(maskToken(token)).toBe("sk-abc...wxyz");
  });

  it("uses custom minLength", () => {
    expect(maskToken("12345678", 5)).toBe("123456...5678");
  });
});

describe("isSensitiveKey", () => {
  it("detects sensitive keys", () => {
    expect(isSensitiveKey("apiKey")).toBe(true);
    expect(isSensitiveKey("API_KEY")).toBe(true);
    expect(isSensitiveKey("accessToken")).toBe(true);
    expect(isSensitiveKey("password")).toBe(true);
    expect(isSensitiveKey("client_secret")).toBe(true);
    expect(isSensitiveKey("authorization")).toBe(true);
    expect(isSensitiveKey("credential")).toBe(true);
  });

  it("does not flag non-sensitive keys", () => {
    expect(isSensitiveKey("name")).toBe(false);
    expect(isSensitiveKey("url")).toBe(false);
    expect(isSensitiveKey("count")).toBe(false);
  });

  it("respects whitelist for token-budget keys", () => {
    expect(isSensitiveKey("maxTokens")).toBe(false);
    expect(isSensitiveKey("maxOutputTokens")).toBe(false);
    expect(isSensitiveKey("maxInputTokens")).toBe(false);
    expect(isSensitiveKey("contextTokens")).toBe(false);
    expect(isSensitiveKey("tokenCount")).toBe(false);
    expect(isSensitiveKey("tokenBudget")).toBe(false);
    expect(isSensitiveKey("totalTokens")).toBe(false);
  });

  it("accepts custom whitelist", () => {
    const custom = new Set(["mytoken"]);
    expect(isSensitiveKey("myToken", custom)).toBe(false);
    // accessToken ends with "token" so it matches the pattern, and is not in custom whitelist
    expect(isSensitiveKey("accessToken", custom)).toBe(true);
  });
});

describe("redactObject", () => {
  it("redacts sensitive keys in flat objects", () => {
    const obj = { name: "bot", apiKey: "secret-123-value" };
    const result = redactObject(obj);
    expect(result.name).toBe("bot");
    expect(result.apiKey).toBe(REDACTED);
  });

  it("redacts nested objects", () => {
    const obj = { config: { database: { password: "super-secret-password-123" } } };
    const result = redactObject(obj);
    expect(result.config.database.password).toBe("super-...-123");
  });

  it("redacts inside arrays", () => {
    const obj = { items: [{ token: "value" }, { name: "ok" }] };
    const result = redactObject(obj);
    expect(result.items[0].token).toBe(REDACTED);
    expect(result.items[1].name).toBe("ok");
  });

  it("does not mutate the original", () => {
    const obj = { apiKey: "my-key" };
    redactObject(obj);
    expect(obj.apiKey).toBe("my-key");
  });

  it("handles primitives and null", () => {
    expect(redactObject(null)).toBe(null);
    expect(redactObject(undefined)).toBe(undefined);
    expect(redactObject(42)).toBe(42);
    expect(redactObject("hello")).toBe("hello");
  });

  it("preserves whitelisted token keys", () => {
    const obj = { maxTokens: 4096, apiKey: "secret" };
    const result = redactObject(obj);
    expect(result.maxTokens).toBe(4096);
    expect(result.apiKey).toBe(REDACTED);
  });
});

describe("redactText", () => {
  it("redacts env-var-style assignments", () => {
    const text = 'API_KEY=sk-abcdefghijklmnopqrstuvwxyz';
    const result = redactText(text);
    expect(result).not.toContain("abcdefghijklmnopqrstuvwxyz");
    expect(result).toContain("...");
  });

  it("redacts JSON field values", () => {
    const text = '{"apiKey": "sk-abcdefghijklmnopqrstuvwxyz"}';
    const result = redactText(text);
    expect(result).not.toContain("abcdefghijklmnopqrstuvwxyz");
  });

  it("redacts Bearer tokens", () => {
    const text = "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature";
    const result = redactText(text);
    expect(result).not.toContain("eyJhbGciOiJIUzI1NiJ9.payload.signature");
    expect(result).toContain("...");
  });

  it("redacts sk- prefixed keys", () => {
    const text = "Using key sk-abcdefghijklmnop1234";
    const result = redactText(text);
    expect(result).not.toContain("sk-abcdefghijklmnop1234");
    expect(result).toContain("sk-abc");
  });

  it("redacts ghp_ tokens", () => {
    const fixtureToken = "ghp_" + "aBcDeFgHiJkLmNoPqRsT1234567890";
    const text = `token: ${fixtureToken}`;
    const result = redactText(text);
    expect(result).not.toContain(fixtureToken);
  });

  it("redacts github_pat_ tokens", () => {
    const fixtureToken = "github_pat_" + "aBcDeFgHiJkLmNoPqRsT1234";
    const text = `GITHUB_TOKEN=${fixtureToken}`;
    const result = redactText(text);
    expect(result).not.toContain(fixtureToken);
  });

  it("redacts PEM private keys", () => {
    const text = `-----BEGIN RSA ${"PRIVATE"} KEY-----
MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/yGaF
-----END RSA ${"PRIVATE"} KEY-----`;
    const result = redactText(text);
    expect(result).toBe(REDACTED);
  });

  it("leaves non-sensitive text untouched", () => {
    const text = "Hello world, this is a normal message.";
    expect(redactText(text)).toBe(text);
  });
});

describe("redactForLogging", () => {
  it("redacts objects: deep walk + JSON stringify + text sweep", () => {
    const obj = { name: "bot", apiKey: "sk-abcdefghijklmnopqrstuvwxyz" };
    const result = redactForLogging(obj);
    expect(result).toContain('"name": "bot"');
    expect(result).not.toContain("abcdefghijklmnopqrstuvwxyz");
  });

  it("redacts plain strings", () => {
    const result = redactForLogging("Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature");
    expect(result).not.toContain("eyJhbGciOiJIUzI1NiJ9.payload.signature");
  });

  it("handles non-string primitives", () => {
    expect(redactForLogging(42)).toBe("42");
    expect(redactForLogging(null)).toBe("null");
    expect(redactForLogging(true)).toBe("true");
  });
});
