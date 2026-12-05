import type { ScheduleSummary } from "@ait/protocol/schedule/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  describeCron,
  everyMsToParts,
  formatCadence,
  formatNextRun,
  formatScheduleTimeAgo,
  scheduleProductName,
  partsToEveryMs,
  resolveScheduleTitle,
  validateCron,
} from "./schedule-format";

function createSchedule(input: {
  name?: string | null;
  prompt?: string;
  title?: string | null;
  targetType?: "agent" | "new-agent";
}): ScheduleSummary {
  return {
    id: "schedule-1",
    name: input.name ?? null,
    prompt: input.prompt ?? "Run the task",
    cadence: { type: "every", everyMs: 60_000 },
    target:
      input.targetType === "agent"
        ? {
            type: "agent",
            agentId: "00000000-0000-4000-8000-000000000000",
          }
        : {
            type: "new-agent",
            config: {
              provider: "codex",
              cwd: "/tmp/project",
              title: input.title,
            },
          },
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    nextRunAt: null,
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("schedule title helpers", () => {
  it("labels engine records by product meaning", () => {
    expect(scheduleProductName()).toBe("Schedule");
  });

  it("resolves display titles by name, config title, prompt, then fallback", () => {
    expect(
      resolveScheduleTitle(createSchedule({ name: "Morning run", title: "Config title" })),
    ).toBe("Morning run");
    expect(resolveScheduleTitle(createSchedule({ name: " ", title: "Config title" }))).toBe(
      "Config title",
    );
    expect(
      resolveScheduleTitle(
        createSchedule({
          name: " ",
          title: " ",
          prompt: "\nPrompt line",
        }),
      ),
    ).toBe("Prompt line");
    expect(resolveScheduleTitle(createSchedule({ name: " ", title: " ", prompt: "\n  " }))).toBe(
      "Untitled schedule",
    );
  });
});

describe("interval formatting", () => {
  it("round-trips interval parts and formats cadence labels", () => {
    expect(everyMsToParts(2 * 24 * 60 * 60_000)).toEqual({
      value: 2,
      unit: "days",
    });
    expect(everyMsToParts(3 * 60 * 60_000)).toEqual({
      value: 3,
      unit: "hours",
    });
    expect(everyMsToParts(90_000)).toEqual({ value: 90, unit: "seconds" });
    expect(everyMsToParts(1_234)).toEqual({
      value: 1_234,
      unit: "milliseconds",
    });
    expect(formatCadence({ type: "every", everyMs: 90_000 })).toBe("Every 90 seconds");
    expect(everyMsToParts(0)).toEqual({ value: 1, unit: "hours" });

    expect(partsToEveryMs(2, "hours")).toBe(2 * 60 * 60_000);
    expect(partsToEveryMs(0, "minutes")).toBe(60_000);
    expect(formatCadence({ type: "every", everyMs: 2 * 60 * 60_000 })).toBe("Every 2 hours");
  });
});

describe("describeCron", () => {
  it("humanizes common fixed-time cron shapes", () => {
    expect(describeCron({ type: "cron", expression: "* * * * *" })).toBe("Every minute");
    expect(describeCron({ type: "cron", expression: "0 * * * *" })).toBe("Every hour");
    expect(describeCron({ type: "cron", expression: "15 * * * *" })).toBe("Every hour at :15");
    expect(describeCron({ type: "cron", expression: "0 9 * * *" })).toBe("Daily at 09:00 UTC");
    expect(describeCron({ type: "cron", expression: "0 9 * * 1-5" })).toBe("Weekdays at 09:00 UTC");
    expect(describeCron({ type: "cron", expression: "0 9 * * 0,6" })).toBe("Weekends at 09:00 UTC");
    expect(describeCron({ type: "cron", expression: "0 9 * * 1" })).toBe("Mondays at 09:00 UTC");
  });

  it("labels fixed-time cron cadences with their stored timezone", () => {
    expect(
      describeCron({
        type: "cron",
        expression: "0 9 * * *",
        timezone: "America/New_York",
      }),
    ).toBe("Daily at 09:00 America/New_York");
    expect(
      formatCadence({
        type: "cron",
        expression: "0 9 * * 1-5",
        timezone: "Europe/Madrid",
      }),
    ).toBe("Weekdays at 09:00 Europe/Madrid");
  });

  it("keeps timezone-less fixed-time cron cadences labeled as UTC", () => {
    expect(formatCadence({ type: "cron", expression: "0 9 * * *" })).toBe("Daily at 09:00 UTC");
  });

  it("humanizes the shapes the cadence builder produces", () => {
    expect(describeCron({ type: "cron", expression: "*/5 * * * *" })).toBe("Every 5 minutes");
    expect(describeCron({ type: "cron", expression: "30 */2 * * *" })).toBe("Every 2 hours at :30");
    expect(describeCron({ type: "cron", expression: "0 9 * * 1,3,5" }, undefined, "en")).toBe(
      "Every Mon, Wed, Fri at 09:00 UTC",
    );
    expect(describeCron({ type: "cron", expression: "0 9 15 * *" })).toBe(
      "Monthly on day 15 at 09:00 UTC",
    );
  });

  it("returns null for invalid or unrecognized valid cron expressions", () => {
    expect(describeCron({ type: "cron", expression: "not a cron" })).toBeNull();
    expect(describeCron({ type: "cron", expression: "0 9-17 * * 1-5" })).toBeNull();
    expect(formatCadence({ type: "cron", expression: "0 9 * * *" })).toBe("Daily at 09:00 UTC");
  });
});

describe("validateCron", () => {
  it("accepts structurally valid cron expressions", () => {
    expect(validateCron("*/5 9-17 * 1,6 1-5")).toBeNull();
  });

  it("rejects step fields with extra slash tokens", () => {
    expect(validateCron("*/5/2 * * * *")).toBe("Invalid minute step");
  });

  it("rejects malformed fields with targeted messages", () => {
    expect(validateCron("")).toBe("Enter a cron expression");
    expect(validateCron("* * *")).toBe("Cron expressions must have 5 fields");
    expect(validateCron("60 * * * *")).toBe("Invalid minute value");
    expect(validateCron("* 24 * * *")).toBe("Invalid hour value");
    expect(validateCron("* * 31-1 * *")).toBe("Invalid day-of-month range");
    expect(validateCron("* * * */0 *")).toBe("Invalid month step");
    expect(validateCron("* * * * mon")).toBe("Invalid day-of-week value");
  });
});

describe("formatNextRun", () => {
  it("formats next-run distance from the current clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

    expect(formatNextRun(null)).toBe("");
    expect(formatNextRun("not-a-date")).toBe("");
    expect(formatNextRun("2026-01-01T00:00:15.000Z")).toBe("soon");
    expect(formatNextRun("2026-01-01T00:30:00.000Z")).toBe("in 30m");
    expect(formatNextRun("2026-01-01T03:00:00.000Z")).toBe("in 3h");
    expect(formatNextRun("2026-01-03T00:00:00.000Z")).toBe("in 2d");
  });

  it("never rounds a label up to a full count of its own unit", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

    expect(formatNextRun("2026-01-01T00:59:20.000Z")).toBe("in 59m");
    expect(formatNextRun("2026-01-01T00:59:45.000Z")).toBe("in 1h");
    expect(formatNextRun("2026-01-01T23:20:00.000Z")).toBe("in 23h");
    expect(formatNextRun("2026-01-01T23:40:00.000Z")).toBe("in 1d");
  });
});

