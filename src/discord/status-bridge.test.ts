import { describe, it, expect, vi, beforeEach } from "vitest";
import { eventToEmbed, StatusBridge } from "./status-bridge.js";
import type { TeamActivityEvent } from "../core/team-events.js";
import { EMBED_COLORS } from "./types.js";

describe("eventToEmbed", () => {
  it("creates blue embed for agent_start", () => {
    const event: TeamActivityEvent = {
      type: "agent_start",
      teamId: "team1",
      agentId: "coder",
      step: 1,
      timestamp: Date.now(),
    };
    const embed = eventToEmbed(event);
    const json = embed.toJSON();
    expect(json.color).toBe(EMBED_COLORS.agent_start);
    expect(json.title).toBe("Agent Started");
    expect(json.fields).toHaveLength(3);
    expect(json.fields![0].value).toBe("coder");
  });

  it("creates green embed for agent_done with truncated response", () => {
    const event: TeamActivityEvent = {
      type: "agent_done",
      teamId: "team1",
      agentId: "coder",
      response: "x".repeat(2000),
      step: 2,
      timestamp: Date.now(),
    };
    const embed = eventToEmbed(event);
    const json = embed.toJSON();
    expect(json.color).toBe(EMBED_COLORS.agent_done);
    expect(json.title).toBe("Agent Completed");
    // Response should be truncated to 1024 chars
    const responseField = json.fields!.find((f: any) => f.name === "Response");
    expect(responseField).toBeDefined();
    expect(responseField!.value.length).toBeLessThanOrEqual(1024);
  });

  it("creates orange embed for message_sent", () => {
    const event: TeamActivityEvent = {
      type: "message_sent",
      teamId: "team1",
      fromAgent: "coder",
      toAgent: "reviewer",
      message: "Please review this",
      timestamp: Date.now(),
    };
    const embed = eventToEmbed(event);
    const json = embed.toJSON();
    expect(json.color).toBe(EMBED_COLORS.message_sent);
    expect(json.title).toBe("Message Sent");
  });

  it("creates purple embed for message_received", () => {
    const event: TeamActivityEvent = {
      type: "message_received",
      teamId: "team1",
      fromAgent: "reviewer",
      toAgent: "coder",
      message: "Looks good",
      timestamp: Date.now(),
    };
    const embed = eventToEmbed(event);
    const json = embed.toJSON();
    expect(json.color).toBe(EMBED_COLORS.message_received);
  });

  it("creates teal embed for chain_complete", () => {
    const event: TeamActivityEvent = {
      type: "chain_complete",
      teamId: "team1",
      step: 5,
      timestamp: Date.now(),
    };
    const embed = eventToEmbed(event);
    const json = embed.toJSON();
    expect(json.color).toBe(EMBED_COLORS.chain_complete);
    expect(json.title).toBe("Chain Complete");
  });

  it("creates red embed for error", () => {
    const event: TeamActivityEvent = {
      type: "error",
      teamId: "team1",
      agentId: "coder",
      error: "Something failed",
      timestamp: Date.now(),
    };
    const embed = eventToEmbed(event);
    const json = embed.toJSON();
    expect(json.color).toBe(EMBED_COLORS.error);
    expect(json.title).toBe("Error");
    const errorField = json.fields!.find((f: any) => f.name === "Error");
    expect(errorField!.value).toBe("Something failed");
  });

  it("handles missing optional fields gracefully", () => {
    const event: TeamActivityEvent = {
      type: "agent_start",
      teamId: "team1",
      timestamp: Date.now(),
    };
    const embed = eventToEmbed(event);
    const json = embed.toJSON();
    expect(json.fields![0].value).toBe("unknown");
  });
});

describe("StatusBridge", () => {
  let mockClient: any;
  let mockChannel: any;

  beforeEach(() => {
    mockChannel = {
      isTextBased: () => true,
      send: vi.fn().mockResolvedValue(undefined),
      type: 2, // GuildVoice
      setName: vi.fn().mockResolvedValue(undefined),
    };
    mockClient = {
      channels: { fetch: vi.fn().mockResolvedValue(mockChannel) },
      user: { username: "OpenWolf" },
    };
  });

  it("can be constructed", () => {
    const bridge = new StatusBridge({
      client: mockClient,
      dashboardConfig: {
        guildId: "123",
        statusChannelId: "456",
      },
    });
    expect(bridge).toBeDefined();
  });

  it("stop clears intervals", () => {
    const bridge = new StatusBridge({
      client: mockClient,
      dashboardConfig: {
        guildId: "123",
      },
    });
    // Should not throw even if not started
    bridge.stop();
  });
});
