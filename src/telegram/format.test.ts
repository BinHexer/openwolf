import { describe, expect, it } from "vitest";
import {
  isRenderableStreamingSeed,
  markdownToTelegramHtml,
  markdownToTelegramHtmlChunks,
  telegramHtmlToPlainText,
} from "./format.js";

describe("markdownToTelegramHtml", () => {
  it("renders basic markdown as telegram-safe html", () => {
    const html = markdownToTelegramHtml("Hello **bold** and [link](https://example.com)");
    expect(html).toContain("<b>bold</b>");
    expect(html).toContain('<a href="https://example.com">link</a>');
    expect(html).not.toContain("**bold**");
  });

  it("escapes raw html input", () => {
    const html = markdownToTelegramHtml("<b>unsafe</b>");
    expect(html).toContain("&lt;b&gt;unsafe&lt;/b&gt;");
  });

  it("renders list items without unsupported tags", () => {
    const html = markdownToTelegramHtml("- one\n- two");
    expect(html).toContain("• one");
    expect(html).toContain("• two");
    expect(html).not.toContain("<ul>");
  });
});

describe("telegramHtmlToPlainText", () => {
  it("strips html tags safely", () => {
    const plain = telegramHtmlToPlainText('<b>Hi</b> <a href="https://example.com">there</a>');
    expect(plain).toBe("Hi there");
  });
});

describe("markdownToTelegramHtmlChunks", () => {
  it("splits long markdown into html chunks", () => {
    const long = `**Title**\n\n${"line\n".repeat(200)}`;
    const chunks = markdownToTelegramHtmlChunks(long, 400);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 400)).toBe(true);
  });
});

describe("isRenderableStreamingSeed", () => {
  it("rejects punctuation-only seed text", () => {
    expect(isRenderableStreamingSeed("...")).toBe(false);
    expect(isRenderableStreamingSeed(" ..!? ")).toBe(false);
  });

  it("accepts normal seed text", () => {
    expect(isRenderableStreamingSeed("hey")).toBe(true);
    expect(isRenderableStreamingSeed("👋")).toBe(true);
  });
});
