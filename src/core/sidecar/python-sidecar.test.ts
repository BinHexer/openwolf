import { describe, it, expect } from "vitest";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { runPythonSidecar, PythonSidecarInvocationError } from "./python-sidecar.js";

function hasPython(): boolean {
  const result = spawnSync("python3", ["--version"], { stdio: "ignore" });
  return result.status === 0;
}

async function writeScript(tmpDir: string, name: string, source: string): Promise<string> {
  const file = path.join(tmpDir, name);
  await fs.writeFile(file, source, "utf8");
  return file;
}

describe("runPythonSidecar", () => {
  it.skipIf(!hasPython())("handles normal JSON envelope", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-sidecar-"));
    const script = await writeScript(
      tmpDir,
      "ok.py",
      [
        "import json, sys",
        "payload = json.loads(sys.stdin.read() or '{}')",
        "print(json.dumps({'ok': True, 'data': {'echo': payload.get('value')}}))",
      ].join("\n"),
    );

    const result = await runPythonSidecar<{ value: string }, { echo: string }>({
      scriptPath: script,
      input: { value: "hello" },
      timeoutMs: 5_000,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toEqual({ echo: "hello" });
    }
  });

  it.skipIf(!hasPython())("throws on timeout", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-sidecar-"));
    const script = await writeScript(
      tmpDir,
      "timeout.py",
      ["import time", "time.sleep(10)", "print('{\"ok\": true}')"].join("\n"),
    );

    await expect(
      runPythonSidecar({ scriptPath: script, input: {}, timeoutMs: 100 }),
    ).rejects.toMatchObject({ code: "TIMEOUT" } satisfies Partial<PythonSidecarInvocationError>);
  });

  it.skipIf(!hasPython())("throws on invalid JSON output", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-sidecar-"));
    const script = await writeScript(tmpDir, "invalid.py", "print('not-json')\n");

    await expect(
      runPythonSidecar({ scriptPath: script, input: {}, timeoutMs: 3_000 }),
    ).rejects.toMatchObject({ code: "INVALID_JSON" } satisfies Partial<PythonSidecarInvocationError>);
  });

  it.skipIf(!hasPython())("throws on process crash", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-sidecar-"));
    const script = await writeScript(
      tmpDir,
      "crash.py",
      ["import sys", "sys.stderr.write('boom')", "sys.exit(2)"].join("\n"),
    );

    await expect(
      runPythonSidecar({ scriptPath: script, input: {}, timeoutMs: 3_000 }),
    ).rejects.toMatchObject({ code: "PROCESS_EXIT" } satisfies Partial<PythonSidecarInvocationError>);
  });

  it.skipIf(!hasPython())("retries and succeeds on a later attempt", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-sidecar-"));
    const counter = path.join(tmpDir, "counter.txt");
    const script = await writeScript(
      tmpDir,
      "retry.py",
      [
        "import json, os, pathlib",
        "counter_path = pathlib.Path(os.environ['COUNT_FILE'])",
        "count = int(counter_path.read_text()) if counter_path.exists() else 0",
        "count += 1",
        "counter_path.write_text(str(count))",
        "if count < 2:",
        "    print('bad-json')",
        "else:",
        "    print(json.dumps({'ok': True, 'data': {'attempt': count}}))",
      ].join("\n"),
    );

    const result = await runPythonSidecar<{}, { attempt: number }>({
      scriptPath: script,
      input: {},
      timeoutMs: 3_000,
      retries: 1,
      env: { ...process.env, COUNT_FILE: counter },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data?.attempt).toBe(2);
    }
  });
});
