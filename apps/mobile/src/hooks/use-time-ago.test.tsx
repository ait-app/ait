/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeRelativeTimeTickerCount } from "@/utils/relative-time-ticker";
import { useCompactTimeAgo } from "./use-compact-time-ago";
import { useTimeAgo } from "./use-time-ago";

const NOW = new Date("2026-04-01T12:00:00.000Z").getTime();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function ago(ms: number): Date {
  return new Date(NOW - ms);
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms); // virtual time
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useTimeAgo", () => {
  it("words a recent time and keeps it current as minutes pass", () => {
    const view = renderHook(() => useTimeAgo(ago(10_000)));
    expect(view.result.current).toBe("just now");

    advance(MINUTE);
    expect(view.result.current).toBe("1m ago");

    advance(4 * MINUTE);
    expect(view.result.current).toBe("5m ago");
  });

  it("moves to a slower clock as the timestamp ages and stops once it shows a date", () => {
    const view = renderHook(() => useTimeAgo(ago(59 * MINUTE)));
    expect(view.result.current).toBe("59m ago");
    expect(activeRelativeTimeTickerCount()).toBe(1);

    advance(MINUTE);
    expect(view.result.current).toBe("1h ago");
    // Still exactly one timer: the minute tier was released for the hour tier.
    expect(activeRelativeTimeTickerCount()).toBe(1);

    // The hour tier wakes on the half hour, so the label may trail by up to thirty minutes.
    advance(10 * MINUTE);
    expect(view.result.current).toBe("1h ago");
    advance(HOUR + 20 * MINUTE);
    expect(view.result.current).toBe("2h ago");

    advance(8 * DAY);
    expect(view.result.current).not.toMatch(/ago$/);
    expect(activeRelativeTimeTickerCount()).toBe(0);
  });

  it("runs no timer for a timestamp that already reads as a date", () => {
    const view = renderHook(() => useTimeAgo(ago(30 * DAY)));

    expect(view.result.current).not.toBe("");
    expect(view.result.current).not.toMatch(/ago$/);
    expect(activeRelativeTimeTickerCount()).toBe(0);
  });

  it("returns an empty label without a date and picks one up when it arrives", () => {
    const view = renderHook((date: Date | null) => useTimeAgo(date), {
      initialProps: null as Date | null,
    });
    expect(view.result.current).toBe("");
    expect(activeRelativeTimeTickerCount()).toBe(0);

    view.rerender(ago(3 * MINUTE));
    expect(view.result.current).toBe("3m ago");

    view.rerender(null);
    expect(view.result.current).toBe("");
    expect(activeRelativeTimeTickerCount()).toBe(0);
  });

  it("keeps its subscription when handed a new Date for the same instant", () => {
    const view = renderHook((date: Date | null) => useTimeAgo(date), {
      initialProps: ago(2 * MINUTE) as Date | null,
    });
    advance(30_000);

    view.rerender(ago(2 * MINUTE));
    // The store parses a fresh Date on every payload; the label keeps ticking through it.
    advance(30_000);

    expect(view.result.current).toBe("3m ago");
  });

  it("releases its timer when unmounted", () => {
    const view = renderHook(() => useTimeAgo(ago(2 * MINUTE)));
    expect(activeRelativeTimeTickerCount()).toBe(1);

    view.unmount();

    expect(activeRelativeTimeTickerCount()).toBe(0);
  });
});

describe("useCompactTimeAgo", () => {
  it("drops the prose and stays current", () => {
    const view = renderHook(() => useCompactTimeAgo(ago(10_000)));
    expect(view.result.current).toBe("now");

    advance(2 * MINUTE);
    expect(view.result.current).toBe("2m");

    advance(2 * HOUR);
    expect(view.result.current).toBe("2h");
  });
});
