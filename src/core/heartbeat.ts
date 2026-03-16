export type HeartbeatEvent =
  | { type: "heartbeat_start"; agentId: string; timestamp: number }
  | { type: "heartbeat_done"; agentId: string; response: string; timestamp: number }
  | { type: "heartbeat_error"; agentId: string; error: string; timestamp: number }
  | { type: "heartbeat_cycle_done"; agentCount: number; timestamp: number };

export type RunAgentPromptFn = (params: {
  sessionKey: string;
  prompt: string;
}) => Promise<{ text: string }>;

const DEFAULT_HEARTBEAT_PROMPT = `Quick status check:
1. Any pending tasks?
2. Any errors to report?
3. Any updates on current focus?
Keep response brief (1-2 sentences).`;

export class HeartbeatRunner {
  private readonly agents: Array<{ agentId: string; heartbeatPrompt?: string }>;
  private readonly defaultPrompt: string;
  private readonly intervalMs: number;
  private readonly runPrompt: RunAgentPromptFn;
  private readonly onEvent?: (event: HeartbeatEvent) => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(params: {
    agents: Array<{ agentId: string; heartbeatPrompt?: string }>;
    defaultPrompt?: string;
    intervalMs: number;
    runPrompt: RunAgentPromptFn;
    onEvent?: (event: HeartbeatEvent) => void;
  }) {
    this.agents = params.agents;
    this.defaultPrompt = params.defaultPrompt ?? DEFAULT_HEARTBEAT_PROMPT;
    this.intervalMs = params.intervalMs;
    this.runPrompt = params.runPrompt;
    this.onEvent = params.onEvent;
  }

  start(signal?: AbortSignal): void {
    if (this.running) {
      return;
    }

    if (signal?.aborted) {
      return;
    }

    this.running = true;

    this.timer = setInterval(() => {
      void this.runOnce();
    }, this.intervalMs);

    if (signal) {
      const onAbort = () => {
        this.stop();
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.running = false;
  }

  async runOnce(): Promise<void> {
    for (const agent of this.agents) {
      const prompt = agent.heartbeatPrompt ?? this.defaultPrompt;
      const sessionKey = `heartbeat:${agent.agentId}`;

      this.onEvent?.({
        type: "heartbeat_start",
        agentId: agent.agentId,
        timestamp: Date.now(),
      });

      try {
        const result = await this.runPrompt({ sessionKey, prompt });
        this.onEvent?.({
          type: "heartbeat_done",
          agentId: agent.agentId,
          response: result.text,
          timestamp: Date.now(),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.onEvent?.({
          type: "heartbeat_error",
          agentId: agent.agentId,
          error: message,
          timestamp: Date.now(),
        });
      }
    }

    this.onEvent?.({
      type: "heartbeat_cycle_done",
      agentCount: this.agents.length,
      timestamp: Date.now(),
    });
  }

  get isRunning(): boolean {
    return this.running;
  }
}
