import fs from "node:fs/promises";
import path from "node:path";
import type { Skill } from "../../core/skills.js";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import { CronRunner, parseCronExpression, type CronSchedule } from "../../core/cron.js";

const ScheduleCreateParams = Type.Object({
  expression: Type.String({ description: "5-field cron expression (minute hour dom month dow)" }),
  agentId: Type.String({ description: "Agent ID to trigger" }),
  prompt: Type.String({ description: "Prompt to send to the agent on trigger" }),
});
type ScheduleCreateParams = Static<typeof ScheduleCreateParams>;

const ScheduleListParams = Type.Object({});

const ScheduleDeleteParams = Type.Object({
  id: Type.String({ description: "Schedule ID to delete" }),
});
type ScheduleDeleteParams = Static<typeof ScheduleDeleteParams>;

async function loadSchedules(filePath: string): Promise<CronSchedule[]> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CronSchedule[]) : [];
  } catch {
    return [];
  }
}

async function saveSchedules(filePath: string, schedules: CronSchedule[]): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmp = filePath + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(schedules, null, 2), "utf8");
  await fs.rename(tmp, filePath);
}

export function createCronSkill(params: {
  schedulesPath: string;
  onTrigger: (schedule: CronSchedule) => Promise<void>;
}): Skill {
  let runner: CronRunner | null = null;
  const schedulesPath = params.schedulesPath;

  const tools: AgentTool[] = [
    {
      name: "schedule_create",
      label: "Create Schedule",
      description: "Create a new cron schedule that triggers an agent at specified times.",
      parameters: ScheduleCreateParams,
      execute: async (_toolCallId, input, _signal) => {
        const parsed = input as ScheduleCreateParams;

        // Validate expression
        parseCronExpression(parsed.expression);

        const schedule: CronSchedule = {
          id: `sched-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          expression: parsed.expression,
          agentId: parsed.agentId,
          prompt: parsed.prompt,
          enabled: true,
        };

        if (runner) {
          runner.addSchedule(schedule);
        }

        // Persist
        const all = runner ? runner.listSchedules() : [schedule];
        await saveSchedules(schedulesPath, all);

        return {
          content: [{ type: "text", text: `Created schedule ${schedule.id}: "${parsed.expression}" for agent ${parsed.agentId}` }],
          details: schedule,
        };
      },
    },
    {
      name: "schedule_list",
      label: "List Schedules",
      description: "List all cron schedules.",
      parameters: ScheduleListParams,
      execute: async (_toolCallId, _input, _signal) => {
        const schedules = runner ? runner.listSchedules() : await loadSchedules(schedulesPath);
        const text = schedules.length === 0
          ? "No schedules configured."
          : schedules
              .map((s) => `${s.id}: ${s.expression} → ${s.agentId} (${s.enabled ? "enabled" : "disabled"})`)
              .join("\n");

        return {
          content: [{ type: "text", text }],
          details: { count: schedules.length, schedules },
        };
      },
    },
    {
      name: "schedule_delete",
      label: "Delete Schedule",
      description: "Delete a cron schedule by ID.",
      parameters: ScheduleDeleteParams,
      execute: async (_toolCallId, input, _signal) => {
        const { id } = input as ScheduleDeleteParams;

        const removed = runner ? runner.removeSchedule(id) : false;
        if (!removed) {
          // Try removing from file if runner isn't active
          const schedules = await loadSchedules(schedulesPath);
          const idx = schedules.findIndex((s) => s.id === id);
          if (idx === -1) {
            throw new Error(`Schedule not found: ${id}`);
          }
          schedules.splice(idx, 1);
          await saveSchedules(schedulesPath, schedules);
          return {
            content: [{ type: "text", text: `Deleted schedule ${id}` }],
            details: { id, removed: true },
          };
        }

        // Persist updated list (runner is guaranteed non-null here since removed was truthy)
        const all = runner!.listSchedules();
        await saveSchedules(schedulesPath, all);

        return {
          content: [{ type: "text", text: `Deleted schedule ${id}` }],
          details: { id, removed: true },
        };
      },
    },
  ];

  return {
    id: "cron",
    name: "Cron Scheduler",
    description: "Schedule and manage cron jobs for agents",
    tools,
    async init() {
      const schedules = await loadSchedules(schedulesPath);
      runner = new CronRunner({
        schedules,
        onTrigger: params.onTrigger,
      });
      runner.start();
    },
    async cleanup() {
      if (runner) {
        runner.stop();
        runner = null;
      }
    },
  };
}
