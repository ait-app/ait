import { afterEach, describe, it, expect } from "vitest";
import { i18n } from "@/i18n/i18next";
import {
  describeCompactTimeAgo,
  formatCompactTimeAgo,
  formatDuration,
  formatMessageTimestamp,
  formatTimeAgo,
} from "./time";

describe("formatTimeAgo", () => {
  const now = new Date("2026-07-16T12:00:00.000Z");

  it.each([
    ["2026-07-16T11:59:55.000Z", "just now"],
    ["2026-07-16T11:59:30.000Z", "just now"],
    ["2026-07-16T11:55:00.000Z", "5m ago"],
    ["2026-07-16T10:00:00.000Z", "2h ago"],
    ["2026-07-13T12:00:00.000Z", "3d ago"],
    ["2026-01-15T12:00:00.000Z", "Jan 15"],
  ])("formats %s as %s", (date, expected) => {
    expect(formatTimeAgo(new Date(date), now)).toBe(expected);
  });
});

describe("describeCompactTimeAgo", () => {
  const now = new Date("2026-07-16T12:00:00.000Z");

  it.each([
    ["2026-07-16T11:59:59.000Z", "now", "minute"],
    ["2026-07-16T11:59:30.000Z", "now", "minute"],
    ["2026-07-16T11:59:00.000Z", "1m", "minute"],
    ["2026-07-16T11:55:00.000Z", "5m", "minute"],
    ["2026-07-16T11:00:00.000Z", "1h", "hour"],
    ["2026-07-16T10:00:00.000Z", "2h", "hour"],
    ["2026-07-15T12:00:00.000Z", "1d", "day"],
    ["2026-07-13T12:00:00.000Z", "3d", "day"],
    ["2026-07-10T12:00:00.000Z", "6d", "day"],
    ["2026-07-09T12:00:00.000Z", "Jul 9", "static"],
    ["2026-01-15T12:00:00.000Z", "Jan 15", "static"],
  ] as const)("formats %s as %s at %s resolution", (date, label, resolution) => {
    expect(describeCompactTimeAgo(new Date(date), now)).toEqual({ label, resolution });
  });

  it("never shows a sub-minute count", () => {
    // A seconds label is only true for the second it rendered. Everything under a minute is
    // "now", which stays true and lets the row sit still.
    for (let seconds = 0; seconds < 60; seconds += 1) {
      const date = new Date(now.getTime() - seconds * 1000);
      expect(describeCompactTimeAgo(date, now).label).toBe("now");
    }
  });

  it("switches to an absolute date exactly at seven days", () => {
    const almost = new Date(now.getTime() - (7 * 24 * 60 * 60 * 1000 - 1));
    const exactly = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    expect(describeCompactTimeAgo(almost, now).resolution).toBe("day");
    expect(describeCompactTimeAgo(exactly, now).resolution).toBe("static");
  });

  it("keeps formatCompactTimeAgo as the label alone", () => {
    const date = new Date("2026-07-16T10:00:00.000Z");
    expect(formatCompactTimeAgo(date, now)).toBe(describeCompactTimeAgo(date, now).label);
  });
});

describe("formatDuration", () => {
  it("renders sub-minute durations as whole seconds", () => {
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(5_600)).toBe("5s");
    expect(formatDuration(9_900)).toBe("9s");
    expect(formatDuration(10_400)).toBe("10s");
    expect(formatDuration(12_340)).toBe("12s");
    expect(formatDuration(47_000)).toBe("47s");
  });

  it("renders minutes and remainder seconds without decimals", () => {
    expect(formatDuration(75_230)).toBe("1m 15s");
    expect(formatDuration(132_000)).toBe("2m 12s");
    expect(formatDuration(120_000)).toBe("2m");
  });

  it("renders hours and remainder minutes without decimals", () => {
    expect(formatDuration(3_900_000)).toBe("1h 5m");
    expect(formatDuration(3_600_000)).toBe("1h");
  });

  it("guards against negative and NaN", () => {
    expect(formatDuration(-1)).toBe("0s");
    expect(formatDuration(Number.NaN)).toBe("0s");
  });
});

