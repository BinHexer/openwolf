import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import net from "node:net";
import dns from "node:dns/promises";

const WebFetchParams = Type.Object({
  url: Type.String({ description: "URL to fetch content from." }),
  maxChars: Type.Optional(
    Type.Number({ description: "Maximum characters to return. Default: 50000.", minimum: 1000, maximum: 200000 }),
  ),
});
type WebFetchParams = Static<typeof WebFetchParams>;

// --- Pure-regex HTML utilities (ported from OpenWolf web-fetch-utils.ts) ---

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/gi, (_, dec: string) => String.fromCharCode(Number.parseInt(dec, 10)));
}

function stripTags(value: string): string {
  return decodeEntities(value.replace(/<[^>]+>/g, ""));
}

function normalizeWhitespace(value: string): string {
  return value
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function htmlToMarkdown(html: string): { text: string; title?: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? normalizeWhitespace(stripTags(titleMatch[1]!)) : undefined;

  let text = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, "");

  // Convert links
  text = text.replace(/<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, body: string) => {
    const label = normalizeWhitespace(stripTags(body));
    return label ? `[${label}](${href})` : href;
  });

  // Convert headings
  text = text.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, body: string) => {
    const prefix = "#".repeat(Math.max(1, Math.min(6, Number.parseInt(level, 10))));
    return `\n${prefix} ${normalizeWhitespace(stripTags(body))}\n`;
  });

  // Convert list items
  text = text.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, body: string) => {
    const label = normalizeWhitespace(stripTags(body));
    return label ? `\n- ${label}` : "";
  });

  // Line breaks and block elements
  text = text
    .replace(/<(br|hr)\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|header|footer|table|tr|ul|ol)>/gi, "\n");

  text = stripTags(text);
  text = normalizeWhitespace(text);
  return { text, title };
}

// --- RSS/Atom feed parser ---

function parseRssFeed(xml: string): string {
  const items: string[] = [];

  // RSS 2.0: <item><title>...</title><link>...</link><description>...</description></item>
  const rssItems = xml.matchAll(/<item[^>]*>([\s\S]*?)<\/item>/gi);
  for (const match of rssItems) {
    const block = match[1]!;
    const title = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "";
    const link = block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1] ?? "";
    const desc = block.match(/<description[^>]*>([\s\S]*?)<\/description>/i)?.[1] ?? "";
    const pubDate = block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] ?? "";
    items.push(
      `- ${stripTags(title).trim()}${pubDate ? ` (${stripTags(pubDate).trim()})` : ""}\n  ${stripTags(link).trim()}\n  ${stripTags(desc).trim().slice(0, 200)}`,
    );
  }

  // Atom: <entry><title>...</title><link href="..."/><summary>...</summary></entry>
  if (items.length === 0) {
    const atomEntries = xml.matchAll(/<entry[^>]*>([\s\S]*?)<\/entry>/gi);
    for (const match of atomEntries) {
      const block = match[1]!;
      const title = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "";
      const link = block.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1] ?? "";
      const summary = block.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i)?.[1] ?? "";
      const updated = block.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i)?.[1] ?? "";
      items.push(
        `- ${stripTags(title).trim()}${updated ? ` (${stripTags(updated).trim()})` : ""}\n  ${stripTags(link).trim()}\n  ${stripTags(summary).trim().slice(0, 200)}`,
      );
    }
  }

  return items.length > 0 ? items.join("\n\n") : "(No feed items found)";
}

const MAX_REDIRECTS = 5;
const DNS_CACHE_TTL_MS = 60_000; // 60 seconds
const dnsCache = new Map<string, { isPrivate: boolean; expiresAt: number }>();

function isPrivateHostName(host: string): boolean {
  const lowered = host.toLowerCase().trim();
  if (lowered === "localhost" || lowered.endsWith(".localhost")) return true;
  if (lowered === "127.0.0.1" || lowered === "::1" || lowered === "0.0.0.0" || lowered === "::") return true;
  if (/^10\./.test(lowered)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(lowered)) return true;
  if (/^192\.168\./.test(lowered)) return true;
  if (/^169\.254\./.test(lowered)) return true;
  return false;
}

function isPrivateIp(address: string): boolean {
  const kind = net.isIP(address);
  if (kind === 4) {
    const [a, b, c, d] = address.split(".").map((part) => Number(part));
    if ([a, b, c, d].some((part) => Number.isNaN(part))) return true;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 127) return true;
    return false;
  }
  if (kind === 6) {
    const lower = address.toLowerCase();
    if (lower === "::1" || lower === "0:0:0:0:0:0:0:1") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) {
      return true;
    }
    // IPv4-mapped IPv6 (::ffff:x.x.x.x)
    const v4mapped = lower.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    if (v4mapped) return isPrivateIp(v4mapped[1]!);
    return false;
  }
  return true;
}

