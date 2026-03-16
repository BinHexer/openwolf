import { describe, it, expect } from "vitest";
import { RoutingResolver, createRoutingResolver } from "./routing.js";
import type { OpenWolfConfig } from "./config.js";

describe("RoutingResolver", () => {
  const projects = {
    research: {
      name: "Research Project",
      agents: ["researcher", "writer"],
      defaultAgent: "researcher",
      channels: [
        { channel: "discord", channelId: "chan123" },
        { channel: "telegram", channelId: "456", agentId: "writer" },
      ],
    },
    support: {
      name: "Support Project",
      agents: ["helper"],
      defaultAgent: "helper",
      channels: [
        { channel: "whatsapp", channelId: "*" },
      ],
    },
  };

  it("resolves exact channel+channelId match", () => {
    const resolver = new RoutingResolver(projects);
    const result = resolver.resolve("discord", "chan123");
    expect(result).toEqual({ projectId: "research", agentId: "researcher" });
  });

  it("uses channel-specific agentId override", () => {
    const resolver = new RoutingResolver(projects);
    const result = resolver.resolve("telegram", "456");
    expect(result).toEqual({ projectId: "research", agentId: "writer" });
  });

  it("matches wildcard channelId", () => {
    const resolver = new RoutingResolver(projects);
    const result = resolver.resolve("whatsapp", "any-phone-number");
    expect(result).toEqual({ projectId: "support", agentId: "helper" });
  });

  it("returns undefined for unmatched channel", () => {
    const resolver = new RoutingResolver(projects);
    const result = resolver.resolve("email", "alice@example.com");
    expect(result).toBeUndefined();
  });

  it("returns undefined for unmatched channelId", () => {
    const resolver = new RoutingResolver(projects);
    const result = resolver.resolve("discord", "unknown-channel");
    expect(result).toBeUndefined();
  });

  it("falls back to default project", () => {
    const resolver = new RoutingResolver(projects, "support");
    const result = resolver.resolve("email", "alice@example.com");
    expect(result).toEqual({ projectId: "support", agentId: "helper" });
  });

  it("listProjects returns unique project IDs", () => {
    const resolver = new RoutingResolver(projects);
    const list = resolver.listProjects();
    expect(list).toHaveLength(2);
    expect(list.map((p) => p.id).sort()).toEqual(["research", "support"]);
  });
});

describe("createRoutingResolver", () => {
  it("returns undefined when no projects configured", () => {
    const cfg = { projects: {} } as unknown as OpenWolfConfig;
    expect(createRoutingResolver(cfg)).toBeUndefined();
  });

  it("returns undefined when projects field is missing", () => {
    const cfg = {} as unknown as OpenWolfConfig;
    expect(createRoutingResolver(cfg)).toBeUndefined();
  });

  it("creates resolver from config projects", () => {
    const cfg = {
      projects: {
        demo: {
          name: "Demo",
          agents: ["bot"],
          defaultAgent: "bot",
          channels: [{ channel: "discord", channelId: "abc" }],
        },
      },
    } as unknown as OpenWolfConfig;
    const resolver = createRoutingResolver(cfg);
    expect(resolver).toBeDefined();
    expect(resolver!.resolve("discord", "abc")).toEqual({ projectId: "demo", agentId: "bot" });
  });
});
