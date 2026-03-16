import fs from "node:fs/promises";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import { resolvePathInsideRoot } from "./path-sandbox.js";

const EditFileParamsSchema = Type.Object({
  path: Type.String({ description: "File path (relative to workspaceRoot)" }),
  oldText: Type.String({ description: "Exact text to replace" }),
  newText: Type.String({ description: "Replacement text" }),
});
type EditFileParams = Static<typeof EditFileParamsSchema>;

export function createEditFileTool(params: { workspaceRoot: string; maxBytes: number }): AgentTool {
  return {
    name: "edit_file",
    label: "Edit File",
    description: "Replace exactly one occurrence of oldText with newText in a workspace file.",
    parameters: EditFileParamsSchema,
    execute: async (_toolCallId, input, _signal) => {
      const parsed = input as EditFileParams;
      if (!parsed.oldText) {
        throw new Error("edit_file oldText must be non-empty");
      }

      const resolved = await resolvePathInsideRoot({
        workspaceRoot: params.workspaceRoot,
        inputPath: parsed.path,
        forWrite: false,
      });

      const current = await fs.readFile(resolved.absPath, "utf8");
      const first = current.indexOf(parsed.oldText);
      if (first === -1) {
        throw new Error("edit_file oldText not found");
      }
      const second = current.indexOf(parsed.oldText, first + parsed.oldText.length);
      if (second !== -1) {
        throw new Error("edit_file oldText matches multiple times; make it unique");
      }

      const updated = current.slice(0, first) + parsed.newText + current.slice(first + parsed.oldText.length);
      const bytes = Buffer.byteLength(updated, "utf8");
      if (bytes > params.maxBytes) {
        throw new Error(`edit_file result too large (${bytes} bytes > ${params.maxBytes} bytes)`);
      }

      const tmp = `${resolved.absPath}.tmp-${process.pid}-${Date.now()}`;
      await fs.writeFile(tmp, updated, "utf8");
      await fs.rename(tmp, resolved.absPath);

      return {
        content: [{ type: "text", text: `Edited ${parsed.path}` }],
        details: { path: parsed.path, replaced: true, bytes },
      };
    },
  };
}
