import type { LanguagePresetConfig, LanguagePresetMode } from "./config.js";
import type { SessionEntry } from "./session-store.js";

export type LanguageOverrideSource =
  | "account-fixed"
  | "session-override"
  | "account-auto"
  | "fallback-auto";

export type EffectiveLanguagePolicy = {
  mode: LanguagePresetMode;
  fixed?: string;
  source: LanguageOverrideSource;
};

const LANGUAGE_ALIASES: Record<string, string> = {
  en: "en",
  english: "en",
  de: "de",
  german: "de",
  deutsch: "de",
  fr: "fr",
  french: "fr",
  es: "es",
  spanish: "es",
  espanol: "es",
  it: "it",
  italian: "it",
  pt: "pt",
  portuguese: "pt",
  nl: "nl",
  dutch: "nl",
  tr: "tr",
  turkish: "tr",
  ru: "ru",
  russian: "ru",
  uk: "uk",
  ukrainian: "uk",
  pl: "pl",
  polish: "pl",
  ar: "ar",
  arabic: "ar",
  ja: "ja",
  japanese: "ja",
  ko: "ko",
  korean: "ko",
  zh: "zh",
  chinese: "zh",
};

function sanitizeLanguageCode(raw: string): string {
  const normalized = raw.trim().toLowerCase().replace(/_/g, "-");
  if (!normalized) return "";
  const mapped = LANGUAGE_ALIASES[normalized] ?? normalized;
  if (/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/.test(mapped)) {
    return mapped;
  }
  return "";
}

function normalizePreset(input: LanguagePresetConfig | undefined): LanguagePresetConfig | undefined {
  if (!input) return undefined;
  if (input.mode === "fixed") {
    const fixed = sanitizeLanguageCode(input.fixed ?? "");
    if (!fixed) {
      return { mode: "auto" };
    }
    return { mode: "fixed", fixed };
  }
  if (input.mode === "auto") {
    return { mode: "auto" };
  }
  if (input.fixed?.trim()) {
    const fixed = sanitizeLanguageCode(input.fixed);
    return fixed ? { mode: "fixed", fixed } : { mode: "auto" };
  }
  return { mode: "auto" };
}

function normalizeSessionOverride(
  entry: SessionEntry | undefined,
): { mode: LanguagePresetMode; fixed?: string; updatedAt: number } | undefined {
  const override = entry?.languageOverride;
  if (!override) return undefined;
  if (override.mode === "fixed") {
    const fixed = sanitizeLanguageCode(override.fixed ?? "");
    if (!fixed) return undefined;
    return { ...override, mode: "fixed", fixed };
  }
  if (override.mode === "auto") {
    return { ...override, mode: "auto", fixed: undefined };
  }
  return undefined;
}

export function resolveLanguagePolicy(params: {
  accountLanguage?: LanguagePresetConfig;
  sessionEntry?: SessionEntry;
}): EffectiveLanguagePolicy {
  const account = normalizePreset(params.accountLanguage);
  const sessionOverride = normalizeSessionOverride(params.sessionEntry);

  if (account?.mode === "fixed" && account.fixed) {
    return {
      mode: "fixed",
      fixed: account.fixed,
      source: "account-fixed",
    };
  }

  if (sessionOverride?.mode === "fixed" && sessionOverride.fixed) {
    return {
      mode: "fixed",
      fixed: sessionOverride.fixed,
      source: "session-override",
    };
  }

  if (sessionOverride?.mode === "auto") {
    return {
      mode: "auto",
      source: "session-override",
    };
  }

  if (account?.mode === "auto") {
    return {
      mode: "auto",
      source: "account-auto",
    };
  }

  return {
    mode: "auto",
    source: "fallback-auto",
  };
}

export function parseLanguageInput(input: string): { mode: LanguagePresetMode; fixed?: string } {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed || trimmed === "auto") {
    return { mode: "auto" };
  }
  const fixed = sanitizeLanguageCode(trimmed);
  if (!fixed) {
    throw new Error(`Unsupported language value: ${input}`);
  }
  return { mode: "fixed", fixed };
}

export function describeLanguagePolicy(policy: EffectiveLanguagePolicy): string {
  if (policy.mode === "fixed" && policy.fixed) {
    return `fixed (${policy.fixed})`;
  }
  return "auto";
}
