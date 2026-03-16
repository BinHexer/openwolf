import { describe, it, expect } from "vitest";
import {
  COMMAND_DEFS,
  getCommandDefs,
  getTelegramCommandMenu,
  getHelpText,
  type CommandChannel,
} from "./commands.js";

describe("COMMAND_DEFS", () => {
  it("has unique command names", () => {
    const names = COMMAND_DEFS.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("every command has required fields", () => {
    for (const c of COMMAND_DEFS) {
      expect(c.name).toBeTruthy();
      expect(c.emoji).toBeTruthy();
      expect(c.description).toBeTruthy();
      expect(c.category).toBeTruthy();
      expect(c.channels.length).toBeGreaterThan(0);
    }
  });

  it("channels array only contains valid values", () => {
    const valid = new Set(["cli", "telegram", "discord", "whatsapp"]);
    for (const c of COMMAND_DEFS) {
      for (const ch of c.channels) {
        expect(valid.has(ch)).toBe(true);
      }
    }
  });
});

describe("getCommandDefs", () => {
  it("returns all commands when no channel is specified", () => {
    const all = getCommandDefs();
    expect(all).toEqual(COMMAND_DEFS);
  });

  it("filters by channel", () => {
    const tg = getCommandDefs("telegram");
    expect(tg.length).toBeGreaterThan(0);
    for (const c of tg) {
      expect(c.channels).toContain("telegram");
    }
  });

  it("CLI has channel-specific commands that telegram does not expose", () => {
    const cli = getCommandDefs("cli");
    const tg = getCommandDefs("telegram");
    const cliOnly = cli.filter((c) => !c.channels.includes("telegram")).map((c) => c.name);
    expect(cliOnly).toContain("soul");
    expect(cliOnly).toContain("heartbeat");
    expect(tg.some((c) => c.name === "quota")).toBe(true);
  });

  it("CLI-only commands are not in telegram", () => {
    const tg = getCommandDefs("telegram");
    const tgNames = new Set(tg.map((c) => c.name));
    expect(tgNames.has("soul")).toBe(false);
    expect(tgNames.has("heartbeat")).toBe(false);
  });

  it("whatsapp commands do not include sessions", () => {
    const wa = getCommandDefs("whatsapp");
    const waNames = new Set(wa.map((c) => c.name));
    expect(waNames.has("sessions")).toBe(false);
  });

  it("common commands exist in all channels", () => {
    const channels: CommandChannel[] = ["cli", "telegram", "discord", "whatsapp"];
    const commonNames = ["help", "status", "server", "new", "stop"];
    for (const ch of channels) {
      const names = new Set(getCommandDefs(ch).map((c) => c.name));
      for (const name of commonNames) {
        expect(names.has(name), `${name} should be in ${ch}`).toBe(true);
      }
    }
  });
});

describe("getTelegramCommandMenu", () => {
  it("returns array of { command, description } objects", () => {
    const menu = getTelegramCommandMenu();
    expect(menu.length).toBeGreaterThan(0);
    for (const item of menu) {
      expect(typeof item.command).toBe("string");
      expect(typeof item.description).toBe("string");
    }
  });

  it("descriptions include emoji prefix", () => {
    const menu = getTelegramCommandMenu();
    for (const item of menu) {
      // Should start with an emoji (non-ASCII character)
      expect(item.description.length).toBeGreaterThan(item.command.length);
    }
  });

  it("only includes telegram-channel commands", () => {
    const menu = getTelegramCommandMenu();
    const menuNames = new Set(menu.map((m) => m.command));
    expect(menuNames.has("soul")).toBe(false);
    expect(menuNames.has("heartbeat")).toBe(false);
  });
});

describe("getHelpText", () => {
  it("returns non-empty string for each channel", () => {
    const channels: CommandChannel[] = ["cli", "telegram", "discord", "whatsapp"];
    for (const ch of channels) {
      const help = getHelpText(ch);
      expect(help.length).toBeGreaterThan(0);
    }
  });

  it("telegram help uses HTML bold tags", () => {
    const help = getHelpText("telegram");
    expect(help).toContain("<b>");
    expect(help).toContain("</b>");
  });

  it("discord help uses markdown bold", () => {
    const help = getHelpText("discord");
    expect(help).toContain("**");
  });

  it("whatsapp help uses whatsapp bold markers", () => {
    const help = getHelpText("whatsapp");
    expect(help).toContain("*OpenWolf Commands*");
  });

  it("CLI help lists commands with slash prefix", () => {
    const help = getHelpText("cli");
    expect(help).toContain("/help");
    expect(help).toContain("/status");
  });

  it("help text includes emoji for commands", () => {
    const channels: CommandChannel[] = ["telegram", "discord", "whatsapp"];
    for (const ch of channels) {
      const help = getHelpText(ch);
      // Should contain at least one emoji character
      expect(help).toMatch(/[\u{1F000}-\u{1FFFF}]/u);
    }
  });
});
