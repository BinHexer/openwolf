import { describe, expect, it } from "vitest";
import {
  resolveTelegramAccounts,
  resolveDiscordAccounts,
  resolveSlackAccounts,
  resolveWhatsAppAccounts,
  resolveAccountLanguagePreset,
  hasEnabledChannel,
} from "./channel-accounts.js";
import type { OpenWolfConfig } from "./config.js";

function makeBaseConfig(overrides: Partial<OpenWolfConfig>): OpenWolfConfig {
  return {
    workspaceRoot: "/tmp/openwolf-test",
    llm: { provider: "openai", model: "gpt-4o-mini" },
    sessions: {
      pruning: {
        reserveTokens: 8192,
        keepLastTurns: 10,
        maxSummaryChars: 12000,
        summaryChunkChars: 20000,
      },
    },
    profiles: {
      default: "coder",
      items: {
        coder: {
          systemPrompt: "You are a coding assistant.",
          tools: {
            read: true,
            write: true,
            edit: true,
            bash: true,
            grep: true,
            ls: true,
            email: false,
            web_search: false,
            web_fetch: false,
            memory: false,
            tts: false,
          },
          bashPolicy: { allowDangerous: false },
        },
      },
    },
    ...overrides,
  };
}

describe("channel-accounts", () => {
  it("maps legacy telegram config to default account", () => {
    const cfg = makeBaseConfig({
      telegram: {
        token: "tg-token",
        allowUserIds: [1],
      },
    });
    const accounts = resolveTelegramAccounts(cfg);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ id: "default", isDefault: true });
  });

  it("resolves discord default account id", () => {
    const cfg = makeBaseConfig({
      discord: {
        enabled: true,
        token: "legacy",
        applicationId: "legacy-app",
        defaultAccountId: "ops",
        accounts: {
          main: { enabled: true, token: "a", applicationId: "app-a" },
          ops: { enabled: true, token: "b", applicationId: "app-b" },
        },
      },
    });
    const accounts = resolveDiscordAccounts(cfg);
    expect(accounts.find((entry) => entry.isDefault)?.id).toBe("ops");
  });

  it("rejects duplicate whatsapp webhook ports", () => {
    const cfg = makeBaseConfig({
      channels: {
        whatsapp: {
          defaultAccountId: "main",
          accounts: {
            main: {
              phoneNumberId: "1",
              verifyToken: "v1",
              appSecret: "s1",
              accessToken: "a1",
              webhookPort: 3000,
            },
            backup: {
              phoneNumberId: "2",
              verifyToken: "v2",
              appSecret: "s2",
              accessToken: "a2",
              webhookPort: 3000,
            },
          },
        },
      },
    });
    expect(() => resolveWhatsAppAccounts(cfg)).toThrow("webhookPort duplicates");
  });

  it("resolves account language preset for selected account", () => {
    const cfg = makeBaseConfig({
      telegram: {
        defaultAccountId: "main",
        accounts: {
          main: {
            token: "tg-main",
            allowUserIds: [1],
            language: { mode: "auto" },
          },
          de: {
            token: "tg-de",
            allowUserIds: [1],
            language: { mode: "fixed", fixed: "de" },
          },
        },
      },
    });
    const preset = resolveAccountLanguagePreset({
      cfg,
      channel: "telegram",
      accountId: "de",
    });
    expect(preset).toEqual({ mode: "fixed", fixed: "de" });
  });

  it("maps legacy slack provider config to default account with streaming defaults", () => {
    const cfg = makeBaseConfig({
      providers: {
        slack: {
          botToken: "xoxb-legacy",
          signingSecret: "legacy-secret",
        },
      },
    });
    const accounts = resolveSlackAccounts(cfg);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      id: "default",
      isDefault: true,
      account: {
        streaming: true,
        streamMode: "replace",
        replyToMode: "auto",
      },
    });
  });

  it("rejects duplicate slack webhook ports", () => {
    const cfg = makeBaseConfig({
      providers: {
        slack: {
          accounts: {
            main: {
              botToken: "xoxb-main",
              signingSecret: "secret-main",
              webhookPort: 3050,
            },
            ops: {
              botToken: "xoxb-ops",
              signingSecret: "secret-ops",
              webhookPort: 3050,
            },
          },
        },
      },
    });
    expect(() => resolveSlackAccounts(cfg)).toThrow("webhookPort duplicates");
  });

  it("detects enabled teams channel when required credentials are present", () => {
    const cfg = makeBaseConfig({
      channels: {
        teams: {
          enabled: true,
          botToken: "teams-bot-token",
          appId: "teams-app-id",
          tenantId: "teams-tenant-id",
          secret: "teams-secret",
        },
      },
    });
    expect(hasEnabledChannel(cfg, "teams")).toBe(true);
  });

  it("treats teams as disabled when required credentials are missing", () => {
    const cfg = makeBaseConfig({
      channels: {
        teams: {
          enabled: true,
          botToken: "",
          appId: "teams-app-id",
          tenantId: "teams-tenant-id",
          secret: "teams-secret",
        },
      },
    });
    expect(hasEnabledChannel(cfg, "teams")).toBe(false);
  });
});
