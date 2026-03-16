import crypto from "node:crypto";

export const OWNER_DISPLAY_TRUNCATION = 12;

export type OwnerDisplayConfigLike = {
  security?: {
    ownerDisplaySecret?: string;
  };
};

function normalizeSecret(secret: string | undefined): string | undefined {
  if (typeof secret !== "string") return undefined;
  const trimmed = secret.trim();
  return trimmed ? trimmed : undefined;
}

function resolveTruncation(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return OWNER_DISPLAY_TRUNCATION;
  return Math.max(1, Math.min(64, Math.floor(raw)));
}

export function hmacOwnerDisplaySenderId(params: {
  senderId: string;
  ownerDisplaySecret: string;
  truncation?: number;
}): string {
  const digest = crypto
    .createHmac("sha256", params.ownerDisplaySecret)
    .update("openwolf:owner-display:v1")
    .update("\n")
    .update(params.senderId)
    .digest("hex");
  return digest.slice(0, resolveTruncation(params.truncation));
}

export function getOwnerDisplaySenderId(params: {
  senderId: string;
  cfg?: OwnerDisplayConfigLike;
  truncation?: number;
}): string {
  const secret = normalizeSecret(params.cfg?.security?.ownerDisplaySecret);
  if (!secret) {
    return params.senderId;
  }
  return hmacOwnerDisplaySenderId({
    senderId: params.senderId,
    ownerDisplaySecret: secret,
    truncation: params.truncation,
  });
}
