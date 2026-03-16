import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import {
  parseCronExpression,
  matchesCron,
  validateSchedule,
  CronRunner,
  deliverCronWebhook,
  type CronSchedule,
  type CronEvent,
} from "./cron.js";

describe("parseCronExpression", () => {
  it("parses wildcard (*)", () => {
    const parsed = parseCronExpression("* * * * *");
    expect(parsed.minute).toHaveLength(60); // 0-59
    expect(parsed.hour).toHaveLength(24); // 0-23
    expect(parsed.dom).toHaveLength(31); // 1-31
    expect(parsed.month).toHaveLength(12); // 1-12
    expect(parsed.dow).toHaveLength(7); // 0-6
    expect(parsed.minute[0]).toBe(0);
    expect(parsed.minute[59]).toBe(59);
  });

  it("parses specific number", () => {
    const parsed = parseCronExpression("5 14 1 6 3");
    expect(parsed.minute).toEqual([5]);
    expect(parsed.hour).toEqual([14]);
    expect(parsed.dom).toEqual([1]);
    expect(parsed.month).toEqual([6]);
    expect(parsed.dow).toEqual([3]);
  });

  it("parses comma-separated values (1,15,30)", () => {
    const parsed = parseCronExpression("1,15,30 * * * *");
    expect(parsed.minute).toEqual([1, 15, 30]);
  });

  it("parses range (1-5)", () => {
    const parsed = parseCronExpression("1-5 * * * *");
    expect(parsed.minute).toEqual([1, 2, 3, 4, 5]);
  });

  it("parses step (*/5)", () => {
    const parsed = parseCronExpression("*/5 * * * *");
    expect(parsed.minute).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
  });

  it("parses range with step (1-10/2)", () => {
    const parsed = parseCronExpression("1-10/2 * * * *");
    expect(parsed.minute).toEqual([1, 3, 5, 7, 9]);
  });

  it("parses step on hour (*/6)", () => {
    const parsed = parseCronExpression("0 */6 * * *");
    expect(parsed.hour).toEqual([0, 6, 12, 18]);
  });

  it("parses complex combined expression", () => {
    const parsed = parseCronExpression("0,30 9-17 * 1,6 1-5");
    expect(parsed.minute).toEqual([0, 30]);
    expect(parsed.hour).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(parsed.month).toEqual([1, 6]);
    expect(parsed.dow).toEqual([1, 2, 3, 4, 5]);
  });

  it("throws on too few fields", () => {
    expect(() => parseCronExpression("* *")).toThrow("expected 5 fields");
  });

  it("throws on too many fields", () => {
    expect(() => parseCronExpression("* * * * * *")).toThrow("expected 5 fields");
  });

  it("throws on empty expression", () => {
    expect(() => parseCronExpression("")).toThrow("expected 5 fields");
  });

  it("throws on out-of-range minute", () => {
    expect(() => parseCronExpression("60 * * * *")).toThrow("out of bounds");
  });

  it("throws on out-of-range hour", () => {
    expect(() => parseCronExpression("* 25 * * *")).toThrow("out of bounds");
  });

  it("throws on out-of-range dom", () => {
    expect(() => parseCronExpression("* * 0 * *")).toThrow("out of bounds");
    expect(() => parseCronExpression("* * 32 * *")).toThrow("out of bounds");
  });

  it("throws on out-of-range month", () => {
    expect(() => parseCronExpression("* * * 13 *")).toThrow("out of bounds");
  });

  it("throws on out-of-range dow", () => {
    expect(() => parseCronExpression("* * * * 7")).toThrow("out of bounds");
  });

  it("throws on invalid step", () => {
    expect(() => parseCronExpression("*/0 * * * *")).toThrow("bad step value");
  });

  it("throws on reversed range", () => {
    expect(() => parseCronExpression("10-5 * * * *")).toThrow("out of bounds");
  });

  it("throws on non-numeric value", () => {
    expect(() => parseCronExpression("abc * * * *")).toThrow("out of bounds");
  });
});

