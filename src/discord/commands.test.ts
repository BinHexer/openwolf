import { describe, it, expect } from "vitest";
import {
  buildAskCommand,
  buildAgentCommand,
  buildTeamCommand,
  buildModelCommand,
  buildThinkCommand,
  buildProfileCommand,
  buildUseCommand,
  buildLanguageCommand,
  buildSlashCommands,
} from "./commands.js";

describe("slash commands", () => {
  it("buildAskCommand has optional prompt option", () => {
    const json = buildAskCommand().toJSON();
    expect(json.name).toBe("ask");
    expect(json.options).toHaveLength(1);
    expect(json.options![0].name).toBe("prompt");
    expect(json.options![0].required).toBe(false);
  });

  it("buildAgentCommand has list and use subcommands", () => {
    const json = buildAgentCommand().toJSON();
    expect(json.name).toBe("agent");
    expect(json.options).toHaveLength(2);
    const names = json.options!.map((o: any) => o.name);
    expect(names).toContain("list");
    expect(names).toContain("use");
  });

  it("buildTeamCommand has list and run subcommands", () => {
    const json = buildTeamCommand().toJSON();
    expect(json.name).toBe("team");
    expect(json.options).toHaveLength(2);
    const names = json.options!.map((o: any) => o.name);
    expect(names).toContain("list");
    expect(names).toContain("run");
  });

  it("buildModelCommand has optional ref option", () => {
    const json = buildModelCommand().toJSON();
    expect(json.name).toBe("model");
    expect(json.options).toHaveLength(1);
    expect(json.options![0].name).toBe("ref");
  });

  it("buildThinkCommand has level option with choices", () => {
    const json = buildThinkCommand().toJSON();
    expect(json.name).toBe("think");
    expect(json.options).toHaveLength(1);
    const opt = json.options![0] as any;
    expect(opt.name).toBe("level");
    expect(opt.choices).toHaveLength(6);
  });

  it("buildProfileCommand has optional name option", () => {
    const json = buildProfileCommand().toJSON();
    expect(json.name).toBe("profile");
    expect(json.options).toHaveLength(1);
    expect(json.options![0].name).toBe("name");
  });

  it("buildUseCommand has optional id option", () => {
    const json = buildUseCommand().toJSON();
    expect(json.name).toBe("use");
    expect(json.options).toHaveLength(1);
    expect(json.options![0].name).toBe("id");
  });

  it("buildLanguageCommand has optional value option", () => {
    const json = buildLanguageCommand().toJSON();
    expect(json.name).toBe("language");
    expect(json.options).toHaveLength(1);
    expect(json.options![0].name).toBe("value");
  });

  it("buildSlashCommands returns custom + registry commands", () => {
    const commands = buildSlashCommands();
    // 8 custom + auto-generated from registry (discord channel commands minus custom ones)
    expect(commands.length).toBeGreaterThan(8);
    const names = commands.map((c) => c.toJSON().name);
    // Custom commands are first
    expect(names).toContain("ask");
    expect(names).toContain("agent");
    expect(names).toContain("team");
    expect(names).toContain("model");
    expect(names).toContain("think");
    expect(names).toContain("profile");
    expect(names).toContain("use");
    expect(names).toContain("language");
    // Auto-generated from registry
    expect(names).toContain("status");
    expect(names).toContain("help");
    expect(names).toContain("health");
  });
});
