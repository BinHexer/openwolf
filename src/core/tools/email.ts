import MarkdownIt from "markdown-it";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import { enforceOutboundRecipient, type OutboundPolicy } from "./../outbound-policy.js";

const EmailParamsSchema = Type.Object({
  to: Type.String({ description: 'Recipient email address, or "default" to use the default recipient' }),
  subject: Type.String({ description: "Email subject line" }),
  body: Type.String({ description: "Email body content" }),
  format: Type.Optional(
    Type.Union([Type.Literal("markdown"), Type.Literal("text"), Type.Literal("html")], {
      description: 'Body format: "markdown" (default), "text", or "html"',
    }),
  ),
});
type EmailParams = Static<typeof EmailParamsSchema>;

export type EmailToolConfig = {
  apiKey?: string;
  from?: string;
  defaultTo?: string;
  outboundPolicy?: OutboundPolicy;
};

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

export function buildHtmlEmail(params: {
  subject: string;
  from: string;
  content: string;
  timestamp: string;
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(params.subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background-color:#f4f4f5;">
<tr><td align="center" style="padding:24px 16px;">
<table role="presentation" cellpadding="0" cellspacing="0" width="600" style="max-width:600px;width:100%;border-radius:8px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1);">

<!-- Header -->
<tr><td style="background:linear-gradient(135deg,#111827,#374151);padding:24px 32px;">
<h1 style="margin:0 0 8px 0;font-size:14px;font-weight:600;color:#9ca3af;letter-spacing:1px;text-transform:uppercase;">OpenWolf</h1>
<h2 style="margin:0 0 12px 0;font-size:20px;font-weight:700;color:#ffffff;line-height:1.3;">${escapeHtml(params.subject)}</h2>
<p style="margin:0;font-size:12px;color:#9ca3af;">From: ${escapeHtml(params.from)} &middot; ${escapeHtml(params.timestamp)}</p>
</td></tr>

<!-- Content -->
<tr><td style="background-color:#ffffff;padding:32px;font-size:15px;line-height:1.6;color:#1f2937;">
${params.content}
</td></tr>

<!-- Footer -->
<tr><td style="background-color:#f9fafb;padding:16px 32px;text-align:center;border-top:1px solid #e5e7eb;">
<p style="margin:0;font-size:12px;color:#9ca3af;">Sent via OpenWolf</p>
</td></tr>

</table>
</td></tr>
</table>
</body>
</html>`;
}

function detectFormat(body: string): "html" | "markdown" {
  const trimmed = body.trimStart();
  if (trimmed.startsWith("<") && /<[a-z][\s\S]*>/i.test(trimmed)) {
    return "html";
  }
  return "markdown";
}

function renderMarkdown(body: string): string {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    breaks: true,
    typographer: true,
  });
  return md.render(body);
}

function normalizeBody(raw: unknown): string {
  if (typeof raw === "string") {
    return raw;
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item !== "string") {
        throw new Error("Email body array must contain only strings");
      }
    }
    return (raw as string[]).join("\n");
  }
  if (raw !== null && typeof raw === "object") {
    throw new Error("Email body cannot be an object; use a string or array of strings");
  }
  return String(raw ?? "");
}

function formatBody(body: string, format?: "markdown" | "text" | "html"): { html: string; usedFormat: string } {
  const effectiveFormat = format ?? detectFormat(body);

  switch (effectiveFormat) {
    case "html":
      return { html: body, usedFormat: "html" };
    case "text":
      return { html: escapeHtml(body).replace(/\n/g, "<br>"), usedFormat: "text" };
    case "markdown":
    default:
      return { html: renderMarkdown(body), usedFormat: "markdown" };
  }
}

export function createEmailTool(config: EmailToolConfig = {}): AgentTool {
  return {
    name: "email",
    label: "Send Email",
    description:
      "Send an email via Lettermint. Supports markdown (default), plain text, or HTML body format. Use to=\"default\" for the pre-configured default recipient.",
    parameters: EmailParamsSchema,
    execute: async (_toolCallId, input, _signal) => {
      const parsed = input as EmailParams;

      const apiKey = process.env.LETTERMINT_API_KEY?.trim() || config.apiKey?.trim();
      if (!apiKey) {
        throw new Error(
          "Email API key not configured. Set LETTERMINT_API_KEY env var or lettermint.apiToken in config.",
        );
      }

      const from = process.env.LETTERMINT_FROM?.trim() || config.from?.trim();
      if (!from) {
        throw new Error(
          "Email sender address not configured. Set LETTERMINT_FROM env var or lettermint.fromAddress in config.",
        );
      }

      const defaultTo = process.env.LETTERMINT_DEFAULT_TO?.trim() || config.defaultTo?.trim();
      let to = parsed.to.trim();
      if (to === "default") {
        if (!defaultTo) {
          throw new Error(
            "No default recipient configured. Set LETTERMINT_DEFAULT_TO or lettermint.defaultTo in config.",
          );
        }
        to = defaultTo;
      }

      enforceOutboundRecipient(config.outboundPolicy, "lettermint", to);

      const normalizedBody = normalizeBody(parsed.body);
      const { html: renderedContent, usedFormat } = formatBody(normalizedBody, parsed.format);

      const timestamp = new Date().toLocaleString("en-US", {
        weekday: "short",
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZoneName: "short",
      });

      const htmlEmail = buildHtmlEmail({
        subject: parsed.subject,
        from,
        content: renderedContent,
        timestamp,
      });

      const response = await globalThis.fetch("https://api.lettermint.co/v1/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-lettermint-token": apiKey,
          Accept: "application/json",
        },
        body: JSON.stringify({
          from,
          to,
          subject: parsed.subject,
          html: htmlEmail,
        }),
      });

      const responseBody = await response.text();
      let responseData: unknown;
      try {
        responseData = JSON.parse(responseBody);
      } catch {
        responseData = { raw: responseBody };
      }

      const result = {
        ok: response.ok,
        status: response.status,
        to,
        subject: parsed.subject,
        format: usedFormat,
        response: responseData,
      };

      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: result,
      };
    },
  };
}