describe("matchesCron", () => {
  it("matches every-minute wildcard", () => {
    const parsed = parseCronExpression("* * * * *");
    const date = new Date(2026, 0, 15, 10, 30, 0); // Jan 15, 2026 10:30 (Thursday)
    expect(matchesCron(parsed, date)).toBe(true);
  });

  it("matches specific time", () => {
    const parsed = parseCronExpression("30 10 15 1 4");
    // Jan 15, 2026 is a Thursday (dow=4)
    const date = new Date(2026, 0, 15, 10, 30, 0);
    expect(matchesCron(parsed, date)).toBe(true);
  });

  it("does not match wrong minute", () => {
    const parsed = parseCronExpression("0 10 * * *");
    const date = new Date(2026, 0, 15, 10, 30, 0);
    expect(matchesCron(parsed, date)).toBe(false);
  });

  it("does not match wrong hour", () => {
    const parsed = parseCronExpression("30 9 * * *");
    const date = new Date(2026, 0, 15, 10, 30, 0);
    expect(matchesCron(parsed, date)).toBe(false);
  });

  it("does not match wrong day of week", () => {
    const parsed = parseCronExpression("30 10 * * 5"); // Friday
    // Jan 15, 2026 is Thursday
    const date = new Date(2026, 0, 15, 10, 30, 0);
    expect(matchesCron(parsed, date)).toBe(false);
  });

  it("matches */5 minute pattern", () => {
    const parsed = parseCronExpression("*/5 * * * *");
    expect(matchesCron(parsed, new Date(2026, 0, 1, 12, 0, 0))).toBe(true);
    expect(matchesCron(parsed, new Date(2026, 0, 1, 12, 5, 0))).toBe(true);
    expect(matchesCron(parsed, new Date(2026, 0, 1, 12, 3, 0))).toBe(false);
    expect(matchesCron(parsed, new Date(2026, 0, 1, 12, 15, 0))).toBe(true);
  });

  it("matches range hour pattern (9-17)", () => {
    const parsed = parseCronExpression("0 9-17 * * *");
    expect(matchesCron(parsed, new Date(2026, 0, 1, 9, 0, 0))).toBe(true);
    expect(matchesCron(parsed, new Date(2026, 0, 1, 17, 0, 0))).toBe(true);
    expect(matchesCron(parsed, new Date(2026, 0, 1, 8, 0, 0))).toBe(false);
    expect(matchesCron(parsed, new Date(2026, 0, 1, 18, 0, 0))).toBe(false);
  });

  it("matches weekday pattern (Mon-Fri)", () => {
    const parsed = parseCronExpression("0 9 * * 1-5");
    // Mon Jan 5, 2026 = Monday
    expect(matchesCron(parsed, new Date(2026, 0, 5, 9, 0, 0))).toBe(true);
    // Sat Jan 3, 2026 = Saturday
    expect(matchesCron(parsed, new Date(2026, 0, 3, 9, 0, 0))).toBe(false);
    // Sun Jan 4, 2026 = Sunday
    expect(matchesCron(parsed, new Date(2026, 0, 4, 9, 0, 0))).toBe(false);
  });

  it("handles month correctly (JS months are 0-based)", () => {
    const parsed = parseCronExpression("0 0 1 6 *"); // June 1st midnight
    // June 1, 2026 — month in Date constructor is 5 (0-based)
    expect(matchesCron(parsed, new Date(2026, 5, 1, 0, 0, 0))).toBe(true);
    // May 1, 2026
    expect(matchesCron(parsed, new Date(2026, 4, 1, 0, 0, 0))).toBe(false);
  });

  it("handles Sunday as dow=0", () => {
    const parsed = parseCronExpression("0 0 * * 0");
    // Jan 4, 2026 = Sunday
    expect(matchesCron(parsed, new Date(2026, 0, 4, 0, 0, 0))).toBe(true);
    // Jan 5, 2026 = Monday
    expect(matchesCron(parsed, new Date(2026, 0, 5, 0, 0, 0))).toBe(false);
  });

  it("matches with UTC timezone", () => {
    const parsed = parseCronExpression("0 12 * * *");
    // Create a date that is 12:00 UTC
    const date = new Date("2026-01-15T12:00:00Z");
    expect(matchesCron(parsed, date, "UTC")).toBe(true);
    expect(matchesCron(parsed, date, "America/New_York")).toBe(false); // 7:00 AM ET
  });

  it("matches with timezone offset", () => {
    const parsed = parseCronExpression("0 7 * * *");
    // 12:00 UTC = 07:00 America/New_York (EST = UTC-5)
    const date = new Date("2026-01-15T12:00:00Z");
    expect(matchesCron(parsed, date, "America/New_York")).toBe(true);
    expect(matchesCron(parsed, date, "UTC")).toBe(false);
  });
});

