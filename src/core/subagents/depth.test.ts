import { describe, expect, it } from "vitest";
import { checkChildLimit, checkSpawnDepth, normalizeSpawnDepth } from "./depth.js";

describe("subagent depth", () => {
  it("normalizes invalid depth to zero", () => {
    expect(normalizeSpawnDepth(undefined)).toBe(0);
    expect(normalizeSpawnDepth(-10)).toBe(0);
    expect(normalizeSpawnDepth(2.9)).toBe(2);
  });

  it("allows spawn when next depth is within limit", () => {
    const result = checkSpawnDepth(1, 2);
    expect(result.ok).toBe(true);
    expect(result.nextDepth).toBe(2);
  });

  it("rejects spawn when next depth exceeds limit", () => {
    const result = checkSpawnDepth(2, 2);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/depth limit/i);
  });

  it("enforces child limit", () => {
    expect(checkChildLimit(4, 5).ok).toBe(true);
    const blocked = checkChildLimit(5, 5);
    expect(blocked.ok).toBe(false);
    expect(blocked.reason).toMatch(/child limit/i);
  });
});
