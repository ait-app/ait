import { describe, expect, it } from "vitest";
import type { HostSnapshot } from "@ait/protocol/host-monitor";
import {
  countStatusBarTasks,
  diskUsedPercent,
  isCpuAlert,
  resolveStatusBarDensity,
  summarizePrChecks,
  systemDisk,
  usagePeriodLabel,
  usageToneEmphasis,
} from "./model";

describe("countStatusBarTasks", () => {
  it("counts running, waiting and failed tasks from their raw buckets", () => {
    const counts = countStatusBarTasks([
      { bucket: "running", title: "Refund rounding" },
      { bucket: "needs_input", title: "Invoice numbers" },
      { bucket: "attention", title: "Checkout review" },
      { bucket: "failed", title: "Import price list" },
      { bucket: "done", title: "Old work" },
      { bucket: "running", title: "Search index" },
    ]);

    expect(counts.running).toEqual({ count: 2, titles: ["Refund rounding", "Search index"] });
    expect(counts.attention).toEqual({
      count: 2,
      titles: ["Invoice numbers", "Checkout review"],
    });
    expect(counts.failed).toEqual({ count: 1, titles: ["Import price list"] });
  });

  it("lists at most three titles but counts every task", () => {
    const tasks = ["a", "b", "c", "d", "e"].map((title) => ({
      bucket: "running" as const,
      title,
    }));

    expect(countStatusBarTasks(tasks).running).toEqual({ count: 5, titles: ["a", "b", "c"] });
  });

  it("is all zero with nothing going on", () => {
    const counts = countStatusBarTasks([{ bucket: "done", title: "Finished" }]);

    expect([counts.running.count, counts.attention.count, counts.failed.count]).toEqual([0, 0, 0]);
  });
});

describe("resolveStatusBarDensity", () => {
  it.each([
    [null, { usageMode: "both", disk: true, sync: true }],
    [1400, { usageMode: "both", disk: true, sync: true }],
    [860, { usageMode: "both", disk: true, sync: true }],
    [859, { usageMode: "percent", disk: true, sync: true }],
    [640, { usageMode: "percent", disk: true, sync: true }],
    [639, { usageMode: "percent", disk: false, sync: false }],
    [480, { usageMode: "percent", disk: false, sync: false }],
  ])("fits a %s px bar as %o", (width, density) => {
    expect(resolveStatusBarDensity(width, "auto")).toEqual(density);
  });

  it.each(["percent", "meter", "both"] as const)("keeps %s mode when resizing", (mode) => {
    for (const width of [null, 480, 1400]) {
      expect(resolveStatusBarDensity(width, mode).usageMode).toBe(mode);
    }
  });
});

describe("summarizePrChecks", () => {
  it("passes when every counted check passed, skipping skipped ones", () => {
    expect(
      summarizePrChecks([
        { name: "lint", status: "success" },
        { name: "test", status: "success" },
        { name: "deploy", status: "skipped" },
      ]),
    ).toEqual({ kind: "passed", total: 2 });
  });

  it("reports failures by name ahead of anything still running", () => {
    expect(
      summarizePrChecks([
        { name: "lint", status: "failure" },
        { name: "web-client-e2e", status: "failure" },
        { name: "unit", status: "success" },
        { name: "build", status: "pending" },
      ]),
    ).toEqual({ kind: "failed", failed: 2, passed: 1, names: ["lint", "web-client-e2e"] });
  });

  it("is pending while a check still runs and none failed", () => {
    expect(
      summarizePrChecks([
        { name: "unit", status: "success" },
        { name: "build", status: "pending" },
      ]),
    ).toEqual({ kind: "pending", pending: 1, passed: 1 });
  });

  it("has nothing to say without checks", () => {
    expect(summarizePrChecks(undefined)).toEqual({ kind: "none" });
    expect(summarizePrChecks([], "none")).toEqual({ kind: "none" });
  });

  it("falls back to the forge's roll-up when it lists no checks", () => {
    expect(summarizePrChecks([], "failure")).toEqual({
      kind: "failed",
      failed: 0,
      passed: 0,
      names: [],
    });
    expect(summarizePrChecks(undefined, "pending")).toEqual({
      kind: "pending",
      pending: 0,
      passed: 0,
    });
  });
});

function snapshot(disks: HostSnapshot["disks"]): HostSnapshot {
  return {
    platform: "linux",
    cpuCount: 8,
    uptimeSeconds: 3600,
    current: {
      at: 1,
      cpuPercent: 4,
      memoryUsedBytes: 1,
      memoryTotalBytes: 2,
      rxBytesPerSecond: null,
      txBytesPerSecond: null,
    },
    history: [],
    disks,
  };
}

describe("system disk", () => {
  it("reads the root mount, as the host details call it the system disk", () => {
    const disk = systemDisk(
      snapshot([
        { mount: "/data", totalBytes: 100, availableBytes: 90 },
        { mount: "/", totalBytes: 200, availableBytes: 50 },
      ]),
    );

    expect(disk?.mount).toBe("/");
    expect(diskUsedPercent(disk)).toBe(75);
  });

  it("falls back to the first disk, and to nothing without a sample", () => {
    expect(
      systemDisk(snapshot([{ mount: "C:\\", totalBytes: 10, availableBytes: 5 }]))?.mount,
    ).toBe("C:\\");
    expect(systemDisk(snapshot([]))).toBeNull();
    expect(systemDisk(undefined)).toBeNull();
    expect(diskUsedPercent(null)).toBeNull();
    expect(diskUsedPercent({ mount: "/", totalBytes: 0, availableBytes: 0 })).toBeNull();
  });
});

describe("usagePeriodLabel", () => {
  it.each([
    ["wk", "1w"],
    ["7d", "1w"],
    ["Weekly", "1w"],
    ["Weekly · Opus", "1w"],
    ["5h", "5h"],
    ["30m", "30m"],
    ["2d", "2d"],
    ["", null],
    ["codex Primary", null],
  ])("shows the period of %j as %j", (label, expected) => {
    expect(usagePeriodLabel(label)).toBe(expected);
  });
});

describe("colour rules", () => {
  it("flags CPU at or above 90%, as the host details do", () => {
    expect(isCpuAlert(89.9)).toBe(false);
    expect(isCpuAlert(90)).toBe(true);
    expect(isCpuAlert(null)).toBe(false);
  });

  it("colours a usage window only when its source marks it running low", () => {
    expect(usageToneEmphasis("default")).toBeNull();
    expect(usageToneEmphasis("ok")).toBeNull();
    expect(usageToneEmphasis("warning")).toBe("warning");
    expect(usageToneEmphasis("danger")).toBe("danger");
  });
});