describe("validateSchedule", () => {
  it("accepts expression schedule", () => {
    expect(() =>
      validateSchedule({
        id: "s1",
        agentId: "a1",
        prompt: "test",
        enabled: true,
        expression: "* * * * *",
      }),
    ).not.toThrow();
  });

  it("accepts intervalMinutes schedule", () => {
    expect(() =>
      validateSchedule({
        id: "s1",
        agentId: "a1",
        prompt: "test",
        enabled: true,
        intervalMinutes: 5,
      }),
    ).not.toThrow();
  });

  it("accepts runAt schedule", () => {
    expect(() =>
      validateSchedule({
        id: "s1",
        agentId: "a1",
        prompt: "test",
        enabled: true,
        runAt: "2026-06-01T12:00:00Z",
      }),
    ).not.toThrow();
  });

  it("rejects schedule with no type", () => {
    expect(() =>
      validateSchedule({ id: "s1", agentId: "a1", prompt: "test", enabled: true }),
    ).toThrow("must set one of");
  });

  it("rejects schedule with multiple types", () => {
    expect(() =>
      validateSchedule({
        id: "s1",
        agentId: "a1",
        prompt: "test",
        enabled: true,
        expression: "* * * * *",
        intervalMinutes: 5,
      }),
    ).toThrow("set only one of");
  });

  it("rejects invalid expression", () => {
    expect(() =>
      validateSchedule({ id: "s1", agentId: "a1", prompt: "test", enabled: true, expression: "bad" }),
    ).toThrow("expected 5 fields");
  });

  it("rejects non-positive intervalMinutes", () => {
    expect(() =>
      validateSchedule({ id: "s1", agentId: "a1", prompt: "test", enabled: true, intervalMinutes: 0 }),
    ).toThrow("intervalMinutes must be positive");
  });

  it("rejects invalid runAt", () => {
    expect(() =>
      validateSchedule({ id: "s1", agentId: "a1", prompt: "test", enabled: true, runAt: "not-a-date" }),
    ).toThrow("not a valid ISO 8601 date");
  });
});

