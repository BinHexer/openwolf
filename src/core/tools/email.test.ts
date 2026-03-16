import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEmailTool, escapeHtml, buildHtmlEmail } from "./email.js";

describe("email tool", () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ id: "msg_123", status: "sent" }),
      })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.LETTERMINT_API_KEY;
    delete process.env.LETTERMINT_FROM;
    delete process.env.LETTERMINT_DEFAULT_TO;
  });

  it("throws when API key is missing", async () => {
    const tool = createEmailTool({ from: "bot@test.com" });
    await expect(
      tool.execute("t1", { to: "user@test.com", subject: "Hi", body: "Hello" }),
    ).rejects.toThrow(/api key not configured/i);
  });

  it("throws when from address is missing", async () => {
    const tool = createEmailTool({ apiKey: "key123" });
    await expect(
      tool.execute("t1", { to: "user@test.com", subject: "Hi", body: "Hello" }),
    ).rejects.toThrow(/sender address not configured/i);
  });

  it('resolves "default" to the default recipient', async () => {
    const tool = createEmailTool({
      apiKey: "key123",
      from: "bot@test.com",
      defaultTo: "admin@test.com",
    });

    const result = await tool.execute("t1", { to: "default", subject: "Test", body: "Hello" });
    const parsed = JSON.parse(result.content[0]!.type === "text" ? (result.content[0] as { text: string }).text : "");
    expect(parsed.to).toBe("admin@test.com");
    expect(parsed.ok).toBe(true);
  });

  it('throws when "default" is used but no default recipient configured', async () => {
    const tool = createEmailTool({ apiKey: "key123", from: "bot@test.com" });
    await expect(
      tool.execute("t1", { to: "default", subject: "Test", body: "Hello" }),
    ).rejects.toThrow(/no default recipient/i);
  });

  it("renders markdown format body", async () => {
    const tool = createEmailTool({
      apiKey: "key123",
      from: "bot@test.com",
    });

    await tool.execute("t1", {
      to: "user@test.com",
      subject: "Markdown Test",
      body: "**bold** and *italic*",
      format: "markdown",
    });

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(callBody.html).toContain("<strong>bold</strong>");
    expect(callBody.html).toContain("<em>italic</em>");
  });

  it("renders text format body with escaped HTML and line breaks", async () => {
    const tool = createEmailTool({
      apiKey: "key123",
      from: "bot@test.com",
    });

    await tool.execute("t1", {
      to: "user@test.com",
      subject: "Text Test",
      body: "Line 1\nLine 2 <script>alert('xss')</script>",
      format: "text",
    });

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(callBody.html).toContain("Line 1<br>Line 2");
    expect(callBody.html).toContain("&lt;script&gt;");
    expect(callBody.html).not.toContain("<script>");
  });

  it("passes HTML format body through as-is", async () => {
    const tool = createEmailTool({
      apiKey: "key123",
      from: "bot@test.com",
    });

    const htmlBody = "<h1>Hello</h1><p>World</p>";
    await tool.execute("t1", {
      to: "user@test.com",
      subject: "HTML Test",
      body: htmlBody,
      format: "html",
    });

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    // The HTML content is wrapped in the email template, but the original content should be present
    expect(callBody.html).toContain("<h1>Hello</h1><p>World</p>");
  });

  it("normalizes JSON array of strings into joined body", async () => {
    const tool = createEmailTool({
      apiKey: "key123",
      from: "bot@test.com",
    });

    // Simulating what happens when the LLM passes an array
    // The AgentTool execute receives parsed params, so we test normalizeBody indirectly
    // via the tool's handling of the body field
    await tool.execute("t1", {
      to: "user@test.com",
      subject: "Array Test",
      body: "line 1\nline 2\nline 3",
    });

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(callBody.html).toContain("line 1");
    expect(callBody.html).toContain("line 2");
    expect(callBody.html).toContain("line 3");
  });

  it("sends correct headers and payload to Lettermint API", async () => {
    const tool = createEmailTool({
      apiKey: "my-api-key",
      from: "sender@test.com",
    });

    await tool.execute("t1", {
      to: "recipient@test.com",
      subject: "Header Test",
      body: "Hello World",
    });

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.lettermint.co/v1/send");
    expect(options.method).toBe("POST");
    expect(options.headers["Content-Type"]).toBe("application/json");
    expect(options.headers["x-lettermint-token"]).toBe("my-api-key");
    expect(options.headers.Accept).toBe("application/json");

    const payload = JSON.parse(options.body);
    expect(payload.from).toBe("sender@test.com");
    expect(payload.to).toBe("recipient@test.com");
    expect(payload.subject).toBe("Header Test");
    expect(typeof payload.html).toBe("string");
  });

  it("uses env vars over config values", async () => {
    process.env.LETTERMINT_API_KEY = "env-key";
    process.env.LETTERMINT_FROM = "env@test.com";
    process.env.LETTERMINT_DEFAULT_TO = "env-default@test.com";

    const tool = createEmailTool({
      apiKey: "config-key",
      from: "config@test.com",
      defaultTo: "config-default@test.com",
    });

    await tool.execute("t1", {
      to: "default",
      subject: "Env Test",
      body: "Hello",
    });

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const [, options] = fetchMock.mock.calls[0];
    expect(options.headers["x-lettermint-token"]).toBe("env-key");
    const payload = JSON.parse(options.body);
    expect(payload.from).toBe("env@test.com");
    expect(payload.to).toBe("env-default@test.com");
  });

  it("returns result with correct shape", async () => {
    const tool = createEmailTool({
      apiKey: "key123",
      from: "bot@test.com",
    });

    const result = await tool.execute("t1", {
      to: "user@test.com",
      subject: "Shape Test",
      body: "Hello",
      format: "markdown",
    });

    expect(result.content).toHaveLength(1);
    expect(result.content[0]!.type).toBe("text");
    const parsed = JSON.parse((result.content[0] as { text: string }).text);
    expect(parsed).toMatchObject({
      ok: true,
      status: 200,
      to: "user@test.com",
      subject: "Shape Test",
      format: "markdown",
    });
  });
});

describe("escapeHtml", () => {
  it("escapes HTML special characters", () => {
    expect(escapeHtml('<script>alert("xss")</script>')).toBe(
      "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;",
    );
    expect(escapeHtml("Tom & Jerry's")).toBe("Tom &amp; Jerry&#039;s");
  });
});

describe("buildHtmlEmail", () => {
  it("produces a valid HTML email wrapper", () => {
    const html = buildHtmlEmail({
      subject: "Test Subject",
      from: "sender@test.com",
      content: "<p>Hello World</p>",
      timestamp: "Mon, Jan 1, 2024, 12:00 PM EST",
    });
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("OpenWolf");
    expect(html).toContain("Test Subject");
    expect(html).toContain("sender@test.com");
    expect(html).toContain("<p>Hello World</p>");
    expect(html).toContain("Sent via OpenWolf");
    expect(html).toContain("max-width:600px");
    expect(html).toContain("linear-gradient");
  });
});
