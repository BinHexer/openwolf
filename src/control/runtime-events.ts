export type RuntimeEventType =
  | "team_run_update"
  | "team_activity"
  | "session_update"
  | "channel_delivery"
  | "approval_pending";

export type RuntimeEvent = {
  type: RuntimeEventType;
  timestamp: number;
  data: Record<string, unknown>;
};

type RuntimeEventListener = (event: RuntimeEvent) => void;

export class RuntimeEventBus {
  private listeners = new Map<number, RuntimeEventListener>();
  private nextId = 1;

  publish(event: RuntimeEvent): void {
    for (const listener of this.listeners.values()) {
      try {
        listener(event);
      } catch {
        // Listener failures should not affect publishers.
      }
    }
  }

  subscribe(listener: RuntimeEventListener): () => void {
    const id = this.nextId++;
    this.listeners.set(id, listener);
    return () => {
      this.listeners.delete(id);
    };
  }

  size(): number {
    return this.listeners.size;
  }
}
