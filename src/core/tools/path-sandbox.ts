import fs from "node:fs/promises";
import path from "node:path";

function isPathInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function normalizeInputPath(inputPath: string): string {
  if (inputPath === "@") return ".";
  if (inputPath.startsWith("@/") || inputPath.startsWith("@\\")) {
    return inputPath.slice(2);
  }
  return inputPath;
}

async function resolveNearestExistingRealPath(targetPath: string): Promise<string> {
  let cursor = targetPath;
  while (true) {
    try {
      return await fs.realpath(cursor);
    } catch (err) {
      if (
        err
        && typeof err === "object"
        && "code" in err
        && (err as { code?: string }).code === "ENOENT"
      ) {
        const parent = path.dirname(cursor);
        if (parent === cursor) {
          throw err;
        }
        cursor = parent;
        continue;
      }
      throw err;
    }
  }
}

export type ResolvedPath = {
  rootReal: string;
  absPath: string;
  parentReal: string;
};

export async function resolvePathInsideRoot(params: {
  workspaceRoot: string;
  inputPath: string;
  forWrite: boolean;
}): Promise<ResolvedPath> {
  const trimmed = params.inputPath.trim();
  if (!trimmed) {
    throw new Error("path is required");
  }

  const normalizedInput = normalizeInputPath(trimmed);
  const rootAbs = path.resolve(params.workspaceRoot);
  const rootReal = await fs.realpath(rootAbs);

  const absPath = path.isAbsolute(normalizedInput) ? path.resolve(normalizedInput) : path.resolve(rootAbs, normalizedInput);
  if (!isPathInside(rootAbs, absPath)) {
    throw new Error(`Path escapes workspaceRoot: ${params.inputPath}`);
  }

  const parent = path.dirname(absPath);
  const parentReal = params.forWrite
    ? await resolveNearestExistingRealPath(parent)
    : await fs.realpath(parent);
  if (!isPathInside(rootReal, parentReal)) {
    throw new Error(`Path resolves outside workspaceRoot via symlink: ${params.inputPath}`);
  }

  if (!params.forWrite) {
    const real = await fs.realpath(absPath);
    if (!isPathInside(rootReal, real)) {
      throw new Error(`Path resolves outside workspaceRoot via symlink: ${params.inputPath}`);
    }
  }

  return { rootReal, absPath, parentReal };
}
