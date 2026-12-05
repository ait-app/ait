import { describe, expect, it } from "vitest";
import {
  buildCronExpression,
  defaultCronBuilder,
  formatWeekdayField,
  parseClock,
  parseCronBuilder,
  type CronBuilder,
} from "./cron-builder";

describe("cron builder", () => {
  it("round-trips every structured shape through its canonical expression", () => {
    const shapes: [CronBuilder, string][] = [
      [{ kind: "minutes", every: 1 }, "* * * * *"],
      [{ kind: "minutes", every: 15 }, "*/15 * * * *"],
      [{ kind: "hourly", every: 1, minute: 0 }, "0 * * * *"],
      [{ kind: "hourly", every: 3, minute: 30 }, "30 */3 * * *"],
      [{ kind: "daily", hour: 9, minute: 5 }, "5 9 * * *"],
      [{ kind: "weekly", days: [1, 2, 3, 4, 5], hour: 9, minute: 0 }, "0 9 * * 1-5"],
      [{ kind: "weekly", days: [0, 6], hour: 10, minute: 0 }, "0 10 * * 0,6"],
      [{ kind: "monthly", day: 31, hour: 23, minute: 59 }, "59 23 31 * *"],
    ];
    for (const [builder, expression] of shapes) {
      expect(buildCronExpression(builder)).toBe(expression);
      expect(parseCronBuilder(expression)).toEqual(builder);
    }
  });

  it("reads weekday lists and ranges in any order", () => {
    expect(parseCronBuilder("0 9 * * 5,1-3")).toEqual({
      kind: "weekly",
      days: [1, 2, 3, 5],
      hour: 9,
      minute: 0,
    });
    expect(formatWeekdayField([5, 1, 2, 3])).toBe("1-3,5");
    expect(formatWeekdayField([1, 2])).toBe("1,2");
  });

  it("leaves expressions it cannot build to the custom editor", () => {
    for (const expression of [
      "0 9-17 * * *",
      "*/5 9 * * *",
      "0 9 1 1 *",
      "0 9 1 * 1",
      "0,30 9 * * *",
      "0 9 * * */2",
      "nope",
    ]) {
      expect(parseCronBuilder(expression), expression).toBeNull();
    }
  });

  it("keeps the chosen time when switching frequency", () => {
    const daily: CronBuilder = { kind: "daily", hour: 18, minute: 30 };
    expect(defaultCronBuilder("weekly", daily)).toEqual({
      kind: "weekly",
      days: [1, 2, 3, 4, 5],
      hour: 18,
      minute: 30,
    });
    expect(defaultCronBuilder("monthly", daily)).toEqual({
      kind: "monthly",
      day: 1,
      hour: 18,
      minute: 30,
    });
    expect(defaultCronBuilder("daily")).toEqual({
      kind: "daily",
      hour: 9,
      minute: 0,
    });
  });

  it("parses clock times", () => {
    expect(parseClock("9:05")).toEqual({ hour: 9, minute: 5 });
    expect(parseClock(" 0930 ")).toEqual({ hour: 9, minute: 30 });
    expect(parseClock("24:00")).toBeNull();
    expect(parseClock("9:5")).toBeNull();
  });
});
