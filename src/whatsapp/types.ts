// Meta Cloud API v21.0 — WhatsApp Business types

// ─── Webhook Payload ───────────────────────────────────────────────

export type WhatsAppWebhookPayload = {
  object: "whatsapp_business_account";
  entry: WhatsAppEntry[];
};

export type WhatsAppEntry = {
  id: string;
  changes: WhatsAppChange[];
};

export type WhatsAppChange = {
  field: "messages";
  value: WhatsAppValue;
};

export type WhatsAppValue = {
  messaging_product: "whatsapp";
  metadata: { display_phone_number: string; phone_number_id: string };
  contacts?: Array<{ profile: { name: string }; wa_id: string }>;
  messages?: InboundMessage[];
  statuses?: MessageStatus[];
  errors?: WebhookError[];
};

// ─── Inbound Messages ──────────────────────────────────────────────

export type InboundMessageType =
  | "text"
  | "image"
  | "document"
  | "audio"
  | "video"
  | "sticker"
  | "location"
  | "contacts"
  | "interactive"
  | "button"
  | "reaction"
  | "order"
  | "system"
  | "unknown";

export type InboundMessage = {
  from: string;
  id: string;
  timestamp: string;
  type: InboundMessageType;
  text?: { body: string };
  image?: MediaObject;
  document?: MediaObject & { filename?: string };
  audio?: MediaObject;
  video?: MediaObject;
  sticker?: MediaObject & { animated?: boolean };
  location?: {
    latitude: number;
    longitude: number;
    name?: string;
    address?: string;
  };
  contacts?: Array<{
    name: { formatted_name: string };
    phones?: Array<{ phone: string; wa_id?: string; type?: string }>;
  }>;
  interactive?: {
    type: string;
    button_reply?: { id: string; title: string };
    list_reply?: { id: string; title: string; description?: string };
  };
  button?: { payload: string; text: string };
  reaction?: { message_id: string; emoji: string };
  context?: { from?: string; message_id: string };
};

export type MediaObject = {
  id: string;
  mime_type: string;
  sha256?: string;
  caption?: string;
};

// ─── Status Updates ────────────────────────────────────────────────

export type MessageStatus = {
  id: string;
  status: "sent" | "delivered" | "read" | "failed";
  timestamp: string;
  recipient_id: string;
  errors?: WebhookError[];
};

export type WebhookError = {
  code: number;
  title: string;
  message: string;
  error_data?: { details: string };
};

// ─── Outbound Messages ─────────────────────────────────────────────

export type OutboundTextMessage = {
  messaging_product: "whatsapp";
  recipient_type: "individual";
  to: string;
  type: "text";
  text: { preview_url?: boolean; body: string };
  context?: { message_id: string };
};

export type OutboundMediaMessage = {
  messaging_product: "whatsapp";
  recipient_type: "individual";
  to: string;
  type: "image" | "document" | "audio" | "video" | "sticker";
  [key: string]: unknown;
};

export type OutboundReaction = {
  messaging_product: "whatsapp";
  recipient_type: "individual";
  to: string;
  type: "reaction";
  reaction: { message_id: string; emoji: string };
};
