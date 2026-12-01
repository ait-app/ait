import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  INIT_TIMEOUT_MS,
  createInitDeferred,
  getInitDeferred,
  getInitKey,
  refreshInitTimeout,
  rejectInitDeferred,
  resolveInitDeferred,
} from "./agent-initialization";

let counter = 0;
let key = "";

beforeEach(() => {
  vi.useFakeTimers();
  counter += 1;
  key = getInitKey("server", `agent-${counter}`);
});

afterEach(() => {
  resolveInitDeferred(key);
  vi.useRealTimers();
});

describe("agent initialization deferreds", () => {
  it("keys initialization by host and agent", () => {
    expect(getInitKey("server-1", "agent-1")).toBe("server-1:agent-1");
  });

  it("resolves a registered initialization once and forgets it", async () => {
    const deferred = createInitDeferred(key, "tail");
    expect(getInitDeferred(key)).toBe(deferred);
    expect(deferred.requestDirection).toBe("tail");

    resolveInitDeferred(key);
    await expect(deferred.promise).resolves.toBeUndefined();
    expect(getInitDeferred(key)).toBeUndefined();
    expect(() => resolveInitDeferred(key)).not.toThrow();
  });

  it("rejects a registered initialization with the given error", async () => {
    const deferred = createInitDeferred(key, "after");
    const failure = new Error("history unavailable");
    rejectInitDeferred(key, failure);
    await expect(deferred.promise).rejects.toBe(failure);
    expect(getInitDeferred(key)).toBeUndefined();
    expect(() => rejectInitDeferred(key, failure)).not.toThrow();
  });

  it("restarts the timeout on refresh and fires only the latest one", () => {
    createInitDeferred(key, "tail");
    const first = vi.fn();
    const second = vi.fn();
    refreshInitTimeout({ key, onTimeout: first });
    vi.advanceTimersByTime(INIT_TIMEOUT_MS - 1); // virtual time
    refreshInitTimeout({ key, onTimeout: second });
    vi.advanceTimersByTime(INIT_TIMEOUT_MS - 1); // virtual time
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1); // virtual time
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it("does not arm a timeout for an unknown initialization", () => {
    const onTimeout = vi.fn();
    refreshInitTimeout({ key: "server:unknown", onTimeout });
    vi.advanceTimersByTime(INIT_TIMEOUT_MS); // virtual time
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it("clears the pending timeout when initialization settles", async () => {
    const onTimeout = vi.fn();
    const resolved = createInitDeferred(key, "tail");
    refreshInitTimeout({ key, onTimeout });
    resolveInitDeferred(key);
    await resolved.promise;

    const rejectedKey = `${key}:rejected`;
    const rejected = createInitDeferred(rejectedKey, "tail");
    refreshInitTimeout({ key: rejectedKey, onTimeout });
    rejectInitDeferred(rejectedKey, new Error("closed"));
    await expect(rejected.promise).rejects.toThrow("closed");

    vi.advanceTimersByTime(INIT_TIMEOUT_MS); // virtual time
    expect(onTimeout).not.toHaveBeenCalled();
  });
});
