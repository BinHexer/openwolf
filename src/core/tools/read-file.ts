import fs from "node:fs/promises";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import { resolvePathInsideRoot } from "./path-sandbox.js";

const ReadFileParamsSchema = Type.Object({
  path: Type.String({ description: "File path (relative to workspaceRoot)" }),
});
type ReadFileParams = Static<typeof ReadFileParamsSchema>;

export function createReadFileTool(params: { workspaceRoot: string; maxBytes: number }): AgentTool {
  return {
    name: "read_file",
    label: "Read File",
    description: "Read a file's contents (UTF-8) from the workspace.",
    parameters: ReadFileParamsSchema,
    execute: async (_toolCallId, input, _signal) => {
      const parsed = input as ReadFileParams;
      const resolved = await resolvePathInsideRoot({
        workspaceRoot: params.workspaceRoot,
        inputPath: parsed.path,
        forWrite: false,
      });
      const buf = await fs.readFile(resolved.absPath);
      const truncated = buf.byteLength > params.maxBytes;
      const sliced = truncated ? buf.subarray(0, params.maxBytes) : buf;
      const text = sliced.toString("utf8");
      return {
        content: [{ type: "text", text }],
        details: {
          path: parsed.path,
          bytes: sliced.byteLength,
          truncated,
        },
      };
    },
  };
}
