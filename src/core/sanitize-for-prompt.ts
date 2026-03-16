/**
 * Remove control/format characters before embedding dynamic literals in prompts.
 * This prevents newline/control-character prompt-structure injection.
 */
export function sanitizeForPromptLiteral(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "");
}
