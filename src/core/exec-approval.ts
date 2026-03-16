import crypto from "node:crypto";

export type ApprovalDecision = "allow-once" | "allow-always" | "deny";

export type ApprovalRequest = {
  id: string;
  toolName: string;
  toolParams: unknown;
  displayCommand: string;
  sessionKey: string;
  channel: string;
  userId: string;
  agentId?: string;
  createdAt: number;
  expiresAt: number;
};

export type ApprovalRecord = ApprovalRequest & {
  decision?: ApprovalDecision;
  resolvedAt?: number;
  resolvedBy?: string;
};

type PendingEntry = {
  record: ApprovalRecord;
  resolve: (decision: ApprovalDecision | null) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class ExecApprovalManager {
  private pending = new Map<string, PendingEntry>();

  create(
    params: Omit<ApprovalRequest, "id" | "createdAt" | "expiresAt">,
    timeoutMs: number,
  ): ApprovalRecord {
    const now = Date.now();
    const record: ApprovalRecord = {
      ...params,
      id: crypto.randomUUID(),
      createdAt: now,
      expiresAt: now + timeoutMs,
    };
    return record;
  }

  waitForDecision(record: ApprovalRecord): Promise<ApprovalDecision | null> {
    return new Promise<ApprovalDecision | null>((resolve) => {
      const timeoutMs = record.expiresAt - Date.now();
      const timer = setTimeout(() => {
        this.pending.delete(record.id);
        resolve(null);
      }, Math.max(timeoutMs, 0));

      // Ensure the timer doesn't block Node.js shutdown.
      if (typeof timer === "object" && "unref" in timer) timer.unref();

      this.pending.set(record.id, { record, resolve, timer });
    });
  }

  resolve(recordId: string, decision: ApprovalDecision, resolvedBy?: string): boolean {
    const entry = this.pending.get(recordId);
    if (!entry) return false;

    clearTimeout(entry.timer);
    entry.record.decision = decision;
    entry.record.resolvedAt = Date.now();
    entry.record.resolvedBy = resolvedBy;
    this.pending.delete(recordId);
    entry.resolve(decision);
    return true;
  }

  listPending(): ApprovalRecord[] {
    return [...this.pending.values()].map((e) => ({ ...e.record }));
  }

  getRecord(recordId: string): ApprovalRecord | undefined {
    return this.pending.get(recordId)?.record;
  }

  cleanup(): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.resolve(null);
    }
    this.pending.clear();
  }
}
