import crypto from "node:crypto";
import http from "node:http";
import process from "node:process";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { Bot, InlineKeyboard, InputFile, type Context, webhookCallback } from "grammy";
import type { TelegramAccountConfig, OpenWolfConfig } from "../core/config.js";
import { getAgent, getProfile, getTeam, resolveConfigPath, resolveTeamSubagentLimits } from "../core/config.js";
import type { OpenWolfCore, OpenWolfEvent, RunChatType } from "../core/agent-runner.js";
import { parseModelRef } from "../core/agent-runner.js";
import { TeamOrchestrator } from "../core/team-orchestrator.js";
import { SenderStore } from "../core/sender-pairing.js";
import { extractFileTags, stripFileTags, guessMimeType } from "../core/file-handler.js";
import { listSkills } from "../core/skills.js";
import { formatTokenCount } from "../core/status.js";
import { getTelegramCommandMenu, getHelpText } from "../core/commands.js";
import { createDraftStream, splitMessageSmart } from "./draft-stream.js";
import { createTelegramApprovalAdapter } from "./telegram-approval-adapter.js";
import {
  isRenderableStreamingSeed,
  markdownToTelegramHtml,
  markdownToTelegramHtmlChunks,
  markdownToTelegramPlainText,
  telegramHtmlToPlainText,
} from "./format.js";
import type { AgentEvent } from "@mariozechner/pi-agent-core";
import { getModels } from "@mariozechner/pi-ai";
import { listCustomModels } from "../core/custom-models.js";
import { resolveSessionLlm } from "../core/runtime-facts.js";
import { parseLanguageInput, resolveLanguagePolicy } from "../core/language-policy.js";
import { createLifecycleReactionController, resolveLifecycleReactionsConfig } from "../channels/lifecycle-reactions.js";

const TELEGRAM_GENERAL_TOPIC_ID = 1;
const TELEGRAM_TYPING_INTERVAL_MS = 4_000;
const MODEL_MENU_PAGE_SIZE = 7;
const MODEL_MENU_TTL_MS = 15 * 60 * 1000;
const OPENROUTER_MODELS_CACHE_TTL_MS = 5 * 60 * 1000;
const MINIMAX_QUOTA_ENDPOINTS = [
  "https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains",
  "https://api.minimax.io/v1/api/openplatform/coding_plan/remains",
] as const;

const OPENROUTER_CURATED_MODELS = [
  "deepseek/deepseek-chat-v3",
  "minimax/minimax-m2.5",
  "moonshot/kimi-k2.5",
  "z-ai/glm-4.5-air:free",
  "z-ai/glm-4.7",
  "z-ai/glm-4.7-flash",
  "z-ai/glm-5",
] as const;

type ModelMenuState = {
  chatId: number;
  sessionKey: string;
  provider: string;
  currentModel: string;
  models: string[];
  createdAt: number;
};

let openRouterModelsCache: { fetchedAt: number; models: string[] } | undefined;
const modelMenuStates = new Map<string, ModelMenuState>();

function cleanupModelMenuStates(now = Date.now()): void {
  for (const [token, state] of modelMenuStates.entries()) {
    if (now - state.createdAt > MODEL_MENU_TTL_MS) {
      modelMenuStates.delete(token);
    }
  }
}

function getModelMenuState(token: string, chatId: number): ModelMenuState | undefined {
  cleanupModelMenuStates();
  const state = modelMenuStates.get(token);
  if (!state) return undefined;
  if (state.chatId !== chatId) return undefined;
  if (Date.now() - state.createdAt > MODEL_MENU_TTL_MS) {
    modelMenuStates.delete(token);
    return undefined;
  }
  return state;
}

function setModelMenuState(token: string, state: ModelMenuState): void {
  cleanupModelMenuStates();
  modelMenuStates.set(token, state);
}

function createModelMenuToken(): string {
  return crypto.randomBytes(4).toString("hex");
}

function normalizeProvider(input: string | undefined): string {
  const raw = input?.trim().toLowerCase() || "";
  if (!raw) return "";
  return raw.includes("/") ? raw.split("/")[0]!.trim() : raw;
}

function uniqStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function truncateLabel(text: string, max = 30): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "now";
  const totalSecs = Math.floor(ms / 1000);
  const days = Math.floor(totalSecs / 86_400);
  const hours = Math.floor((totalSecs % 86_400) / 3_600);
  const mins = Math.floor((totalSecs % 3_600) / 60);
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (mins > 0) parts.push(`${mins}m`);
  if (parts.length === 0) {
    parts.push(`${totalSecs % 60}s`);
  }
  return parts.join(" ");
}

function formatPercent(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "0%";
  return `${value.toFixed(value >= 10 ? 0 : 1)}%`;
}

function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return "(missing)";
  if (trimmed.length <= 10) return "***";
  return `${trimmed.slice(0, 8)}...${trimmed.slice(-6)}`;
}

function extractConfiguredModelsForProvider(cfg: OpenWolfConfig, provider: string): string[] {
  const out: string[] = [];
  if (cfg.llm.provider === provider && cfg.llm.model?.trim()) {
    out.push(cfg.llm.model.trim());
  }
  const custom = cfg.customModels ?? {};
  for (const key of Object.keys(custom)) {
    const trimmed = key.trim();
    if (!trimmed) continue;
    if (trimmed.includes("/")) {
      const [p, ...rest] = trimmed.split("/");
      if (p.trim() !== provider) continue;
      const model = rest.join("/").trim();
      if (model) out.push(model);
      continue;
    }
    if (cfg.llm.provider === provider) {
      out.push(trimmed);
    }
  }
  return uniqStrings(out);
}

async function fetchOpenRouterModelIds(force = false): Promise<string[]> {
  const now = Date.now();
  if (
    !force &&
    openRouterModelsCache &&
    now - openRouterModelsCache.fetchedAt <= OPENROUTER_MODELS_CACHE_TTL_MS
  ) {
    return openRouterModelsCache.models;
  }

  const headers: Record<string, string> = {};
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  const response = await fetch("https://openrouter.ai/api/v1/models", {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`OpenRouter model fetch failed (${response.status}): ${detail || response.statusText}`);
  }
  const body = (await response.json()) as { data?: Array<{ id?: string }> };
  const ids = uniqStrings((body.data ?? []).map((m) => m.id?.trim() ?? "")).sort((a, b) => a.localeCompare(b));
  openRouterModelsCache = { fetchedAt: now, models: ids };
  return ids;
}

function chooseOpenRouterModels(params: {
  available: string[];
  currentModel: string;
  configuredModels: string[];
}): string[] {
  const availableSet = new Set(params.available);
  const ordered: string[] = [];
  for (const model of OPENROUTER_CURATED_MODELS) {
    if (availableSet.has(model)) {
      ordered.push(model);
    }
  }
  for (const model of [params.currentModel, ...params.configuredModels]) {
    if (model && availableSet.has(model)) {
      ordered.push(model);
    }
  }
  const currentVendor = params.currentModel.includes("/") ? params.currentModel.split("/")[0] : "";
  if (currentVendor) {
    for (const model of params.available) {
      if (model.startsWith(`${currentVendor}/`)) {
        ordered.push(model);
      }
    }
  }
  for (const model of params.available) {
    ordered.push(model);
  }
  const deduped = uniqStrings(ordered);
  return deduped.slice(0, 84);
}

async function resolveModelCatalog(params: {
  cfg: OpenWolfConfig;
  provider: string;
  currentModel: string;
  forceRefresh?: boolean;
}): Promise<{ models: string[]; note?: string }> {
  const provider = params.provider.trim().toLowerCase();
  const configured = extractConfiguredModelsForProvider(params.cfg, provider);
  if (provider !== "openrouter") {
    let registry: string[] = [];
    try {
      registry = getModels(provider as any).map((m) => m.id?.trim() ?? "").filter((id) => id.length > 0);
    } catch {
      registry = [];
    }
    const custom = listCustomModels(params.cfg)
      .filter((item) => item.key.toLowerCase().startsWith(`${provider}/`))
      .map((item) => item.key.split("/").slice(1).join("/").trim())
      .filter((id) => id.length > 0);
    return { models: uniqStrings([params.currentModel, ...configured, ...registry, ...custom]) };
  }

  try {
    const remote = await fetchOpenRouterModelIds(params.forceRefresh === true);
    const selected = chooseOpenRouterModels({
      available: remote,
      currentModel: params.currentModel,
      configuredModels: configured,
    });
    return { models: uniqStrings([...selected, params.currentModel, ...configured]) };
  } catch (err) {
    const note = err instanceof Error ? err.message : String(err);
    return {
      models: uniqStrings([params.currentModel, ...configured]),
      note: `OpenRouter catalog unavailable: ${note}`,
    };
  }
}

function buildModelMenuMessage(state: ModelMenuState, page: number, note?: string): string {
  const totalPages = Math.max(1, Math.ceil(state.models.length / MODEL_MENU_PAGE_SIZE));
  const safePage = Math.min(Math.max(page, 0), totalPages - 1);
  const start = safePage * MODEL_MENU_PAGE_SIZE + 1;
  const end = Math.min(state.models.length, start + MODEL_MENU_PAGE_SIZE - 1);
  const lines = [
    `🧠 <b>Models (${escapeHtml(state.provider)})</b> — ${state.models.length} available`,
    `Current: <code>${escapeHtml(`${state.provider}/${state.currentModel}`)}</code>`,
    `Page ${safePage + 1}/${totalPages} · showing ${start}-${end}`,
    "Tap a model to switch this chat session.",
  ];
  if (note?.trim()) {
    lines.push(`ℹ️ ${escapeHtml(note.trim())}`);
  }
  return lines.join("\n");
}

function buildModelMenuKeyboard(state: ModelMenuState, token: string, page: number): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  const totalPages = Math.max(1, Math.ceil(state.models.length / MODEL_MENU_PAGE_SIZE));
  const safePage = Math.min(Math.max(page, 0), totalPages - 1);
  const offset = safePage * MODEL_MENU_PAGE_SIZE;
  const slice = state.models.slice(offset, offset + MODEL_MENU_PAGE_SIZE);

  for (let i = 0; i < slice.length; i += 1) {
    const index = offset + i;
    const model = slice[i]!;
    const selected = model === state.currentModel;
    const label = selected ? `✓ ${truncateLabel(model, 28)}` : truncateLabel(model, 30);
    keyboard.text(label, `model_pick:${token}:${index}`).row();
  }

  const hasPrev = safePage > 0;
  const hasNext = safePage < totalPages - 1;
  if (hasPrev) {
    keyboard.text("◀ Prev", `model_page:${token}:${safePage - 1}`);
  }
  if (hasNext) {
    keyboard.text("Next ▶", `model_page:${token}:${safePage + 1}`);
  }
  if (hasPrev || hasNext) {
    keyboard.row();
  }

  keyboard.text("🔄 Refresh", `model_refresh:${token}`).text("❌ Close", `model_close:${token}`);
  return keyboard;
}

const MINIMAX_PERCENT_KEYS = [
  "used_percent",
  "usedPercent",
  "usage_percent",
  "usagePercent",
  "used_rate",
  "usage_rate",
  "used_ratio",
  "usage_ratio",
  "usedRatio",
  "usageRatio",
] as const;

const MINIMAX_USED_KEYS = [
  "used",
  "usage",
  "used_amount",
  "usedAmount",
  "used_tokens",
  "usedTokens",
  "used_quota",
  "usedQuota",
  "used_times",
  "usedTimes",
  "prompt_used",
  "promptUsed",
  "used_prompt",
  "usedPrompt",
  "prompts_used",
  "promptsUsed",
  "current_interval_usage_count",
  "currentIntervalUsageCount",
  "consumed",
] as const;

