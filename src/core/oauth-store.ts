import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  getOAuthProvider,
  type OAuthCredentials,
  type OAuthProviderId,
} from "@mariozechner/pi-ai";

// ---- paths ----

export function resolveOAuthDir(): string {
  return path.join(os.homedir(), ".openwolf", "oauth");
}

export function resolveCredentialsPath(providerId: string): string {
  return path.join(resolveOAuthDir(), `${providerId}.json`);
}

// ---- persistence ----

export async function loadOAuthCredentials(
  providerId: string,
): Promise<OAuthCredentials | null> {
  const filePath = resolveCredentialsPath(providerId);
  const raw = await fs.readFile(filePath, "utf8").catch((err: unknown) => {
    if (
      err &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: string }).code === "ENOENT"
    ) {
      return null;
    }
    throw err;
  });
  if (raw === null) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const creds = parsed as Record<string, unknown>;
  if (
    typeof creds.refresh !== "string" ||
    typeof creds.access !== "string" ||
    typeof creds.expires !== "number"
  ) {
    return null;
  }
  return creds as unknown as OAuthCredentials;
}

export async function saveOAuthCredentials(
  providerId: string,
  credentials: OAuthCredentials,
): Promise<void> {
  const dir = resolveOAuthDir();
  await fs.mkdir(dir, { recursive: true });
  const filePath = resolveCredentialsPath(providerId);
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  const json = JSON.stringify(credentials, null, 2) + "\n";
  await fs.writeFile(tmpPath, json, { mode: 0o600 });
  await fs.rename(tmpPath, filePath);
}

export async function deleteOAuthCredentials(
  providerId: string,
): Promise<boolean> {
  const filePath = resolveCredentialsPath(providerId);
  try {
    await fs.unlink(filePath);
    return true;
  } catch (err: unknown) {
    if (
      err &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: string }).code === "ENOENT"
    ) {
      return false;
    }
    throw err;
  }
}

// ---- provider detection ----

export function isOAuthProvider(providerId: string): boolean {
  return getOAuthProvider(providerId as OAuthProviderId) !== undefined;
}

// ---- token resolution ----

const REFRESH_BUFFER_MS = 5 * 60 * 1000; // refresh 5 minutes before expiry

export async function resolveOAuthApiKey(
  providerId: string,
): Promise<string> {
  const provider = getOAuthProvider(providerId as OAuthProviderId);
  if (!provider) {
    throw new Error(
      `"${providerId}" is not a known OAuth provider.`,
    );
  }

  let creds = await loadOAuthCredentials(providerId);
  if (!creds) {
    throw new Error(
      `No OAuth credentials for "${providerId}". Run: openwolf login ${providerId}`,
    );
  }

  // Auto-refresh if expiring soon
  if (Date.now() + REFRESH_BUFFER_MS >= creds.expires) {
    creds = await provider.refreshToken(creds);
    await saveOAuthCredentials(providerId, creds);
  }

  return provider.getApiKey(creds);
}
