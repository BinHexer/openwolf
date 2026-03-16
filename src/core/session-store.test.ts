import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadSessionStore, saveSessionStore } from "./session-store.js";

async function tmpDir(prefix: string): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe("session store", () => {
  it("roundtrips sessions.json", async () => {
    const root = await tmpDir("openwolf-sessions-");
    const data = {
      "cli:default": { sessionId: "s1", profile: "coder", updatedAt: 123, summary: "hi" },
    };
    await saveSessionStore(root, data);
    const loaded = await loadSessionStore(root);
    expect(loaded).toEqual(data);
  });
});