describe("cadence edge cases", () => {
  it("labels a one-off cadence with its run time", () => {
    const t = vi.fn(
      (key: string, options?: Record<string, unknown>) => `${key}:${String(options?.time ?? "")}`,
    );
    const label = formatCadence({ type: "once", at: "2026-03-01T09:00:00.000Z" }, t as never);
    expect(t).toHaveBeenCalledWith("schedules.cadence.onceAt", {
      time: expect.any(String),
    });
    expect(label.startsWith("schedules.cadence.onceAt:")).toBe(true);
    expect(label.length).toBeGreaterThan("schedules.cadence.onceAt:".length);
  });

  it("does not humanize hourly crons limited to some days or hour ranges", () => {
    expect(describeCron({ type: "cron", expression: "0 * * * 1" })).toBeNull();
    expect(describeCron({ type: "cron", expression: "0 9-17 * * *" })).toBeNull();
  });

  it("shows the raw expression for cron shapes it cannot describe", () => {
    expect(formatCadence({ type: "cron", expression: "0 9 1 1 *" })).toBe("0 9 1 1 *");
  });
});

describe("time labels", () => {
  it("calls a next run in the past soon", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    expect(formatNextRun("2025-12-31T23:00:00.000Z")).toBe("soon");
  });

  it("describes how long ago a schedule event happened", () => {
    vi.useFakeTimers();
    // Local noon, so the dated case names the same day in every time zone.
    vi.setSystemTime(new Date(2026, 0, 10, 12));
    const t = (key: string, options?: { count?: number }) => `${key}|${options?.count ?? ""}`;
    const ago = (ms: number) =>
      formatScheduleTimeAgo(new Date(Date.now() - ms), t as never, "en-US");

    expect(ago(5_000)).toBe("schedules.time.now|");
    expect(ago(42_000)).toBe("schedules.time.secondsAgo|42");
    expect(ago(5 * 60_000)).toBe("schedules.time.minutesAgo|5");
    expect(ago(3 * 60 * 60_000)).toBe("schedules.time.hoursAgo|3");
    expect(ago(2 * 24 * 60 * 60_000)).toBe("schedules.time.daysAgo|2");
    expect(formatScheduleTimeAgo(new Date(2025, 11, 11, 12), t as never, "en-US")).toBe("Dec 11");
  });
});
