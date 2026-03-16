import type { OpenWolfConfig } from "./config.js";

export type ProjectChannelTarget = {
  channel: string;
  channelId: string;
  agentId?: string;
};

export type ProjectDefinition = {
  name: string;
  agents: string[];
  defaultAgent: string;
  channels: ProjectChannelTarget[];
};

export type RoutingResult = {
  projectId: string;
  agentId: string;
};

export class RoutingResolver {
  private lookup = new Map<string, { projectId: string; agentId: string }>();

  constructor(projects: Record<string, ProjectDefinition>, private defaultProject?: string) {
    for (const [projectId, project] of Object.entries(projects)) {
      for (const ch of project.channels) {
        const key = `${ch.channel}:${ch.channelId}`;
        this.lookup.set(key, {
          projectId,
          agentId: ch.agentId ?? project.defaultAgent,
        });
      }
    }
  }

  resolve(channel: string, channelId: string): RoutingResult | undefined {
    const key = `${channel}:${channelId}`;
    const direct = this.lookup.get(key);
    if (direct) return direct;

    // Try wildcard channelId match (channel:*)
    const wildcard = this.lookup.get(`${channel}:*`);
    if (wildcard) return wildcard;

    // Fall back to default project if configured
    if (this.defaultProject) {
      const defaultEntry = [...this.lookup.values()].find(
        (v) => v.projectId === this.defaultProject,
      );
      if (defaultEntry) return defaultEntry;
    }

    return undefined;
  }

  listProjects(): Array<{ id: string; agentId: string }> {
    const seen = new Map<string, string>();
    for (const entry of this.lookup.values()) {
      if (!seen.has(entry.projectId)) {
        seen.set(entry.projectId, entry.agentId);
      }
    }
    return [...seen.entries()].map(([id, agentId]) => ({ id, agentId }));
  }
}

export function createRoutingResolver(cfg: OpenWolfConfig): RoutingResolver | undefined {
  if (!cfg.projects || Object.keys(cfg.projects).length === 0) return undefined;

  const projects: Record<string, ProjectDefinition> = {};
  for (const [id, p] of Object.entries(cfg.projects)) {
    projects[id] = {
      name: p.name,
      agents: p.agents,
      defaultAgent: p.defaultAgent,
      channels: p.channels,
    };
  }

  return new RoutingResolver(projects);
}
