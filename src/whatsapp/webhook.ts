import crypto from "node:crypto";

/**
 * Verify the hub challenge sent by Meta during webhook registration.
 * Returns the challenge string if valid, null otherwise.
 */
export function verifyHubChallenge(
  query: Record<string, string>,
  verifyToken: string,
): string | null {
  const mode = query["hub.mode"];
  const token = query["hub.verify_token"];
  const challenge = query["hub.challenge"];

  if (mode === "subscribe" && token === verifyToken && challenge) {
    return challenge;
  }
  return null;
}

/**
 * Verify webhook payload signature from Meta.
 * Supports X-Hub-Signature-256 (sha256) with sha1 fallback.
 * Uses timing-safe comparison to prevent timing attacks.
 */
export function verifySignature(
  body: string,
  signature: string | undefined,
  appSecret: string,
): boolean {
  if (!signature) {
    return false;
  }

  // Try SHA-256 first (X-Hub-Signature-256: sha256=...)
  if (signature.startsWith("sha256=")) {
    const expected = crypto.createHmac("sha256", appSecret).update(body).digest("hex");
    const received = signature.slice(7);
    if (received.length !== expected.length) {
      return false;
    }
    return crypto.timingSafeEqual(Buffer.from(received, "hex"), Buffer.from(expected, "hex"));
  }

  // Fallback to SHA-1 (X-Hub-Signature: sha1=...)
  if (signature.startsWith("sha1=")) {
    const expected = crypto.createHmac("sha1", appSecret).update(body).digest("hex");
    const received = signature.slice(5);
    if (received.length !== expected.length) {
      return false;
    }
    return crypto.timingSafeEqual(Buffer.from(received, "hex"), Buffer.from(expected, "hex"));
  }

  return false;
}

/**
 * Replay detection with time-based cache eviction.
 * Tracks request signatures to prevent duplicate processing.
 */
export class ReplayDetector {
  private cache = new Map<string, number>();
  private maxAge: number;
  private maxEntries: number;

  constructor(maxAgeMs = 5 * 60_000, maxEntries = 10_000) {
    this.maxAge = maxAgeMs;
    this.maxEntries = maxEntries;
  }

  /**
   * Returns true if the request is a duplicate (already seen).
   * Combines the signature and a hash of the body for uniqueness.
   */
  isDuplicate(signature: string, bodyHash: string): boolean {
    const key = `${signature}:${bodyHash}`;
    const now = Date.now();

    if (this.cache.has(key)) {
      return true;
    }

    this.cleanup(now);
    this.cache.set(key, now);
    return false;
  }

  private cleanup(now?: number): void {
    const cutoff = (now ?? Date.now()) - this.maxAge;

    // If we exceed max entries, aggressively clean up
    if (this.cache.size >= this.maxEntries) {
      for (const [key, ts] of this.cache) {
        if (ts < cutoff) {
          this.cache.delete(key);
        }
      }
      // If still too large, remove oldest entries
      if (this.cache.size >= this.maxEntries) {
        const entries = [...this.cache.entries()].sort((a, b) => a[1] - b[1]);
        const toRemove = entries.slice(0, Math.floor(this.maxEntries * 0.2));
        for (const [key] of toRemove) {
          this.cache.delete(key);
        }
      }
      return;
    }

    // Normal time-based cleanup
    for (const [key, ts] of this.cache) {
      if (ts < cutoff) {
        this.cache.delete(key);
      }
    }
  }
}