describe("formatMessageTimestamp", () => {
  it("shows only time for same-day timestamps", () => {
    const now = new Date(2026, 4, 14, 17, 30);
    const date = new Date(2026, 4, 14, 12, 23);
    const formatted = formatMessageTimestamp(date, now);
    expect(formatted).toMatch(/12:23/);
    expect(formatted).not.toMatch(/Thursday|Wednesday/);
  });

  it("includes weekday for timestamps within the last 6 days", () => {
    // 2026-05-14 is a Thursday. 2026-05-11 is a Monday.
    const now = new Date(2026, 4, 14, 17, 30);
    const date = new Date(2026, 4, 11, 22, 12);
    const formatted = formatMessageTimestamp(date, now);
    expect(formatted).toMatch(/Monday|星期一|周一/);
    expect(formatted).toMatch(/10:12 PM|22:12/);
  });

  it("shows a full date for the same weekday one week ago, even under 7×24h", () => {
    // Thursday 23:00 vs the previous Thursday 00:30: 6d 22.5h apart, 7 calendar days.
    const now = new Date(2026, 4, 14, 23, 0);
    const date = new Date(2026, 4, 7, 0, 30);
    const formatted = formatMessageTimestamp(date, now);
    expect(formatted).not.toMatch(/Thursday|星期四|周四/);
    expect(formatted).toMatch(/2026/);
  });

  it("uses the weekday for six calendar days ago", () => {
    // Thursday 00:30 vs the previous Friday 23:00: just over 5 days, 6 calendar days.
    const now = new Date(2026, 4, 14, 0, 30);
    const date = new Date(2026, 4, 8, 23, 0);
    expect(formatMessageTimestamp(date, now)).toMatch(/Friday|星期五|周五/);
  });

  it("includes full date for older timestamps", () => {
    const now = new Date(2026, 4, 14, 17, 30);
    const date = new Date(2026, 3, 1, 9, 5);
    const formatted = formatMessageTimestamp(date, now);
    expect(formatted).toMatch(/Apr|April|4月/);
    expect(formatted).toMatch(/2026/);
  });
});

describe("localized relative time", () => {
  const now = new Date("2026-07-16T12:00:00.000Z");

  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it.each([
    ["zh-CN", "刚刚", "5 分钟前", "2 小时前", "3 天前", "刚刚", "5 分钟", "3 天"],
    ["ja", "たった今", "5分前", "2時間前", "3日前", "今", "5分", "3日"],
    ["fr", "à l’instant", "il y a 5 min", "il y a 2 h", "il y a 3 j", "maint.", "5 min", "3 j"],
    ["ru", "только что", "5 мин назад", "2 ч назад", "3 д назад", "сейчас", "5 мин", "3 д"],
  ])("words %s labels in that language", async (locale, just, min, hour, day, cNow, cMin, cDay) => {
    await i18n.changeLanguage(locale);
    expect(formatTimeAgo(new Date("2026-07-16T11:59:55.000Z"), now)).toBe(just);
    expect(formatTimeAgo(new Date("2026-07-16T11:55:00.000Z"), now)).toBe(min);
    expect(formatTimeAgo(new Date("2026-07-16T10:00:00.000Z"), now)).toBe(hour);
    expect(formatTimeAgo(new Date("2026-07-13T12:00:00.000Z"), now)).toBe(day);
    expect(formatCompactTimeAgo(new Date("2026-07-16T11:59:55.000Z"), now)).toBe(cNow);
    expect(formatCompactTimeAgo(new Date("2026-07-16T11:55:00.000Z"), now)).toBe(cMin);
    expect(formatCompactTimeAgo(new Date("2026-07-13T12:00:00.000Z"), now)).toBe(cDay);
  });

  it("keeps resolutions independent of the language", async () => {
    await i18n.changeLanguage("zh-CN");
    expect(describeCompactTimeAgo(new Date("2026-07-16T10:00:00.000Z"), now).resolution).toBe(
      "hour",
    );
  });

  it("formats absolute dates and weekdays with the active locale", async () => {
    await i18n.changeLanguage("zh-CN");
    expect(formatTimeAgo(new Date("2026-01-15T12:00:00.000Z"), now)).toBe("1月15日");
    const today = new Date(2026, 4, 14, 17, 30);
    expect(formatMessageTimestamp(new Date(2026, 4, 11, 22, 12), today)).toMatch(/星期一|周一/);
  });
});