const MINIMAX_TOTAL_KEYS = [
  "total",
  "total_amount",
  "totalAmount",
  "total_tokens",
  "totalTokens",
  "total_quota",
  "totalQuota",
  "total_times",
  "totalTimes",
  "prompt_total",
  "promptTotal",
  "total_prompt",
  "totalPrompt",
  "prompt_limit",
  "promptLimit",
  "limit_prompt",
  "limitPrompt",
  "prompts_total",
  "promptsTotal",
  "total_prompts",
  "totalPrompts",
  "current_interval_total_count",
  "currentIntervalTotalCount",
  "limit",
  "quota",
  "quota_limit",
  "quotaLimit",
  "max",
] as const;

const MINIMAX_REMAINING_KEYS = [
  "remain",
  "remaining",
  "remain_amount",
  "remainingAmount",
  "remaining_amount",
  "remain_tokens",
  "remainingTokens",
  "remaining_tokens",
  "remain_quota",
  "remainingQuota",
  "remaining_quota",
  "remain_times",
  "remainingTimes",
  "remaining_times",
  "prompt_remain",
  "promptRemain",
  "remain_prompt",
  "remainPrompt",
  "prompt_remaining",
  "promptRemaining",
  "remaining_prompt",
  "remainingPrompt",
  "prompts_remaining",
  "promptsRemaining",
  "prompt_left",
  "promptLeft",
  "prompts_left",
  "promptsLeft",
  "left",
] as const;

const MINIMAX_RESET_KEYS = [
  "reset_at",
  "resetAt",
  "reset_time",
  "resetTime",
  "next_reset_at",
  "nextResetAt",
  "next_reset_time",
  "nextResetTime",
  "expires_at",
  "expiresAt",
  "expire_at",
  "expireAt",
  "end_time",
  "endTime",
  "window_end",
  "windowEnd",
] as const;

const MINIMAX_PLAN_KEYS = ["plan", "plan_name", "planName", "product", "tier"] as const;
const MINIMAX_WINDOW_HOUR_KEYS = [
  "window_hours",
  "windowHours",
  "duration_hours",
  "durationHours",
  "hours",
] as const;
const MINIMAX_WINDOW_MINUTE_KEYS = [
  "window_minutes",
  "windowMinutes",
  "duration_minutes",
  "durationMinutes",
  "minutes",
] as const;

type MinimaxQuotaInfo = {
  plan?: string;
  windowLabel: string;
  usedPercent: number;
  usedCount?: number;
  totalCount?: number;
  remainingCount?: number;
  resetAt?: number;
};

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function pickNumber(record: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string") {
      const parsed = Number.parseFloat(value);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return undefined;
}

function pickString(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

function parseEpoch(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1e12 ? Math.floor(value * 1000) : Math.floor(value);
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return undefined;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 100) return 100;
  return value;
}

function hasAnyKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.some((key) => key in record);
}

function scoreMinimaxUsageRecord(record: Record<string, unknown>): number {
  let score = 0;
  if (hasAnyKeys(record, MINIMAX_PERCENT_KEYS)) score += 4;
  if (hasAnyKeys(record, MINIMAX_TOTAL_KEYS)) score += 3;
  if (hasAnyKeys(record, MINIMAX_USED_KEYS) || hasAnyKeys(record, MINIMAX_REMAINING_KEYS)) score += 2;
  if (hasAnyKeys(record, MINIMAX_RESET_KEYS)) score += 1;
  if (hasAnyKeys(record, MINIMAX_PLAN_KEYS)) score += 1;
  return score;
}

function collectMinimaxUsageCandidates(root: Record<string, unknown>): Record<string, unknown>[] {
  const queue: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }];
  const seen = new Set<object>();
  const candidates: Array<{ record: Record<string, unknown>; score: number; depth: number }> = [];
  const MAX_SCAN_DEPTH = 4;
  const MAX_SCAN_NODES = 60;
  let scanned = 0;

  while (queue.length > 0 && scanned < MAX_SCAN_NODES) {
    const next = queue.shift();
    if (!next) break;
    scanned += 1;
    const { value, depth } = next;
    if (isObjectRecord(value)) {
      if (seen.has(value)) continue;
      seen.add(value);
      const score = scoreMinimaxUsageRecord(value);
      if (score > 0) {
        candidates.push({ record: value, score, depth });
      }
      if (depth < MAX_SCAN_DEPTH) {
        for (const nested of Object.values(value)) {
          if (isObjectRecord(nested) || Array.isArray(nested)) {
            queue.push({ value: nested, depth: depth + 1 });
          }
        }
      }
      continue;
    }
    if (Array.isArray(value) && depth < MAX_SCAN_DEPTH) {
      for (const nested of value) {
        if (isObjectRecord(nested) || Array.isArray(nested)) {
          queue.push({ value: nested, depth: depth + 1 });
        }
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.depth - b.depth);
  return candidates.map((entry) => entry.record);
}

function deriveMinimaxWindowLabel(payload: Record<string, unknown>): string {
  const hours = pickNumber(payload, MINIMAX_WINDOW_HOUR_KEYS);
  if (hours && Number.isFinite(hours)) {
    return `${hours}h`;
  }
  const minutes = pickNumber(payload, MINIMAX_WINDOW_MINUTE_KEYS);
  if (minutes && Number.isFinite(minutes)) {
    return `${minutes}m`;
  }
  return "5h";
}

function deriveMinimaxUsedPercent(payload: Record<string, unknown>): number | undefined {
  const total = pickNumber(payload, MINIMAX_TOTAL_KEYS);
  let used = pickNumber(payload, MINIMAX_USED_KEYS);
  const remaining = pickNumber(payload, MINIMAX_REMAINING_KEYS);
  if (used === undefined && remaining !== undefined && total !== undefined) {
    used = total - remaining;
  }

  if (total && total > 0 && used !== undefined && Number.isFinite(used)) {
    return clampPercent((used / total) * 100);
  }

  const percentRaw = pickNumber(payload, MINIMAX_PERCENT_KEYS);
  if (percentRaw !== undefined) {
    return clampPercent(percentRaw <= 1 ? percentRaw * 100 : percentRaw);
  }
  return undefined;
}

function formatQuotaCount(value: number | undefined): string | undefined {
  if (value === undefined || !Number.isFinite(value)) {
    return undefined;
  }
  if (Math.abs(value - Math.round(value)) < 0.001) {
    return String(Math.max(0, Math.round(value)));
  }
  return Math.max(0, value).toFixed(2);
}

function resolveMinimaxQuotaApiKey(provider: string): { key?: string; label: string } {
  const normalized = provider.trim().toLowerCase();
  if (normalized === "minimax-cn") {
    const key = process.env.MINIMAX_CN_API_KEY?.trim()
      || process.env.MINIMAX_CODE_PLAN_KEY?.trim()
      || process.env.MINIMAX_API_KEY?.trim();
    return { key, label: "MINIMAX_CN_API_KEY (fallback: MINIMAX_CODE_PLAN_KEY / MINIMAX_API_KEY)" };
  }
  const key = process.env.MINIMAX_CODE_PLAN_KEY?.trim() || process.env.MINIMAX_API_KEY?.trim();
  return { key, label: "MINIMAX_CODE_PLAN_KEY or MINIMAX_API_KEY" };
}

function parseMinimaxQuotaPayload(payload: unknown): MinimaxQuotaInfo {
  if (!isObjectRecord(payload)) {
    throw new Error("MiniMax quota returned invalid JSON.");
  }

  const baseResp = isObjectRecord(payload.base_resp) ? payload.base_resp : undefined;
  const statusCode = baseResp ? pickNumber(baseResp, ["status_code"]) : undefined;
  if (statusCode !== undefined && statusCode !== 0) {
    throw new Error(pickString(baseResp ?? {}, ["status_msg"]) ?? "MiniMax API error");
  }

  const root = isObjectRecord(payload.data) ? payload.data : payload;
  const candidates = collectMinimaxUsageCandidates(root);
  let usageRecord = root;
  let usedPercent = deriveMinimaxUsedPercent(root);
  for (const candidate of candidates) {
    const pct = deriveMinimaxUsedPercent(candidate);
    if (pct === undefined) continue;
    usageRecord = candidate;
    usedPercent = pct;
    break;
  }

  if (usedPercent === undefined) {
    throw new Error("MiniMax quota response shape is unsupported.");
  }

  const totalCount = pickNumber(usageRecord, MINIMAX_TOTAL_KEYS) ?? pickNumber(root, MINIMAX_TOTAL_KEYS);
  let usedCount = pickNumber(usageRecord, MINIMAX_USED_KEYS) ?? pickNumber(root, MINIMAX_USED_KEYS);
  let remainingCount = pickNumber(usageRecord, MINIMAX_REMAINING_KEYS) ?? pickNumber(root, MINIMAX_REMAINING_KEYS);
  if (usedCount === undefined && remainingCount !== undefined && totalCount !== undefined) {
    usedCount = totalCount - remainingCount;
  }
  if (remainingCount === undefined && usedCount !== undefined && totalCount !== undefined) {
    remainingCount = totalCount - usedCount;
  }

  const resetAt = parseEpoch(pickString(usageRecord, MINIMAX_RESET_KEYS))
    ?? parseEpoch(pickNumber(usageRecord, MINIMAX_RESET_KEYS))
    ?? parseEpoch(pickString(root, MINIMAX_RESET_KEYS))
    ?? parseEpoch(pickNumber(root, MINIMAX_RESET_KEYS));

  return {
    plan: pickString(usageRecord, MINIMAX_PLAN_KEYS) ?? pickString(root, MINIMAX_PLAN_KEYS),
    windowLabel: deriveMinimaxWindowLabel(usageRecord),
    usedPercent,
    usedCount,
    totalCount,
    remainingCount,
    resetAt,
  };
}

async function fetchMinimaxQuota(apiKey: string): Promise<MinimaxQuotaInfo> {
  const errors: string[] = [];
  for (const endpoint of MINIMAX_QUOTA_ENDPOINTS) {
    try {
      const response = await fetch(endpoint, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "MM-API-Source": "OpenWolf",
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
      }
      const payload = await response.json().catch(() => null);
      return parseMinimaxQuotaPayload(payload);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      errors.push(`${new URL(endpoint).host}: ${detail}`);
    }
  }
  throw new Error(errors.join(" | "));
}

async function fetchOpenRouterQuota(): Promise<{
  label?: string;
  usage: number;
  limit: number | null;
  remaining: number | null;
  isFreeTier?: boolean;
  rateLimitRequests?: number;
  rateLimitInterval?: string;
}> {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY is not set.");
  }
  const response = await fetch("https://openrouter.ai/api/v1/auth/key", {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`OpenRouter quota fetch failed (${response.status}): ${detail || response.statusText}`);
  }
  const payload = (await response.json()) as {
    data: {
      label?: string;
      usage: number;
      limit: number | null;
      is_free_tier?: boolean;
      rate_limit?: { requests?: number; interval?: string };
    };
  };
  const usage = payload.data?.usage ?? 0;
  const limit = payload.data?.limit ?? null;
  return {
    label: payload.data?.label,
    usage,
    limit,
    remaining: limit !== null ? limit - usage : null,
    isFreeTier: payload.data?.is_free_tier,
    rateLimitRequests: payload.data?.rate_limit?.requests,
    rateLimitInterval: payload.data?.rate_limit?.interval,
  };
}

function splitTelegram(text: string, maxLen = 3500): string[] {
  const out: string[] = [];
  let buf = text.trim();
  while (buf.length > maxLen) {
    const slice = buf.slice(0, maxLen);
    const cut = Math.max(slice.lastIndexOf("\n\n"), slice.lastIndexOf("\n"), slice.lastIndexOf(". "));
    const idx = cut > 500 ? cut : maxLen;
    out.push(buf.slice(0, idx).trim());
    buf = buf.slice(idx).trim();
  }
  if (buf) out.push(buf);
  return out.length > 0 ? out : ["(empty)"];
}

