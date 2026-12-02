import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";
import type { QuotaReport, QuotaSnapshot } from "./usage-tray-model.js";

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  readFileSync: vi.fn(),
  existsSync: vi.fn(),
  release: vi.fn(),
}));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("node:fs", () => ({ readFileSync: mocks.readFileSync, existsSync: mocks.existsSync }));
vi.mock("node:os", () => ({ release: mocks.release }));

import { createUsageWidgetWriter } from "./usage-widget.js";

function childProcess() {
  return Object.assign(new EventEmitter(), {
    stdin: Object.assign(new EventEmitter(), { end: vi.fn() }),
    stderr: { resume: vi.fn() },
  });
}

function snapshot(updatedAt: number): QuotaSnapshot {
  return { locale: "en", updatedAt, pinnedId: null, pinNotice: null, reports: [], hostCount: 0 };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.readFileSync.mockReturnValue('{"signed":true}');
  mocks.existsSync.mockReturnValue(true);
  mocks.release.mockReturnValue("25.0.0");
});

it("does not launch a bridge without a signed build on a supported system", () => {
  for (const [signed, release] of [
    [false, "25.0.0"],
    [true, "22.0.0"],
  ]) {
    mocks.readFileSync.mockReturnValue(JSON.stringify({ signed }));
    mocks.release.mockReturnValue(release);
    const writer = createUsageWidgetWriter("/Ait.app/Contents/Resources", vi.fn());
    expect(writer.available).toBe(false);
    writer.publish(snapshot(1));
  }
  expect(mocks.spawn).not.toHaveBeenCalled();
});

it("serializes writes and replaces queued snapshots with the latest", async () => {
  const first = childProcess();
  const second = childProcess();
  mocks.spawn.mockReturnValueOnce(first).mockReturnValueOnce(second);
  const writer = createUsageWidgetWriter("/Ait.app/Contents/Resources", vi.fn());
  writer.publish(snapshot(1));
  writer.publish(snapshot(2));
  writer.publish(snapshot(3));
  expect(mocks.spawn).toHaveBeenCalledTimes(1);
  first.emit("close", 0);
  await Promise.resolve();
  expect(mocks.spawn).toHaveBeenCalledTimes(2);
  expect(mocks.spawn.mock.calls[0][0]).toBe("/Ait.app/Contents/MacOS/ait-widget-bridge");
  expect(second.stdin.end).toHaveBeenCalledWith(JSON.stringify(snapshot(3)));
  second.emit("close", 0);
  await Promise.resolve();
});

it.each([
  { pinnedId: null, pinNotice: null, expected: ["a", "b"] },
  { pinnedId: "c", pinNotice: null, expected: ["c", "a"] },
  { pinnedId: "failed", pinNotice: null, expected: ["failed", "a"] },
  { pinnedId: "offline", pinNotice: "pinnedOffline", expected: [] },
])(
  "limits the widget file to the visible quotas with pin $pinnedId",
  ({ pinnedId, pinNotice, expected }) => {
    const windows = Array.from({ length: 512 }, (_, index) => ({
      id: String(index),
      label: "额".repeat(512),
      remainingPct: 72,
      resetsAt: "2026-12-02T01:00:00Z",
    }));
    const reports: QuotaReport[] = ["failed", "a", "b", "c"].map((id) => ({
      id,
      hostId: id,
      hostName: id,
      providerName: "Provider",
      plan: null,
      status: id === "failed" ? "error" : "available",
      fetchedAt: "2026-12-02T00:00:00Z",
      observedAt: 4,
      windows: id === "failed" ? [] : windows,
      balances:
        id === "failed"
          ? []
          : ["first", "second"].map((key) => ({
              id: key,
              label: key,
              unit: "credits",
              remaining: 25,
            })),
    }));
    const full: QuotaSnapshot = { ...snapshot(5), hostCount: 4, pinnedId, pinNotice, reports };
    expect(Buffer.byteLength(JSON.stringify(full))).toBeGreaterThan(2_000_000);
    const child = childProcess();
    mocks.spawn.mockReturnValueOnce(child);
    createUsageWidgetWriter("/Ait.app/Contents/Resources", vi.fn()).publish(full);
    const json = child.stdin.end.mock.calls[0][0];
    expect(Buffer.byteLength(json)).toBeLessThan(2_000_000);
    expect(JSON.parse(json)).toEqual({
      ...full,
      reports: expected.map((id) => {
        const report = reports.find((entry) => entry.id === id)!;
        return {
          ...report,
          windows: report.windows.slice(0, 2),
          balances: report.balances.slice(0, 1),
        };
      }),
    });
    expect(full.reports[1].windows).toHaveLength(512);
    child.emit("close", 0);
  },
);

it("reports bridge failures once and permits later refreshes", async () => {
  const onError = vi.fn();
  const writer = createUsageWidgetWriter("/Ait.app/Contents/Resources", onError);
  for (const updatedAt of [1, 2]) {
    const child = childProcess();
    mocks.spawn.mockReturnValueOnce(child);
    writer.publish(snapshot(updatedAt));
    child.emit("close", 1);
    await Promise.resolve();
  }
  expect(mocks.spawn).toHaveBeenCalledTimes(2);
  expect(onError).toHaveBeenCalledTimes(1);
});
