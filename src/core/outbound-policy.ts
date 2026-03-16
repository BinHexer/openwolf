export type OutboundPolicy = {
  enabled?: boolean;
  channels?: Record<string, string[]>;
};

function normalizePolicyChannel(channel: string): string {
  const normalized = channel.trim().toLowerCase();
  if (normalized === "email") return "lettermint";
  return normalized;
}

export function normalizeRecipient(channel: string, recipient: string): string {
  const trimmed = recipient.trim();
  if (channel === "email" || channel === "lettermint" || channel === "gmail") {
    return trimmed.toLowerCase();
  }

  return trimmed;
}

export function normalizeChannelKey(channel: string): string {
  return normalizePolicyChannel(channel);
}

export type OutboundPolicyCheckResult = {
  allowed: boolean;
  error?: string;
};

function toMap(policy: OutboundPolicy | undefined): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  const raw = policy?.channels;
  if (!raw) {
    return result;
  }

  for (const [channel, recipients] of Object.entries(raw)) {
    const normalizedChannel = normalizePolicyChannel(channel);
    const normalizedRecipients = (recipients || [])
      .map((recipient) => normalizeRecipient(channel, String(recipient)))
      .filter((recipient) => Boolean(recipient));
    result[normalizedChannel] = normalizedRecipients;
  }

  return result;
}

export function isOutboundRecipientAllowed(
  policy: OutboundPolicy | undefined,
  channel: string,
  recipient: string,
): OutboundPolicyCheckResult {
  if (!policy?.enabled) {
    return { allowed: true };
  }

  const normalizedChannel = normalizePolicyChannel(channel);
  const target = normalizeRecipient(normalizedChannel, recipient);

  const map = toMap(policy);
  const allowedRecipients = map[normalizedChannel] ?? [];
  if (!allowedRecipients.length) {
    return {
      allowed: false,
      error: `No outbound allowlist configured for channel "${normalizedChannel}". Add outboundPolicy.channels.${normalizedChannel} to config first.`,
    };
  }

  if (!allowedRecipients.includes(target)) {
    return {
      allowed: false,
      error: `Outbound ${normalizedChannel} recipient is not allowlisted: ${recipient}`,
    };
  }

  return { allowed: true };
}

export function enforceOutboundRecipient(
  policy: OutboundPolicy | undefined,
  channel: string,
  recipient: string,
): void {
  const result = isOutboundRecipientAllowed(policy, channel, recipient);
  if (!result.allowed) {
    throw new Error(result.error ?? "Outbound recipient is not allowed.");
  }
}