describe("CronRunner", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function makeSchedule(overrides?: Partial<CronSchedule>): CronSchedule {
    return {
      id: "test-1",
      expression: "* * * * *",
      agentId: "agent-1",
      prompt: "Hello",
      enabled: true,
      ...overrides,
    };
  }

  it("starts and stops", () => {
    const runner = new CronRunner({
      schedules: [],
      onTrigger: async () => {},
    });

    expect(runner.isRunning()).toBe(false);
    runner.start();
    expect(runner.isRunning()).toBe(true);
    runner.stop();
    expect(runner.isRunning()).toBe(false);
  });

  it("does not double-start", () => {
    const onTrigger = vi.fn().mockResolvedValue(undefined);
    const schedule = makeSchedule();
    const runner = new CronRunner({ schedules: [schedule], onTrigger });

    // Set time to match any cron
    vi.setSystemTime(new Date(2026, 0, 15, 10, 30, 0));

    runner.start();
    // Should have been called once (immediate tick)
    expect(onTrigger).toHaveBeenCalledTimes(1);

    runner.start(); // calling start again should be a no-op
    expect(onTrigger).toHaveBeenCalledTimes(1);

    runner.stop();
  });

  it("fires onTrigger when schedule matches current time", () => {
    const onTrigger = vi.fn().mockResolvedValue(undefined);
    const schedule = makeSchedule({ expression: "30 10 * * *" });

    const runner = new CronRunner({ schedules: [schedule], onTrigger });

    // Set time to 10:30
    vi.setSystemTime(new Date(2026, 0, 15, 10, 30, 0));

    runner.start();
    expect(onTrigger).toHaveBeenCalledTimes(1);
    expect(onTrigger).toHaveBeenCalledWith(schedule);

    runner.stop();
  });

  it("does not fire onTrigger when schedule does not match", () => {
    const onTrigger = vi.fn().mockResolvedValue(undefined);
    const schedule = makeSchedule({ expression: "0 12 * * *" });

    const runner = new CronRunner({ schedules: [schedule], onTrigger });

    vi.setSystemTime(new Date(2026, 0, 15, 10, 30, 0));

    runner.start();
    expect(onTrigger).not.toHaveBeenCalled();

    runner.stop();
  });

  it("fires trigger on interval tick when time changes to match", () => {
    const onTrigger = vi.fn().mockResolvedValue(undefined);
    // Use a wildcard schedule so it triggers on any minute
    const schedule = makeSchedule({ expression: "* * * * *" });

    const runner = new CronRunner({ schedules: [schedule], onTrigger });

    vi.setSystemTime(new Date(2026, 0, 15, 10, 30, 0));
    runner.start();
    // Immediate tick fires once
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // Advance 60s — second interval tick
    vi.advanceTimersByTime(60_000);
    expect(onTrigger).toHaveBeenCalledTimes(2);

    runner.stop();
  });

  it("does not trigger disabled schedules", () => {
    const onTrigger = vi.fn().mockResolvedValue(undefined);
    const schedule = makeSchedule({ enabled: false });

    const runner = new CronRunner({ schedules: [schedule], onTrigger });

    vi.setSystemTime(new Date(2026, 0, 15, 10, 30, 0));
    runner.start();
    expect(onTrigger).not.toHaveBeenCalled();

    runner.stop();
  });

  it("emits cron_trigger and cron_done events", async () => {
    const onTrigger = vi.fn().mockResolvedValue(undefined);
    const onEvent = vi.fn();
    const schedule = makeSchedule();

    const runner = new CronRunner({ schedules: [schedule], onTrigger, onEvent });

    vi.setSystemTime(new Date(2026, 0, 15, 10, 30, 0));
    runner.start();

    // cron_trigger is emitted synchronously
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "cron_trigger", scheduleId: "test-1", agentId: "agent-1" }),
    );

    // cron_done fires after the promise resolves — flush microtasks
    await Promise.resolve();
    await Promise.resolve();

    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "cron_done", scheduleId: "test-1", agentId: "agent-1" }),
    );

    runner.stop();
  });

  it("emits cron_error event on trigger failure", async () => {
    const onTrigger = vi.fn().mockRejectedValue(new Error("boom"));
    const onEvent = vi.fn();
    const schedule = makeSchedule();

    const runner = new CronRunner({ schedules: [schedule], onTrigger, onEvent });

    vi.setSystemTime(new Date(2026, 0, 15, 10, 30, 0));
    runner.start();

    // Flush microtasks for the rejected promise
    await Promise.resolve();
    await Promise.resolve();

    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "cron_error", scheduleId: "test-1", error: "boom" }),
    );

    runner.stop();
  });

  it("addSchedule adds a schedule at runtime", () => {
    const onTrigger = vi.fn().mockResolvedValue(undefined);
    const runner = new CronRunner({ schedules: [], onTrigger });

    expect(runner.listSchedules()).toHaveLength(0);
    runner.addSchedule(makeSchedule());
    expect(runner.listSchedules()).toHaveLength(1);
    expect(runner.listSchedules()[0]!.id).toBe("test-1");
  });

  it("addSchedule validates expression", () => {
    const runner = new CronRunner({ schedules: [], onTrigger: async () => {} });
    expect(() => runner.addSchedule(makeSchedule({ expression: "invalid" }))).toThrow();
  });

  it("removeSchedule removes by id", () => {
    const schedule = makeSchedule();
    const runner = new CronRunner({ schedules: [schedule], onTrigger: async () => {} });

    expect(runner.listSchedules()).toHaveLength(1);
    const removed = runner.removeSchedule("test-1");
    expect(removed).toBe(true);
    expect(runner.listSchedules()).toHaveLength(0);
  });

  it("removeSchedule returns false for unknown id", () => {
    const runner = new CronRunner({ schedules: [], onTrigger: async () => {} });
    expect(runner.removeSchedule("nonexistent")).toBe(false);
  });

  it("listSchedules returns a copy", () => {
    const schedule = makeSchedule();
    const runner = new CronRunner({ schedules: [schedule], onTrigger: async () => {} });

    const list = runner.listSchedules();
    list.pop();
    expect(runner.listSchedules()).toHaveLength(1);
  });

  it("added schedule triggers on next tick", () => {
    const onTrigger = vi.fn().mockResolvedValue(undefined);
    const runner = new CronRunner({ schedules: [], onTrigger });

    // Start at 10:30 with no schedules — nothing triggers
    vi.setSystemTime(new Date(2026, 0, 15, 10, 30, 0));
    runner.start();
    expect(onTrigger).not.toHaveBeenCalled();

    // Add a wildcard schedule (matches any time)
    runner.addSchedule(makeSchedule({ expression: "* * * * *" }));

    // Next interval tick — the newly added schedule should trigger
    vi.advanceTimersByTime(60_000);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    runner.stop();
  });

  // --- New feature tests ---

  it("fires intervalMinutes schedule based on elapsed time", () => {
    const onTrigger = vi.fn().mockResolvedValue(undefined);
    const schedule = makeSchedule({
      expression: undefined,
      intervalMinutes: 5,
    });

    const runner = new CronRunner({ schedules: [schedule], onTrigger });
    vi.setSystemTime(new Date(2026, 0, 15, 10, 0, 0));
    runner.start();

    // First tick fires immediately (lastRunAt is 0, so elapsed >= intervalMs)
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // 4 minutes later — should NOT fire (only 4 < 5 min)
    vi.advanceTimersByTime(4 * 60_000);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // 1 more minute (total 5 min) — should fire
    vi.advanceTimersByTime(60_000);
    expect(onTrigger).toHaveBeenCalledTimes(2);

    runner.stop();
  });

  it("fires runAt one-shot schedule and auto-removes", async () => {
    const onTrigger = vi.fn().mockResolvedValue(undefined);
    const onEvent = vi.fn();
    const targetTime = new Date(2026, 0, 15, 10, 30, 0);
    const schedule = makeSchedule({
      expression: undefined,
      runAt: targetTime.toISOString(),
    });

    const runner = new CronRunner({ schedules: [schedule], onTrigger, onEvent });

    // Start 30 seconds before the target time
    vi.setSystemTime(new Date(2026, 0, 15, 10, 29, 30));
    runner.start();
    expect(onTrigger).not.toHaveBeenCalled();

    // Advance to the target minute
    vi.setSystemTime(targetTime);
    vi.advanceTimersByTime(60_000);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // Flush promises for success handler
    await Promise.resolve();
    await Promise.resolve();

    // Schedule should be auto-removed
    expect(runner.listSchedules()).toHaveLength(0);
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "cron_oneshot_remove", scheduleId: "test-1" }),
    );

    runner.stop();
  });

  it("auto-disables schedule after consecutive errors", async () => {
    const onTrigger = vi.fn().mockRejectedValue(new Error("fail"));
    const onEvent = vi.fn();
    const schedule = makeSchedule();

    const runner = new CronRunner({
      schedules: [schedule],
      onTrigger,
      onEvent,
      maxConsecutiveErrors: 3,
    });

    vi.setSystemTime(new Date(2026, 0, 15, 10, 30, 0));
    runner.start();

    // Flush first error
    await Promise.resolve();
    await Promise.resolve();
    expect(schedule.consecutiveErrors).toBe(1);

    // Second tick
    vi.advanceTimersByTime(60_000);
    await Promise.resolve();
    await Promise.resolve();
    expect(schedule.consecutiveErrors).toBe(2);

    // Third tick — should auto-disable
    vi.advanceTimersByTime(60_000);
    await Promise.resolve();
    await Promise.resolve();
    expect(schedule.consecutiveErrors).toBe(3);
    expect(schedule.enabled).toBe(false);
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "cron_auto_disable", scheduleId: "test-1" }),
    );

    // Fourth tick — should NOT fire (disabled)
    vi.advanceTimersByTime(60_000);
    // onTrigger called 3 times (not 4)
    expect(onTrigger).toHaveBeenCalledTimes(3);

    runner.stop();
  });

  it("resets consecutiveErrors on success", async () => {
    let callCount = 0;
    const onTrigger = vi.fn().mockImplementation(async () => {
      callCount++;
      if (callCount <= 2) throw new Error("fail");
    });
    const schedule = makeSchedule();

    const runner = new CronRunner({
      schedules: [schedule],
      onTrigger,
      maxConsecutiveErrors: 5,
    });

    vi.setSystemTime(new Date(2026, 0, 15, 10, 30, 0));
    runner.start();

    // First tick — error
    await Promise.resolve();
    await Promise.resolve();
    expect(schedule.consecutiveErrors).toBe(1);

    // Second tick — error
    vi.advanceTimersByTime(60_000);
    await Promise.resolve();
    await Promise.resolve();
    expect(schedule.consecutiveErrors).toBe(2);

    // Third tick — success — should reset
    vi.advanceTimersByTime(60_000);
    await Promise.resolve();
    await Promise.resolve();
    expect(schedule.consecutiveErrors).toBe(0);

    runner.stop();
  });

  it("startWithCatchup fires for missed schedule", () => {
    const onTrigger = vi.fn().mockResolvedValue(undefined);
    const onEvent = vi.fn();

    // Set system time BEFORE creating schedule so lastRunAt is relative to fake time
    vi.setSystemTime(new Date(2026, 0, 15, 10, 30, 0));

    const schedule = makeSchedule({
      expression: "* * * * *", // every minute
      lastRunAt: Date.now() - 2 * 60 * 60_000, // 2 hours ago
    });

    const runner = new CronRunner({ schedules: [schedule], onTrigger, onEvent });
    runner.startWithCatchup();

    // Should have emitted catchup event
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "cron_catchup", scheduleId: "test-1" }),
    );
    // onTrigger called: 1 for catchup + 1 for immediate tick from start()
    expect(onTrigger).toHaveBeenCalledTimes(2);

    runner.stop();
  });

  it("startWithCatchup does not fire for recently-run schedule", () => {
    const onTrigger = vi.fn().mockResolvedValue(undefined);
    const onEvent = vi.fn();
    const schedule = makeSchedule({
      expression: "0 10 * * *", // 10:00 only
      lastRunAt: Date.now() - 30_000, // 30 seconds ago
    });

    vi.setSystemTime(new Date(2026, 0, 15, 10, 30, 0)); // 10:30, doesn't match

    const runner = new CronRunner({ schedules: [schedule], onTrigger, onEvent });
    runner.startWithCatchup();

    // No catchup (no missed matches in the last 30 seconds at 10:30)
    const catchupEvents = onEvent.mock.calls.filter(
      (c: [{ type: string }]) => c[0].type === "cron_catchup",
    );
    expect(catchupEvents).toHaveLength(0);

    runner.stop();
  });

  it("validates on addSchedule with new schedule types", () => {
    const runner = new CronRunner({ schedules: [], onTrigger: async () => {} });

    // Valid interval schedule
    expect(() =>
      runner.addSchedule(makeSchedule({ expression: undefined, intervalMinutes: 10 })),
    ).not.toThrow();

    // Valid runAt schedule
    expect(() =>
      runner.addSchedule({
        id: "test-2",
        agentId: "agent-1",
        prompt: "test",
        enabled: true,
        runAt: "2026-06-01T12:00:00Z",
      }),
    ).not.toThrow();

    // Invalid: no type set
    expect(() =>
      runner.addSchedule({
        id: "test-3",
        agentId: "agent-1",
        prompt: "test",
        enabled: true,
      }),
    ).toThrow("must set one of");
  });

  it("updates lastRunAt on trigger", () => {
    const onTrigger = vi.fn().mockResolvedValue(undefined);
    const schedule = makeSchedule();

    const runner = new CronRunner({ schedules: [schedule], onTrigger });
    vi.setSystemTime(new Date(2026, 0, 15, 10, 30, 0));
    runner.start();

    expect(schedule.lastRunAt).toBe(new Date(2026, 0, 15, 10, 30, 0).getTime());

    runner.stop();
  });
});

