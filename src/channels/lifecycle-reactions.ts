import type { AgentEvent } from "@mariozechner/pi-agent-core";
import type { OpenWolfEvent } from "../core/agent-runner.js";

export type LifecycleReactionState = "queued" | "thinking" | "tool" | "done" | "error";

export type LifecycleReactionsConfig = {
  enabled?: boolean;
  minIntervalMs?: number;
  emojis?: Partial<Record<LifecycleReactionState, string>>;
};

export type ResolvedLifecycleReactionsConfig = {
  enabled: boolean;
  minIntervalMs: number;
  emojis: Record<LifecycleReactionState, string>;
};

export type LifecycleReactionController = {
  start: () => void;
  onEvent: (event: AgentEvent | OpenWolfEvent) => void;
  setState: (state: LifecycleReactionState, force?: boolean) => void;
  done: () => void;
  error: () => void;
  stop: () => Promise<void>;
};

const DEFAULT_MIN_INTERVAL_MS = 900;
const DEFAULT_EMOJIS: Record<LifecycleReactionState, string> = {
  queued: "🟡",
  thinking: "🤔",
  tool: "🛠",
  done: "🟢",
  error: "🔴",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeEmoji(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed || fallback;
}

function normalizeMinInterval(value: unknown): number {
  if (typeof value !== "number" || Number.isNaN(value) || value < 0) {
    return DEFAULT_MIN_INTERVAL_MS;
  }
  return Math.round(value);
}

function normalizeEmojis(value: unknown): Record<LifecycleReactionState, string> {
  const source = isRecord(value) ? value : {};
  return {
    queued: normalizeEmoji(source.queued, DEFAULT_EMOJIS.queued),
    thinking: normalizeEmoji(source.thinking, DEFAULT_EMOJIS.thinking),
    tool: normalizeEmoji(source.tool, DEFAULT_EMOJIS.tool),
    done: normalizeEmoji(source.done, DEFAULT_EMOJIS.done),
    error: normalizeEmoji(source.error, DEFAULT_EMOJIS.error),
  };
}

export function resolveLifecycleReactionsConfig(raw: unknown): ResolvedLifecycleReactionsConfig {
  if (!isRecord(raw)) {
    return {
      enabled: false,
      minIntervalMs: DEFAULT_MIN_INTERVAL_MS,
      emojis: { ...DEFAULT_EMOJIS },
    };
  }

  const rawEmoji = isRecord(raw.emojis)
    ? raw.emojis
    : isRecord(raw.emoji)
      ? raw.emoji
      : undefined;

  return {
    enabled: raw.enabled === true,
    minIntervalMs: normalizeMinInterval(raw.minIntervalMs),
    emojis: normalizeEmojis(rawEmoji),
  };
}

function toLifecycleState(event: AgentEvent | OpenWolfEvent): LifecycleReactionState | undefined {
  switch (event.type) {
    case "llm_input":
      return "thinking";
    case "llm_output":
      return "done";
    case "tool_execution_start":
      return "tool";
    case "tool_execution_end":
      return (event as { isError?: boolean }).isError ? "error" : "thinking";
    case "message_update": {
      const payload = event as unknown as { assistantMessageEvent?: { type?: string } };
      if (payload.assistantMessageEvent?.type === "text_delta") {
        return "thinking";
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

export function createLifecycleReactionController(params: {
  config: ResolvedLifecycleReactionsConfig;
  react: (emoji: string, state: LifecycleReactionState) => Promise<void> | void;
  now?: () => number;
}): LifecycleReactionController {
  const cfg = params.config;
  if (!cfg.enabled) {
    return {
      start: () => undefined,
      onEvent: () => undefined,
      setState: () => undefined,
      done: () => undefined,
      error: () => undefined,
      stop: async () => undefined,
    };
  }

  const now = params.now ?? (() => Date.now());
  const minIntervalMs = Math.max(0, cfg.minIntervalMs);

  let activeState: LifecycleReactionState | undefined;
  let pendingState: LifecycleReactionState | undefined;
  let lastAppliedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let queue: Promise<void> = Promise.resolve();

  const scheduleFromPending = (): void => {
    if (stopped || pendingState === undefined) return;
    if (timer) return;
    const elapsed = now() - lastAppliedAt;
    const waitMs = Math.max(0, minIntervalMs - elapsed);
    if (waitMs === 0) {
      void flushPending();
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      void flushPending();
    }, waitMs);
  };

  const flushPending = async (): Promise<void> => {
    if (stopped) return;
    if (pendingState === undefined) return;

    const next = pendingState;
    pendingState = undefined;

    if (next === activeState) {
      scheduleFromPending();
      return;
    }

    activeState = next;
    const emoji = cfg.emojis[next];

    queue = queue.then(async () => {
      try {
        await params.react(emoji, next);
      } catch {
        // reaction failures should never crash channel handling
      } finally {
        lastAppliedAt = now();
        scheduleFromPending();
      }
    });

    await queue;
  };

  const setState = (state: LifecycleReactionState, force = false): void => {
    if (stopped) return;
    if (!force && state === activeState && pendingState === undefined) {
      return;
    }
    pendingState = state;
    scheduleFromPending();
  };

  const onEvent = (event: AgentEvent | OpenWolfEvent): void => {
    const next = toLifecycleState(event);
    if (!next) return;
    setState(next);
  };

  const stop = async (): Promise<void> => {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    await queue;
  };

  return {
    start: () => setState("queued", true),
    onEvent,
    setState,
    done: () => setState("done", true),
    error: () => setState("error", true),
    stop,
  };
}
