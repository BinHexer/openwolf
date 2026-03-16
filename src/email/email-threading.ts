export type EmailThreadInfo = {
  messageId: string;
  inReplyTo?: string;
  references?: string[];
  subject: string;
  from: string;
  to: string;
  date: Date;
};

/**
 * Build reply headers from an original email's thread info.
 *
 * - `inReplyTo` is set to the original's messageId.
 * - `references` is the original's references (if any) plus the original's
 *   messageId, joined by a single space.
 * - `subject` is prefixed with "Re: " unless it already starts with "Re:"
 *   (case-insensitive).
 */
export function buildReplyHeaders(original: EmailThreadInfo): {
  inReplyTo: string;
  references: string;
  subject: string;
} {
  const refs = [
    ...(original.references ?? []),
    original.messageId,
  ];

  const subject = /^re:/i.test(original.subject)
    ? original.subject
    : `Re: ${original.subject}`;

  return {
    inReplyTo: original.messageId,
    references: refs.join(" "),
    subject,
  };
}

/**
 * Extract a stable thread identifier from parsed email headers.
 *
 * Resolution order:
 * 1. First entry in `references` (the thread root message-id)
 * 2. `inReplyTo`
 * 3. `messageId` (standalone message is its own thread)
 * 4. `undefined` if nothing is available
 */
export function extractThreadId(parsed: {
  messageId?: string;
  inReplyTo?: string;
  references?: string[];
}): string | undefined {
  if (parsed.references && parsed.references.length > 0) {
    return parsed.references[0];
  }
  if (parsed.inReplyTo) {
    return parsed.inReplyTo;
  }
  if (parsed.messageId) {
    return parsed.messageId;
  }
  return undefined;
}
