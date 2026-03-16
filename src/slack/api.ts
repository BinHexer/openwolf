type SlackApiResponse = {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
};

export class SlackApi {
  private readonly token: string;
  private readonly baseUrl: string;

  constructor(token: string, options?: { baseUrl?: string }) {
    this.token = token.trim();
    this.baseUrl = options?.baseUrl?.trim() || "https://slack.com/api";
  }

  async postMessage(params: {
    channel: string;
    text: string;
    threadTs?: string;
  }): Promise<{ channel: string; ts: string }> {
    const response = await this.call("chat.postMessage", {
      channel: params.channel,
      text: params.text,
      ...(params.threadTs ? { thread_ts: params.threadTs } : {}),
    });
    return {
      channel: String(response.channel ?? params.channel),
      ts: String(response.ts ?? ""),
    };
  }

  async updateMessage(params: {
    channel: string;
    ts: string;
    text: string;
  }): Promise<void> {
    await this.call("chat.update", {
      channel: params.channel,
      ts: params.ts,
      text: params.text,
    });
  }

  async deleteMessage(params: { channel: string; ts: string }): Promise<void> {
    await this.call("chat.delete", {
      channel: params.channel,
      ts: params.ts,
    });
  }

  async startNativeStream(params: {
    channel: string;
    text: string;
    threadTs?: string;
  }): Promise<{ ts: string }> {
    const response = await this.call("chat.startStream", {
      channel: params.channel,
      text: params.text,
      ...(params.threadTs ? { thread_ts: params.threadTs } : {}),
    });
    return { ts: String(response.ts ?? "") };
  }

  async appendNativeStream(params: {
    channel: string;
    ts: string;
    text: string;
  }): Promise<void> {
    await this.call("chat.appendStream", {
      channel: params.channel,
      ts: params.ts,
      text: params.text,
    });
  }

  async stopNativeStream(params: {
    channel: string;
    ts: string;
    text?: string;
  }): Promise<void> {
    await this.call("chat.stopStream", {
      channel: params.channel,
      ts: params.ts,
      ...(params.text ? { text: params.text } : {}),
    });
  }

  private async call(method: string, payload: Record<string, unknown>): Promise<SlackApiResponse> {
    const response = await fetch(`${this.baseUrl}/${method}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(payload),
    });

    const raw = await response.text();
    let body: SlackApiResponse;
    try {
      body = JSON.parse(raw) as SlackApiResponse;
    } catch {
      throw new Error(`Slack API ${method} returned invalid JSON (${response.status}): ${raw}`);
    }

    if (!response.ok || body.ok !== true) {
      const reason = body.error || response.statusText || "unknown_error";
      throw new Error(`Slack API ${method} failed (${response.status}): ${reason}`);
    }

    return body;
  }
}
