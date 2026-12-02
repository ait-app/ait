import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";
import type { QuotaSnapshot } from "./usage-tray-model.js";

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
  return { locale: "en", updatedAt, pinnedId: null, reports: [], hostCount: 0 };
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