function buildWebhookSecret(token: string, label: string): string {
  return crypto.createHash("sha256").update(`${token}|${label}`).digest("hex");
}

function normalizeWebhookPath(input: string | undefined): string {
  const value = input?.trim() || "/openwolf/telegram/webhook";
  return value.startsWith("/") ? value : `/${value}`;
}

function resolveWebhookMode(cfg: OpenWolfConfig["telegram"]): {
  enabled: boolean;
  publicUrl: string;
  path: string;
  port: number;
  secretToken: string;
  dropPendingUpdates: boolean;
} {
  const webhook = cfg?.webhook ?? {};
  const enabled = webhook.enabled === true || Boolean(webhook.url?.trim());
  if (!enabled) {
    return {
      enabled: false,
      publicUrl: "",
      path: "",
      port: 0,
      secretToken: "",
      dropPendingUpdates: false,
    };
  }

  const publicBase = webhook.url?.trim();
  if (!publicBase) {
    throw new Error("Telegram webhook is enabled, but telegram.webhook.url is missing.");
  }

  const path = normalizeWebhookPath(webhook.path);
  const candidatePort = Number(webhook.port);
  const port = Number.isInteger(candidatePort) && candidatePort > 0 && candidatePort <= 65535 ? candidatePort : 3001;
  const dropPendingUpdates = webhook.dropPendingUpdates ?? true;
  const token = cfg?.token?.trim() ?? "";
  const secretToken = webhook.secretToken?.trim().length
    ? webhook.secretToken.trim()
    : buildWebhookSecret(token, path);

  let publicUrl: string;
  try {
    const url = new URL(publicBase);
    url.pathname = `${url.pathname.replace(/\/$/, "")}${path}`;
    publicUrl = url.toString();
  } catch {
    throw new Error(`Invalid telegram.webhook.url: ${publicBase}`);
  }

  return {
    enabled: true,
    publicUrl,
    path,
    port,
    secretToken,
    dropPendingUpdates,
  };
}

const TELEGRAM_WEBHOOK_HEALTH_TIMEOUT_MS = 5_000;

async function probeTelegramWebhookEndpoint(url: string, secretToken: string): Promise<void> {
  const payload = JSON.stringify({ update_id: 1 });
  const headers = {
    "Content-Type": "application/json",
    "X-Telegram-Bot-Api-Secret-Token": secretToken,
  };
  const mismatchToken = `${secretToken}-invalid`;

  const parseResponseBody = async (res: Response): Promise<string> => {
    try {
      return (await res.text()).slice(0, 200);
    } catch {
      return "";
    }
  };

  const goodRes = await fetch(url, {
    method: "POST",
    headers,
    body: payload,
    signal: AbortSignal.timeout(TELEGRAM_WEBHOOK_HEALTH_TIMEOUT_MS),
  });
  const goodSnippet = await parseResponseBody(goodRes);
  if (goodRes.status !== 200) {
    throw new Error(
      `Telegram webhook health check failed: expected 200 for valid signed probe at ${url}, got ${goodRes.status}. ${goodSnippet ? `Body: ${goodSnippet}` : ""}`,
    );
  }

  const badRes = await fetch(url, {
    method: "POST",
    headers: {
      ...headers,
      "X-Telegram-Bot-Api-Secret-Token": mismatchToken,
    },
    body: payload,
    signal: AbortSignal.timeout(TELEGRAM_WEBHOOK_HEALTH_TIMEOUT_MS),
  });
  const badSnippet = await parseResponseBody(badRes);
  if (badRes.status !== 401) {
    throw new Error(
      `Telegram webhook health check failed: invalid secret token was not rejected at ${url} (status ${badRes.status}). ${badSnippet ? `Body: ${badSnippet}` : ""}`,
    );
  }

  process.stdout.write(`OpenWolf Telegram webhook health check passed for ${url}.\n`);
}

type ReplyTarget = { chatId: number; threadId?: number; typingThreadId?: number };

function resolveTelegramThreadContext(ctx: Context): {
  sendThreadId?: number;
  sessionThreadId?: number;
  typingThreadId?: number;
} {
  const chat = ctx.chat;
  const rawThreadId = (ctx.message as { message_thread_id?: number } | undefined)?.message_thread_id;
  const normalizedThreadId =
    rawThreadId === undefined || !Number.isInteger(rawThreadId) ? undefined : Math.trunc(rawThreadId);
  const isForum = chat?.type === "supergroup" && Boolean((chat as { is_forum?: boolean }).is_forum);
  const threadIdForForum = normalizedThreadId ?? (isForum ? TELEGRAM_GENERAL_TOPIC_ID : undefined);

  if (!threadIdForForum || threadIdForForum <= 0) {
    return {};
  }

  if (chat?.type === "private") {
    return {};
  }

  if (chat?.type === "supergroup" && isForum) {
    const threadId = threadIdForForum;
    return {
      sessionThreadId: threadId,
      sendThreadId: threadId === TELEGRAM_GENERAL_TOPIC_ID ? undefined : threadId,
      typingThreadId: threadId,
    };
  }

  if (chat?.type === "supergroup" && !Boolean((chat as { is_forum?: boolean }).is_forum)) {
    return {
      sessionThreadId: undefined,
      sendThreadId: undefined,
      typingThreadId: undefined,
    };
  }

  return {
    sessionThreadId: undefined,
    sendThreadId: undefined,
    typingThreadId: undefined,
  };
}

export type TelegramBotRuntime = {
  bot: Bot;
  accountId: string;
  stop: () => Promise<void>;
};

function getReplyTarget(ctx: Context): ReplyTarget | undefined {
  const chatId = ctx.chat?.id;
  if (!chatId) return undefined;
  const { sendThreadId, typingThreadId } = resolveTelegramThreadContext(ctx);
  if (sendThreadId || typingThreadId) {
    return { chatId, threadId: sendThreadId, typingThreadId };
  }
  return { chatId };
}

function buildDraftMessageOptions(
  target: ReplyTarget,
  replyToMessageId?: number,
): Record<string, number> | undefined {
  const options: Record<string, number> = {};
  if (target.threadId !== undefined) {
    options.message_thread_id = target.threadId;
  }
  if (replyToMessageId !== undefined) {
    options.reply_to_message_id = replyToMessageId;
  }
  return Object.keys(options).length > 0 ? options : undefined;
}

function getSessionKey(ctx: Context, accountId = "default"): string {
  const chatId = ctx.chat?.id;
  if (!chatId) {
    return `tg:${accountId}:unknown`;
  }
  const { sessionThreadId } = resolveTelegramThreadContext(ctx);
  return sessionThreadId
    ? `tg:${accountId}:${chatId}:thread:${sessionThreadId}`
    : `tg:${accountId}:${chatId}`;
}

const activeAgents = new Map<string, string>(); // accountId:chatId -> agentId

function activeAgentKey(accountId: string, chatId: number): string {
  return `${accountId}:${chatId}`;
}

function getEffectiveSessionKey(ctx: Context, accountId = "default"): string {
  const base = getSessionKey(ctx, accountId);
  const chatId = ctx.chat?.id;
  if (chatId) {
    const agentId = activeAgents.get(activeAgentKey(accountId, chatId));
    if (agentId) return `${base}:agent:${agentId}`;
  }
  return base;
}

function resolveTelegramChatType(ctx: Context): RunChatType {
  const { sessionThreadId } = resolveTelegramThreadContext(ctx);
  if (sessionThreadId) return "thread";
  const chatType = ctx.chat?.type;
  if (chatType === "private") return "direct";
  if (chatType === "group" || chatType === "supergroup" || chatType === "channel") return "group";
  return "unknown";
}

function shouldRespondInGroup(text: string, botUsername: string | undefined): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/")) return true;
  if (!botUsername) return false;
  return trimmed.includes(`@${botUsername}`);
}

export function shouldHandleGroupMedia(params: {
  caption?: string;
  text?: string;
  botUsername?: string;
  isReplyToBot: boolean;
}): boolean {
  if (params.isReplyToBot) return true;
  const source = params.caption?.trim() || params.text?.trim() || "";
  return shouldRespondInGroup(source, params.botUsername);
}

type ResolvedTelegramStreaming = {
  enabled: boolean;
  mode: "off" | "partial" | "block";
  throttleMs: number;
  blockMinChars: number;
  blockMaxChars: number;
};

function resolveTelegramStreaming(cfg: OpenWolfConfig["telegram"]): ResolvedTelegramStreaming {
  const stream = cfg?.streaming;
  if (stream === undefined) {
    return { enabled: true, mode: "partial", throttleMs: 300, blockMinChars: 200, blockMaxChars: 800 };
  }
  if (typeof stream === "boolean") {
    return { enabled: stream, mode: stream ? "partial" : "off", throttleMs: 300, blockMinChars: 200, blockMaxChars: 800 };
  }

  const blockMinChars = stream.blockMinChars ?? 200;
  const blockMaxChars = stream.blockMaxChars ?? 800;

  return {
    enabled: stream.enabled ?? true,
    mode: stream.mode === "block" ? "block" : stream.mode === "off" ? "off" : "partial",
    throttleMs: stream.throttleMs ?? 300,
    blockMinChars,
    blockMaxChars: blockMaxChars < blockMinChars ? blockMinChars : blockMaxChars,
  };
}

// --- Retry helper (BUG-4: getFile retry with exponential backoff) ---

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      }
    }
  }
  throw lastError;
}

// --- Telegram media download helper (BUG-3) ---

async function downloadTelegramFile(
  bot: Bot,
  token: string,
  fileId: string,
  mediaType: string,
): Promise<string> {
  const file = await withRetry(() => bot.api.getFile(fileId));
  if (!file.file_path) {
    throw new Error("Telegram getFile returned no file_path");
  }

  const url = `https://api.telegram.org/file/bot${token}/${file.file_path}`;
  const response = await withRetry(async () => {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
    return res;
  });

  const buffer = Buffer.from(await response.arrayBuffer());
  const ext = path.extname(file.file_path) || "";
  const mediaDir = path.join(os.homedir(), ".openwolf", "media");
  await fs.mkdir(mediaDir, { recursive: true });

  const filename = `tg_${mediaType}_${Date.now()}${ext}`;
  const filePath = path.join(mediaDir, filename);
  await fs.writeFile(filePath, buffer);

  return filePath;
}

