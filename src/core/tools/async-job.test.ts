import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computePollDelayMs,
  extractJobId,
  extractJobIdFromText,
  pollJobUntilTerminal,
} from "./async-job.js";

describe("async-job helpers", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("computes poll delay windows correctly", () => {
    expect(computePollDelayMs(0)).toBe(1000);
    expect(computePollDelayMs(9_999)).toBe(1000);
    expect(computePollDelayMs(10_000)).toBe(2000);
    expect(computePollDelayMs(59_999)).toBe(2000);
    expect(computePollDelayMs(60_000, () => 0)).toBe(4000);
    expect(computePollDelayMs(60_000, () => 1)).toBe(6000);
  });

  it("extracts job_id from nested payloads and text", () => {
    expect(extractJobId({ job_id: "abc-1" })).toBe("abc-1");
    expect(extractJobId({ detail: { jobId: "abc-2" } })).toBe("abc-2");
    expect(extractJobIdFromText('{"detail":{"job_id":"abc-3"}}')).toBe("abc-3");
    expect(extractJobIdFromText("failed: job_id=abc-4")).toBe("abc-4");
  });

  it("polls until completed", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const promise = pollJobUntilTerminal({
      jobId: "job-1",
      label: "Demo",
      completedStatuses: ["completed"],
      failedStatuses: ["failed"],
      getStatus: async () => {
        calls += 1;
        if (calls === 1) return { status: "pending" };
        return { status: "completed" };
      },
    });

    await Promise.resolve();
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(promise).resolves.toMatchObject({ status: "completed" });
    expect(calls).toBe(2);
  });

  it("throws with job_id context on failed status", async () => {
    await expect(
      pollJobUntilTerminal({
        jobId: "job-fail",
        label: "Demo",
        completedStatuses: ["completed"],
        failedStatuses: ["failed"],
        getStatus: async () => ({ status: "failed", error: "boom" }),
      }),
    ).rejects.toThrow(/job-fail/);
  });
});
