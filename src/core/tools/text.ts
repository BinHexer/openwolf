export function truncateChars(input: string, maxChars: number): { text: string; truncated: boolean } {
  if (maxChars <= 0) {
    return { text: "", truncated: input.length > 0 };
  }
  if (input.length <= maxChars) {
    return { text: input, truncated: false };
  }
  return { text: input.slice(0, maxChars), truncated: true };
}

export function estimateTokensFromText(text: string): number {
  // Cheap heuristic. Good enough for pruning decisions.
  return Math.ceil(text.length / 4);
}

export function joinNonEmpty(parts: Array<string | undefined>): string {
  return parts
    .map((p) => (p ?? "").trim())
    .filter((p) => p.length > 0)
    .join("\n");
}

