import fs from "node:fs/promises";
import path from "node:path";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import { resolvePathInsideRoot } from "./path-sandbox.js";

const WriteFileParamsSchema = Type.Object({
  path: Type.String({ description: "File path (relative to workspaceRoot)" }),
  content: Type.String({ description: "File contents (UTF-8)" }),
});
type WriteFileParams = Static<typeof WriteFileParamsSchema>;

export function createWriteFileTool(params: { workspaceRoot: string; maxBytes: number }): AgentTool {
  return {
    name: "write_file",
    label: "Write File",
    description: "Write a UTF-8 file in the workspace (atomic write).",
    parameters: WriteFileParamsSchema,
    execute: async (_toolCallId, input, _signal) => {
      const parsed = input as WriteFileParams;
      const resolved = await resolvePathInsideRoot({
        workspaceRoot: params.workspaceRoot,
        inputPath: parsed.path,
        forWrite: true,
      });

      const bytes = Buffer.byteLength(parsed.content, "utf8");
      if (bytes > params.maxBytes) {
        throw new Error(`write_file content too large (${bytes} bytes > ${params.maxBytes} bytes)`);
      }

      const dir = path.dirname(resolved.absPath);
      const existed = await fs
        .stat(dir)
        .then(() => true)
        .catch(() => false);
      await fs.mkdir(dir, { recursive: true });
      const createdDirs = !existed;

      const tmp = `${resolved.absPath}.tmp-${process.pid}-${Date.now()}`;
      await fs.writeFile(tmp, parsed.content, "utf8");
      await fs.rename(tmp, resolved.absPath);

      return {
        content: [{ type: "text", text: `Wrote ${parsed.path} (${bytes} bytes)` }],
        details: { path: parsed.path, bytes, createdDirs },
      };
    },
  };
}
