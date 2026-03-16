import MarkdownIt from "markdown-it";
import { splitMessageSmart } from "./draft-stream.js";

const DEFAULT_LIMIT = 3500;

type ListFrame = {
  type: "bullet" | "ordered";
  index: number;
};

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeHtmlAttr(text: string): string {
  return escapeHtml(text).replace(/"/g, "&quot;");
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function normalizeTelegramHtml(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function sanitizeHref(href: string): string {
  const trimmed = href.trim();
  if (!trimmed) return "";
  if (/^(https?:\/\/|mailto:|tg:\/\/)/i.test(trimmed)) {
    return trimmed;
  }
  return "";
}

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: false,
  typographer: false,
});

md.renderer.rules.strong_open = () => "<b>";
md.renderer.rules.strong_close = () => "</b>";
md.renderer.rules.em_open = () => "<i>";
md.renderer.rules.em_close = () => "</i>";
md.renderer.rules.s_open = () => "<s>";
md.renderer.rules.s_close = () => "</s>";
md.renderer.rules.blockquote_open = () => "<blockquote>";
md.renderer.rules.blockquote_close = () => "</blockquote>\n";
md.renderer.rules.heading_open = () => "";
md.renderer.rules.heading_close = () => "\n";
md.renderer.rules.paragraph_open = () => "";
md.renderer.rules.paragraph_close = (tokens, idx) => {
  const next = tokens[idx + 1];
  if (next && next.type === "list_item_close") {
    return "";
  }
  return "\n\n";
};
md.renderer.rules.hardbreak = () => "\n";
md.renderer.rules.softbreak = () => "\n";
md.renderer.rules.bullet_list_open = (_tokens, _idx, _options, env) => {
  const listStack = ((env as { __listStack?: ListFrame[] }).__listStack ??= []);
  listStack.push({ type: "bullet", index: 0 });
  return "";
};
md.renderer.rules.ordered_list_open = (tokens, idx, _options, env) => {
  const listStack = ((env as { __listStack?: ListFrame[] }).__listStack ??= []);
  const startRaw = tokens[idx]?.attrGet("start");
  const start = startRaw ? Number(startRaw) : 1;
  listStack.push({
    type: "ordered",
    index: Number.isFinite(start) && start > 0 ? start - 1 : 0,
  });
  return "";
};
md.renderer.rules.bullet_list_close = (_tokens, _idx, _options, env) => {
  const listStack = (env as { __listStack?: ListFrame[] }).__listStack;
  listStack?.pop();
  return "\n";
};
md.renderer.rules.ordered_list_close = (_tokens, _idx, _options, env) => {
  const listStack = (env as { __listStack?: ListFrame[] }).__listStack;
  listStack?.pop();
  return "\n";
};
md.renderer.rules.list_item_open = (_tokens, _idx, _options, env) => {
  const listStack = ((env as { __listStack?: ListFrame[] }).__listStack ??= []);
  const top = listStack[listStack.length - 1];
  if (!top) return "• ";
  top.index += 1;
  const prefix = top.type === "ordered" ? `${top.index}. ` : "• ";
  return `${top.index > 1 ? "\n" : ""}${prefix}`;
};
md.renderer.rules.list_item_close = () => "";
md.renderer.rules.link_open = (tokens, idx) => {
  const href = sanitizeHref(tokens[idx]?.attrGet("href") ?? "");
  if (!href) return "";
  return `<a href="${escapeHtmlAttr(href)}">`;
};
md.renderer.rules.link_close = () => "</a>";
md.renderer.rules.fence = (tokens, idx) => {
  const content = escapeHtml(tokens[idx]?.content ?? "");
  return `<pre><code>${content}</code></pre>\n`;
};
md.renderer.rules.code_block = (tokens, idx) => {
  const content = escapeHtml(tokens[idx]?.content ?? "");
  return `<pre><code>${content}</code></pre>\n`;
};
md.renderer.rules.hr = () => "\n———\n";

export function markdownToTelegramHtml(markdown: string): string {
  const rendered = md.render(markdown ?? "");
  const withSpoilers = rendered.replace(
    /\|\|([\s\S]*?)\|\|/g,
    (_m, inner: string) => `<tg-spoiler>${inner}</tg-spoiler>`,
  );
  const normalized = normalizeTelegramHtml(withSpoilers);
  return normalized || "(empty)";
}

export function telegramHtmlToPlainText(html: string): string {
  const text = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(?:b|i|s|u|code|pre|blockquote|tg-spoiler)>/gi, "")
    .replace(/<a\s+href="[^"]*">/gi, "")
    .replace(/<\/a>/gi, "")
    .replace(/<[^>]+>/g, "");
  const normalized = decodeHtmlEntities(text).replace(/\n{3,}/g, "\n\n").trim();
  return normalized || "(empty)";
}

export function markdownToTelegramPlainText(markdown: string): string {
  return telegramHtmlToPlainText(markdownToTelegramHtml(markdown));
}

function splitByLength(text: string, maxLen: number): string[] {
  const out: string[] = [];
  let buffer = text.trim();
  while (buffer.length > maxLen) {
    const slice = buffer.slice(0, maxLen);
    const cut = Math.max(slice.lastIndexOf("\n\n"), slice.lastIndexOf("\n"), slice.lastIndexOf(". "));
    const idx = cut > 500 ? cut : maxLen;
    out.push(buffer.slice(0, idx).trim());
    buffer = buffer.slice(idx).trim();
  }
  if (buffer) out.push(buffer);
  return out.length > 0 ? out : ["(empty)"];
}

export function markdownToTelegramHtmlChunks(markdown: string, maxLen = DEFAULT_LIMIT): string[] {
  const markdownChunks = splitMessageSmart(markdown || "(empty)", maxLen);
  const out: string[] = [];
  for (const markdownChunk of markdownChunks) {
    const html = markdownToTelegramHtml(markdownChunk);
    if (html.length <= maxLen) {
      out.push(html);
      continue;
    }
    const plain = telegramHtmlToPlainText(html);
    const plainChunks = splitByLength(plain, maxLen);
    for (const plainChunk of plainChunks) {
      out.push(escapeHtml(plainChunk));
    }
  }
  return out.length > 0 ? out : ["(empty)"];
}

export function isRenderableStreamingSeed(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const significant = trimmed.replace(/[\s.!?,:;…'"`~|/\\()[\]{}<>_-]+/g, "");
  return significant.length > 0;
}
