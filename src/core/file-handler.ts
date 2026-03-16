import fs from "node:fs/promises";
import path from "node:path";

const SEND_FILE_REGEX = /\[send_file:\s*(.+?)\]/g;
const LONG_RESPONSE_THRESHOLD = 4000;

export function extractFileTags(text: string): Array<{ path: string; start: number; end: number }> {
  const results: Array<{ path: string; start: number; end: number }> = [];
  const re = new RegExp(SEND_FILE_REGEX.source, SEND_FILE_REGEX.flags);
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    results.push({ path: match[1]!.trim(), start: match.index, end: match.index + match[0].length });
  }
  return results;
}

export function stripFileTags(text: string): string {
  return text.replace(new RegExp(SEND_FILE_REGEX.source, SEND_FILE_REGEX.flags), "").trim();
}

export function isLongResponse(text: string, threshold = LONG_RESPONSE_THRESHOLD): boolean {
  return text.length > threshold;
}

export async function saveAsAttachment(text: string, dir: string, filename?: string): Promise<string> {
  await fs.mkdir(dir, { recursive: true });
  const name = filename || `response-${Date.now()}.md`;
  const filePath = path.join(dir, name);
  await fs.writeFile(filePath, text, "utf8");
  return filePath;
}

export function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const mimeMap: Record<string, string> = {
    ".md": "text/markdown",
    ".txt": "text/plain",
    ".json": "application/json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".pdf": "application/pdf",
    ".mp3": "audio/mpeg",
    ".mp4": "video/mp4",
    ".html": "text/html",
    ".css": "text/css",
    ".js": "application/javascript",
    ".ts": "text/typescript",
    ".csv": "text/csv",
    ".xml": "application/xml",
    ".zip": "application/zip",
    ".tar": "application/x-tar",
    ".gz": "application/gzip",
  };
  return mimeMap[ext] ?? "application/octet-stream";
}
