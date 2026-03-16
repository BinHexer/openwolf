import { describe, expect, it } from "vitest";
import { sanitizeForPromptLiteral } from "./sanitize-for-prompt.js";

describe("sanitizeForPromptLiteral", () => {
  it("removes control characters", () => {
    const value = "path\nwith\rcontrol\u0000chars";
    expect(sanitizeForPromptLiteral(value)).toBe("pathwithcontrolchars");
  });

  it("removes format characters (bidi / zero-width)", () => {
    const value = "safe\u202Etext\u200B";
    expect(sanitizeForPromptLiteral(value)).toBe("safetext");
  });

  it("keeps normal printable text", () => {
    const value = "/Users/dev/workspace";
    expect(sanitizeForPromptLiteral(value)).toBe(value);
  });
});
