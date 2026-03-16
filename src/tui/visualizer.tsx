import React, { useState, useEffect } from "react";
import { render, Box, Text } from "ink";
import { TeamActivityEventReader } from "../core/team-events.js";
import type { TeamActivityEvent } from "../core/team-events.js";

function AgentStatus({ events }: { events: TeamActivityEvent[] }) {
  // Show agents and their current status based on events
  const agents = new Map<string, string>();
  for (const e of events) {
    if (e.agentId) {
      if (e.type === "agent_start") agents.set(e.agentId, "running");
      else if (e.type === "agent_done") agents.set(e.agentId, "idle");
      else if (e.type === "error") agents.set(e.agentId, "error");
    }
  }

  return (
    <Box flexDirection="column" borderStyle="single" borderColor="blue" paddingX={1}>
      <Text bold color="blue">Agents</Text>
      {[...agents.entries()].map(([id, status]) => (
        <Text key={id}>
          {status === "running" ? "●" : status === "error" ? "✗" : "○"} {id}: {status}
        </Text>
      ))}
      {agents.size === 0 && <Text dimColor>No agent activity yet</Text>}
    </Box>
  );
}

function MessageLog({ events }: { events: TeamActivityEvent[] }) {
  // Show recent messages
  const messages = events.filter(e => e.type === "message_sent" || e.type === "agent_done").slice(-20);

  return (
    <Box flexDirection="column" borderStyle="single" borderColor="green" paddingX={1} minHeight={10}>
      <Text bold color="green">Messages</Text>
      {messages.map((m, i) => (
        <Text key={i} wrap="truncate">
          <Text dimColor>[{new Date(m.timestamp).toLocaleTimeString()}]</Text>
          {" "}
          <Text color="yellow">{m.fromAgent ?? m.agentId ?? "?"}</Text>
          {m.toAgent ? <Text> → {m.toAgent}</Text> : null}
          {": "}
          <Text>{(m.message ?? m.response ?? "").slice(0, 100)}</Text>
        </Text>
      ))}
      {messages.length === 0 && <Text dimColor>No messages yet</Text>}
    </Box>
  );
}

function StatusBar({ teamId, events }: { teamId: string; events: TeamActivityEvent[] }) {
  const steps = events.filter(e => e.type === "agent_done").length;
  const errors = events.filter(e => e.type === "error").length;
  const startTime = events.length > 0 ? events[0].timestamp : Date.now();
  const elapsed = Math.round((Date.now() - startTime) / 1000);

  return (
    <Box borderStyle="single" borderColor="gray" paddingX={1} justifyContent="space-between">
      <Text bold>Team: {teamId}</Text>
      <Text>Steps: {steps}</Text>
      <Text>Errors: {errors}</Text>
      <Text>Elapsed: {elapsed}s</Text>
    </Box>
  );
}

function Visualizer({ teamId, eventsDir }: { teamId: string; eventsDir?: string }) {
  const [events, setEvents] = useState<TeamActivityEvent[]>([]);

  useEffect(() => {
    const reader = new TeamActivityEventReader(eventsDir);

    // Initial load
    reader.readAll().then(setEvents);

    // Poll for new events
    const timer = setInterval(async () => {
      const newEvents = await reader.readNew();
      if (newEvents.length > 0) {
        setEvents(prev => [...prev, ...newEvents]);
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [eventsDir]);

  return (
    <Box flexDirection="column">
      <Box>
        <Text bold inverse> OpenWolf Team Visualizer </Text>
      </Box>
      <StatusBar teamId={teamId} events={events} />
      <Box>
        <Box width="30%">
          <AgentStatus events={events} />
        </Box>
        <Box flexGrow={1}>
          <MessageLog events={events} />
        </Box>
      </Box>
      <Text dimColor>Press Ctrl+C to exit</Text>
    </Box>
  );
}

export function startVisualizer(params: { teamId: string; eventsDir?: string }): void {
  render(<Visualizer teamId={params.teamId} eventsDir={params.eventsDir} />);
}
