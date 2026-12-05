import { describe, expect, it } from "vitest";
import { upcomingCronRuns } from "./cron-upcoming";

function iso(dates: Date[] | null): string[] | null {
  return dates?.map((date) => date.toISOString()) ?? null;
}

describe("upcomingCronRuns", () => {
  it("lists the next runs in the schedule's time zone, starting after the current minute", () => {
    const after = new Date("2026-12-05T01:00:30Z");
    expect(iso(upcomingCronRuns("0 9 * * 1-5", "Asia/Shanghai", after, 3))).toEqual([
      "2026-12-07T01:00:00.000Z",
      "2026-12-08T01:00:00.000Z",
      "2026-12-09T01:00:00.000Z",
    ]);
    expect(iso(upcomingCronRuns("*/15 * * * *", "UTC", after, 2))).toEqual([
      "2026-12-05T01:15:00.000Z",
      "2026-12-05T01:30:00.000Z",
    ]);
  });

  it("requires both the day of month and the weekday to match, like the daemon", () => {
    // The next Friday the 13th after December 2026 is in August 2027.
    expect(iso(upcomingCronRuns("0 0 13 * 5", "UTC", new Date("2026-12-05T00:00:00Z"), 1))).toEqual(
      ["2027-08-13T00:00:00.000Z"],
    );
  });

  it("skips spring-forward gaps and fires twice in a repeated fall-back hour", () => {
    expect(
      iso(upcomingCronRuns("30 2 * * *", "America/New_York", new Date("2027-03-13T12:00:00Z"), 2)),
    ).toEqual(["2027-03-15T06:30:00.000Z", "2027-03-16T06:30:00.000Z"]);
    expect(
      iso(upcomingCronRuns("30 1 * * *", "America/New_York", new Date("2027-11-07T00:00:00Z"), 2)),
    ).toEqual(["2027-11-07T05:30:00.000Z", "2027-11-07T06:30:00.000Z"]);
  });

  it("returns no runs for dates that never occur and null for invalid input", () => {
    expect(upcomingCronRuns("0 9 30 2 *", "UTC", new Date("2026-12-05T00:00:00Z"), 3)).toEqual([]);
    expect(upcomingCronRuns("0 9 * *", "UTC", new Date(), 3)).toBeNull();
    expect(upcomingCronRuns("0 9 * * *", "Mars/Olympus", new Date(), 3)).toBeNull();
  });
});
