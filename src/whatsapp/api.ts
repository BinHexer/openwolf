const GRAPH_API_BASE = "https://graph.facebook.com/v21.0";

export class WhatsAppApi {
  private phoneNumberId: string;
  private accessToken: string;

  constructor(phoneNumberId: string, accessToken: string) {
    this.phoneNumberId = phoneNumberId;
    this.accessToken = accessToken;
  }

  /**
   * Send a text message to a WhatsApp user.
   */
  async sendText(
    to: string,
    text: string,
    replyToMessageId?: string,
  ): Promise<{ messageId: string }> {
    const body: Record<string, unknown> = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: { preview_url: false, body: text },
    };
    if (replyToMessageId) {
      body.context = { message_id: replyToMessageId };
    }

    const result = (await this.graphPost(`/${this.phoneNumberId}/messages`, body)) as {
      messages?: Array<{ id: string }>;
    };
    return { messageId: result.messages?.[0]?.id ?? "" };
  }

  /**
   * Send a media message (image, document, audio, video).
   */
  async sendMedia(
    to: string,
    type: "image" | "document" | "audio" | "video",
    mediaIdOrUrl: string,
    caption?: string,
  ): Promise<{ messageId: string }> {
    const isUrl = mediaIdOrUrl.startsWith("http://") || mediaIdOrUrl.startsWith("https://");
    const mediaField = isUrl ? { link: mediaIdOrUrl } : { id: mediaIdOrUrl };
    if (caption) {
      (mediaField as Record<string, unknown>).caption = caption;
    }

    const body: Record<string, unknown> = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type,
      [type]: mediaField,
    };

    const result = (await this.graphPost(`/${this.phoneNumberId}/messages`, body)) as {
      messages?: Array<{ id: string }>;
    };
    return { messageId: result.messages?.[0]?.id ?? "" };
  }

  /**
   * Send a reaction emoji to a specific message.
   */
  async sendReaction(to: string, messageId: string, emoji: string): Promise<void> {
    await this.graphPost(`/${this.phoneNumberId}/messages`, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "reaction",
      reaction: { message_id: messageId, emoji },
    });
  }

  /**
   * Mark a message as read (double blue check).
   */
  async markAsRead(messageId: string): Promise<void> {
    await this.graphPost(`/${this.phoneNumberId}/messages`, {
      messaging_product: "whatsapp",
      status: "read",
      message_id: messageId,
    });
  }

  /**
   * Upload media (image, document, etc.) to WhatsApp and return the media ID.
   */
  async uploadMedia(buffer: Buffer, mimeType: string, filename: string): Promise<string> {
    const formData = new FormData();
    formData.append("messaging_product", "whatsapp");
    formData.append("file", new Blob([buffer], { type: mimeType }), filename);
    formData.append("type", mimeType);

    const response = await globalThis.fetch(
      `${GRAPH_API_BASE}/${this.phoneNumberId}/media`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
        },
        body: formData,
      },
    );

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`WhatsApp media upload failed (${response.status}): ${text}`);
    }

    const data = (await response.json()) as { id: string };
    return data.id;
  }

  /**
   * Get the download URL for a media object.
   */
  async getMediaUrl(mediaId: string): Promise<{ url: string; mimeType: string }> {
    const data = (await this.graphGet(`/${mediaId}`)) as {
      url: string;
      mime_type: string;
    };
    return { url: data.url, mimeType: data.mime_type };
  }

  /**
   * Download media from a WhatsApp media URL.
   */
  async downloadMedia(url: string): Promise<Buffer> {
    const response = await globalThis.fetch(url, {
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
      },
    });
    if (!response.ok) {
      throw new Error(`WhatsApp media download failed (${response.status})`);
    }
    const ab = await response.arrayBuffer();
    return Buffer.from(ab);
  }

  /**
   * Send an interactive button message (max 3 buttons).
   * Uses the WhatsApp Cloud API interactive message format.
   */
  async sendInteractiveButtons(
    to: string,
    interactive: {
      header?: { type: "text"; text: string };
      body: { text: string };
      buttons: Array<{ id: string; title: string }>;
    },
  ): Promise<{ messageId: string }> {
    const body: Record<string, unknown> = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "interactive",
      interactive: {
        type: "button",
        ...(interactive.header ? { header: interactive.header } : {}),
        body: interactive.body,
        action: {
          buttons: interactive.buttons.map((b) => ({
            type: "reply",
            reply: { id: b.id, title: b.title },
          })),
        },
      },
    };

    const result = (await this.graphPost(`/${this.phoneNumberId}/messages`, body)) as {
      messages?: Array<{ id: string }>;
    };
    return { messageId: result.messages?.[0]?.id ?? "" };
  }

  private async graphPost(endpoint: string, body: unknown): Promise<unknown> {
    const response = await globalThis.fetch(`${GRAPH_API_BASE}${endpoint}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`WhatsApp API error (${response.status}): ${text}`);
    }
    return response.json();
  }

  private async graphGet(endpoint: string): Promise<unknown> {
    const response = await globalThis.fetch(`${GRAPH_API_BASE}${endpoint}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
      },
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`WhatsApp API error (${response.status}): ${text}`);
    }
    return response.json();
  }
}
