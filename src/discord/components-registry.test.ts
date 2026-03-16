import { describe, expect, it } from "vitest";
import { DiscordComponentsRegistry } from "./components-registry.js";

describe("DiscordComponentsRegistry", () => {
  it("registers and resolves button/select/modal entries", () => {
    let now = 1000;
    const registry = new DiscordComponentsRegistry({ ttlMs: 60_000, now: () => now });

    const button = registry.registerButton({ sessionKey: "discord:ch1", label: "Run" });
    const select = registry.registerSelect({
      sessionKey: "discord:ch1",
      label: "Mode",
      options: [{ label: "Fast", value: "fast" }],
    });
    const modal = registry.registerModal({
      sessionKey: "discord:ch1",
      label: "Feedback",
      modalTitle: "Feedback",
      fields: [{ id: "notes", label: "Notes" }],
    });

    registry.attachMessage([button.customId, select.customId, modal.trigger.customId], "m123");

    expect(registry.resolve(button.customId)?.kind).toBe("button");
    expect(registry.resolve(select.customId)?.kind).toBe("select");
    expect(registry.resolve(modal.trigger.customId)?.kind).toBe("modal_trigger");
    expect(registry.resolve(modal.submit.customId)?.kind).toBe("modal_submit");
    expect(registry.resolve(button.customId)?.messageId).toBe("m123");
  });

  it("expires entries by TTL", () => {
    let now = 1000;
    const registry = new DiscordComponentsRegistry({ ttlMs: 10, now: () => now });
    const button = registry.registerButton({ sessionKey: "discord:ch1", label: "Run" });
    expect(registry.resolve(button.customId)).toBeDefined();

    now += 20;
    expect(registry.resolve(button.customId)).toBeUndefined();
    expect(registry.size()).toBe(0);
  });
});
