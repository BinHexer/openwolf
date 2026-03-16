import { describe, expect, it } from "vitest";
import { extractDiscordComponentsPayload, parseDiscordComponentsPayload } from "./components-v2.js";

describe("discord components v2 payload", () => {
  it("parses fenced discord-components payload and strips block text", () => {
    const text = [
      "Here is a UI:",
      "```discord-components",
      JSON.stringify({
        content: "Choose one",
        components: [
          { type: "buttons", buttons: [{ label: "Run", style: "primary" }] },
          {
            type: "select",
            label: "Mode",
            options: [
              { label: "Fast", value: "fast" },
              { label: "Safe", value: "safe" },
            ],
          },
        ],
      }),
      "```",
      "Thanks",
    ].join("\n");

    const extracted = extractDiscordComponentsPayload(text);
    expect(extracted.error).toBeUndefined();
    expect(extracted.payload).toBeDefined();
    expect(extracted.text).toContain("Here is a UI:");
    expect(extracted.text).toContain("Thanks");
    expect(extracted.text).not.toContain("discord-components");
  });

  it("returns parse error and keeps original text when JSON is invalid", () => {
    const text = "```discord-components\n{not-json}\n```";
    const extracted = extractDiscordComponentsPayload(text);
    expect(extracted.payload).toBeUndefined();
    expect(extracted.error).toBeTruthy();
    expect(extracted.text).toBe(text);
  });

  it("rejects invalid payload shape", () => {
    const payload = parseDiscordComponentsPayload({ content: "x", components: [{ type: "buttons", buttons: [] }] });
    expect(payload).toBeUndefined();
  });
});
