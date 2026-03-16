import { describe, expect, it } from "vitest";
import {
  getOwnerDisplaySenderId,
  hmacOwnerDisplaySenderId,
  OWNER_DISPLAY_TRUNCATION,
} from "./owner-display.js";

describe("owner display sender obfuscation", () => {
  it("falls back to raw sender id when ownerDisplaySecret is missing", () => {
    expect(getOwnerDisplaySenderId({ senderId: "user-123" })).toBe("user-123");
    expect(getOwnerDisplaySenderId({
      senderId: "user-123",
      cfg: { security: { ownerDisplaySecret: "   " } },
    })).toBe("user-123");
  });

  it("returns deterministic truncated HMAC-SHA256 output", () => {
    const cfg = { security: { ownerDisplaySecret: "top-secret" } };
    const first = getOwnerDisplaySenderId({ senderId: "user-123", cfg });
    const second = getOwnerDisplaySenderId({ senderId: "user-123", cfg });
    expect(first).toBe(second);
    expect(first).toHaveLength(OWNER_DISPLAY_TRUNCATION);
    expect(first).toMatch(/^[a-f0-9]+$/);
  });

  it("supports deterministic custom truncation length", () => {
    const hash = hmacOwnerDisplaySenderId({
      senderId: "user-123",
      ownerDisplaySecret: "top-secret",
      truncation: 8,
    });
    expect(hash).toHaveLength(8);
    expect(hash).toMatch(/^[a-f0-9]+$/);
  });
});
