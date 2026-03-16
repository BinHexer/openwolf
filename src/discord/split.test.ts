import { describe, it, expect } from "vitest";
import { splitDiscord } from "./split.js";

describe("splitDiscord", () => {
  it("returns (empty) for empty string", () => {
    expect(splitDiscord("")).toEqual(["(empty)"]);
  });

  it("returns text as-is when under limit", () => {
    expect(splitDiscord("Hello world")).toEqual(["Hello world"]);
  });

  it("returns text at exactly the limit", () => {
    const text = "a".repeat(2000);
    expect(splitDiscord(text)).toEqual([text]);
  });

  it("splits on paragraph break", () => {
    const p1 = "a".repeat(1000);
    const p2 = "b".repeat(1200);
    const text = `${p1}\n\n${p2}`;
    const chunks = splitDiscord(text);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toBe(p1);
    expect(chunks[1]).toBe(p2);
  });

  it("splits on line break when no paragraph break", () => {
    const l1 = "a".repeat(1500);
    const l2 = "b".repeat(800);
    const text = `${l1}\n${l2}`;
    const chunks = splitDiscord(text);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toBe(l1);
    expect(chunks[1]).toBe(l2);
  });

  it("force-splits very long lines", () => {
    const text = "a".repeat(4500);
    const chunks = splitDiscord(text);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(2000);
    }
  });

  it("handles markdown code fence spanning split", () => {
    // Use a smaller limit to reliably test fence handling
    const code = "x".repeat(80);
    const text = `Before\n\`\`\`ts\n${code}\nmore code\n\`\`\`\nAfter`;
    const chunks = splitDiscord(text, 60);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    // Find the chunk that opens the fence but doesn't close it
    const fenceOpener = chunks.findIndex((c) => c.includes("```ts") && c.endsWith("```"));
    expect(fenceOpener).toBeGreaterThanOrEqual(0);
    // Next chunk should reopen with lang tag
    if (fenceOpener < chunks.length - 1) {
      expect(chunks[fenceOpener + 1]).toMatch(/^```ts/);
    }
  });

  it("does not add fence markers when fence is closed", () => {
    const text = "```ts\ncode\n```\n\n" + "a".repeat(1800);
    const chunks = splitDiscord(text);
    // The code block is properly closed, no extra markers needed
    expect(chunks[0]).not.toMatch(/```\n```/);
  });

  it("respects custom maxLen", () => {
    const text = "a".repeat(200);
    const chunks = splitDiscord(text, 50);
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(50);
    }
  });
});