describe("deliverCronWebhook", () => {
  const baseEvent: CronEvent = {
    type: "cron_done",
    scheduleId: "test-1",
    agentId: "agent-1",
    timestamp: 1_000_000,
    response: "ok",
  };
  let lookupSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    lookupSpy = vi.spyOn(dns, "lookup").mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
    ]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sends POST with correct headers and body", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", mockFetch);

    const result = await deliverCronWebhook({
      event: baseEvent,
      webhookUrl: "https://example.com/hook",
    });

    expect(result).toBe(true);
    expect(mockFetch).toHaveBeenCalledOnce();

    const [url, opts] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://example.com/hook");
    expect(opts.method).toBe("POST");
    expect((opts.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
    expect((opts.headers as Record<string, string>)["X-Cron-Event"]).toBe("cron_done");
    expect(JSON.parse(opts.body as string)).toEqual(baseEvent);
  });

  it("includes HMAC signature when webhookToken is set", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", mockFetch);

    const token = "my-secret-token";
    await deliverCronWebhook({
      event: baseEvent,
      webhookUrl: "https://example.com/hook",
      webhookToken: token,
    });

    const [, opts] = mockFetch.mock.calls[0] as [string, RequestInit];
    const sig = (opts.headers as Record<string, string>)["X-Cron-Signature"];
    expect(sig).toBeDefined();

    // Verify HMAC
    const body = opts.body as string;
    const expected = crypto.createHmac("sha256", token).update(body).digest("hex");
    expect(sig).toBe(`sha256=${expected}`);
  });

  it("skips events not in notify list", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", mockFetch);

    const result = await deliverCronWebhook({
      event: baseEvent,
      webhookUrl: "https://example.com/hook",
      notify: ["cron_error"],
    });

    expect(result).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("uses default notify list (cron_done, cron_error)", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", mockFetch);

    // cron_done should be in the default list
    const result = await deliverCronWebhook({
      event: baseEvent,
      webhookUrl: "https://example.com/hook",
    });
    expect(result).toBe(true);

    // cron_trigger should NOT be in the default list
    const result2 = await deliverCronWebhook({
      event: { ...baseEvent, type: "cron_trigger" },
      webhookUrl: "https://example.com/hook",
    });
    expect(result2).toBe(false);
  });

  it("returns false on fetch failure", async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error("network error"));
    vi.stubGlobal("fetch", mockFetch);

    const result = await deliverCronWebhook({
      event: baseEvent,
      webhookUrl: "https://example.com/hook",
    });

    expect(result).toBe(false);
  });

  it("returns false on non-ok response", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: false, status: 500 });
    vi.stubGlobal("fetch", mockFetch);

    const result = await deliverCronWebhook({
      event: baseEvent,
      webhookUrl: "https://example.com/hook",
    });

    expect(result).toBe(false);
  });

  it("blocks loopback IPv4 webhook targets", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", mockFetch);

    const result = await deliverCronWebhook({
      event: baseEvent,
      webhookUrl: "http://127.0.0.1/hook",
    });

    expect(result).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("blocks loopback IPv6 webhook targets", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", mockFetch);

    const result = await deliverCronWebhook({
      event: baseEvent,
      webhookUrl: "http://[::1]/hook",
    });

    expect(result).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("blocks mapped and transition loopback IPv6 targets", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", mockFetch);

    const mappedLoopback = await deliverCronWebhook({
      event: baseEvent,
      webhookUrl: "http://[::ffff:127.0.0.1]/hook",
    });
    const sixToFourLoopback = await deliverCronWebhook({
      event: baseEvent,
      webhookUrl: "http://[2002:7f00:1::]/hook",
    });

    expect(mappedLoopback).toBe(false);
    expect(sixToFourLoopback).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("blocks hostname targets that resolve to private/internal IPs", async () => {
    lookupSpy.mockResolvedValue([{ address: "10.0.0.5", family: 4 }]);
    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", mockFetch);

    const result = await deliverCronWebhook({
      event: baseEvent,
      webhookUrl: "https://example.com/hook",
    });

    expect(result).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("allows explicit hostname exceptions via allowedHostnames", async () => {
    lookupSpy.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", mockFetch);

    const result = await deliverCronWebhook({
      event: baseEvent,
      webhookUrl: "http://localhost/hook",
      allowedHostnames: ["localhost"],
    });

    expect(result).toBe(true);
    expect(mockFetch).toHaveBeenCalledOnce();
  });
});
