import readline from "node:readline";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { defaultConfig, resolveDefaultConfigPath } from "../core/config.js";
import type { OpenWolfConfig } from "../core/config.js";

function createPrompt(): readline.Interface {
  return readline.createInterface({ input: process.stdin, output: process.stdout });
}

function ask(rl: readline.Interface, question: string, defaultValue?: string): Promise<string> {
  const suffix = defaultValue ? ` [${defaultValue}]` : "";
  return new Promise((resolve) => {
    rl.question(`${question}${suffix}: `, (answer) => {
      resolve(answer.trim() || defaultValue || "");
    });
  });
}

export async function runSetup(existingConfigPath?: string): Promise<void> {
  const rl = createPrompt();
  const config: OpenWolfConfig = defaultConfig();

  process.stdout.write("\n  OpenWolf Setup Wizard\n\n");

  // Step 1: Workspace
  const workspacePath = await ask(rl, "Workspace directory", path.join(os.homedir(), "openwolf-workspace"));
  config.workspaceRoot = workspacePath;

  // Step 2: LLM Provider
  const provider = await ask(rl, "LLM provider (openai/anthropic)", "openai");
  config.llm.provider = provider;
  const model = await ask(
    rl,
    "Model name",
    provider === "anthropic" ? "claude-sonnet-4-5-20250929" : "gpt-4o-mini",
  );
  config.llm.model = model;

  // Step 3: Channels
  process.stdout.write("\n  Channel Configuration\n\n");
  const enableTelegram = await ask(rl, "Enable Telegram? (y/n)", "n");
  if (enableTelegram.toLowerCase() === "y") {
    const token = await ask(rl, "Telegram bot token");
    const allowIds = await ask(rl, "Allowed Telegram user IDs (comma-separated)");
    config.telegram = {
      token,
      allowUserIds: allowIds
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => !isNaN(n)),
    };
  }

  const enableWhatsapp = await ask(rl, "Enable WhatsApp Business? (y/n)", "n");
  if (enableWhatsapp.toLowerCase() === "y") {
    if (!config.channels) config.channels = {};
    config.channels.whatsapp = {
      phoneNumberId: await ask(rl, "Phone Number ID"),
      verifyToken: await ask(rl, "Webhook Verify Token"),
      appSecret: await ask(rl, "App Secret"),
      accessToken: await ask(rl, "Access Token"),
      webhookPort: Number(await ask(rl, "Webhook port", "3000")),
    };
  }

  const enableLettermint = await ask(rl, "Enable Lettermint Email? (y/n)", "n");
  if (enableLettermint.toLowerCase() === "y") {
    config.lettermint = {
      enabled: true,
      apiToken: await ask(rl, "Lettermint API Token (or set LETTERMINT_API_KEY env)"),
      fromAddress: await ask(rl, "From address (e.g. OpenWolf <bot@example.com>)"),
    };
  }

  const enableGmail = await ask(rl, "Enable Gmail IMAP/SMTP? (y/n)", "n");
  if (enableGmail.toLowerCase() === "y") {
    const gmailUser = await ask(rl, "Gmail address (e.g. bot@gmail.com)");
    const gmailPass = await ask(rl, "Gmail App Password");
    config.gmail = {
      enabled: true,
      imap: { host: "imap.gmail.com", port: 993, secure: true },
      smtp: { host: "smtp.gmail.com", port: 587, secure: false },
      auth: { user: gmailUser, pass: gmailPass },
      allowFrom: (await ask(rl, "Allowed sender emails (comma-separated)")).split(",").map((s: string) => s.trim()).filter(Boolean),
    };
  }

  // Step 4: Default Agent
  process.stdout.write("\n  Agent Configuration\n\n");
  const agentName = await ask(rl, "Default agent name", "assistant");
  config.agents = {
    items: {
      [agentName]: {
        name: agentName.charAt(0).toUpperCase() + agentName.slice(1),
        profile: "coder",
      },
    },
  };

  // Step 5: Heartbeat
  const enableHeartbeat = await ask(rl, "Enable heartbeat? (y/n)", "n");
  if (enableHeartbeat.toLowerCase() === "y") {
    const interval = await ask(rl, "Heartbeat interval (seconds)", "3600");
    config.heartbeat = {
      enabled: true,
      intervalMs: Number(interval) * 1000,
      agents: [agentName],
    };
  }

  // Write config
  const configPath = existingConfigPath ?? resolveDefaultConfigPath();
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(configPath, JSON.stringify(config, null, 2), "utf8");

  rl.close();
  process.stdout.write(`\nConfig written to: ${configPath}\n`);
  process.stdout.write("Run 'openwolf' to start the REPL, or 'openwolf start' for daemon mode.\n\n");
}
