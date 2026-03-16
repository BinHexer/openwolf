import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyHubChallenge, verifySignature, ReplayDetector } from "./webhook.js";

describe("verifyHubChallenge", () => {
  it("returns challenge when mode=subscribe and token matches", () => {
    const result = verifyHubChallenge(
      { "hub.mode": "subscribe", "hub.verify_token": "my-secret", "hub.challenge": "challenge123" },
      "my-secret",
    );
    expect(result).toBe("challenge123");
  });

  it("returns null when verify_token does not match", () => {
    const result = verifyHubChallenge(
      { "hub.mode": "subscribe", "hub.verify_token": "wrong-token", "hub.challenge": "challenge123" },
      "my-secret",
    );
    expect(result).toBeNull();
  });

  it("returns null when mode is not subscribe", () => {
    const result = verifyHubChallenge(
      { "hub.mode": "unsubscribe", "hub.verify_token": "my-secret", "hub.challenge": "challenge123" },
      "my-secret",
    );
    expect(result).toBeNull();
  });

  it("returns null when challenge is missing", () => {
    const result = verifyHubChallenge(
      { "hub.mode": "subscribe", "hub.verify_token": "my-secret" },
      "my-secret",
    );
    expect(result).toBeNull();
  });
});

describe("verifySignature", () => {
  const appSecret = "test-app-secret";
  const body = '{"object":"whatsapp_business_account","entry":[]}';

  it("verifies a valid SHA-256 signature", () => {
    const expected = crypto.createHmac("sha256", appSecret).update(body).digest("hex");
    const signature = `sha256=${expected}`;
    expect(verifySignature(body, signature, appSecret)).toBe(true);
  });

  it("rejects an invalid SHA-256 signature", () => {
    const signature = `sha256=${"a".repeat(64)}`;
    expect(verifySignature(body, signature, appSecret)).toBe(false);
  });

  it("verifies a valid SHA-1 signature (fallback)", () => {
    const expected = crypto.createHmac("sha1", appSecret).update(body).digest("hex");
    const signature = `sha1=${expected}`;
    expect(verifySignature(body, signature, appSecret)).toBe(true);
  });

  it("rejects an invalid SHA-1 signature", () => {
    const signature = `sha1=${"b".repeat(40)}`;
    expect(verifySignature(body, signature, appSecret)).toBe(false);
  });

  it("rejects when signature is undefined", () => {
    expect(verifySignature(body, undefined, appSecret)).toBe(false);
  });

  it("rejects when signature has unknown prefix", () => {
    expect(verifySignature(body, "md5=abc123", appSecret)).toBe(false);
  });
});

describe("ReplayDetector", () => {
  it("detects duplicate requests", () => {
    const detector = new ReplayDetector();
    const sig = "sha256=abc";
    const hash = "def";

    expect(detector.isDuplicate(sig, hash)).toBe(false);
    expect(detector.isDuplicate(sig, hash)).toBe(true);
  });

  it("treats different signatures as unique", () => {
    const detector = new ReplayDetector();
    expect(detector.isDuplicate("sig1", "hash1")).toBe(false);
    expect(detector.isDuplicate("sig2", "hash2")).toBe(false);
  });

  it("evicts old entries after maxAge", async () => {
    // Use a very short maxAge for testing
    const detector = new ReplayDetector(50, 10_000);
    expect(detector.isDuplicate("sig", "hash")).toBe(false);

    // Wait for entries to expire
    await new Promise<void>((resolve) => setTimeout(resolve, 100));

    // After expiry and cleanup triggered by new insert, old entry should be gone
    // Note: cleanup happens on next isDuplicate call
    expect(detector.isDuplicate("sig-new", "hash-new")).toBe(false);
    // The original entry should have been cleaned up
    expect(detector.isDuplicate("sig", "hash")).toBe(false);
  });
});
