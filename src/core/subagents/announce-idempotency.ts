import type { SubagentRunRegistry } from "./registry.js";

export function buildSubagentAnnounceId(childSessionKey: string, runId: string): string {
  return `v1:${childSessionKey}:${runId}`;
}

export async function claimSubagentAnnounce(params: {
  registry: SubagentRunRegistry;
  runId: string;
  childSessionKey: string;
}): Promise<{ claimed: boolean; announceId: string }> {
  const announceId = buildSubagentAnnounceId(params.childSessionKey, params.runId);
  const claimed = await params.registry.markAnnounced(params.runId, announceId);
  return { claimed, announceId };
}
