import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { claimAttentionNotification } from "./attention-notification-dedup";

let keyPrefix = 0;
let prefix = "";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  keyPrefix += 1;
  prefix = `test-${keyPrefix}:`;
});

afterEach(() => {
  vi.useRealTimers();
});

it("lets only the first delivery path claim a notification", () => {
  expect(claimAttentionNotification(`${prefix}agent-1`)).toBe(true);
  expect(claimAttentionNotification(`${prefix}agent-1`)).toBe(false);
  expect(claimAttentionNotification(`${prefix}agent-2`)).toBe(true);
});

it("allows the same key again once its claim expires", () => {
  expect(claimAttentionNotification(`${prefix}agent`, 1_000)).toBe(true);
  vi.advanceTimersByTime(999); // virtual time
  expect(claimAttentionNotification(`${prefix}agent`, 1_000)).toBe(false);
  vi.advanceTimersByTime(1); // virtual time
  expect(claimAttentionNotification(`${prefix}agent`, 1_000)).toBe(true);
});

it("forgets the oldest claims beyond its capacity", () => {
  expect(claimAttentionNotification(`${prefix}oldest`)).toBe(true);
  for (let index = 0; index < 4096; index += 1) {
    claimAttentionNotification(`${prefix}filler-${index}`);
  }
  expect(claimAttentionNotification(`${prefix}oldest`)).toBe(true);
  expect(claimAttentionNotification(`${prefix}filler-4095`)).toBe(false);
});