async function isPrivateUrl(urlStr: string): Promise<boolean> {
  const parsed = new URL(urlStr);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return true;
  }
  if (isPrivateHostName(parsed.hostname)) {
    return true;
  }
  const entry = dnsCache.get(parsed.hostname);
  if (entry !== undefined && entry.expiresAt > Date.now()) {
    return entry.isPrivate;
  }

  const host = parsed.hostname;
  if (net.isIP(host)) {
    const blocked = isPrivateIp(host);
    dnsCache.set(host, { isPrivate: blocked, expiresAt: Date.now() + DNS_CACHE_TTL_MS });
    return blocked;
  }

  try {
    const records = await dns.lookup(host, { all: true });
    const blocked = records.some((record) => isPrivateIp(record.address));
    dnsCache.set(host, { isPrivate: blocked, expiresAt: Date.now() + DNS_CACHE_TTL_MS });
    return blocked;
  } catch {
    dnsCache.set(host, { isPrivate: true, expiresAt: Date.now() + DNS_CACHE_TTL_MS });
    return true;
  }
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function fetchWithRedirects(urlStr: string): Promise<{ response: Response; finalUrl: URL }> {
  let currentUrl = new URL(urlStr);
  const visited = new Set<string>();

  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const current = currentUrl.toString();
    if (visited.has(current)) {
      throw new Error(`Redirect loop detected for ${current}`);
    }
    visited.add(current);

    if (await isPrivateUrl(current)) {
      throw new Error(`Private/local URL blocked: ${current}`);
    }

    const response = await fetch(currentUrl, {
      headers: {
        "User-Agent": "OpenWolf/1.0 (web-fetch tool)",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });

    if (!isRedirectStatus(response.status)) {
      return { response, finalUrl: currentUrl };
    }

    const location = response.headers.get("location");
    if (!location) {
      throw new Error(`Redirect response ${response.status} without Location header: ${current}`);
    }

    if (i === MAX_REDIRECTS) {
      throw new Error("Too many redirects while fetching URL");
    }

    currentUrl = new URL(location, currentUrl);
  }

  throw new Error("Unexpected fetch redirect limit state");
}

const MAX_BODY_BYTES = 10 * 1024 * 1024; // 10 MB

async function readBodyCapped(response: Response, maxBytes: number = MAX_BODY_BYTES): Promise<string> {
  const contentLength = response.headers.get("content-length");
  if (contentLength && Number(contentLength) > maxBytes) {
    throw new Error(`Response body too large: ${contentLength} bytes (limit: ${maxBytes})`);
  }
  const reader = response.body?.getReader();
  if (!reader) return await response.text();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        reader.cancel();
        throw new Error(`Response body exceeded ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export function createWebFetchTool(params?: { maxChars?: number }): AgentTool {
  const defaultMaxChars = params?.maxChars ?? 50_000;

  return {
    name: "web_fetch",
    label: "Web Fetch",
    description:
      "Fetch a URL and extract readable text content. Handles HTML (converts to markdown), RSS/Atom feeds, JSON, and plain text. Blocks private/local URLs.",
    parameters: WebFetchParams,
    execute: async (_toolCallId, input, _signal) => {
      const { url, maxChars: rawMaxChars } = input as WebFetchParams;
      const maxChars = rawMaxChars ?? defaultMaxChars;
      let response: Response;
      let finalUrl: string;

      try {
        const fetchResult = await fetchWithRedirects(url);
        response = fetchResult.response;
        finalUrl = fetchResult.finalUrl.toString();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: `Fetch error: ${message}` }],
          isError: true,
          details: {},
        };
      }

      if (!response.ok) {
        return {
          content: [{ type: "text", text: `Fetch error (${response.status}): ${response.statusText}` }],
          isError: true,
          details: {},
        };
      }

      const contentType = response.headers.get("content-type") ?? "";
      const body = await readBodyCapped(response);

      // RSS/Atom feed detection
      if (
        contentType.includes("xml") ||
        contentType.includes("rss") ||
        contentType.includes("atom") ||
        body.trimStart().startsWith("<?xml") ||
        body.includes("<rss") ||
        body.includes("<feed")
      ) {
        const feedText = parseRssFeed(body);
        const truncated = feedText.length > maxChars ? feedText.slice(0, maxChars) + "\n...(truncated)" : feedText;
        return {
          content: [{ type: "text", text: truncated }],
          details: { url: finalUrl, type: "rss/atom", chars: truncated.length },
        };
      }

      // JSON
      if (contentType.includes("json")) {
        try {
          const parsed = JSON.parse(body);
          const pretty = JSON.stringify(parsed, null, 2);
          // Guard against indentation amplification (deeply nested compact JSON)
          const output = pretty.length > maxChars * 3 ? body : pretty;
          const truncated = output.length > maxChars ? output.slice(0, maxChars) + "\n...(truncated)" : output;
          return {
            content: [{ type: "text", text: truncated }],
            details: { url: finalUrl, type: "json", chars: truncated.length },
          };
        } catch {
          // Invalid JSON, fall through to plain text
          const truncated = body.length > maxChars ? body.slice(0, maxChars) + "\n...(truncated)" : body;
          return {
            content: [{ type: "text", text: truncated }],
            details: { url: finalUrl, type: "text", chars: truncated.length },
          };
        }
      }

      // HTML
      if (contentType.includes("html") || body.trimStart().startsWith("<!") || body.trimStart().startsWith("<html")) {
        const { text, title } = htmlToMarkdown(body);
        const header = title ? `# ${title}\nSource: ${finalUrl}\n\n` : `Source: ${finalUrl}\n\n`;
        const full = header + text;
        const truncated = full.length > maxChars ? full.slice(0, maxChars) + "\n...(truncated)" : full;
        return {
          content: [{ type: "text", text: truncated }],
          details: { url: finalUrl, type: "html", title, chars: truncated.length },
        };
      }

      // Plain text fallback
      const truncated = body.length > maxChars ? body.slice(0, maxChars) + "\n...(truncated)" : body;
      return {
        content: [{ type: "text", text: truncated }],
        details: { url: finalUrl, type: "text", chars: truncated.length },
      };
    },
  };
}
