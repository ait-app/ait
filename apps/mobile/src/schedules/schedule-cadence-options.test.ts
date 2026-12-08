import { describe, expect, it } from "vitest";
import {
  CRON_FREQUENCIES,
  getCronFrequencyOptions,
  normalizeScheduleFormCadence,
  resolveCronFrequency,
} from "./schedule-cadence-options";

describe("schedule cadence form options", () => {
  it("offers structured frequencies before a custom expression", () => {
    expect(CRON_FREQUENCIES).toEqual(["minutes", "hourly", "daily", "weekly", "monthly", "custom"]);
    expect(getCronFrequencyOptions().map((option) => option.label)).toEqual([
      "Every N minutes",
      "Every N hours",
      "Daily",
      "Weekly",
      "Monthly",
      "Custom cron",
    ]);
  });

  it("keeps the frequency of an edited expression the builder can describe", () => {
    expect(resolveCronFrequency("*/5 * * * *")).toBe("minutes");
    expect(resolveCronFrequency("30 */2 * * *")).toBe("hourly");
    expect(resolveCronFrequency("15 10 * * *")).toBe("daily");
    expect(resolveCronFrequency("0 9 * * 1,3,5")).toBe("weekly");
    expect(resolveCronFrequency("0 9 15 * *")).toBe("monthly");
    expect(resolveCronFrequency("0 9-17 * * 1-5")).toBe("custom");
    expect(resolveCronFrequency("not cron")).toBe("custom");
  });

  it("preserves fixed intervals instead of approximating them with cron", () => {
    for (const everyMs of [60_000, 5 * 60_000, 60 * 60_000, 24 * 60 * 60_000, 90_000]) {
      expect(normalizeScheduleFormCadence({ type: "every", everyMs }, "Europe/Madrid")).toEqual({
        type: "every",
        everyMs,
      });
    }
  });

  it("maps legacy single triggers to the shared interval editor and supplies cron timezones", () => {
    const once = { type: "once" as const, at: "2030-01-01T00:00:00Z" };
    expect(normalizeScheduleFormCadence(once, "Europe/Madrid")).toEqual({
      type: "every",
      everyMs: 3_600_000,
    });
    expect(
      normalizeScheduleFormCadence({ type: "cron", expression: "0 9 * * *" }, "Europe/Madrid"),
    ).toEqual({
      type: "cron",
      expression: "0 9 * * *",
      timezone: "Europe/Madrid",
    });
  });
});
