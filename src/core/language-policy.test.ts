import { describe, expect, it } from "vitest";
import { parseLanguageInput, resolveLanguagePolicy } from "./language-policy.js";
import type { SessionEntry } from "./session-store.js";

function makeSessionEntry(overrides: Partial<SessionEntry> = {}): SessionEntry {
  return {
    sessionId: "s1",
    profile: "coder",
    updatedAt: Date.now(),
    ...overrides,
  };
}

describe("language-policy", () => {
  it("normalizes language aliases", () => {
    expect(parseLanguageInput("german")).toEqual({ mode: "fixed", fixed: "de" });
    expect(parseLanguageInput("ENGLISH")).toEqual({ mode: "fixed", fixed: "en" });
  });

  it("prefers account fixed policy over session override", () => {
    const session = makeSessionEntry({
      languageOverride: { mode: "fixed", fixed: "fr", updatedAt: Date.now() },
    });
    const resolved = resolveLanguagePolicy({
      accountLanguage: { mode: "fixed", fixed: "de" },
      sessionEntry: session,
    });
    expect(resolved).toEqual({ mode: "fixed", fixed: "de", source: "account-fixed" });
  });

  it("uses session override when account is not fixed", () => {
    const session = makeSessionEntry({
      languageOverride: { mode: "fixed", fixed: "es", updatedAt: Date.now() },
    });
    const resolved = resolveLanguagePolicy({
      accountLanguage: { mode: "auto" },
      sessionEntry: session,
    });
    expect(resolved).toEqual({ mode: "fixed", fixed: "es", source: "session-override" });
  });

  it("falls back to auto when nothing is configured", () => {
    const resolved = resolveLanguagePolicy({});
    expect(resolved).toEqual({ mode: "auto", source: "fallback-auto" });
  });
});