export async function startTelegramBot(params: {
  cfg: OpenWolfConfig;
  core: OpenWolfCore;
  accountId?: string;
  account?: TelegramAccountConfig;
}): Promise<TelegramBotRuntime> {
  const accountId = params.accountId?.trim() || "default";
  const telegramCfg = params.account ?? params.cfg.telegram;
  const token = telegramCfg?.token?.trim();
  if (!token) {
    throw new Error("Missing telegram.token in config.");
  }
  const allow = new Set<number>(telegramCfg?.allowUserIds ?? []);
  if (allow.size === 0) {
    throw new Error("telegram.allowUserIds must be non-empty.");
  }

  const bot = new Bot(token);
  const me = await bot.api.getMe();
  const username = me.username;

  const sendText = async (
    target: ReplyTarget,
    text: string,
    options: Parameters<typeof bot.api.sendMessage>[2] = {},
  ): Promise<void> => {
    const opts = {
      ...(target.threadId ? { message_thread_id: target.threadId } : {}),
      ...(options ?? {}),
    };
    await bot.api.sendMessage(target.chatId, text, opts);
  };

  const isTelegramHtmlParseError = (err: unknown): boolean => {
    const message = err instanceof Error ? err.message : String(err);
    return /can't parse entities|parse entities|entity|unsupported start tag/i.test(message);
  };

  const sendHtml = async (
    target: ReplyTarget,
    html: string,
    options: Parameters<typeof bot.api.sendMessage>[2] = {},
  ): Promise<void> => {
    try {
      await sendText(target, html, { parse_mode: "HTML", ...(options ?? {}) });
      return;
    } catch (err) {
      if (!isTelegramHtmlParseError(err)) {
        throw err;
      }
      const fallback = telegramHtmlToPlainText(html);
      await sendText(target, fallback, { ...(options ?? {}) });
    }
  };

  const sendTaggedFile = async (
    target: ReplyTarget,
    filePath: string,
    options: Record<string, unknown> = {},
  ): Promise<void> => {
    try {
      await fs.access(filePath);
    } catch {
      await sendText(target, `Could not send file: ${filePath}`);
      return;
    }

    const sendOpts = {
      ...(target.threadId ? { message_thread_id: target.threadId } : {}),
      ...(options ?? {}),
    };
    const mime = guessMimeType(filePath).toLowerCase();

    if (mime.startsWith("image/")) {
      const sent = await bot.api
        .sendPhoto(target.chatId, new InputFile(filePath), sendOpts as any)
        .then(() => true)
        .catch(() => false);
      if (sent) return;
    } else if (mime.startsWith("video/")) {
      const sent = await bot.api
        .sendVideo(target.chatId, new InputFile(filePath), sendOpts as any)
        .then(() => true)
        .catch(() => false);
      if (sent) return;
    }

    try {
      await bot.api.sendDocument(target.chatId, new InputFile(filePath), sendOpts as any);
    } catch {
      await sendText(target, `Could not send file: ${filePath}`);
    }
  };

  const sendChunks = async (target: ReplyTarget, text: string): Promise<void> => {
    const chunks = markdownToTelegramHtmlChunks(text || "(empty)");
    for (const chunk of chunks) {
      await sendHtml(target, chunk);
    }
  };

  const sendTyping = async (target: ReplyTarget): Promise<void> => {
    const opts = target.typingThreadId ? { message_thread_id: target.typingThreadId } : undefined;
    await bot.api.sendChatAction(target.chatId, "typing", opts);
  };

  const startTypingLoop = (target: ReplyTarget): (() => void) => {
    let active = true;
    void sendTyping(target).catch(() => undefined);
    const timer = setInterval(() => {
      if (!active) return;
      void sendTyping(target).catch(() => undefined);
    }, TELEGRAM_TYPING_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  };

  const formatSubagentAnnounce = (event: Extract<OpenWolfEvent, { type: "subagent_announce" }>): string => {
    const label = event.label ?? event.task;
    const lines = [`[Subagent ${event.status.toUpperCase()}] ${label}`, `Session: ${event.childSessionKey}`];
    if (event.modelWarning) {
      lines.push(`Model warning: ${event.modelWarning}`);
    }
    if (event.resultText.trim()) {
      lines.push(event.resultText.trim());
    }
    return lines.join("\n");
  };

  const createPromptEventHandler = (
    target: ReplyTarget,
    onEvent?: (event: AgentEvent | OpenWolfEvent) => void,
  ) => {
    return (event: AgentEvent | OpenWolfEvent) => {
      onEvent?.(event);
      if (event.type === "subagent_announce") {
        void sendChunks(target, formatSubagentAnnounce(event)).catch(() => undefined);
      }
    };
  };

  const runInBackground = (ctx: Context, fn: (target: ReplyTarget) => Promise<void>): void => {
    const target = getReplyTarget(ctx);
    if (!target) return;
    void (async () => {
      const stopTyping = startTypingLoop(target);
      try {
        await fn(target);
      } catch (err) {
        await sendHtml(
          target,
          `⚠️ <b>Error</b>\n${escapeHtml(err instanceof Error ? err.message : String(err))}`,
        );
      } finally {
        stopTyping();
      }
    })();
  };

  const resolveSessionModelState = async (
    sessionKey: string,
  ): Promise<{ provider: string; model: string; thinkingLevel: string }> => {
    const sessions = await params.core.listSessions();
    const current = sessions.find((s) => s.sessionKey === sessionKey);
    const llm = resolveSessionLlm(params.cfg, current?.entry ?? {
      sessionId: "telegram-model-preview",
      profile: params.cfg.profiles.default,
      updatedAt: Date.now(),
    });
    return { provider: llm.provider, model: llm.model, thinkingLevel: llm.thinkingLevel };
  };

  const openModelsMenu = async (paramsForMenu: {
    target: ReplyTarget;
    chatId: number;
    sessionKey: string;
    provider: string;
    currentModel: string;
    forceRefresh?: boolean;
    token?: string;
    page?: number;
  }): Promise<void> => {
    const provider = paramsForMenu.provider.trim().toLowerCase();
    const catalog = await resolveModelCatalog({
      cfg: params.cfg,
      provider,
      currentModel: paramsForMenu.currentModel,
      forceRefresh: paramsForMenu.forceRefresh,
    });
    const models = catalog.models;
    if (models.length === 0) {
      await sendHtml(
        paramsForMenu.target,
        `🧠 <b>Models</b>\nNo models available for provider: <code>${escapeHtml(provider)}</code>`,
      );
      return;
    }

    const token = paramsForMenu.token ?? createModelMenuToken();
    const state: ModelMenuState = {
      chatId: paramsForMenu.chatId,
      sessionKey: paramsForMenu.sessionKey,
      provider,
      currentModel: paramsForMenu.currentModel,
      models,
      createdAt: Date.now(),
    };
    setModelMenuState(token, state);

    const page = paramsForMenu.page ?? 0;
    const text = buildModelMenuMessage(state, page, catalog.note);
    const keyboard = buildModelMenuKeyboard(state, token, page);
    await sendHtml(paramsForMenu.target, text, { reply_markup: keyboard });
  };

  const formatQuotaMessage = async (paramsForQuota: {
    sessionKey: string;
    activeAgent?: string;
    runtimeMode: RunChatType;
  }): Promise<string> => {
    const { buildStatusInfo } = await import("../core/status.js");
    const info = await buildStatusInfo({
      core: params.core,
      cfg: params.cfg,
      sessionKey: paramsForQuota.sessionKey,
      activeAgent: paramsForQuota.activeAgent,
      runtimeMode: paramsForQuota.runtimeMode,
      channel: "telegram",
      accountId,
      chatType: paramsForQuota.runtimeMode,
    });

    const lines: string[] = [
      "💳 <b>Quota</b>",
      `🧠 <b>Provider:</b> ${escapeHtml(info.provider)}/${escapeHtml(info.model)}`,
    ];

    if (info.provider.toLowerCase() === "openrouter") {
      const key = process.env.OPENROUTER_API_KEY?.trim();
      lines.push(`🔑 <b>API key:</b> ${key ? maskSecret(key) : "(missing OPENROUTER_API_KEY)"}`);
      try {
        const quota = await fetchOpenRouterQuota();
        const pct = quota.limit && quota.limit > 0 ? `${((quota.usage / quota.limit) * 100).toFixed(1)}%` : "n/a";
        lines.push(
          `🏦 <b>Account usage:</b> $${quota.usage.toFixed(4)} / ${quota.limit === null ? "unlimited" : `$${quota.limit.toFixed(4)}`} (${pct})`,
        );
        lines.push(
          `💵 <b>Remaining:</b> ${quota.remaining === null ? "unlimited" : `$${quota.remaining.toFixed(4)}`}${quota.isFreeTier ? " · free tier" : ""}`,
        );
        if (quota.rateLimitRequests && quota.rateLimitInterval) {
          lines.push(`🚦 <b>Rate limit:</b> ${quota.rateLimitRequests} req / ${escapeHtml(quota.rateLimitInterval)}`);
        }
      } catch (err) {
        lines.push(`⚠️ <b>Provider quota unavailable:</b> ${escapeHtml(err instanceof Error ? err.message : String(err))}`);
      }
    } else if (info.provider.toLowerCase() === "minimax" || info.provider.toLowerCase() === "minimax-cn") {
      const minimaxKey = resolveMinimaxQuotaApiKey(info.provider);
      lines.push(`🔑 <b>API key:</b> ${minimaxKey.key ? maskSecret(minimaxKey.key) : `(missing ${escapeHtml(minimaxKey.label)})`}`);
      if (minimaxKey.key) {
        try {
          const quota = await fetchMinimaxQuota(minimaxKey.key);
          if (quota.plan?.trim()) {
            lines.push(`📦 <b>Plan:</b> ${escapeHtml(quota.plan.trim())}`);
          }
          const windowParts: string[] = [`${formatPercent(quota.usedPercent)} used`];
          const usedCount = formatQuotaCount(quota.usedCount);
          const totalCount = formatQuotaCount(quota.totalCount);
          if (usedCount && totalCount) {
            windowParts.push(`${usedCount} / ${totalCount} prompts`);
          } else if (usedCount) {
            windowParts.push(`${usedCount} used`);
          } else if (totalCount) {
            windowParts.push(`${totalCount} total`);
          }
          if (quota.resetAt && quota.resetAt > Date.now()) {
            windowParts.push(`resets in ${formatDuration(quota.resetAt - Date.now())}`);
          }
          lines.push(`📈 <b>${escapeHtml(quota.windowLabel)} window:</b> ${escapeHtml(windowParts.join(" · "))}`);
          const remainingCount = formatQuotaCount(quota.remainingCount);
          if (remainingCount) {
            lines.push(`💵 <b>Remaining:</b> ${escapeHtml(remainingCount)} prompts`);
          }
        } catch (err) {
          lines.push(`⚠️ <b>Provider quota unavailable:</b> ${escapeHtml(err instanceof Error ? err.message : String(err))}`);
        }
      }
    }

    if (info.usage5h) {
      lines.push(
        `📈 <b>5h:</b> ${formatTokenCount(info.usage5h.totalTokens)} tok · ${info.usage5h.requests} req · ${formatPercent(info.usage5h.shareOfWeeklyPct)} of 7d · resets in ${formatDuration(info.usage5h.resetInMs)}`,
      );
    }
    if (info.usage7d) {
      lines.push(
        `📊 <b>7d:</b> ${formatTokenCount(info.usage7d.totalTokens)} tok · ${info.usage7d.requests} req · ${formatPercent(info.usage7d.shareOfLifetimePct)} of since-reset · resets in ${formatDuration(info.usage7d.resetInMs)}`,
      );
    }
    if (info.usageLifetime) {
      lines.push(`♻️ <b>Since reset:</b> ${formatTokenCount(info.usageLifetime.totalTokens)} tok · ${info.usageLifetime.requests} req`);
    }

    return lines.join("\n");
  };

  const formatBalanceMessage = async (): Promise<string> => {
    const lines: string[] = [
      "🏦 <b>OpenRouter Balance</b>",
    ];
    const key = process.env.OPENROUTER_API_KEY?.trim();
    lines.push(`🔑 <b>API key:</b> ${key ? maskSecret(key) : "(missing OPENROUTER_API_KEY)"}`);
    try {
      const quota = await fetchOpenRouterQuota();
      const pct = quota.limit && quota.limit > 0 ? `${((quota.usage / quota.limit) * 100).toFixed(1)}%` : "n/a";
      lines.push(`💸 <b>Usage:</b> $${quota.usage.toFixed(4)}`);
      lines.push(`🧾 <b>Limit:</b> ${quota.limit === null ? "unlimited" : `$${quota.limit.toFixed(4)}`} (${pct})`);
      lines.push(`💵 <b>Remaining:</b> ${quota.remaining === null ? "unlimited" : `$${quota.remaining.toFixed(4)}`}`);
      if (quota.isFreeTier) {
        lines.push("🪶 <b>Tier:</b> free");
      }
      if (quota.rateLimitRequests && quota.rateLimitInterval) {
        lines.push(`🚦 <b>Rate limit:</b> ${quota.rateLimitRequests} req / ${escapeHtml(quota.rateLimitInterval)}`);
      }
      if (quota.label?.trim()) {
        lines.push(`🏷️ <b>Key label:</b> ${escapeHtml(quota.label.trim())}`);
      }
    } catch (err) {
      lines.push(`⚠️ <b>Balance unavailable:</b> ${escapeHtml(err instanceof Error ? err.message : String(err))}`);
    }
    return lines.join("\n");
  };

  const runSecurityAuditCommand = async (
    target: ReplyTarget,
    mode: "light" | "deep",
  ): Promise<void> => {
    const { runSecurityAudit } = await import("../core/insights.js");
    const report = await runSecurityAudit(params.cfg, {
      configPath: resolveConfigPath(),
      includeFilesystem: mode === "deep",
    });
    const summary = report.summary;
    const lines = [
      `🔒 <b>Security Audit (${escapeHtml(mode)})</b>`,
      `Critical: ${summary.critical} · Warn: ${summary.warn} · Info: ${summary.info}`,
      "",
    ];
    if (report.findings.length === 0) {
      lines.push("✅ No findings.");
      await sendHtml(target, lines.join("\n"));
      return;
    }
    const top = report.findings.slice(0, 6);
    for (const finding of top) {
      lines.push(`• [${finding.severity}] ${escapeHtml(finding.title)}`);
    }
    if (report.findings.length > top.length) {
      lines.push(`... and ${report.findings.length - top.length} more`);
    }
    await sendHtml(target, lines.join("\n"));
  };

  const commandMenu = getTelegramCommandMenu();
  try {
    // Clear stale commands before registering to prevent leftover entries across restarts.
    await bot.api.deleteMyCommands();
    await bot.api.setMyCommands(commandMenu);
    process.stdout.write(`OpenWolf Telegram command menu synced (${commandMenu.length} entries).\n`);
  } catch (err) {
    process.stderr.write(`Failed to sync Telegram command menu: ${err instanceof Error ? err.message : String(err)}\n`);
  }

  // Register approval adapter for exec approval gates (must be before other handlers).
  params.core.registerApprovalAdapter("telegram", createTelegramApprovalAdapter(bot));

  const senderPairingEnabled = params.cfg.senderPairing?.enabled ?? false;
  const senderStore = senderPairingEnabled
    ? new SenderStore(path.join(os.homedir(), ".openwolf", "senders.json"))
    : undefined;

  bot.use(async (ctx, next) => {
    const userId = ctx.from?.id;
    if (!userId) return;

    // If user is in the allowlist, proceed normally
    if (allow.has(userId)) {
      await next();
      return;
    }

    // If sender pairing is not enabled, silently ignore unknown users
    if (!senderPairingEnabled || !senderStore) {
      return;
    }

    // Check sender pairing status
    const senderId = String(userId);
    const record = await senderStore.getSenderStatus("telegram", senderId);

    if (!record) {
      // First contact: create pending record and send pairing code
      const displayName = [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(" ") || undefined;
      const pending = await senderStore.addPendingSender("telegram", senderId, displayName);
      const target = getReplyTarget(ctx);
      if (target) {
        await sendText(
          target,
          `Your pairing code is: ${pending.pairingCode}\n\nPlease share this code with the OpenWolf admin to get approved.\nRun: openwolf pairing approve ${pending.pairingCode}`,
        );
      }
      return;
    }

    if (record.status === "pending") {
      // Silently ignore pending users (don't repeat pairing message)
      return;
    }

    if (record.status === "approved") {
      // Approved via sender pairing - proceed
      await next();
      return;
    }
  });

  bot.command("help", async (ctx) => {
    runInBackground(ctx, async (target) => {
      await sendHtml(target, getHelpText("telegram"));
    });
  });

  bot.command("new", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const confirmKeyboard = new InlineKeyboard()
        .text("✅ Yes, reset", "confirm_new")
        .text("❌ Cancel", "cancel_new");
      await sendHtml(target, "🧹 <b>Reset Session</b>\nReset your current session? This clears conversation history.", {
        reply_markup: confirmKeyboard,
      });
    });
  });

  bot.command("stop", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const sessionKey = getEffectiveSessionKey(ctx, accountId);
      const ok = params.core.abort(sessionKey);
      await sendHtml(target, ok ? "🛑 <b>Aborted.</b>" : "ℹ️ <b>No active run.</b>");
    });
  });

  bot.command("profile", async (ctx) => {
    const match = ctx.match?.trim();
    runInBackground(ctx, async (target) => {
      if (!match) {
        await sendHtml(target, "👤 <b>Usage:</b> <code>/profile &lt;name&gt;</code>");
        return;
      }
      const sessionKey = getEffectiveSessionKey(ctx, accountId);
      const entry = await params.core.setProfile(sessionKey, match);
      await sendHtml(target, `👤 <b>Profile set:</b> <code>${escapeHtml(entry.profile)}</code>`);
    });
  });

  bot.command("model", async (ctx) => {
    const match = ctx.match?.trim();
    runInBackground(ctx, async (target) => {
      const sessionKey = getEffectiveSessionKey(ctx, accountId);
      if (!match) {
        const current = await resolveSessionModelState(sessionKey);
        await sendHtml(
          target,
          [
            "🧠 <b>Model</b>",
            `Current: <code>${escapeHtml(current.provider)}/${escapeHtml(current.model)}</code>`,
            `Thinking: <code>${escapeHtml(current.thinkingLevel)}</code>`,
            "Usage: <code>/model &lt;provider/model&gt;</code>",
          ].join("\n"),
        );
        return;
      }
      const ref = parseModelRef(match);
      const entry = await params.core.setModel(sessionKey, ref);
      const resolved = resolveSessionLlm(params.cfg, entry);
      await sendHtml(
        target,
        `🧠 <b>Model set:</b> <code>${escapeHtml(resolved.provider)}/${escapeHtml(resolved.model)}</code>\n🧩 <b>Thinking:</b> <code>${escapeHtml(resolved.thinkingLevel)}</code>`,
      );
    });
  });

  bot.command("language", async (ctx) => {
    const match = ctx.match?.trim();
    runInBackground(ctx, async (target) => {
      const sessionKey = getEffectiveSessionKey(ctx, accountId);
      const accountLanguage = telegramCfg?.language;
      if (!match) {
        const sessions = await params.core.listSessions();
        const current = sessions.find((s) => s.sessionKey === sessionKey);
        const policy = resolveLanguagePolicy({
          accountLanguage,
          sessionEntry: current?.entry,
        });
        await sendHtml(
          target,
          `🌐 <b>Language</b>\nMode: <code>${escapeHtml(policy.mode)}</code>${policy.fixed ? ` (<code>${escapeHtml(policy.fixed)}</code>)` : ""}\nSource: <code>${escapeHtml(policy.source)}</code>`,
        );
        return;
      }
      const parsed = parseLanguageInput(match);
      try {
        const entry = await params.core.setLanguage(sessionKey, parsed, { accountLanguage });
        const policy = resolveLanguagePolicy({
          accountLanguage,
          sessionEntry: entry,
        });
        await sendHtml(
          target,
          `🌐 <b>Language set</b>\nMode: <code>${escapeHtml(policy.mode)}</code>${policy.fixed ? ` (<code>${escapeHtml(policy.fixed)}</code>)` : ""}\nSource: <code>${escapeHtml(policy.source)}</code>`,
        );
      } catch (err) {
        await sendHtml(target, `⚠️ <b>Language update failed.</b>\n${escapeHtml(err instanceof Error ? err.message : String(err))}`);
      }
    });
  });

  bot.command("agents", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const items = params.cfg.agents?.items ?? {};
      const ids = Object.keys(items);
      if (ids.length === 0) {
        await sendHtml(target, "🤖 <b>No agents configured.</b>");
        return;
      }
      const chatId = ctx.chat?.id;
      const currentAgent = chatId ? activeAgents.get(activeAgentKey(accountId, chatId)) : undefined;
      const keyboard = new InlineKeyboard();
      for (const id of ids) {
        const label = id === currentAgent ? `\u2713 ${items[id].name}` : items[id].name;
        keyboard.text(label, `agent:${id}`).row();
      }
      await sendHtml(target, "🤖 <b>Select an agent</b>", { reply_markup: keyboard });
    });
  });

  bot.command("use", async (ctx) => {
    const agentId = ctx.match?.trim();
    const chatId = ctx.chat?.id;
    runInBackground(ctx, async (target) => {
      if (!chatId) return;
      if (!agentId) {
        activeAgents.delete(activeAgentKey(accountId, chatId));
        await sendHtml(target, "🎯 <b>Active agent cleared.</b>\nUsing default session.");
        return;
      }

      try {
        const { agent } = getAgent(params.cfg, agentId);
        activeAgents.set(activeAgentKey(accountId, chatId), agentId);
        await sendHtml(target, `🎯 <b>Active agent:</b> ${escapeHtml(agent.name)} <code>(${escapeHtml(agentId)})</code>`);
      } catch (err) {
        await sendHtml(target, `⚠️ <b>Could not set agent.</b>\n${escapeHtml(err instanceof Error ? err.message : String(err))}`);
      }
    });
  });

  bot.command("team", async (ctx) => {
    const match = ctx.match?.trim();
    runInBackground(ctx, async (target) => {
      if (!match) {
        const items = params.cfg.teams?.items ?? {};
        const ids = Object.keys(items);
        if (ids.length === 0) {
          await sendHtml(target, "🤝 <b>No teams configured.</b>");
          return;
        }
        const lines = ids.map((id) => {
          const team = items[id];
          const mode = team.mode ?? "chain";
          return `• <code>${escapeHtml(id)}</code> — ${escapeHtml(team.name)} <i>[${escapeHtml(mode)}]</i> (${escapeHtml(team.agents.join(", "))})`;
        });
        await sendHtml(target, "🤝 <b>Available teams</b>\n" + lines.join("\n"));
        return;
      }

      const parts = match.split(/\s+/);
      const teamId = parts[0];
      const goal = parts.slice(1).join(" ").trim();
      if (!goal) {
        await sendHtml(target, "🤝 <b>Usage:</b> <code>/team &lt;teamId&gt; &lt;goal&gt;</code>");
        return;
      }

      const userId = ctx.from?.id;
      if (!userId) return;

      try {
        const { team } = getTeam(params.cfg, teamId);
        await sendHtml(target, `🚀 <b>Starting team:</b> ${escapeHtml(team.name)} <i>[${escapeHtml(team.mode ?? "chain")}]</i>`);

        const agentItems = params.cfg.agents?.items ?? {};
        const orchestrator = new TeamOrchestrator(
          { [teamId]: team },
          agentItems,
          async ({ agentId, sessionKey, prompt }) => {
            const result = await params.core.runPrompt({
              sessionKey,
              prompt,
              channel: "telegram",
              accountId: accountId,
              userId: String(userId),
              agentId,
              teamId,
              chatType: resolveTelegramChatType(ctx),
              onEvent: createPromptEventHandler(target),
            });
            return result.text;
          },
          resolveTeamSubagentLimits(params.cfg, team),
        );

        const sk = getSessionKey(ctx, accountId);
        const result = await orchestrator.runTeam({ sessionKey: sk, teamId, goal });

        const lines: string[] = [`✅ Team complete: ${team.name} in ${result.totalSteps} steps.`];
        for (const r of result.steps) {
          lines.push(`\n--- ${r.agentId} ---\n${r.response}`);
        }
        await sendChunks(target, lines.join("\n"));
      } catch (err) {
        await sendHtml(target, `⚠️ <b>Team run failed.</b>\n${escapeHtml(err instanceof Error ? err.message : String(err))}`);
      }
    });
  });

  bot.command("status", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const { buildStatusInfo, formatStatusTelegram } = await import("../core/status.js");
      const chatId = ctx.chat?.id;
      const agent = chatId ? activeAgents.get(activeAgentKey(accountId, chatId)) : undefined;
      const chatType = resolveTelegramChatType(ctx);
      const sessionKey = getEffectiveSessionKey(ctx, accountId);
      const info = await buildStatusInfo({
        core: params.core,
        cfg: params.cfg,
        sessionKey,
        activeAgent: agent,
        runtimeMode: chatType,
        channel: "telegram",
        accountId,
        chatType,
      });
      await sendHtml(target, formatStatusTelegram(info));
    });
  });

  bot.command("version", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const { getOpenWolfVersionInfo } = await import("../core/version.js");
      const info = await getOpenWolfVersionInfo();
      const lines = [
        "🏷️ <b>Version</b>",
        `🐺 <b>OpenWolf:</b> v${escapeHtml(info.version)} (<code>${escapeHtml(info.commitHash)}</code>)`,
      ];
      await sendHtml(target, lines.join("\n"));
    });
  });

  bot.command("server", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const { buildStatusInfo, formatServerTelegram } = await import("../core/status.js");
      const chatId = ctx.chat?.id;
      const agent = chatId ? activeAgents.get(activeAgentKey(accountId, chatId)) : undefined;
      const chatType = resolveTelegramChatType(ctx);
      const sessionKey = getEffectiveSessionKey(ctx, accountId);
      const info = await buildStatusInfo({
        core: params.core,
        cfg: params.cfg,
        sessionKey,
        activeAgent: agent,
        runtimeMode: chatType,
        channel: "telegram",
        accountId,
        chatType,
      });
      await sendHtml(target, formatServerTelegram(info, params.cfg));
    });
  });

  bot.command("models", async (ctx) => {
    const providerArg = normalizeProvider(ctx.match?.trim());
    runInBackground(ctx, async (target) => {
      const chatId = ctx.chat?.id;
      if (!chatId) return;
      const sessionKey = getEffectiveSessionKey(ctx, accountId);
      const current = await resolveSessionModelState(sessionKey);
      const provider = providerArg || current.provider;
      const preferredModel = provider === current.provider
        ? current.model
        : (extractConfiguredModelsForProvider(params.cfg, provider)[0] ?? current.model);
      await openModelsMenu({
        target,
        chatId,
        sessionKey,
        provider,
        currentModel: preferredModel,
      });
    });
  });

  bot.command("quota", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const chatId = ctx.chat?.id;
      const agent = chatId ? activeAgents.get(activeAgentKey(accountId, chatId)) : undefined;
      const sessionKey = getEffectiveSessionKey(ctx, accountId);
      const quotaText = await formatQuotaMessage({
        sessionKey,
        activeAgent: agent,
        runtimeMode: resolveTelegramChatType(ctx),
      });
      const keyboard = new InlineKeyboard().text("🔄 Refresh", "quota_refresh");
      await sendHtml(target, quotaText, { reply_markup: keyboard });
    });
  });

  const sendBalanceCard = async (target: ReplyTarget): Promise<void> => {
    const keyboard = new InlineKeyboard().text("🔄 Refresh", "balance_refresh");
    const text = await formatBalanceMessage();
    await sendHtml(target, text, { reply_markup: keyboard });
  };

  bot.command("balance", async (ctx) => {
    runInBackground(ctx, async (target) => {
      await sendBalanceCard(target);
    });
  });

  bot.command("orbalance", async (ctx) => {
    runInBackground(ctx, async (target) => {
      await sendBalanceCard(target);
    });
  });

  bot.command("audit", async (ctx) => {
    const modeArg = ctx.match?.trim().toLowerCase();
    runInBackground(ctx, async (target) => {
      if (!modeArg) {
        const keyboard = new InlineKeyboard()
          .text("🟢 light", "audit:light")
          .text("🟠 deep", "audit:deep");
        await sendHtml(target, "🔒 <b>Audit mode</b>\nChoose light or deep for <code>/audit</code>.", { reply_markup: keyboard });
        return;
      }
      if (modeArg !== "light" && modeArg !== "deep") {
        await sendHtml(target, "🔒 <b>Usage:</b> <code>/audit [light|deep]</code>");
        return;
      }
      await runSecurityAuditCommand(target, modeArg);
    });
  });

  bot.command("think", async (ctx) => {
    const level = ctx.match?.trim();
    runInBackground(ctx, async (target) => {
      const valid = ["off", "minimal", "low", "medium", "high", "xhigh"];
      if (!level || !valid.includes(level)) {
        await sendHtml(target, `🧩 <b>Usage:</b> <code>/think &lt;${escapeHtml(valid.join("|"))}&gt;</code>`);
        return;
      }
      const sessionKey = getEffectiveSessionKey(ctx, accountId);
      const provider = params.cfg.llm.provider;
      const model = params.cfg.llm.model;
      await params.core.setModel(sessionKey, { provider, model, thinkingLevel: level as any });
      await sendHtml(target, `🧩 <b>Thinking level:</b> <code>${escapeHtml(level)}</code>`);
    });
  });

  // ─── New commands ported from CLI REPL ────────────────────────────

  bot.command("health", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const mem = process.memoryUsage();
      const heapMb = (mem.heapUsed / 1024 / 1024).toFixed(1);
      const lines = [
        "🩺 <b>Health</b>",
        `Node.js: <code>${escapeHtml(process.version)}</code>`,
        `Platform: <code>${escapeHtml(process.platform)} ${escapeHtml(process.arch)}</code>`,
        `Heap: <b>${heapMb} MB</b>`,
        `PID: <code>${process.pid}</code>`,
        `Profiles: ${escapeHtml(Object.keys(params.cfg.profiles.items).join(", "))}`,
        `Agents: ${Object.keys(params.cfg.agents?.items ?? {}).length}`,
        `Teams: ${Object.keys(params.cfg.teams?.items ?? {}).length}`,
      ];
      await sendHtml(target, lines.join("\n"));
    });
  });

  bot.command("tools", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const { profile } = getProfile(params.cfg, undefined);
      const toolFlags = profile.tools;
      const enabled = Object.entries(toolFlags)
        .filter(([, v]) => v)
        .map(([k]) => k);
      const disabled = Object.entries(toolFlags)
        .filter(([, v]) => !v)
        .map(([k]) => k);
      const lines = ["🧰 <b>Tools</b>"];
      lines.push(`✅ <b>Enabled:</b> ${escapeHtml(enabled.join(", ") || "(none)")}`);
      lines.push(`🚫 <b>Disabled:</b> ${escapeHtml(disabled.join(", ") || "(none)")}`);
      if (profile.skills?.length) {
        lines.push(`✨ <b>Skills:</b> ${escapeHtml(profile.skills.join(", "))}`);
      }
      await sendHtml(target, lines.join("\n"));
    });
  });

  bot.command("context", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const sk = getEffectiveSessionKey(ctx, accountId);
      const sessions = await params.core.listSessions();
      const current = sessions.find((s) => s.sessionKey === sk);
      if (!current) {
        await sendHtml(target, "📋 <b>No active session.</b>");
        return;
      }
      const e = current.entry;
      const lines = [
        "📋 <b>Context</b>",
        `Session: <code>${escapeHtml(sk)}</code>`,
        `Session ID: <code>${escapeHtml(e.sessionId)}</code>`,
        `Profile: <code>${escapeHtml(e.profile)}</code>`,
        `Model: <code>${escapeHtml(e.llmOverride?.provider ?? params.cfg.llm.provider)}/${escapeHtml(e.llmOverride?.model ?? params.cfg.llm.model)}</code>`,
        `Thinking: <code>${escapeHtml(e.llmOverride?.thinkingLevel ?? params.cfg.llm.thinkingLevel ?? "off")}</code>`,
        `Has summary: ${e.summary ? "yes" : "no"}`,
        `Updated: ${escapeHtml(new Date(e.updatedAt).toISOString())}`,
      ];
      await sendHtml(target, lines.join("\n"));
    });
  });

  bot.command("compact", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const chatId = ctx.chat?.id;
      const agentId = chatId ? activeAgents.get(activeAgentKey(accountId, chatId)) : undefined;
      await sendHtml(target, "🗜️ <b>Compacting context…</b>");
      try {
        await params.core.runPrompt({
          sessionKey: getEffectiveSessionKey(ctx, accountId),
          prompt: "Summarize our conversation so far in a few bullet points.",
          channel: "telegram",
          accountId: accountId,
          userId: String(ctx.from?.id ?? 0),
          agentId,
          chatType: resolveTelegramChatType(ctx),
          onEvent: createPromptEventHandler(target),
        });
        await sendHtml(target, "✅ <b>Context compacted.</b>");
      } catch (err) {
        await sendHtml(target, `⚠️ <b>Compaction failed.</b>\n${escapeHtml(err instanceof Error ? err.message : String(err))}`);
      }
    });
  });

  bot.command("whoami", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const sk = getEffectiveSessionKey(ctx, accountId);
      const chatId = ctx.chat?.id;
      const agent = chatId ? activeAgents.get(activeAgentKey(accountId, chatId)) : undefined;
      const sessions = await params.core.listSessions();
      const current = sessions.find((s) => s.sessionKey === sk);
      const { buildStatusInfo } = await import("../core/status.js");
      const chatType = resolveTelegramChatType(ctx);
      const info = await buildStatusInfo({
        core: params.core,
        cfg: params.cfg,
        sessionKey: sk,
        activeAgent: agent,
        runtimeMode: chatType,
        channel: "telegram",
        accountId,
        chatType,
      });
      const lines = [
        "🪪 <b>Identity</b>",
        `Account: <code>${escapeHtml(accountId)}</code>`,
        `Session key: <code>${escapeHtml(sk)}</code>`,
        `Agent: <code>${escapeHtml(agent ?? current?.entry.agentId ?? "(none)")}</code>`,
        `Team: <code>${escapeHtml(current?.entry.teamId ?? "(none)")}</code>`,
        `Profile: <code>${escapeHtml(current?.entry.profile ?? params.cfg.profiles.default)}</code>`,
        `Model: <code>${escapeHtml(info.provider)}/${escapeHtml(info.model)}</code>`,
        `Thinking: <code>${escapeHtml(info.thinkingLevel)}</code>`,
        `Language: <code>${escapeHtml(info.language.mode)}${info.language.fixed ? ` (${escapeHtml(info.language.fixed)})` : ""} [${escapeHtml(info.language.source ?? "fallback")}]</code>`,
        `Host: <code>${escapeHtml(info.host.hostname ?? "(hidden)")}</code> · <code>${escapeHtml(info.host.platform)} ${escapeHtml(info.host.release)} (${escapeHtml(info.host.arch)})</code>`,
        `Memory backend: <code>${escapeHtml(info.memory.configuredBackend)} -> ${escapeHtml(info.memory.activeBackend)}${info.memory.fallbackActive ? " (fallback)" : ""}</code>`,
        `User ID: <code>${ctx.from?.id ?? "unknown"}</code>`,
      ];
      await sendHtml(target, lines.join("\n"));
    });
  });

  bot.command("skills", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const skillsRoot = params.cfg.skills?.root ?? path.join(params.cfg.workspaceRoot, "skills");
      const skills = await listSkills(skillsRoot);
      if (skills.length === 0) {
        await sendHtml(target, "✨ <b>No skills found.</b>");
        return;
      }
      const lines = skills.map((s) => {
        const desc = s.manifest?.description ?? "(no description)";
        return `• <b>${escapeHtml(s.id)}</b> — ${escapeHtml(desc)}`;
      });
      await sendHtml(target, `✨ <b>Skills</b>\n${lines.join("\n")}`);
    });
  });

  bot.command("sessions", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const sessions = await params.core.listSessions();
      if (sessions.length === 0) {
        await sendHtml(target, "🗂️ <b>No sessions.</b>");
        return;
      }
      const lines = sessions.slice(0, 20).map((s) => {
        const date = new Date(s.entry.updatedAt).toISOString().slice(0, 16);
        return `• <code>${escapeHtml(s.sessionKey)}</code> [${escapeHtml(s.entry.profile)}] ${escapeHtml(date)}`;
      });
      if (sessions.length > 20) {
        lines.push(`… and ${sessions.length - 20} more`);
      }
      await sendHtml(target, `🗂️ <b>Sessions</b>\n${lines.join("\n")}`);
    });
  });

  bot.command("usage", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const usageData = await params.core.getUsageTracker().getUsage();
      const entries = Object.entries(usageData.byModel);
      if (entries.length === 0) {
        await sendHtml(target, "📈 <b>No usage recorded yet.</b>");
        return;
      }
      const lines: string[] = ["📈 <b>Token usage</b>"];
      for (const [key, m] of entries) {
        const name = key.split("/").pop() ?? key;
        const cost = m.totalCost > 0 ? ` \u00B7 $${m.totalCost.toFixed(4)}` : "";
        lines.push(`• <b>${escapeHtml(name)}</b>: ${formatTokenCount(m.inputTokens)} in / ${formatTokenCount(m.outputTokens)} out (${m.requests} reqs${escapeHtml(cost)})`);
      }
      lines.push(`🗜️ <b>Compactions:</b> ${usageData.compactionCount}`);
      await sendHtml(target, lines.join("\n"));
    });
  });

  bot.command("uptime", async (ctx) => {
    runInBackground(ctx, async (target) => {
      const secs = Math.floor(process.uptime());
      const days = Math.floor(secs / 86400);
      const hours = Math.floor((secs % 86400) / 3600);
      const minutes = Math.floor((secs % 3600) / 60);
      const seconds = secs % 60;
      const parts: string[] = [];
      if (days > 0) parts.push(`${days}d`);
      if (hours > 0) parts.push(`${hours}h`);
      parts.push(`${minutes}m`);
      parts.push(`${seconds}s`);
      await sendHtml(target, `⏱ <b>Uptime:</b> ${escapeHtml(parts.join(" "))}`);
    });
  });

  // ─── Callback query handlers (inline keyboards) ──────────────────

  bot.callbackQuery(/^agent:(.+)$/, async (ctx) => {
    const agentId = ctx.match![1];
    const chatId = ctx.chat?.id;
    if (!chatId) return;
    try {
      getAgent(params.cfg, agentId);
      activeAgents.set(activeAgentKey(accountId, chatId), agentId);
      await ctx.answerCallbackQuery({ text: `Switched to ${agentId}` });
      await ctx.editMessageText(`Active agent: ${agentId}`);
    } catch (err) {
      await ctx.answerCallbackQuery({
        text: err instanceof Error ? err.message : String(err),
        show_alert: true,
      });
    }
  });

  bot.callbackQuery("confirm_new", async (ctx) => {
    const chatId = ctx.chat?.id;
    if (!chatId) return;
    const sessionKey = getSessionKey(ctx, accountId);
    await params.core.reset(sessionKey);
    await ctx.answerCallbackQuery({ text: "Session reset" });
    await ctx.editMessageText("Session reset. Start a new conversation!");
  });

  bot.callbackQuery("cancel_new", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "Cancelled" });
    await ctx.editMessageText("Session reset cancelled.");
  });

  bot.callbackQuery(/^model_page:([a-f0-9]+):(\d+)$/, async (ctx) => {
    const chatId = ctx.chat?.id;
    if (!chatId) return;
    const token = ctx.match![1]!;
    const page = Number(ctx.match![2]!);
    const state = getModelMenuState(token, chatId);
    if (!state) {
      await ctx.answerCallbackQuery({ text: "Model menu expired. Run /models again.", show_alert: true });
      return;
    }
    const safePage = Number.isInteger(page) && page >= 0 ? page : 0;
    const text = buildModelMenuMessage(state, safePage);
    const keyboard = buildModelMenuKeyboard(state, token, safePage);
    await ctx.editMessageText(text, { parse_mode: "HTML", reply_markup: keyboard }).catch(() => undefined);
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery(/^model_pick:([a-f0-9]+):(\d+)$/, async (ctx) => {
    const chatId = ctx.chat?.id;
    if (!chatId) return;
    const token = ctx.match![1]!;
    const index = Number(ctx.match![2]!);
    const state = getModelMenuState(token, chatId);
    if (!state) {
      await ctx.answerCallbackQuery({ text: "Model menu expired. Run /models again.", show_alert: true });
      return;
    }
    if (!Number.isInteger(index) || index < 0 || index >= state.models.length) {
      await ctx.answerCallbackQuery({ text: "Invalid model selection.", show_alert: true });
      return;
    }
      const model = state.models[index]!;
      try {
        const entry = await params.core.setModel(state.sessionKey, {
          provider: state.provider,
          model,
        });
        const resolved = resolveSessionLlm(params.cfg, entry);
        state.provider = resolved.provider;
        state.currentModel = resolved.model;
        state.createdAt = Date.now();
        setModelMenuState(token, state);
      const page = Math.floor(index / MODEL_MENU_PAGE_SIZE);
      const text = buildModelMenuMessage(state, page);
      const keyboard = buildModelMenuKeyboard(state, token, page);
      await ctx.editMessageText(text, { parse_mode: "HTML", reply_markup: keyboard }).catch(() => undefined);
      await ctx.answerCallbackQuery({ text: `Model set: ${state.provider}/${state.currentModel}` });
    } catch (err) {
      await ctx.answerCallbackQuery({
        text: err instanceof Error ? err.message : String(err),
        show_alert: true,
      });
    }
  });

  bot.callbackQuery(/^model_refresh:([a-f0-9]+)$/, async (ctx) => {
    const chatId = ctx.chat?.id;
    if (!chatId) return;
    const token = ctx.match![1]!;
    const state = getModelMenuState(token, chatId);
    if (!state) {
      await ctx.answerCallbackQuery({ text: "Model menu expired. Run /models again.", show_alert: true });
      return;
    }
    const catalog = await resolveModelCatalog({
      cfg: params.cfg,
      provider: state.provider,
      currentModel: state.currentModel,
      forceRefresh: true,
    }).catch((err) => ({
      models: state.models,
      note: err instanceof Error ? err.message : String(err),
    }));
    state.models = catalog.models;
    state.createdAt = Date.now();
    setModelMenuState(token, state);
    const text = buildModelMenuMessage(state, 0, catalog.note);
    const keyboard = buildModelMenuKeyboard(state, token, 0);
    await ctx.editMessageText(text, { parse_mode: "HTML", reply_markup: keyboard }).catch(() => undefined);
    await ctx.answerCallbackQuery({ text: "Model list refreshed." });
  });

  bot.callbackQuery(/^model_close:([a-f0-9]+)$/, async (ctx) => {
    const token = ctx.match![1]!;
    modelMenuStates.delete(token);
    await ctx.answerCallbackQuery({ text: "Closed." });
    await ctx.editMessageText("Model menu closed. Use /models to open it again.").catch(() => undefined);
  });

  bot.callbackQuery("quota_refresh", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "Refreshing quota..." });
    const target = getReplyTarget(ctx);
    if (!target) return;
    const chatId = ctx.chat?.id;
    const agent = chatId ? activeAgents.get(activeAgentKey(accountId, chatId)) : undefined;
    const sessionKey = getEffectiveSessionKey(ctx, accountId);
    const text = await formatQuotaMessage({
      sessionKey,
      activeAgent: agent,
      runtimeMode: resolveTelegramChatType(ctx),
    });
    const keyboard = new InlineKeyboard().text("🔄 Refresh", "quota_refresh");
    await sendHtml(target, text, { reply_markup: keyboard });
  });

  bot.callbackQuery("balance_refresh", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "Refreshing balance..." });
    const target = getReplyTarget(ctx);
    if (!target) return;
    await sendBalanceCard(target);
  });

  bot.callbackQuery(/^audit:(light|deep)$/, async (ctx) => {
    const mode = ctx.match![1]! as "light" | "deep";
    await ctx.answerCallbackQuery({ text: `Running ${mode} audit...` });
    const target = getReplyTarget(ctx);
    if (!target) return;
    await runSecurityAuditCommand(target, mode);
  });

  const streaming = resolveTelegramStreaming(telegramCfg);
  const lifecycleReactions = resolveLifecycleReactionsConfig((telegramCfg as any)?.reactions?.lifecycle);

  // F3: Ack reaction before processing
  const ackCfg = telegramCfg?.ack;
  const ackEmoji = ackCfg?.enabled ? (ackCfg.emoji ?? "👀") : undefined;
  const sendAck = ackEmoji
    ? (ctx: Context) => {
        void ctx.react(ackEmoji as Parameters<Context["react"]>[0]).catch(() => undefined);
      }
    : () => {};

  bot.on("message:text", async (ctx) => {
    const text = ctx.message.text?.trim() ?? "";
    if (!text) return;
    if (text.startsWith("/")) return; // handled by command routes

    const userId = ctx.from?.id;
    if (!userId) return;

    const chatType = ctx.chat?.type ?? "private";
    if (chatType !== "private" && !shouldRespondInGroup(text, username)) {
      return;
    }

    sendAck(ctx);

    runInBackground(ctx, async (target) => {
      const sessionKey = getEffectiveSessionKey(ctx, accountId);
      const currentAgentId = ctx.chat?.id ? activeAgents.get(activeAgentKey(accountId, ctx.chat.id)) : undefined;
      const cleaned = username ? text.replaceAll(`@${username}`, "").trim() : text;
      const replyToMessageId = typeof ctx.message?.message_id === "number" ? ctx.message.message_id : undefined;
      const draftMessageOptions = buildDraftMessageOptions(target, replyToMessageId);
      const draftEditOptions = draftMessageOptions;
      const lifecycle = createLifecycleReactionController({
        config: lifecycleReactions,
        react: async (emoji) => {
          await ctx.react(emoji as Parameters<Context["react"]>[0]);
        },
      });
      lifecycle.start();

      try {
        if (streaming.enabled && streaming.mode !== "off") {
        let placeholderMessageId: number | undefined;
        let draft: ReturnType<typeof createDraftStream> | undefined;
        let streamStateText = "";
        let streamPreviewText = "";
        let streamSync = Promise.resolve();

        const ensureDraft = async (initialText: string): Promise<void> => {
          if (draft && placeholderMessageId !== undefined) {
            return;
          }
          const seedText = initialText.trimEnd();
          if (!seedText || !isRenderableStreamingSeed(seedText)) {
            return;
          }
          const message = await bot.api.sendMessage(target.chatId, seedText, draftMessageOptions);
          placeholderMessageId = message.message_id;
          draft = createDraftStream({
            api: {
              editMessageText: (chatId, messageId, newText, editOpts) =>
                bot.api.editMessageText(chatId, messageId, newText, editOpts as any),
            },
            chatId: target.chatId,
            messageId: message.message_id,
            initialText: seedText,
            threadId: target.threadId,
            mode: streaming.mode === "block" ? "block" : "partial",
            throttleMs: streaming.throttleMs,
            blockMinChars: streaming.blockMinChars,
            blockMaxChars: streaming.blockMaxChars,
          });
        };

        const sendTextWithFallbackChunking = async (text: string): Promise<void> => {
          const chunks = markdownToTelegramHtmlChunks(text);
          if (chunks.length === 0) {
            return;
          }
          await sendHtml(target, chunks[0]!, draftMessageOptions);
          for (let i = 1; i < chunks.length; i++) {
            await sendHtml(target, chunks[i]!);
          }
        };

        const finalizeResponseText = async (payloadText: string): Promise<void> => {
          const trimmedMarkdown = payloadText.trimEnd();
          if (!trimmedMarkdown) {
            return;
          }
          const trimmedHtml = markdownToTelegramHtml(trimmedMarkdown);
          const finalPreviewText = markdownToTelegramPlainText(trimmedMarkdown).trimEnd();

          if (!draft || placeholderMessageId === undefined) {
            await sendTextWithFallbackChunking(trimmedMarkdown);
            return;
          }

          const previewText = draft.getText().trimEnd();
          const shouldSkipRegressiveFinalEdit = previewText.length > 0
            && previewText.startsWith(finalPreviewText)
            && finalPreviewText.length < previewText.length;
          if (shouldSkipRegressiveFinalEdit) {
            draft.stop();
            return;
          }

          draft.stop();
          try {
            await bot.api.editMessageText(target.chatId, placeholderMessageId, trimmedHtml, {
              ...(draftEditOptions ?? {}),
              parse_mode: "HTML",
            });
            return;
          } catch {
            // fall through to chunked fallback below
          }

          const chunks = markdownToTelegramHtmlChunks(trimmedMarkdown);
          const firstChunk = chunks[0];
          if (!firstChunk) {
            return;
          }
          const firstChunkEdited = await bot.api
            .editMessageText(target.chatId, placeholderMessageId, firstChunk, {
              ...(draftEditOptions ?? {}),
              parse_mode: "HTML",
            })
            .then(() => true)
            .catch(() => false);
          if (!firstChunkEdited) {
            await sendTextWithFallbackChunking(trimmedMarkdown);
            return;
          }
          for (let i = 1; i < chunks.length; i++) {
            await sendHtml(target, chunks[i]!);
          }
        };

        const applyStreamingText = (rawText: string): void => {
          if (!rawText) return;
          streamSync = streamSync.then(async () => {
            const applyPreview = async (nextRaw: string): Promise<void> => {
              const nextPreview = markdownToTelegramPlainText(nextRaw).trimEnd();
              if (!nextPreview || !isRenderableStreamingSeed(nextPreview)) {
                return;
              }
              if (!draft) {
                await ensureDraft(nextPreview);
                streamPreviewText = nextPreview;
                return;
              }

              if (streamPreviewText && nextPreview.startsWith(streamPreviewText)) {
                const deltaPreview = nextPreview.slice(streamPreviewText.length);
                if (deltaPreview) {
                  draft.append(deltaPreview);
                }
              } else if (!(streamPreviewText.startsWith(nextPreview) && nextPreview.length < streamPreviewText.length)) {
                draft.replace(nextPreview);
              }
              streamPreviewText = nextPreview;
            };

            if (!streamStateText) {
              streamStateText = rawText;
              await applyPreview(streamStateText);
              return;
            }
            if (rawText === streamStateText) {
              return;
            }

            if (rawText.startsWith(streamStateText)) {
              streamStateText = rawText;
              await applyPreview(streamStateText);
              return;
            }

            if (streamStateText.startsWith(rawText) && rawText.length < streamStateText.length) {
              return;
            }

            streamStateText = rawText;
            await applyPreview(streamStateText);
          }).catch(() => undefined);
        };

        try {
          const result = await params.core.runPrompt({
            sessionKey,
            prompt: cleaned,
            channel: "telegram",
            accountId: accountId,
            userId: String(userId),
            agentId: currentAgentId,
            chatType: resolveTelegramChatType(ctx),
            onEvent: createPromptEventHandler(target, (event) => {
              lifecycle.onEvent(event);
              if (
                event.type === "message_update" &&
                "assistantMessageEvent" in event &&
                (event as any).assistantMessageEvent?.type === "text_delta"
              ) {
                const rawDelta = (event as any).assistantMessageEvent.delta;
                if (typeof rawDelta === "string") {
                  applyStreamingText(rawDelta);
                }
              }
            }),
          });

          await streamSync;

          if (result.stopReason === "aborted") {
            draft?.stop();
            return;
          }
          lifecycle.done();

          // Flush final draft state
          if (draft) {
            await draft.flush();
          }

          const finalText = result.text || "(empty)";
          const fileTags = extractFileTags(finalText);
          const textWithoutFiles = fileTags.length > 0 ? stripFileTags(finalText) : finalText;

          if (fileTags.length > 0) {
            if (textWithoutFiles) {
              await finalizeResponseText(textWithoutFiles);
            } else {
              await finalizeResponseText("(files attached)");
            }
            for (const tag of fileTags) {
              await sendTaggedFile(target, tag.path, draftMessageOptions);
            }
          } else if (finalText.length > 4096) {
            await finalizeResponseText(finalText);
          } else {
            await finalizeResponseText(finalText);
          }
        } catch (err) {
          draft?.stop();
          throw err;
        }
        } else {
          // Classic mode: full response at end
          const result = await params.core.runPrompt({
            sessionKey,
            prompt: cleaned,
            channel: "telegram",
            accountId: accountId,
            userId: String(userId),
            agentId: currentAgentId,
            chatType: resolveTelegramChatType(ctx),
            onEvent: createPromptEventHandler(target, (event) => {
              lifecycle.onEvent(event);
            }),
          });
          if (result.stopReason === "aborted") {
            return;
          }
          lifecycle.done();

          // Check for file tags in the response
          const fileTags = extractFileTags(result.text);
          if (fileTags.length > 0) {
            const textWithoutFiles = stripFileTags(result.text);
            if (textWithoutFiles) {
              await sendChunks(target, textWithoutFiles);
            }
            // Send each file as a document
            for (const tag of fileTags) {
              const docOpts = target.threadId ? { message_thread_id: target.threadId } : undefined;
              await sendTaggedFile(target, tag.path, docOpts as Record<string, unknown> | undefined);
            }
          } else {
            await sendChunks(target, result.text || "(empty)");
          }
        }
      } catch (err) {
        lifecycle.error();
        throw err;
      } finally {
        await lifecycle.stop();
      }
    });
  });

  // ─── Media message handlers (BUG-3: handle voice/audio/photo/document) ─────

  const handleMediaMessage = (
    ctx: Context,
    mediaType: string,
    fileId: string,
    caption?: string,
  ): void => {
    const userId = ctx.from?.id;
    if (!userId) return;

    const chatType = ctx.chat?.type ?? "private";
    if (chatType !== "private") {
      const replyToBot = Boolean((ctx.message as { reply_to_message?: { from?: { is_bot?: boolean } } }).reply_to_message?.from?.is_bot);
      const text = (ctx.message as { text?: string }).text;
      if (!shouldHandleGroupMedia({ caption, text, botUsername: username, isReplyToBot: replyToBot })) {
        return;
      }
    }

    sendAck(ctx);

    runInBackground(ctx, async (target) => {
      const sessionKey = getEffectiveSessionKey(ctx, accountId);
      const currentAgentId = ctx.chat?.id ? activeAgents.get(activeAgentKey(accountId, ctx.chat.id)) : undefined;
      const lifecycle = createLifecycleReactionController({
        config: lifecycleReactions,
        react: async (emoji) => {
          await ctx.react(emoji as Parameters<Context["react"]>[0]);
        },
      });
      lifecycle.start();
      let prompt: string;

      try {
        const filePath = await downloadTelegramFile(bot, token, fileId, mediaType);
        prompt = caption
          ? `User sent [${mediaType}]: ${filePath}\nCaption: ${caption}`
          : `User sent [${mediaType}]: ${filePath}`;
      } catch (err) {
        prompt = `User sent [${mediaType}] (download failed: ${err instanceof Error ? err.message : String(err)})`;
      }

      try {
        const result = await params.core.runPrompt({
          sessionKey,
          prompt,
          channel: "telegram",
          accountId: accountId,
          userId: String(userId),
          agentId: currentAgentId,
          chatType: resolveTelegramChatType(ctx),
          onEvent: createPromptEventHandler(target, (event) => {
            lifecycle.onEvent(event);
          }),
        });

        if (result.stopReason === "aborted") return;
        lifecycle.done();

        const fileTags = extractFileTags(result.text);
        if (fileTags.length > 0) {
          const textWithoutFiles = stripFileTags(result.text);
          if (textWithoutFiles) {
            await sendChunks(target, textWithoutFiles);
          }
          for (const tag of fileTags) {
            const docOpts = target.threadId ? { message_thread_id: target.threadId } : undefined;
            await sendTaggedFile(target, tag.path, docOpts as Record<string, unknown> | undefined);
          }
        } else {
          await sendChunks(target, result.text || "(empty)");
        }
      } catch (err) {
        lifecycle.error();
        throw err;
      } finally {
        await lifecycle.stop();
      }
    });
  };

  bot.on("message:voice", (ctx) => {
    const voice = ctx.message.voice;
    if (!voice) return;
    handleMediaMessage(ctx, "voice", voice.file_id);
  });

  bot.on("message:audio", (ctx) => {
    const audio = ctx.message.audio;
    if (!audio) return;
    handleMediaMessage(ctx, "audio", audio.file_id, ctx.message.caption);
  });

  bot.on("message:photo", (ctx) => {
    const photos = ctx.message.photo;
    if (!photos || photos.length === 0) return;
    handleMediaMessage(ctx, "photo", photos[photos.length - 1]!.file_id, ctx.message.caption);
  });

  bot.on("message:document", (ctx) => {
    const doc = ctx.message.document;
    if (!doc) return;
    handleMediaMessage(ctx, "document", doc.file_id, ctx.message.caption);
  });

  const webhook = resolveWebhookMode(telegramCfg);
  let webhookServer: http.Server | null = null;

  const stop = async (): Promise<void> => {
    if (webhookServer) {
      await new Promise<void>((resolve) => {
        if (webhookServer && webhookServer.listening) {
          webhookServer.close(() => resolve());
        } else {
          resolve();
        }
      });
      webhookServer = null;
    }
    await bot.stop();
  };

  if (!webhook.enabled) {
    process.stdout.write(`OpenWolf Telegram bot started as @${username}\n`);
    bot.start();
    return { bot, stop, accountId };
  }

  process.stdout.write(`OpenWolf Telegram webhook mode: ${webhook.publicUrl} -> ${webhook.port}${webhook.path}\n`);

  const callback = webhookCallback(bot, "http", { secretToken: webhook.secretToken });

  await bot.api.setWebhook(webhook.publicUrl, {
    secret_token: webhook.secretToken,
    drop_pending_updates: webhook.dropPendingUpdates,
  });

  webhookServer = http.createServer((req, res) => {
    const requestedPath = (req.url ?? "/").split("?")[0];
    if (requestedPath !== webhook.path) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not_found");
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "text/plain" });
      res.end("method_not_allowed");
      return;
    }
    void callback(req, res).catch((err) => {
      process.stderr.write(`Telegram webhook handler error: ${err instanceof Error ? err.message : String(err)}\n`);
      if (!res.writableEnded) {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end("internal_error");
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    if (!webhookServer) {
      reject(new Error("Failed to create Telegram webhook server"));
      return;
    }
    webhookServer.once("error", reject);
    webhookServer.once("listening", () => resolve());
    webhookServer.listen(webhook.port);
  });

  try {
    await probeTelegramWebhookEndpoint(webhook.publicUrl, webhook.secretToken);
  } catch (err) {
    if (webhookServer) {
      const stopServer = webhookServer;
      await new Promise<void>((resolve) => {
        if (stopServer.listening) {
          stopServer.close(() => resolve());
        } else {
          resolve();
        }
      });
      webhookServer = null;
    }
    try {
      await bot.api.deleteWebhook();
    } catch (deleteErr) {
      process.stderr.write(
        `Telegram webhook cleanup error: ${deleteErr instanceof Error ? deleteErr.message : String(deleteErr)}\n`,
      );
    }
    throw err;
  }

  process.stdout.write(`OpenWolf Telegram bot started in webhook mode. Listening on 0.0.0.0:${webhook.port}${webhook.path}\n`);
  return { bot, stop, accountId };
}
