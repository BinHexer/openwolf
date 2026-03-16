export const REDACTED = "***";

const DEFAULT_SENSITIVE_KEY_PATTERNS = [
  /token$/i,
  /password/i,
  /secret/i,
  /api.?key/i,
  /credential/i,
  /authorization/i,
];

const DEFAULT_WHITELIST = new Set([
  "maxtokens",
  "maxoutputtokens",
  "maxinputtokens",
  "maxcompletiontokens",
  "contexttokens",
  "totaltokens",
  "tokencount",
  "tokenlimit",
  "tokenbudget",
]);

const DEFAULT_TEXT_PATTERNS: RegExp[] = [
  /\b[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)\b\s*[=:]\s*["']?([^\s"']+)/gi,
  /"(?:apiKey|token|secret|password|accessToken|refreshToken)"\s*:\s*"([^"]+)"/gi,
  /\bBearer\s+([A-Za-z0-9._\-+=]{18,})\b/g,
  /\b(sk-[A-Za-z0-9_-]{8,})\b/g,
  /\b(ghp_[A-Za-z0-9]{20,})\b/g,
  /\b(github_pat_[A-Za-z0-9_]{20,})\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----/g,
];

/**
 * Mask a token string. Tokens >= minLength show first `keepStart` and last `keepEnd` chars.
 * Shorter tokens are fully replaced with REDACTED.
 */
export function maskToken(token: string, minLength = 18, keepStart = 6, keepEnd = 4): string {
  if (token.length < minLength) return REDACTED;
  return `${token.slice(0, keepStart)}...${token.slice(-keepEnd)}`;
}

/**
 * Check if a config key name looks sensitive, respecting a whitelist.
 */
export function isSensitiveKey(key: string, whitelist?: Set<string>): boolean {
  const wl = whitelist ?? DEFAULT_WHITELIST;
  const lower = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (wl.has(lower)) return false;
  return DEFAULT_SENSITIVE_KEY_PATTERNS.some((p) => p.test(key));
}

/**
 * Deep-clone an object and replace values of sensitive keys with REDACTED.
 */
export function redactObject<T>(obj: T): T {
  if (obj === null || obj === undefined || typeof obj !== "object") {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj.map((item) => redactObject(item)) as unknown as T;
  }

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (isSensitiveKey(key)) {
      result[key] = typeof value === "string" ? maskToken(value) : REDACTED;
    } else {
      result[key] = redactObject(value);
    }
  }
  return result as T;
}

/**
 * Apply regex patterns to redact sensitive values in raw text.
 */
export function redactText(text: string): string {
  let result = text;

  for (const pattern of DEFAULT_TEXT_PATTERNS) {
    // Reset lastIndex for global regexes
    pattern.lastIndex = 0;

    // For PEM blocks, replace the entire match
    if (pattern.source.includes("PRIVATE KEY")) {
      result = result.replace(pattern, REDACTED);
      continue;
    }

    // For patterns with capture groups, replace only the captured group
    result = result.replace(pattern, (fullMatch, captured: string) => {
      if (!captured) return fullMatch;
      return fullMatch.replace(captured, maskToken(captured));
    });
  }

  return result;
}

/**
 * Redact an arbitrary value for safe logging.
 * Objects are deep-redacted then stringified then text-redacted.
 * Strings are text-redacted.
 */
export function redactForLogging(value: unknown): string {
  if (typeof value === "string") {
    return redactText(value);
  }
  if (value !== null && typeof value === "object") {
    const redacted = redactObject(value);
    const json = JSON.stringify(redacted, null, 2);
    return redactText(json);
  }
  return String(value);
}

/**
 * Escape HTML special characters to prevent XSS in web contexts.
 */
export function sanitizeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
