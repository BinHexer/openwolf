import readline from "node:readline";
import process from "node:process";
import { exec } from "node:child_process";
import {
  getOAuthProvider,
  getOAuthProviders,
  type OAuthLoginCallbacks,
  type OAuthProviderId,
} from "@mariozechner/pi-ai";
import {
  loadOAuthCredentials,
  saveOAuthCredentials,
  deleteOAuthCredentials,
} from "./oauth-store.js";

function openUrl(url: string): void {
  const cmd =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "start"
        : "xdg-open";
  exec(`${cmd} ${JSON.stringify(url)}`);
}

function askLine(question: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

export async function loginProvider(providerId: string): Promise<void> {
  const provider = getOAuthProvider(providerId as OAuthProviderId);
  if (!provider) {
    const known = getOAuthProviders()
      .map((p) => p.id)
      .join(", ");
    throw new Error(
      `Unknown OAuth provider: "${providerId}". Known: ${known || "(none)"}`,
    );
  }

  process.stdout.write(`Logging in to ${provider.name}...\n`);

  const callbacks: OAuthLoginCallbacks = {
    onAuth: (info) => {
      process.stdout.write(`\nOpen this URL to authenticate:\n  ${info.url}\n`);
      if (info.instructions) {
        process.stdout.write(`${info.instructions}\n`);
      }
      openUrl(info.url);
    },
    onPrompt: async (prompt) => {
      const answer = await askLine(
        `${prompt.message}${prompt.placeholder ? ` (${prompt.placeholder})` : ""}: `,
      );
      if (!answer && !prompt.allowEmpty) {
        throw new Error("Input required.");
      }
      return answer;
    },
    onProgress: (message) => {
      process.stdout.write(`  ${message}\n`);
    },
    onManualCodeInput: async () => {
      return await askLine("Paste the authorization code here: ");
    },
  };

  const credentials = await provider.login(callbacks);
  await saveOAuthCredentials(providerId, credentials);
  process.stdout.write(`\nLogged in to ${provider.name} successfully.\n`);
}

export async function logoutProvider(providerId: string): Promise<void> {
  const provider = getOAuthProvider(providerId as OAuthProviderId);
  if (!provider) {
    const known = getOAuthProviders()
      .map((p) => p.id)
      .join(", ");
    throw new Error(
      `Unknown OAuth provider: "${providerId}". Known: ${known || "(none)"}`,
    );
  }

  const deleted = await deleteOAuthCredentials(providerId);
  if (deleted) {
    process.stdout.write(`Logged out from ${provider.name}.\n`);
  } else {
    process.stdout.write(`No credentials found for ${provider.name}.\n`);
  }
}

export async function listOAuthStatus(): Promise<void> {
  const providers = getOAuthProviders();
  if (providers.length === 0) {
    process.stdout.write("No OAuth providers available.\n");
    return;
  }

  process.stdout.write("OAuth providers:\n");
  for (const provider of providers) {
    const creds = await loadOAuthCredentials(provider.id);
    const status = creds
      ? creds.expires > Date.now()
        ? "logged in"
        : "expired (will auto-refresh)"
      : "not logged in";
    process.stdout.write(`  ${provider.id} (${provider.name}): ${status}\n`);
  }
}
