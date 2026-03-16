import { describe, it, expect, vi, beforeEach } from "vitest";
import { getDaemonStatus, startDaemon, stopDaemon } from "./daemon.js";

vi.mock("node:child_process", () => ({
  execSync: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({
  default: {
    mkdir: vi.fn(async () => undefined),
    writeFile: vi.fn(async () => undefined),
    readFile: vi.fn(async () => "12345"),
    rm: vi.fn(async () => undefined),
  },
}));

import { execSync } from "node:child_process";
import fs from "node:fs/promises";

const mockedExecSync = vi.mocked(execSync);
const mockedFs = vi.mocked(fs);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getDaemonStatus", () => {
  it("returns running: true when tmux session exists", async () => {
    mockedExecSync.mockReturnValueOnce(Buffer.from("")); // has-session succeeds
    mockedFs.readFile.mockResolvedValueOnce("12345");

    const status = await getDaemonStatus({ pidFile: "/tmp/test.pid" });
    expect(status.running).toBe(true);
    expect(status.pid).toBe(12345);
  });

  it("returns running: false when tmux session does not exist", async () => {
    mockedExecSync.mockImplementationOnce(() => {
      throw new Error("no session");
    });

    const status = await getDaemonStatus({ pidFile: "/tmp/test.pid" });
    expect(status.running).toBe(false);
    expect(status.pid).toBeUndefined();
  });

  it("returns running: true with undefined pid when pid file is missing", async () => {
    mockedExecSync.mockReturnValueOnce(Buffer.from("")); // has-session succeeds
    mockedFs.readFile.mockRejectedValueOnce(new Error("ENOENT"));

    const status = await getDaemonStatus({ pidFile: "/tmp/missing.pid" });
    expect(status.running).toBe(true);
    expect(status.pid).toBeUndefined();
  });
});

describe("startDaemon", () => {
  it("throws if daemon is already running", async () => {
    // getDaemonStatus will check tmux has-session -> success
    mockedExecSync.mockReturnValueOnce(Buffer.from("")); // has-session succeeds
    mockedFs.readFile.mockResolvedValueOnce("999");

    await expect(
      startDaemon({ pidFile: "/tmp/test.pid", logDir: "/tmp/logs" }),
    ).rejects.toThrow("OpenWolf daemon is already running");
  });

  it("throws if tmux is not installed", async () => {
    // getDaemonStatus: has-session fails (not running)
    mockedExecSync.mockImplementationOnce(() => {
      throw new Error("no session");
    });
    // which tmux fails
    mockedExecSync.mockImplementationOnce(() => {
      throw new Error("not found");
    });

    await expect(
      startDaemon({ pidFile: "/tmp/test.pid", logDir: "/tmp/logs" }),
    ).rejects.toThrow("tmux is not installed");
  });
});

describe("stopDaemon", () => {
  it("removes pid file", async () => {
    mockedExecSync.mockReturnValueOnce(Buffer.from("")); // kill-session
    await stopDaemon({ pidFile: "/tmp/test.pid" });
    expect(mockedFs.rm).toHaveBeenCalledWith("/tmp/test.pid", { force: true });
  });

  it("handles already stopped daemon gracefully", async () => {
    mockedExecSync.mockImplementationOnce(() => {
      throw new Error("no session");
    });
    await stopDaemon({ pidFile: "/tmp/test.pid" });
    expect(mockedFs.rm).toHaveBeenCalledWith("/tmp/test.pid", { force: true });
  });
});
