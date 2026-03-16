import type {
  DiscordAccountConfig,
  LanguagePresetConfig,
  SlackAccountConfig,
  TelegramAccountConfig,
  OpenWolfConfig,
  WhatsAppAccountConfig,
} from "./config.js";

type ResolvedAccount<T> = {
  id: string;
  account: T;
  isDefault: boolean;
};

type ResolveOpts = {
  strict?: boolean;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeId(id: string, label: string): string {
  const trimmed = id.trim();
  if (!trimmed) {
    throw new Error(`${label} has an empty account id`);
  }
  return trimmed;
}

function pickDefaultId<T>(
  accounts: Record<string, T>,
  configuredDefaultId: string | undefined,
  label: string,
): string {
  const ids = Object.keys(accounts);
  if (ids.length === 0) {
    return "default";
  }
  if (configuredDefaultId?.trim()) {
    const normalized = configuredDefaultId.trim();
    if (!(normalized in accounts)) {
      throw new Error(`${label}.defaultAccountId "${normalized}" is not defined in ${label}.accounts`);
    }
    return normalized;
  }
  if ("default" in accounts) {
    return "default";
  }
  return ids[0]!;
}

function ensureTelegramAccount(account: TelegramAccountConfig, label: string, strict: boolean): void {
  if (!hasText(account.token)) {
    if (strict) throw new Error(`${label}.token must be a non-empty string`);
    return;
  }
  if (!Array.isArray(account.allowUserIds) || account.allowUserIds.length === 0) {
    if (strict) throw new Error(`${label}.allowUserIds must be a non-empty array`);
    return;
  }
}

function ensureDiscordAccount(account: DiscordAccountConfig, label: string, strict: boolean): void {
  if (account.enabled === false) return;
  if (!hasText(account.token)) {
    if (strict) throw new Error(`${label}.token must be a non-empty string`);
    return;
  }
  if (!hasText(account.applicationId)) {
    if (strict) throw new Error(`${label}.applicationId must be a non-empty string`);
  }
}

function ensureWhatsAppAccount(account: WhatsAppAccountConfig, label: string, strict: boolean): void {
  if (!hasText(account.phoneNumberId)) {
    if (strict) throw new Error(`${label}.phoneNumberId must be a non-empty string`);
    return;
  }
  if (!hasText(account.verifyToken)) {
    if (strict) throw new Error(`${label}.verifyToken must be a non-empty string`);
    return;
  }
  if (!hasText(account.appSecret)) {
    if (strict) throw new Error(`${label}.appSecret must be a non-empty string`);
    return;
  }
  if (!hasText(account.accessToken)) {
    if (strict) throw new Error(`${label}.accessToken must be a non-empty string`);
  }
}

function ensureSlackAccount(account: SlackAccountConfig, label: string, strict: boolean): void {
  if (!hasText(account.botToken)) {
    if (strict) throw new Error(`${label}.botToken must be a non-empty string`);
    return;
  }
  if (!hasText(account.signingSecret)) {
    if (strict) throw new Error(`${label}.signingSecret must be a non-empty string`);
  }
}

export function resolveTelegramAccounts(
  cfg: OpenWolfConfig,
  opts: ResolveOpts = {},
): Array<ResolvedAccount<TelegramAccountConfig>> {
  const strict = opts.strict ?? true;
  const telegram = cfg.telegram;
  if (!telegram) return [];

  let accounts: Record<string, TelegramAccountConfig>;
  if (isObject(telegram.accounts) && Object.keys(telegram.accounts).length > 0) {
    accounts = telegram.accounts as Record<string, TelegramAccountConfig>;
  } else if (hasText(telegram.token)) {
    accounts = {
      default: {
        token: telegram.token,
        allowUserIds: telegram.allowUserIds ?? [],
        ack: telegram.ack,
        streaming: telegram.streaming,
        webhook: telegram.webhook,
        language: telegram.language,
      },
    };
  } else {
    return [];
  }

  const defaultId = pickDefaultId(accounts, telegram.defaultAccountId, "telegram");
  const seenTokens = new Set<string>();
  const out: Array<ResolvedAccount<TelegramAccountConfig>> = [];

  for (const [rawId, rawAccount] of Object.entries(accounts)) {
    const id = normalizeId(rawId, "telegram.accounts");
    const account = rawAccount;
    ensureTelegramAccount(account, `telegram.accounts.${id}`, strict);
    if (!hasText(account.token)) continue;
    const token = account.token.trim();
    if (seenTokens.has(token)) {
      throw new Error(`telegram.accounts.${id}.token duplicates another Telegram account token`);
    }
    seenTokens.add(token);
    out.push({ id, account, isDefault: id === defaultId });
  }

  return out;
}

export function resolveDiscordAccounts(
  cfg: OpenWolfConfig,
  opts: ResolveOpts = {},
): Array<ResolvedAccount<DiscordAccountConfig>> {
  const strict = opts.strict ?? true;
  const discord = cfg.discord;
  if (!discord) return [];

  let accounts: Record<string, DiscordAccountConfig>;
  if (isObject(discord.accounts) && Object.keys(discord.accounts).length > 0) {
    accounts = discord.accounts as Record<string, DiscordAccountConfig>;
  } else if (discord.enabled) {
    accounts = {
      default: {
        enabled: true,
        token: discord.token,
        applicationId: discord.applicationId,
        ack: discord.ack,
        guildId: discord.guildId,
        allowUserIds: discord.allowUserIds,
        allowRoleIds: discord.allowRoleIds,
        defaultProfile: discord.defaultProfile,
        defaultAgentId: discord.defaultAgentId,
        threading: discord.threading,
        threadAutoArchiveMinutes: discord.threadAutoArchiveMinutes,
        dashboard: discord.dashboard,
        mediaInbound: discord.mediaInbound,
        language: discord.language,
      },
    };
  } else {
    return [];
  }

  const defaultId = pickDefaultId(accounts, discord.defaultAccountId, "discord");
  const seenTokens = new Set<string>();
  const out: Array<ResolvedAccount<DiscordAccountConfig>> = [];

  for (const [rawId, rawAccount] of Object.entries(accounts)) {
    const id = normalizeId(rawId, "discord.accounts");
    const account = rawAccount;
    ensureDiscordAccount(account, `discord.accounts.${id}`, strict);
    if (account.enabled === false) continue;
    if (!hasText(account.token) || !hasText(account.applicationId)) continue;
    const token = account.token.trim();
    if (seenTokens.has(token)) {
      throw new Error(`discord.accounts.${id}.token duplicates another Discord account token`);
    }
    seenTokens.add(token);
    out.push({ id, account, isDefault: id === defaultId });
  }

  return out;
}

const DEFAULT_SLACK_WEBHOOK_PORT = 3050;
const DEFAULT_SLACK_WEBHOOK_PATH = "/slack/events";

function hasLegacySlackConfig(account: Partial<SlackAccountConfig>): boolean {
  return [account.botToken, account.signingSecret].some((value) => hasText(value));
}

export function resolveSlackAccounts(
  cfg: OpenWolfConfig,
  opts: ResolveOpts = {},
): Array<ResolvedAccount<SlackAccountConfig>> {
  const strict = opts.strict ?? true;
  const slack = cfg.providers?.slack;
  if (!slack) return [];

  let accounts: Record<string, SlackAccountConfig>;
  if (isObject(slack.accounts) && Object.keys(slack.accounts).length > 0) {
    accounts = slack.accounts as Record<string, SlackAccountConfig>;
  } else if (hasLegacySlackConfig(slack)) {
    accounts = {
      default: {
        botToken: slack.botToken,
        signingSecret: slack.signingSecret,
        webhookPort: slack.webhookPort,
        webhookPath: slack.webhookPath,
        streaming: slack.streaming,
        streamMode: slack.streamMode,
        replyToMode: slack.replyToMode,
        allowUserIds: slack.allowUserIds,
        allowChannelIds: slack.allowChannelIds,
        language: slack.language,
      },
    };
  } else {
    return [];
  }

  const defaultId = pickDefaultId(accounts, slack.defaultAccountId, "providers.slack");
  const seenTokens = new Set<string>();
  const seenPorts = new Set<number>();
  const out: Array<ResolvedAccount<SlackAccountConfig>> = [];

  for (const [rawId, rawAccount] of Object.entries(accounts)) {
    const id = normalizeId(rawId, "providers.slack.accounts");
    const account = rawAccount;
    ensureSlackAccount(account, `providers.slack.accounts.${id}`, strict);
    if (!hasText(account.botToken) || !hasText(account.signingSecret)) continue;

    const token = account.botToken.trim();
    if (seenTokens.has(token)) {
      throw new Error(`providers.slack.accounts.${id}.botToken duplicates another Slack account token`);
    }
    seenTokens.add(token);

    const webhookPort = account.webhookPort ?? DEFAULT_SLACK_WEBHOOK_PORT;
    if (seenPorts.has(webhookPort)) {
      throw new Error(`providers.slack.accounts.${id}.webhookPort duplicates another Slack account port`);
    }
    seenPorts.add(webhookPort);

    out.push({
      id,
      isDefault: id === defaultId,
      account: {
        ...account,
        botToken: token,
        signingSecret: account.signingSecret.trim(),
        webhookPort,
        webhookPath: account.webhookPath?.trim() || DEFAULT_SLACK_WEBHOOK_PATH,
        streaming: account.streaming ?? true,
        streamMode: account.streamMode ?? "replace",
        replyToMode: account.replyToMode ?? "auto",
      },
    });
  }

  return out;
}

function hasLegacyWhatsAppConfig(account: Partial<WhatsAppAccountConfig>): boolean {
  return [account.phoneNumberId, account.verifyToken, account.appSecret, account.accessToken]
    .some((value) => hasText(value));
}

export function resolveWhatsAppAccounts(
  cfg: OpenWolfConfig,
  opts: ResolveOpts = {},
): Array<ResolvedAccount<WhatsAppAccountConfig>> {
  const strict = opts.strict ?? true;
  const whatsapp = cfg.channels?.whatsapp;
  if (!whatsapp) return [];

  let accounts: Record<string, WhatsAppAccountConfig>;
  if (isObject(whatsapp.accounts) && Object.keys(whatsapp.accounts).length > 0) {
    accounts = whatsapp.accounts as Record<string, WhatsAppAccountConfig>;
  } else if (hasLegacyWhatsAppConfig(whatsapp)) {
    accounts = {
      default: {
        phoneNumberId: whatsapp.phoneNumberId,
        verifyToken: whatsapp.verifyToken,
        appSecret: whatsapp.appSecret,
        accessToken: whatsapp.accessToken,
        webhookPort: whatsapp.webhookPort,
        ack: whatsapp.ack,
        language: whatsapp.language,
      },
    };
  } else {
    return [];
  }

  const defaultId = pickDefaultId(accounts, whatsapp.defaultAccountId, "channels.whatsapp");
  const seenPorts = new Set<number>();
  const out: Array<ResolvedAccount<WhatsAppAccountConfig>> = [];

  for (const [rawId, rawAccount] of Object.entries(accounts)) {
    const id = normalizeId(rawId, "channels.whatsapp.accounts");
    const account = rawAccount;
    ensureWhatsAppAccount(account, `channels.whatsapp.accounts.${id}`, strict);
    if (!hasText(account.phoneNumberId) || !hasText(account.accessToken)) continue;

    if (account.webhookPort !== undefined) {
      if (seenPorts.has(account.webhookPort)) {
        throw new Error(
          `channels.whatsapp.accounts.${id}.webhookPort duplicates another WhatsApp account port`,
        );
      }
      seenPorts.add(account.webhookPort);
    }

    out.push({ id, account, isDefault: id === defaultId });
  }

  return out;
}

export function resolveDefaultAccountId(
  cfg: OpenWolfConfig,
  channel: "telegram" | "discord" | "whatsapp" | "slack",
): string | undefined {
  if (channel === "telegram") {
    return resolveTelegramAccounts(cfg, { strict: false }).find((entry) => entry.isDefault)?.id;
  }
  if (channel === "discord") {
    return resolveDiscordAccounts(cfg, { strict: false }).find((entry) => entry.isDefault)?.id;
  }
  if (channel === "slack") {
    return resolveSlackAccounts(cfg, { strict: false }).find((entry) => entry.isDefault)?.id;
  }
  return resolveWhatsAppAccounts(cfg, { strict: false }).find((entry) => entry.isDefault)?.id;
}

function pickAccountLanguage<T extends { language?: LanguagePresetConfig }>(
  accounts: Array<ResolvedAccount<T>>,
  accountId?: string,
): LanguagePresetConfig | undefined {
  if (accounts.length === 0) return undefined;
  if (accountId?.trim()) {
    return accounts.find((entry) => entry.id === accountId.trim())?.account.language;
  }
  return accounts.find((entry) => entry.isDefault)?.account.language ?? accounts[0]?.account.language;
}

export function resolveAccountLanguagePreset(params: {
  cfg: OpenWolfConfig;
  channel?: string;
  accountId?: string;
}): LanguagePresetConfig | undefined {
  const channel = params.channel?.trim().toLowerCase();
  if (channel === "telegram") {
    return pickAccountLanguage(resolveTelegramAccounts(params.cfg, { strict: false }), params.accountId);
  }
  if (channel === "discord") {
    return pickAccountLanguage(resolveDiscordAccounts(params.cfg, { strict: false }), params.accountId);
  }
  if (channel === "whatsapp") {
    return pickAccountLanguage(resolveWhatsAppAccounts(params.cfg, { strict: false }), params.accountId);
  }
  if (channel === "slack") {
    return pickAccountLanguage(resolveSlackAccounts(params.cfg, { strict: false }), params.accountId);
  }
  return undefined;
}

export function hasEnabledChannel(cfg: OpenWolfConfig, channel: string): boolean {
  const id = channel.trim().toLowerCase();
  if (id === "telegram") {
    return resolveTelegramAccounts(cfg, { strict: false }).length > 0;
  }
  if (id === "discord") {
    return resolveDiscordAccounts(cfg, { strict: false }).length > 0;
  }
  if (id === "whatsapp") {
    return resolveWhatsAppAccounts(cfg, { strict: false }).length > 0;
  }
  if (id === "slack") {
    return resolveSlackAccounts(cfg, { strict: false }).length > 0;
  }
  if (id === "teams") {
    const teams = cfg.channels?.teams;
    return Boolean(
      teams?.enabled
      && teams.botToken?.trim()
      && teams.appId?.trim()
      && teams.tenantId?.trim()
      && teams.secret?.trim(),
    );
  }
  return false;
}
