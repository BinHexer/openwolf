import { describe, it, expect } from "vitest";
import { buildReplyHeaders, extractThreadId } from "./email-threading.js";
import type { EmailThreadInfo } from "./email-threading.js";

describe("buildReplyHeaders", () => {
  const base: EmailThreadInfo = {
    messageId: "<msg-1@example.com>",
    subject: "Hello World",
    from: "alice@example.com",
    to: "bob@example.com",
    date: new Date("2026-01-15T12:00:00Z"),
  };

  it("sets inReplyTo and references when original has no existing references", () => {
    const result = buildReplyHeaders(base);

    expect(result.inReplyTo).toBe("<msg-1@example.com>");
    expect(result.references).toBe("<msg-1@example.com>");
    expect(result.subject).toBe("Re: Hello World");
  });

  it("appends messageId to existing references chain", () => {
    const original: EmailThreadInfo = {
      ...base,
      messageId: "<msg-3@example.com>",
      references: ["<msg-1@example.com>", "<msg-2@example.com>"],
    };

    const result = buildReplyHeaders(original);

    expect(result.inReplyTo).toBe("<msg-3@example.com>");
    expect(result.references).toBe(
      "<msg-1@example.com> <msg-2@example.com> <msg-3@example.com>",
    );
    expect(result.subject).toBe("Re: Hello World");
  });

  it("preserves existing 'Re:' prefix (exact case)", () => {
    const original: EmailThreadInfo = {
      ...base,
      subject: "Re: Hello World",
    };

    const result = buildReplyHeaders(original);
    expect(result.subject).toBe("Re: Hello World");
  });

  it("preserves existing 'RE:' prefix (uppercase)", () => {
    const original: EmailThreadInfo = {
      ...base,
      subject: "RE: Hello World",
    };

    const result = buildReplyHeaders(original);
    expect(result.subject).toBe("RE: Hello World");
  });

  it("preserves existing 're:' prefix (lowercase)", () => {
    const original: EmailThreadInfo = {
      ...base,
      subject: "re: Hello World",
    };

    const result = buildReplyHeaders(original);
    expect(result.subject).toBe("re: Hello World");
  });
});

describe("extractThreadId", () => {
  it("returns first reference from references array", () => {
    const result = extractThreadId({
      messageId: "<msg-3@example.com>",
      inReplyTo: "<msg-2@example.com>",
      references: ["<msg-1@example.com>", "<msg-2@example.com>"],
    });

    expect(result).toBe("<msg-1@example.com>");
  });

  it("falls back to inReplyTo when references is absent", () => {
    const result = extractThreadId({
      messageId: "<msg-2@example.com>",
      inReplyTo: "<msg-1@example.com>",
    });

    expect(result).toBe("<msg-1@example.com>");
  });

  it("falls back to inReplyTo when references is empty", () => {
    const result = extractThreadId({
      messageId: "<msg-2@example.com>",
      inReplyTo: "<msg-1@example.com>",
      references: [],
    });

    expect(result).toBe("<msg-1@example.com>");
  });

  it("falls back to messageId when no references or inReplyTo", () => {
    const result = extractThreadId({
      messageId: "<msg-1@example.com>",
    });

    expect(result).toBe("<msg-1@example.com>");
  });

  it("returns undefined when all fields are absent", () => {
    const result = extractThreadId({});
    expect(result).toBeUndefined();
  });
});
