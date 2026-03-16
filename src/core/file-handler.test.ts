import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractFileTags, stripFileTags, isLongResponse, saveAsAttachment, guessMimeType } from "./file-handler.js";

async function tmpDir(prefix: string): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe("extractFileTags", () => {
  it("extracts single file tag", () => {
    const text = "Here is a file: [send_file: /tmp/report.pdf]";
    const tags = extractFileTags(text);
    expect(tags).toHaveLength(1);
    expect(tags[0]!.path).toBe("/tmp/report.pdf");
    expect(tags[0]!.start).toBe(16);
    expect(tags[0]!.end).toBe(44);
  });

  it("extracts multiple file tags", () => {
    const text = "[send_file: /a.txt] some text [send_file: /b.png]";
    const tags = extractFileTags(text);
    expect(tags).toHaveLength(2);
    expect(tags[0]!.path).toBe("/a.txt");
    expect(tags[1]!.path).toBe("/b.png");
  });

  it("returns empty array when no tags found", () => {
    const tags = extractFileTags("no tags here");
    expect(tags).toEqual([]);
  });

  it("handles tags with extra whitespace", () => {
    const tags = extractFileTags("[send_file:   /path/to/file.md   ]");
    expect(tags).toHaveLength(1);
    expect(tags[0]!.path).toBe("/path/to/file.md");
  });

  it("returns empty array for empty string", () => {
    expect(extractFileTags("")).toEqual([]);
  });
});

describe("stripFileTags", () => {
  it("removes all file tags", () => {
    const text = "Hello [send_file: /a.txt] world [send_file: /b.png] end";
    const stripped = stripFileTags(text);
    expect(stripped).toBe("Hello  world  end");
  });

  it("trims surrounding whitespace", () => {
    const text = "  [send_file: /a.txt]  ";
    const stripped = stripFileTags(text);
    expect(stripped).toBe("");
  });

  it("returns original text when no tags", () => {
    const text = "no tags here";
    expect(stripFileTags(text)).toBe("no tags here");
  });
});

describe("isLongResponse", () => {
  it("returns false for short text", () => {
    expect(isLongResponse("short")).toBe(false);
  });

  it("returns true for text exceeding default threshold", () => {
    const longText = "x".repeat(4001);
    expect(isLongResponse(longText)).toBe(true);
  });

  it("returns false for text at exact threshold", () => {
    const exactText = "x".repeat(4000);
    expect(isLongResponse(exactText)).toBe(false);
  });

  it("respects custom threshold", () => {
    expect(isLongResponse("hello", 3)).toBe(true);
    expect(isLongResponse("hi", 3)).toBe(false);
  });
});

describe("saveAsAttachment", () => {
  it("creates file with provided content", async () => {
    const dir = await tmpDir("openwolf-attach-");
    const filePath = await saveAsAttachment("# Report\nDone.", dir, "report.md");
    expect(filePath).toBe(path.join(dir, "report.md"));
    const content = await fs.readFile(filePath, "utf8");
    expect(content).toBe("# Report\nDone.");
  });

  it("generates filename when not provided", async () => {
    const dir = await tmpDir("openwolf-attach-");
    const filePath = await saveAsAttachment("content", dir);
    expect(path.basename(filePath)).toMatch(/^response-\d+\.md$/);
    const content = await fs.readFile(filePath, "utf8");
    expect(content).toBe("content");
  });

  it("creates directory recursively if it does not exist", async () => {
    const base = await tmpDir("openwolf-attach-");
    const nested = path.join(base, "sub", "dir");
    const filePath = await saveAsAttachment("text", nested, "test.md");
    expect(await fs.readFile(filePath, "utf8")).toBe("text");
  });
});

describe("guessMimeType", () => {
  it("returns correct MIME types for known extensions", () => {
    expect(guessMimeType("/path/file.md")).toBe("text/markdown");
    expect(guessMimeType("file.txt")).toBe("text/plain");
    expect(guessMimeType("data.json")).toBe("application/json");
    expect(guessMimeType("image.png")).toBe("image/png");
    expect(guessMimeType("photo.jpg")).toBe("image/jpeg");
    expect(guessMimeType("photo.jpeg")).toBe("image/jpeg");
    expect(guessMimeType("anim.gif")).toBe("image/gif");
    expect(guessMimeType("doc.pdf")).toBe("application/pdf");
    expect(guessMimeType("song.mp3")).toBe("audio/mpeg");
    expect(guessMimeType("video.mp4")).toBe("video/mp4");
    expect(guessMimeType("page.html")).toBe("text/html");
    expect(guessMimeType("style.css")).toBe("text/css");
    expect(guessMimeType("script.js")).toBe("application/javascript");
    expect(guessMimeType("module.ts")).toBe("text/typescript");
    expect(guessMimeType("data.csv")).toBe("text/csv");
    expect(guessMimeType("feed.xml")).toBe("application/xml");
    expect(guessMimeType("archive.zip")).toBe("application/zip");
    expect(guessMimeType("archive.tar")).toBe("application/x-tar");
    expect(guessMimeType("archive.gz")).toBe("application/gzip");
  });

  it("returns octet-stream for unknown extensions", () => {
    expect(guessMimeType("file.xyz")).toBe("application/octet-stream");
    expect(guessMimeType("file")).toBe("application/octet-stream");
  });

  it("handles uppercase extensions", () => {
    expect(guessMimeType("FILE.PNG")).toBe("image/png");
    expect(guessMimeType("FILE.PDF")).toBe("application/pdf");
  });
});
