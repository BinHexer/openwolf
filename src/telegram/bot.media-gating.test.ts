import { describe, expect, it } from "vitest";
import { shouldHandleGroupMedia } from "./bot.js";

describe("telegram media gating", () => {
  it("allows media in groups when caption mentions bot", () => {
    const allowed = shouldHandleGroupMedia({
      caption: "@openwolf please transcribe",
      botUsername: "openwolf",
      isReplyToBot: false,
    });
    expect(allowed).toBe(true);
  });

  it("allows media in groups when replying to bot without caption", () => {
    const allowed = shouldHandleGroupMedia({
      caption: "",
      botUsername: "openwolf",
      isReplyToBot: true,
    });
    expect(allowed).toBe(true);
  });

  it("blocks media in groups when no mention and not reply", () => {
    const allowed = shouldHandleGroupMedia({
      caption: "voice note",
      botUsername: "openwolf",
      isReplyToBot: false,
    });
    expect(allowed).toBe(false);
  });
});
