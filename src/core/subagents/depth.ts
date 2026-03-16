export type DepthCheckResult = {
  ok: boolean;
  nextDepth: number;
  reason?: string;
};

export function normalizeSpawnDepth(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  const depth = Math.trunc(value);
  return depth < 0 ? 0 : depth;
}

export function checkSpawnDepth(currentDepth: number, maxSpawnDepth: number): DepthCheckResult {
  const normalizedCurrent = normalizeSpawnDepth(currentDepth);
  const normalizedMax = Math.max(0, Math.trunc(maxSpawnDepth || 0));
  const nextDepth = normalizedCurrent + 1;

  if (normalizedMax > 0 && nextDepth > normalizedMax) {
    return {
      ok: false,
      nextDepth,
      reason: `sessions_spawn depth limit reached (${normalizedCurrent}/${normalizedMax})`,
    };
  }

  return { ok: true, nextDepth };
}

export function checkChildLimit(activeChildren: number, maxChildrenPerAgent: number): {
  ok: boolean;
  reason?: string;
} {
  const active = Math.max(0, Math.trunc(activeChildren || 0));
  const maxChildren = Math.max(0, Math.trunc(maxChildrenPerAgent || 0));

  if (maxChildren > 0 && active >= maxChildren) {
    return {
      ok: false,
      reason: `sessions_spawn child limit reached (${active}/${maxChildren})`,
    };
  }

  return { ok: true };
}
