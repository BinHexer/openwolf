import fs from "node:fs/promises";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import { resolvePathInsideRoot } from "./path-sandbox.js";

const LsParamsSchema = Type.Object({
  path: Type.Optional(Type.String({ description: "Directory path (relative to workspaceRoot), default '.'" })),
});
type LsParams = Static<typeof LsParamsSchema>;

export function createLsTool(params: { workspaceRoot: string; maxEntries: number }): AgentTool {
  return {
    name: "ls",
    label: "List Dir",
    description: "List directory entries in the workspace.",
    parameters: LsParamsSchema,
    execute: async (_toolCallId, input, _signal) => {
      const parsed = input as LsParams;
      const inputPath = (parsed.path ?? ".").trim() || ".";
      const resolved = await resolvePathInsideRoot({
        workspaceRoot: params.workspaceRoot,
        inputPath,
        forWrite: false,
      });
      const dirents = await fs.readdir(resolved.absPath, { withFileTypes: true });

      const items = dirents
        .map((d) => {
          const kind = d.isDirectory() ? "dir" : d.isFile() ? "file" : d.isSymbolicLink() ? "symlink" : "other";
          return `${kind}\t${d.name}`;
        })
        .sort((a, b) => a.localeCompare(b));

      const truncated = items.length > params.maxEntries;
      const slice = truncated ? items.slice(0, params.maxEntries) : items;

      return {
        content: [{ type: "text", text: slice.join("\n") || "(empty)" }],
        details: { path: inputPath, entries: slice.length, truncated },
      };
    },
  };
}
