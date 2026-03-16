export type NodeStatus = "online" | "stale";

export type NodeRecord = {
  nodeId: string;
  status: NodeStatus;
  registeredAt: number;
  lastSeenAt: number;
  capabilities: string[];
  tags: string[];
  metadata?: Record<string, unknown>;
};

type UpsertNodeInput = {
  nodeId: string;
  capabilities?: string[];
  tags?: string[];
  metadata?: Record<string, unknown>;
};

export class NodeRegistry {
  private nodes = new Map<string, NodeRecord>();

  upsert(input: UpsertNodeInput): NodeRecord {
    const now = Date.now();
    const nodeId = input.nodeId.trim();
    if (!nodeId) {
      throw new Error("nodeId is required");
    }
    const existing = this.nodes.get(nodeId);
    const next: NodeRecord = existing
      ? {
          ...existing,
          status: "online",
          lastSeenAt: now,
          capabilities: sanitizeStringArray(input.capabilities, existing.capabilities),
          tags: sanitizeStringArray(input.tags, existing.tags),
          metadata: input.metadata ?? existing.metadata,
        }
      : {
          nodeId,
          status: "online",
          registeredAt: now,
          lastSeenAt: now,
          capabilities: sanitizeStringArray(input.capabilities, []),
          tags: sanitizeStringArray(input.tags, []),
          metadata: input.metadata,
        };
    this.nodes.set(nodeId, next);
    return next;
  }

  heartbeat(input: { nodeId: string; metadata?: Record<string, unknown> }): NodeRecord {
    const nodeId = input.nodeId.trim();
    if (!nodeId) {
      throw new Error("nodeId is required");
    }
    const current = this.nodes.get(nodeId);
    if (!current) {
      return this.upsert({ nodeId, metadata: input.metadata });
    }
    const next: NodeRecord = {
      ...current,
      status: "online",
      lastSeenAt: Date.now(),
      metadata: input.metadata ?? current.metadata,
    };
    this.nodes.set(nodeId, next);
    return next;
  }

  list(): NodeRecord[] {
    return [...this.nodes.values()].sort((a, b) => a.nodeId.localeCompare(b.nodeId));
  }

  get(nodeId: string): NodeRecord | undefined {
    return this.nodes.get(nodeId);
  }

  markStale(staleAfterMs = 90_000): void {
    const now = Date.now();
    for (const [nodeId, node] of this.nodes.entries()) {
      if (now - node.lastSeenAt > staleAfterMs) {
        this.nodes.set(nodeId, { ...node, status: "stale" });
      }
    }
  }
}

function sanitizeStringArray(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback;
  return value
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter((entry) => entry.length > 0);
}
